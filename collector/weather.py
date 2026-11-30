"""The weather over central Nicosia, hour by hour, kept in the twin's memory (`weather_hours`).

The city clock draws the weather of a past moment from here: the temperature, cloud by layer,
how far one sees, rain and snow, the wind, and Saharan dust with its haze. All of it comes from
Open-Meteo, free and keyless, in three kinds (`source`):

- `forecast`: Open-Meteo's forecast API, whose past hours are the first hours of each model run.
  The `weather` job (collector/jobs.py) reads the hours just gone and catches up after a gap.
- `history`: Open-Meteo's archive of those same forecasts, with every field the map draws from
  April 2021 (HISTORY_FROM). A backfill reads it from then on, so the past looks like now.
- `era5`: the ERA5 reanalysis (Copernicus, through Open-Meteo's historical weather API), every
  hour since 1940 on a coarser grid and without visibility. A backfill reads it before April 2021.

Dust and its haze come from the CAMS air quality model (Open-Meteo's air quality API): dust from
2019 (AIR_FROM), the haze from 2023. They fill the same rows' air columns.

Being gentle: a backfill asks for one calendar month at a time, newest first, and pauses after
each request in proportion to its weight (Open-Meteo counts a request as several calls when it
spans more than two weeks or ten variables), which keeps it under 4,000 calls an hour against the
free limits of 600 a minute, 5,000 an hour and 10,000 a day. It stops at its own cap, and it skips
the months the memory already holds, so a stopped backfill continues where it left off.
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone

import duckdb

from collector import db
from collector.config import Config
from collector.http import ApiError, Client

log = logging.getLogger(__name__)

# Open-Meteo's hourly variables and the columns they fill, in table order.
HOURLY: dict[str, str] = {
    "temperature_2m": "temperature_c",
    "relative_humidity_2m": "humidity_pct",
    "is_day": "is_day",
    "cloud_cover": "cloud_pct",
    "cloud_cover_low": "cloud_low_pct",
    "cloud_cover_mid": "cloud_mid_pct",
    "cloud_cover_high": "cloud_high_pct",
    "visibility": "visibility_m",
    "precipitation": "precipitation_mm",
    "rain": "rain_mm",
    "showers": "showers_mm",
    "snowfall": "snowfall_cm",
    "wind_speed_10m": "wind_kmh",
    "wind_gusts_10m": "wind_gusts_kmh",
    "wind_direction_10m": "wind_from_deg",
    "weather_code": "weather_code",
}
AIR_HOURLY: dict[str, str] = {"dust": "dust_ugm3", "aerosol_optical_depth": "aod"}
COLUMN_TYPES = {"is_day": "INTEGER", "weather_code": "INTEGER"}  # the rest are DOUBLE

ERA5_FROM = date(1940, 1, 1)  # the reanalysis starts here
HISTORY_FROM = date(2021, 4, 1)  # the forecast archive holds every field the map draws from here
AIR_FROM = date(2019, 1, 1)  # CAMS dust over Cyprus starts in 2019
SOURCES = {
    "forecast": "Open-Meteo forecast",
    "history": "Open-Meteo forecast archive",
    "era5": "ERA5 reanalysis",
}

FREE_CALLS_PER_DAY = 10_000  # Open-Meteo's free allowance
PACE_S_PER_CALL = 0.9  # a pause per call a request weighs: under 4,000 calls an hour
DEFAULT_MAX_CALLS = 3_000
MAX_CALLS_LIMIT = 6_000  # a run never spends more than this of the day's 10,000


def call_weight(days: int, variables: int) -> float:
    """How many calls Open-Meteo counts a request for one place as: one per two weeks and per
    ten variables, never less than one."""
    return max(1.0, days / 14) * max(1.0, variables / 10)


def source_for(day: date) -> str:
    return "history" if day >= HISTORY_FROM else "era5"


def url_for(cfg: Config, source: str) -> str:
    return {"forecast": cfg.open_meteo_url, "history": cfg.open_meteo_history_url,
            "era5": cfg.open_meteo_archive_url}[source]


# -- months to fetch ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Chunk:
    """Days `first` to `last` (UTC, both included) from one source: a calendar month, or part
    of one at either end of a backfill."""

    first: date
    last: date

    @property
    def source(self) -> str:
        return source_for(self.first)

    @property
    def days(self) -> int:
        return (self.last - self.first).days + 1

    @property
    def hours(self) -> int:
        return self.days * 24

    @property
    def air(self) -> bool:
        return self.last >= AIR_FROM

    def weight(self, air: bool) -> float:
        w = call_weight(self.days, len(HOURLY))
        return w + (call_weight(self.days, len(AIR_HOURLY)) if air and self.air else 0.0)

    def label(self) -> str:
        return f"{self.first:%b %Y}"


def plan(first: date, last: date) -> list[Chunk]:
    """The calendar months from `first` to `last`, newest first. HISTORY_FROM falls on a month's
    first day, so every chunk reads one source."""
    first = max(first, ERA5_FROM)
    out: list[Chunk] = []
    month = date(last.year, last.month, 1)
    while month >= date(first.year, first.month, 1):
        nxt = date(month.year + month.month // 12, month.month % 12 + 1, 1)
        out.append(Chunk(max(first, month), min(last, nxt - timedelta(days=1))))
        month = date(month.year - (month.month == 1), (month.month - 2) % 12 + 1, 1)
    return out


def estimate(first: date, last: date, air: bool = True) -> float:
    """Open-Meteo calls a backfill of these days would spend if the memory held none of them."""
    return round(sum(c.weight(air) for c in plan(first, last)), 1)


# -- reading and storing -----------------------------------------------------------------------


def parse(payload: dict, names: dict[str, str], until_ms: int | None = None,
          need: str | None = None) -> list[tuple]:
    """Open-Meteo's hourly columns (asked for with timeformat=unixtime) as rows of (epoch
    microseconds, value per variable in `names` order). Hours after `until_ms` are left out, and
    so are hours without `need` (an Open-Meteo name) or, without `need`, with nothing at all."""
    hourly = (payload or {}).get("hourly") or {}
    times = hourly.get("time") or []
    cols = [hourly.get(n) or [None] * len(times) for n in names]
    k = list(names).index(need) if need else None
    rows = []
    for i, t in enumerate(times):
        if until_ms is not None and int(t) * 1000 > until_ms:
            continue
        vals = [c[i] if i < len(c) else None for c in cols]
        if (vals[k] is None) if k is not None else all(v is None for v in vals):
            continue
        rows.append((int(t) * 1_000_000, *vals))
    return rows


def store_hours(con: duckdb.DuckDBPyConnection, rows: list[tuple], source: str,
                now: datetime) -> int:
    """Weather rows from `parse(payload, HOURLY)`; an hour kept before takes the newer values
    and keeps its air columns."""
    if source not in SOURCES:
        raise ValueError(f"unknown weather source {source!r}")
    cols = list(HOURLY.values())
    types = {"ts": "BIGINT", **{c: COLUMN_TYPES.get(c, "DOUBLE") for c in cols}}
    picked = ", ".join("CAST(is_day AS BOOLEAN)" if c == "is_day" else c for c in cols)
    now_us = int(now.timestamp() * 1_000_000)
    return db.bulk(
        con, types, rows,
        f"""INSERT INTO weather_hours (ts, {", ".join(cols)}, source, fetched_at)
            SELECT make_timestamptz(ts), {picked}, '{source}', make_timestamptz({now_us})
            FROM __SRC__
            ON CONFLICT (ts) DO UPDATE SET
                {", ".join(f"{c} = excluded.{c}" for c in cols)},
                source = excluded.source, fetched_at = excluded.fetched_at""",
    )


def store_air(con: duckdb.DuckDBPyConnection, rows: list[tuple], now: datetime) -> int:
    """Dust and haze rows from `parse(payload, AIR_HOURLY)`; the hour's weather is kept."""
    cols = list(AIR_HOURLY.values())
    now_us = int(now.timestamp() * 1_000_000)
    return db.bulk(
        con, {"ts": "BIGINT", **{c: "DOUBLE" for c in cols}}, rows,
        f"""INSERT INTO weather_hours (ts, {", ".join(cols)}, air_source, air_fetched_at)
            SELECT make_timestamptz(ts), {", ".join(cols)}, 'cams', make_timestamptz({now_us})
            FROM __SRC__
            ON CONFLICT (ts) DO UPDATE SET
                {", ".join(f"{c} = excluded.{c}" for c in cols)},
                air_source = excluded.air_source, air_fetched_at = excluded.air_fetched_at""",
    )


