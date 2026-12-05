"""Where the data comes from, for the page's data sources panel: every source of
chatbot/sources.py with how fresh it is now. Freshness is read from what the twin already
fetched; this route never asks a source anything."""

from __future__ import annotations

import logging
import time
from collections.abc import Callable
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from chatbot.mobility.roads import is_stalled, since_words
from chatbot.overview import last_read, moments_of
from chatbot.routes import agent_of
from chatbot.settings import TIMEZONE
from chatbot.sources import GROUPS, SOURCES

log = logging.getLogger(__name__)
router = APIRouter()

STALE_AFTER_S = 20 * 60  # a feed the page polls that hasn't been read for this long is idle
DISTRICTS = {"nicosia": "Nicosia", "limassol": "Limassol", "larnaca": "Larnaca", "famagusta": "Famagusta"}


def _iso(epoch: float | None) -> str | None:
    if not epoch:
        return None
    return datetime.fromtimestamp(epoch, tz=timezone.utc).astimezone(ZoneInfo(TIMEZONE)).isoformat(timespec="seconds")


def status(state: str | None, at: float | None = None, note: str | None = None, **more) -> dict:
    """state: live (read and fine), stale (the last read failed, an older copy stands in),
    stalled (it answers, but with nothing new: its newest measurement is old), unavailable
    (nothing to show), waiting (not read yet since the server started)."""
    return {"state": state, "as_of": _iso(at), "note": note, **more}


def _cached(key: str) -> dict:
    hit = last_read(key)
    if hit is None:
        return status("waiting", note="read when a page asks for it")
    at, ok = hit
    return status("live" if ok else "unavailable", at, None if ok else "the last read failed")


def _bus_live(agent) -> dict:
    mob = getattr(agent, "mobility", None)
    snap = mob.fleet.last if mob is not None else None
    if snap is None:
        return status("waiting", note="read while the buses are on the map")
    return status(snap.status, snap.fetched_at, snap.error if snap.status != "live" else
                  f"{len(snap.vehicles)} buses in and around Nicosia")


def _timetable(agent) -> dict:
    mob = getattr(agent, "mobility", None)
    if mob is None:
        return status(None)
    tt = mob.source.current  # never starts a load
    if tt is None:
        return status("unavailable" if mob.source.error else "waiting", note=mob.source.error)
    operators = [f["operator"] for f in tt.feeds if f.get("operator")]
    return status("stale" if mob.source.error else "live", mob.source.loaded_at,
                  mob.source.error or (f"{len(operators)} operators" if operators else None))


def _roads(agent) -> dict:
    """Judged by the newest measurement in the feed, not by whether it answered: a feed that
    answers with an old measurement has stalled."""
    mob = getattr(agent, "mobility", None)
    h = mob.roads.health() if mob is not None else None
    if h is None:
        return status("waiting", note="read while road speeds are on the map")
    newest, now = h["newest"], mob.roads.now()
    measured = {"measured_at": newest.astimezone(ZoneInfo(TIMEZONE)).isoformat(timespec="minutes")} if newest else {}
    fresh = newest is not None and not is_stalled(newest, now)
    if h["error"]:
        # Not answering: an older copy stands in only while its measurements still count.
        if fresh:
            return status("stale", h["read_ok_at"], h["error"], **measured)
        return status("unavailable", h["read_at"], h["error"], **measured)
    if newest is None:
        return status("unavailable", h["read_at"], "the feed answered with no measurements")
    if not fresh:
        return status("stalled", h["read_at"], f"the detectors have sent nothing new since "
                      f"{since_words(newest, now)}; the feed still answers with that measurement",
                      **measured)
    return status("live", h["read_at"], f"newest measurement {since_words(newest, now)}", **measured)


def _road_reports(source: str) -> Callable:
    """A road report feed, judged by the times inside what it sent (its publication time, its
    newest report), not by its HTTP status: a feed can answer 200 for weeks without news."""
    def probe(agent) -> dict:
        mob = getattr(agent, "mobility", None)
        rep = getattr(mob, "reports", None)
        if rep is None or source not in rep.state:
            return status(None)
        st = rep.state[source]
        if st.parsed is None:
            if st.error:
                return status("unavailable", st.tried_at, st.error)
            return status("waiting", note="read while road reports are on the map or the watch listens")
        problem = st.fresh_problem(source, rep.now())
        n = len(st.parsed.reports)
        newest = st.parsed.newest
        note = f"{n} in Greater Nicosia" + (f", newest {_iso(newest.timestamp())[11:16]}" if newest and source != "traffic_events" else "")
        if st.error:
            return status("stale", st.ok_at, f"the last read failed ({st.error}); {note}")
        if problem:
            return status("stale", st.ok_at, f"{problem}; {note}")
        return status("live", st.ok_at, note)
    return probe