def fetch_weather(client: Client, cfg: Config, source: str, first: date, last: date) -> dict:
    """One request for every hour of days `first` to `last` (UTC) from `source`."""
    return client.get_public_json(
        url_for(cfg, source), source, latitude=cfg.weather_latitude,
        longitude=cfg.weather_longitude, hourly=",".join(HOURLY), start_date=first.isoformat(),
        end_date=last.isoformat(), timezone="GMT", timeformat="unixtime", wind_speed_unit="kmh")


def fetch_air(client: Client, cfg: Config, first: date, last: date) -> dict:
    return client.get_public_json(
        cfg.open_meteo_air_url, "air-quality", latitude=cfg.weather_latitude,
        longitude=cfg.weather_longitude, hourly=",".join(AIR_HOURLY),
        start_date=first.isoformat(), end_date=last.isoformat(), timezone="GMT",
        timeformat="unixtime")


def held_by_day(con: duckdb.DuckDBPyConnection) -> dict[date, tuple[int, int]]:
    """For each UTC day the memory holds weather for: (hours with weather, hours with air)."""
    try:
        rows = con.execute(
            """SELECT CAST(timezone('UTC', ts) AS DATE),
                      count(*) FILTER (WHERE source IS NOT NULL),
                      count(*) FILTER (WHERE air_source IS NOT NULL)
               FROM weather_hours GROUP BY 1""").fetchall()
    except duckdb.CatalogException:
        return {}
    return {d: (int(w), int(a)) for d, w, a in rows}