def _registers(agent) -> dict:
    reg = agent.registers
    parts = []
    for key, s in (reg.sources or {}).items():
        copy = s.get("copy")
        parts.append({
            "name": DISTRICTS.get(key, key.title()),
            "count": s.get("count"),
            "state": "live" if copy == "live" else "stale",
            "as_of": s.get("as_of"),
            "note": None if copy == "live" else "a saved copy: the live register couldn't be read",
        })
    if not parts:
        return status("waiting" if not reg.ready else None)
    every_live = all(p["state"] == "live" for p in parts)
    return status("live" if every_live else "stale", reg.fetched_at,
                  None if every_live else "some districts show a saved copy", parts=parts)


def _memory(agent) -> dict:
    if agent.memory is None:
        return status("unavailable", note="the twin's memory is off")
    earliest = (moments_of(agent).track(31) or {}).get("earliest")
    return status("live", note=None, holds_from=earliest)


def _weather_history(agent) -> dict:
    """How far back the memory holds the weather, and how fresh its newest hour is."""
    from chatbot.weather_memory import weather_of

    if agent.memory is None:
        return status("unavailable", note="the twin's memory is off")
    span = weather_of(agent).span()
    if span["to"] is None:
        return status("waiting", note="nothing kept yet: start collecting, or backfill the "
                                      "weather on the admin page")
    newest = span["to"].timestamp()
    old = time.time() - newest > 3 * 3600
    return status("stalled" if old else "live", newest,
                  f"hours from {span['from']:%d %b %Y}" + ("; nothing new while collection is "
                                                          "off" if old else ""),
                  holds_from=_iso(span["from"].timestamp()))


def _overture(agent) -> dict:
    """The release the twin's copy was cut from, and whether the last look for a newer one
    worked."""
    ov = getattr(getattr(agent, "places", None), "overture", None)
    if ov is None:
        return status(None)
    if not ov.ready:
        return status("unavailable" if ov.error else "waiting",
                      note=ov.error or "the first copy is being cut from the latest release")
    # "Read" is when the twin last looked at Overture's bucket; the release has its own date.
    date = ov.release_date
    note = (f"release {ov.release}" + (f" of {date.day} {date:%b %Y}" if date else "")
            + f", {len(ov.all()):,} places")
    if ov.error:
        return status("stale", ov.checked_at, f"{note}; a newer release couldn't be read "
                      f"({ov.error})", release=ov.release)
    return status("live", ov.checked_at, note, release=ov.release)


def _radar(agent) -> dict:
    env = getattr(agent, "environment", None)
    hit = env.radar_status() if env is not None else None
    if hit is None:
        return status("waiting", note="read while the rain radar is on the map")
    at, out = hit
    if not out.get("known"):
        return status("unavailable", at, out.get("reason"))
    newest = out["frames"][-1]["time"] / 1000
    return status("live", at, f"newest frame {_iso(newest)[11:16]}" if newest else None)


def _satellite(agent) -> dict:
    """EUMETSAT's view service (chatbot/satellite): the newest picture read so far and its age."""
    sat = getattr(agent, "satellite", None)
    seen = sat.freshness() if sat is not None else {}
    pic = seen.get("visible") or seen.get("infrared")
    if not pic:
        return status("waiting", note="read while the satellite is on the map or the chat asks for it")
    if pic["newest"] is None:
        return status("unavailable", pic["read_at"], pic["error"])
    age = max(0, round((time.time() - pic["newest"]) / 60))
    note = f"newest picture {_iso(pic['newest'])[11:16]}, {age} minutes old"
    if pic["error"]:
        return status("stale", pic["read_at"], f"{note}; the service isn't answering ({pic['error']})")
    return status("live" if age < 180 else "stalled", pic["read_at"], note, newest=_iso(pic["newest"]), age_min=age)


def _street_feed(*keys: str) -> Callable:
    """A street inventory's state: when the publisher last changed it, from the catalogue."""
    def probe(agent) -> dict:
        st = getattr(agent, "streets", None)
        if st is None:
            return status(None)
        invs = [inv for k in keys if (inv := st.feeds.peek(k)) is not None]
        if not invs:
            return status("waiting", note="read when the server starts, then once a day")
        bad = [i for i in invs if i.error]
        updated = max((i.updated for i in invs if i.updated), default=None)
        count = sum(len(i.records) for i in invs[:1])
        note = (f"inventory updated {updated}, " if updated else "") + f"{count} in Greater Nicosia"
        if bad:
            return status("stale" if any(i.records for i in invs) else "unavailable", max(i.read_at for i in invs),
                          bad[0].error, updated=updated)
        return status("live", max(i.read_at for i in invs), note, updated=updated)
    return probe


def _inventories(*kinds: str):
    """Park, charge and hire: when the twin read each inventory, and how old it is."""
    def probe(agent) -> dict:
        from chatbot.mobility.facilities import PLURALS
        from chatbot.mobility.facility_kinds import day, facilities_of

        fac = facilities_of(agent.entities)
        if fac is None:
            return status(None)
        invs = [(k, fac.cached(k)) for k in kinds]
        read = [(k, i) for k, i in invs if i is not None]
        if not read:
            return status("waiting", note="read when the layer is on or the assistant asks")
        parts = []
        for k, i in read:
            when = f"last changed {day(i.updated)}" if i.updated else f"republished {day(i.published)}"
            parts.append(f"{i.public()['in_nicosia']:,} {PLURALS[k]} in Greater Nicosia, {when}")
        errors = [i.error for _, i in read if i.error]
        return status("stale" if errors else "live", max(i.read_at for _, i in read),
                      "; ".join(errors[:1] + parts))
    return probe


def _nextbike_live(agent) -> dict:
    from chatbot.mobility.facility_kinds import facilities_of

    fac = facilities_of(agent.entities)
    b = fac.last_bikes() if fac is not None else None
    if b is None:
        return status("waiting", note="read while bike stations are on the map")
    if b.status == "unavailable":
        return status("unavailable", b.fetched_at, b.error)
    total = sum(s["bikes"] for s in b.stations.values())
    return status(b.status, b.feed_time or b.fetched_at,
                  b.error if b.status == "stale" else f"{total:,} bikes at {len(b.stations):,} stations in Cyprus")


def _station_feed(agent, which: str) -> dict:
    """The Met file or the EEA files: when last read, whether it worked, the newest reading."""
    env = getattr(agent, "environment", None)
    st = env.measured.health(which) if env is not None else None
    if st is None or st.read_at is None:
        return status("waiting", note="read in the background every few minutes")
    newest = (datetime.fromtimestamp(st.newest_ms / 1000, tz=timezone.utc).astimezone(ZoneInfo(TIMEZONE))
              .strftime("%H:%M") if st.newest_ms else None)
    what = "newest reading" if which == "met" else "newest hour from"
    if st.error and st.ok_at is None:
        return status("unavailable", st.read_at, st.error)
    note = f"{what} {newest}" if newest else None
    if st.error:
        return status("stale", st.ok_at, f"{note + '; ' if note else ''}the last read failed: {st.error}")
    return status("live", st.ok_at or st.read_at, note)


def _grid(agent) -> dict:
    grid = getattr(agent, "grid", None)
    if grid is None:
        return status(None)
    h = grid.health()
    if h["fetched_at"] is None:
        return status("unavailable" if h["error"] else "waiting",
                      note=h["error"] or "read when the Outside card or a question asks for it")
    newest = h["latest"].astimezone(ZoneInfo(TIMEZONE)).strftime("%H:%M") if h["latest"] else None
    note = f"newest quarter hour {newest}" + (f", {h['latest_mw']:,.0f} MW" if h["latest_mw"] else "") if newest else None
    if h["layout_changed"]:
        return status("stale", h["fetched_at"].timestamp(), h["error"], layout_changed=True)
    if h["error"]:
        return status("stale", h["fetched_at"].timestamp(), f"{note}; the last read failed ({h['error']})")
    return status("live", h["fetched_at"].timestamp(), note)


def _hazards(feed: str) -> Callable:
    """Earthquakes, warnings or fire danger, as the hazard feeds' last read left them."""
    def probe(agent) -> dict:
        hz = getattr(agent, "hazards", None)
        if hz is None:
            return status(None)
        state, at, note = hz.feed_state(feed)
        return status(state, at, note)
    return probe