def chunk_held(chunk: Chunk, held: dict[date, tuple[int, int]]) -> tuple[bool, bool]:
    """Whether the memory holds every hour of a chunk: (its weather, its dust)."""
    days = [chunk.first + timedelta(days=i) for i in range(chunk.days)]
    return (sum(held.get(d, (0, 0))[0] for d in days) >= chunk.hours,
            sum(held.get(d, (0, 0))[1] for d in days) >= chunk.hours)


def summary(con: duckdb.DuckDBPyConnection | None) -> dict:
    """What the memory holds: how many hours, from when to when, by source, the air's span, and
    each year's hours against the hours it has (for the admin page). None: nothing yet."""
    try:
        if con is None:
            raise duckdb.CatalogException("no memory")
        hours, lo, hi, air, air_lo, air_hi = con.execute(
            """SELECT count(*) FILTER (WHERE source IS NOT NULL),
                      min(ts) FILTER (WHERE source IS NOT NULL),
                      max(ts) FILTER (WHERE source IS NOT NULL),
                      count(*) FILTER (WHERE air_source IS NOT NULL),
                      min(ts) FILTER (WHERE air_source IS NOT NULL),
                      max(ts) FILTER (WHERE air_source IS NOT NULL)
               FROM weather_hours""").fetchone()
        by_source = dict(con.execute(
            """SELECT source, count(*) FROM weather_hours WHERE source IS NOT NULL
               GROUP BY 1""").fetchall())
        years = con.execute(
            """SELECT year(timezone('UTC', ts)), count(*) FROM weather_hours
               WHERE source IS NOT NULL GROUP BY 1 ORDER BY 1""").fetchall()
    except duckdb.CatalogException:
        hours, lo, hi, air, air_lo, air_hi, by_source, years = 0, None, None, 0, None, None, {}, []
    span = int((hi - lo).total_seconds() // 3600) + 1 if lo and hi else 0

    def iso(t):
        return t.astimezone(timezone.utc).isoformat(timespec="seconds") if t else None

    return {
        "hours": int(hours or 0), "from": iso(lo), "to": iso(hi),
        "missing_hours": max(0, span - int(hours or 0)),
        "by_source": {k: int(v) for k, v in by_source.items()},
        "air_hours": int(air or 0), "air_from": iso(air_lo), "air_to": iso(air_hi),
        "years": [{"year": int(y), "hours": int(n),
                   "of": (date(int(y) + 1, 1, 1) - date(int(y), 1, 1)).days * 24}
                  for y, n in years],
    }


# -- the backfill ------------------------------------------------------------------------------


@dataclass
class WeatherBackfillOptions:
    first: date  # the oldest day (UTC)
    last: date  # the newest day (UTC); hours after now are never kept
    air: bool = True  # dust and haze too, from 2019
    redo: bool = False  # fetch months the memory already holds again
    max_calls: float = DEFAULT_MAX_CALLS  # Open-Meteo calls this run may spend, as it counts them
    pace_s_per_call: float = PACE_S_PER_CALL


@dataclass
class WeatherBackfillReport:
    months_total: int = 0
    months_done: int = 0  # fetched in this run
    months_held: int = 0  # already in the memory, skipped
    hours: int = 0  # weather hours written
    air_hours: int = 0
    calls: float = 0.0  # Open-Meteo calls spent, as it counts them
    requests: int = 0
    reached: date | None = None  # the oldest day this run has filled
    month: str | None = None  # the month being fetched now
    errors: list[str] = field(default_factory=list)
    stopped: bool = False
    stopped_by_cap: bool = False
    stopped_by_limit: bool = False  # Open-Meteo said the free allowance is spent


def run_weather_backfill(
    cfg: Config,
    opts: WeatherBackfillOptions,
    *,
    client: Client | None = None,
    stop: threading.Event | None = None,
    on_progress: Callable[[WeatherBackfillReport, str], None] | None = None,
    now: Callable[[], datetime] = db.utcnow,
) -> WeatherBackfillReport:
    """Fill `weather_hours` for days `opts.first` to `opts.last`, a month at a time, newest
    first. Saved month by month, so stopping loses at most the month under way."""
    if opts.first > opts.last:
        raise ValueError("the first day comes after the last")
    client = client or Client(cfg, timeout_s=max(cfg.timeout_s, 60.0))
    cancel = stop or threading.Event()
    report = WeatherBackfillReport()
    started = now()
    last = min(opts.last, started.astimezone(timezone.utc).date())
    chunks = plan(opts.first, last)
    report.months_total = len(chunks)
    until_ms = int(started.timestamp() * 1000)
    requests_before = client.stats.requests

    def say(message: str) -> None:
        report.requests = client.stats.requests - requests_before
        log.info("weather backfill: %s", message)
        if on_progress is not None:
            on_progress(report, message)

    with db.session(cfg.db_path, timezone_name=cfg.timezone) as con:
        held = {} if opts.redo else held_by_day(con)

    say(f"{len(chunks)} months to look at, {opts.first} to {last}")
    try:
        for chunk in chunks:
            if cancel.is_set():
                break
            weather_done, air_done = chunk_held(chunk, held)
            want_weather = not weather_done
            want_air = opts.air and chunk.air and not air_done
            if not want_weather and not want_air:
                report.months_held += 1
                report.reached = chunk.first
                continue
            weight = ((call_weight(chunk.days, len(HOURLY)) if want_weather else 0.0)
                      + (call_weight(chunk.days, len(AIR_HOURLY)) if want_air else 0.0))
            if report.calls + weight > opts.max_calls:
                report.stopped_by_cap = True
                say(f"stopped at the cap of {opts.max_calls:,.0f} calls, before {chunk.label()}")
                break
            report.month = chunk.label()
            say(f"fetching {chunk.label()} ({SOURCES[chunk.source]})")
            failed = False
            try:
                if want_weather:
                    rows = parse(fetch_weather(client, cfg, chunk.source, chunk.first, chunk.last),
                                 HOURLY, until_ms, need="temperature_2m")
                    with db.session(cfg.db_path, timezone_name=cfg.timezone) as con:
                        report.hours += store_hours(con, rows, chunk.source, now())
                if want_air:
                    rows = parse(fetch_air(client, cfg, chunk.first, chunk.last), AIR_HOURLY,
                                 until_ms)
                    with db.session(cfg.db_path, timezone_name=cfg.timezone) as con:
                        report.air_hours += store_air(con, rows, now())
            except ApiError as e:
                failed = True
                report.errors.append(f"{chunk.label()}: {e.message}")
                if e.message.startswith("HTTP 429"):
                    report.stopped_by_limit = True
                    say("Open-Meteo's free allowance is spent for now; continue later")
                    break
                if len(report.errors) >= 5:
                    say("stopped after five failed requests")
                    break
            report.calls += weight
            if not failed:
                report.months_done += 1
                report.reached = chunk.first
            say(f"{chunk.label()} done: {report.hours:,} hours so far")
            if cancel.wait(weight * opts.pace_s_per_call):
                break
    finally:
        report.month = None
        report.stopped = cancel.is_set()
        report.requests = client.stats.requests - requests_before
        try:
            with db.session(cfg.db_path, timezone_name=cfg.timezone) as con:
                con.execute(
                    """INSERT INTO job_runs (job, started_at, finished_at, status, requests,
                                             rows_written, errors, message)
                       VALUES ('weather_backfill', ?, ?, ?, ?, ?, ?, ?)""",
                    [started, now(), "partial" if (report.errors or report.stopped) else "ok",
                     report.requests, report.hours + report.air_hours, len(report.errors),
                     (f"{opts.first}..{last}: {report.months_done} months fetched, "
                      f"{report.months_held} already held, {report.hours} hours, "
                      f"{report.air_hours} air hours, {report.calls:.1f} calls")[:2000]],
                )
                for e in report.errors[:20]:
                    db.record_error(con, "weather_backfill", "", None, "http", e)
        except Exception:  # noqa: BLE001 - the rows are kept; only the log line is lost
            log.exception("could not record the weather backfill's run")
    say("stopped" if report.stopped else "finished")
    return report