def _duty_pharmacies(agent) -> dict:
    t = getattr(agent, "tonight", None)
    if t is None:
        return status(None)
    r = t.roster
    if not r.rows:
        return status("unavailable" if r.error else "waiting",
                      note=r.error or "loading Nicosia quarterly duty roster")
    note = f"{len(r.rows)} duty shifts" + (f"; refresh failed ({r.error})" if r.error else "")
    return status("stale" if r.error else "live", r.fetched_at or None, note)


def _dls_addresses(agent) -> dict:
    t = getattr(agent, "tonight", None)
    if t is None:
        return status(None)
    c = t.dls_addr
    if not c._streets and not c.last_read_at:
        return status("waiting", note="queried per street when matching duty addresses")
    note = f"{len(c._streets)} street lookups cached"
    if c.last_error:
        return status("stale", c.last_read_at or None, f"{note}; {c.last_error}")
    return status("live", c.last_read_at or None, note)


def _visit_cyprus(agent) -> dict:
    t = getattr(agent, "tonight", None)
    if t is None:
        return status(None)
    cal = t.calendar
    if not cal.fetched_at and not cal.error and not cal.events:
        return status("waiting", note="loading Visit Cyprus Nicosia events calendar")
    if cal.error and not cal.events:
        return status("unavailable", note=cal.error)
    note = f"{len(cal.events)} upcoming Nicosia events"
    if cal.error:
        return status("stale", cal.fetched_at or None, f"{note}; {cal.error}")
    return status("live", cal.fetched_at or None, note)


def _flightradar24(agent) -> dict:
    sky = getattr(agent, "sky", None)
    fr = getattr(sky, "flightradar", None) if sky is not None else None
    hit = fr.health() if fr is not None else None
    if hit is not None and not hit.get("enabled"):
        return status("unavailable", note="switched off in the settings (CHATBOT_FLIGHTRADAR24); adsb.lol stands in")
    if hit is None:
        return status("waiting", note="read while the aircraft layer is on the map")
    if hit.get("error"):
        at = hit.get("read_ok_at") or hit.get("read_at")
        return status("stale" if hit.get("read_ok_at") else "unavailable", at,
                      f"{hit['error']}; adsb.lol stands in")
    return status("live", hit.get("read_ok_at"), f"{hit['count']} flights over Cyprus (unofficial feed)")


def _adsb(agent) -> dict:
    sky = getattr(agent, "sky", None)
    hit = sky.aircraft.health() if sky is not None else None
    if hit is None:
        fr = getattr(sky, "flightradar", None) if sky is not None else None
        if fr is not None and fr.enabled and fr.read_ok_at is not None:
            return status("waiting", note="standing by while Flightradar24 answers")
        return status("waiting", note="read while the aircraft layer is on the map")
    if hit.get("error"):
        at = hit.get("read_ok_at") or hit.get("read_at")
        return status("stale" if hit.get("read_ok_at") else "unavailable", at, hit["error"])
    note = f"{hit['count']} aircraft over Cyprus (partial community coverage)"
    if hit.get("live_feed") == "flightradar24":
        note = "standing by while Flightradar24 answers"
    return status("live", hit.get("read_ok_at"), note)


def _iss(agent) -> dict:
    sky = getattr(agent, "sky", None)
    tracker = sky.iss if sky is not None else getattr(agent, "iss", None)
    hit = tracker.health() if tracker is not None else None
    if hit is None:
        return status("waiting", note="read for the Outside card and City Clock ISS marks")
    if hit.get("error"):
        at = hit.get("read_ok_at") or hit.get("read_at")
        return status("stale" if hit.get("read_ok_at") else "unavailable", at, hit["error"])
    epoch = hit.get("tle_epoch")
    return status("live", hit.get("read_ok_at"), f"TLE epoch {epoch}" if epoch else None)


def _cynap_its(agent) -> dict:
    sky = getattr(agent, "sky", None)
    hit = sky.its.health() if sky is not None else None
    if hit is None:
        return status("waiting", note="read when PWD traffic detectors and CCTV are on the map")
    if hit.get("error"):
        has_sites = bool(hit.get("cctv") or hit.get("detectors"))
        at = hit.get("read_ok_at") if has_sites else hit.get("read_at")
        return status("stale" if has_sites else "unavailable", at, hit["error"])
    return status("live", hit.get("read_ok_at"),
                  f"{hit['cctv']} CCTV and {hit['detectors']} detector sites in Nicosia")


def _swarco(agent) -> dict:
    sky = getattr(agent, "sky", None)
    hit = sky.its.swarco_health() if sky is not None else None
    if hit is None:
        return status("waiting", note="checked when the PWD ITS inventory is read")
    if hit.get("error"):
        return status("unavailable", hit.get("read_at"), hit["error"])
    if hit.get("has_values"):
        return status("live", hit.get("read_at"), f"{hit['measured_count']} live flow values arriving")
    return status("stalled", hit.get("read_at"),
                  f"{hit.get('site_refs', 0)} site references published, no measured values yet")


def _cynap_gradients(agent) -> dict:
    fab = getattr(agent, "fabric", None)
    if fab is None:
        return status(None)
    h = fab.gradients.health()
    return status(h.get("state"), h.get("as_of"), h.get("note"))


def _accommodation(provider_id: str) -> Callable:
    def probe(agent) -> dict:
        acc = getattr(agent, "accommodation", None)
        if acc is None:
            return status(None)
        h = acc.provider_health(provider_id)
        return status(h.get("state"), h.get("as_of"), h.get("note"))
    return probe


def _fabric_bundle(agent, part: str) -> dict:
    fab = getattr(agent, "fabric", None)
    if fab is None or not fab.ready:
        return status("waiting", note="run python -m chatbot.fabric build to generate the Greater Nicosia bundle")
    s = fab.summary()
    built_at = fab._bundle.get("built_at")
    if part == "kontur":
        return status("live", built_at, f"{s['hex_count']} H3 hexagons, {s['population_total_2022']:,} modelled 2022 residents")
    if part == "landsat":
        h = s["heat"]
        if not h.get("scenes_used"):
            return status("waiting", note="no Landsat composite built yet")
        return status("live", built_at, f"{h['scenes_used']} clear scenes ({h.get('date_from')} to {h.get('date_to')}), median {h.get('median_c')} °C ground (~10:30)")
    return status("live", built_at, f"release {s.get('overture_release') or 'local'}")


def _forecast_source(agent, source_id: str) -> dict:
    wf = getattr(agent, "weather_forecast", None)
    if wf is None:
        return _cached("weather") if source_id == "open_meteo" else status("waiting")
    st = wf.status_of(source_id)
    if source_id == "open_meteo" and st and st.get("state") == "waiting":
        cached_hit = last_read("weather")
        if cached_hit is not None:
            return _cached("weather")
    return st or status("waiting")


def _forecast_grids(agent) -> dict:
    """The map's forecast grids (chatbot/fields): each model's newest run on disk."""
    from chatbot.weather_forecast import grid_status

    fields = getattr(agent, "fields", None)
    if fields is not None:
        return grid_status([g for g in fields.freshness() if g["fetcher"] == "bucket"])
    wf = getattr(agent, "weather_forecast", None)
    if wf is not None:
        return wf.status_of("open_meteo_bucket")
    from chatbot.fields.service import freshness

    return grid_status([g for g in freshness(agent.settings) if g["fetcher"] == "bucket"])


def _dom_wrf(agent) -> dict:
    """The Department of Meteorology's WRF (chatbot/fields/dom_wrf.py): its newest run on disk,
    and whether the last ask of its server failed."""
    from chatbot.fields.service import Fields

    fields = getattr(agent, "fields", None) or Fields(agent.settings, background=False)
    g = next((r for r in fields.freshness() if r["dataset"] == "dom_wrf"), None)
    if g is None or not g.get("run"):
        if g and g.get("error"):
            return status("unavailable", note=f"no run yet: {g['error']}")
        return status("waiting", note="read when the map or the collector asks, once an hour at most")
    from chatbot.fields.read import epoch

    state = "stale" if g["status"] == "stale" else "live"
    note = g.get("note")
    return status(state, epoch(g["fetched"]) if g.get("fetched") else None, note)


def _tides(agent) -> dict:
    """The tide gauges, from what the spot forecast has read of them."""
    from chatbot import spotcast
    from chatbot.spotcast import tides

    h = tides.health(spotcast.of_agent(agent).cache, int(time.time() * 1000))
    return status(h["state"], h["as_of"], h["note"])


def _windy_webcams(agent) -> dict:
    """The webcams' list and pictures, from what the service read (never a new read)."""
    wc = getattr(agent, "webcams", None)
    if wc is None:
        return status("unavailable", note="the webcams aren't running on this server")
    h = wc.health()
    if h["mode"] == "fake":
        return status("live", None, "generated test pictures (CHATBOT_WEBCAMS=fake)")
    if h["mode"] == "curated":
        return status("live", None, "no Windy key: the island's cameras play in Windy's own player. "
                                    "An admin adds WINDY_WEBCAMS_API_KEY to the server's .env for pictures in the twin")
    if h["list_at"] is None:
        return status("waiting", note="read when a page asks for the webcams")
    if h["list_error"] or h["pictures_error"]:
        return status("stale", h["pictures_at"] or h["list_at"], h["pictures_error"] or h["list_error"])
    return status("live", h["pictures_at"] or h["list_at"], f"{h['count']} cameras around Cyprus")


PROBES: dict[str, Callable] = {
    "windy_webcams": _windy_webcams,
    "met_stations": lambda a: _station_feed(a, "met"),
    "eea_air": lambda a: _station_feed(a, "eea"),
    "smart_nicosia": lambda a: _cached("city"),
    "open_meteo": lambda a: _forecast_source(a, "open_meteo"),
    "open_meteo_bucket": _forecast_grids,
    "model_dom_wrf": _dom_wrf,
    "met_norway": lambda a: _forecast_source(a, "met_norway"),
    "openweather": lambda a: _forecast_source(a, "openweather"),
    "weatherapi": lambda a: _forecast_source(a, "weatherapi"),
    "tomorrow_io": lambda a: _forecast_source(a, "tomorrow_io"),
    "weather_history": _weather_history,
    "bus_live": _bus_live,
    "bus_timetable": _timetable,
    "road_speeds": _roads,
    "waze_alerts": _road_reports("waze_alerts"),
    "traffic_events": _road_reports("traffic_events"),
    "waze_traffic": _road_reports("waze_traffic"),
    "cynap_its": _cynap_its,
    "swarco_traffic": _swarco,
    "flightradar24": _flightradar24,
    "adsb_lol": _adsb,
    "celestrak_iss": _iss,
    "registers": _registers,
    "twin_memory": _memory,
    "overture": _overture,
    "rainviewer": _radar,
    "ioc_sea_level": _tides,
    "eumetsat_view": _satellite,
    # The street rules' inventories (chatbot/streets).
    "speed_limits": _street_feed("speed_limits"),
    "slow_zones": _street_feed("zones", "zone_entrances"),
    "traffic_signals": _street_feed("signals"),
    "pedestrian_crossings": _street_feed("crossings"),
    "cycleways": _street_feed("cycleways"),
    "bus_lanes": _street_feed("bus_lanes"),
    "enforcement_cameras": _street_feed("cameras"),
    "nap_public_works": _inventories("car_park", "park_and_ride", "bike_rack"),
    "nap_chargers": _inventories("charger"),
    "nap_nextbike": _inventories("bike_station"),
    "nap_bolt": _inventories("scooter_zone"),
    "nextbike_live": _nextbike_live,
    "tso_grid": _grid,
    "emsc": _hazards("earthquakes"),
    "meteoalarm": _hazards("warnings"),
    "effis": _hazards("fire"),
    "duty_pharmacies": _duty_pharmacies,
    "dls_addresses": _dls_addresses,
    "visit_cyprus": _visit_cyprus,
    "cynap_gradients": _cynap_gradients,
    "kontur_population": lambda a: _fabric_bundle(a, "kontur"),
    "landsat_lst": lambda a: _fabric_bundle(a, "landsat"),
    "overture_base": lambda a: _fabric_bundle(a, "overture"),
    "trivago_mcp": _accommodation("trivago_mcp"),
    "stayker_mcp": _accommodation("stayker_mcp"),
    "booking_mcp": _accommodation("booking_mcp"),
}


@router.get("/api/sources")
def data_sources(request: Request) -> JSONResponse:
    """Every source with its publisher, licence and link, and how fresh it is now."""
    agent = agent_of(request)
    out = []
    for s in SOURCES:
        probe = PROBES.get(s.id)
        try:
            st = probe(agent) if probe else None
        except Exception as e:  # noqa: BLE001 - one source's state never hides the list
            log.info("no status for %s: %s", s.id, e)
            st = None
        out.append({**s.public(), "status": st})
    return JSONResponse({"groups": list(GROUPS), "sources": out}, headers={"Cache-Control": "no-store"})
