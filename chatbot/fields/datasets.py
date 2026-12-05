"""The datasets the fields are read from: one per model in Open-Meteo's open data bucket.

The weather models are the providers of chatbot/weather_forecast.py that have a grid
(`ProviderSpec.grid_dataset`), so the map and the point forecast share one registry. The sea and
air datasets have no point provider there, so they are declared here.

Each dataset says how each of our variables is made from its own (`Recipe`): read as it is, a
pair of components, or derived (dew point from humidity, feels like, rain over a step, a
direction as a unit vector). A variable a dataset has no recipe for is one it lacks, and the
catalogue says so; the map never quietly swaps in another model.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from chatbot.weather_forecast import PROVIDERS, ProviderSpec


@dataclass(frozen=True)
class Recipe:
    how: str  # direct | vector | dew_from_rh | feels | rate | accum | toward
    sources: tuple[str, ...]


def direct(name: str) -> Recipe:
    return Recipe("direct", (name,))


@dataclass(frozen=True)
class Dataset:
    id: str  # the bucket's dataset id, also the `model` the page asks for
    label: str  # "ECMWF IFS 9 km"
    short: str  # "ECMWF 9 km", for the model picker
    kind: str  # atmosphere | waves | sea | air
    grid_kind: str  # regular | gaussian | icon
    native_res_km: float
    steps: tuple[tuple[int, int], ...]  # the model's own steps when latest.json can't say
    credit: str
    licence: str
    source_id: str  # chatbot/sources.py
    recipes: dict[str, Recipe] = field(default_factory=dict)
    provider: str | None = None  # chatbot/weather_forecast.py provider id
    heights: bool = False  # has static/HSURF.om, the height of its ground
    note: str = ""
    fetcher: str = "bucket"  # bucket: Open-Meteo's open data; dom: chatbot/fields/dom_wrf.py
    lattice: str | None = None  # the domain whose lattice it is kept on; None: CYPRUS
    # What a variable is in this model when the legend's usual words don't hold (the WRF's wind
    # is the value at each frame, not the hour's mean): {variable: one sentence}.
    field_notes: dict[str, str] = field(default_factory=dict)

    def public(self) -> dict:
        return {
            "id": self.id,
            "label": self.label,
            "short": self.short,
            "kind": self.kind,
            "grid": self.grid_kind,
            "native_res_km": self.native_res_km,
            "credit": self.credit,
            "licence": self.licence,
            "provider": self.provider,
            "source": self.source_id,
            "variables": list(self.recipes),
            "note": self.note or None,
            "lattice": self.lattice or "cyprus",
            "field_notes": self.field_notes or None,
        }


def _wind(ws: dict[str, Recipe], level: str) -> None:
    ws[f"wind{level}"] = Recipe("vector", (f"wind_u_component_{level}", f"wind_v_component_{level}"))


def _atmosphere(*, has_100m: bool, has_gusts: bool, has_dew: bool, has_mslp: bool,
                has_cape: bool, has_visibility: bool, has_sun: bool) -> dict[str, Recipe]:
    r: dict[str, Recipe] = {}
    _wind(r, "10m")
    if has_gusts:
        r["gust10m"] = direct("wind_gusts_10m")
    if has_100m:
        _wind(r, "100m")
    r["temp2m"] = direct("temperature_2m")
    humidity = "dew_point_2m" if has_dew else "relative_humidity_2m"
    # Feels like in the shade: Steadman's sunshine term wants the radiation a body absorbs, and
    # the models' shortwave radiation on the ground (up to 1,000 W/m2) made it 25 degrees too
    # warm at noon. `has_sun` says which models could feed one, once that is worked out.
    r["feels2m"] = Recipe("feels", ("temperature_2m", humidity, "wind_u_component_10m",
                                    "wind_v_component_10m"))
    r["dew2m"] = direct("dew_point_2m") if has_dew else Recipe(
        "dew_from_rh", ("temperature_2m", "relative_humidity_2m"))
    r["precip"] = Recipe("rate", ("precipitation",))
    r["precip_accum"] = Recipe("accum", ("precipitation",))
    for v, name in (("cloud", "cloud_cover"), ("cloud_low", "cloud_cover_low"),
                    ("cloud_mid", "cloud_cover_mid"), ("cloud_high", "cloud_cover_high")):
        r[v] = direct(name)
    if has_mslp:
        r["mslp"] = direct("pressure_msl")
    if has_cape:
        r["cape"] = direct("cape")
    if has_visibility:
        r["visibility"] = direct("visibility")
    return r


# What each weather model's dataset holds (read from its latest.json, 4 Dec 2026).
ATMOSPHERE_RECIPES: dict[str, dict[str, Recipe]] = {
    "ecmwf_ifs": _atmosphere(has_100m=True, has_gusts=True, has_dew=True, has_mslp=True,
                             has_cape=True, has_visibility=True, has_sun=True),
    "meteofrance_arpege_europe": _atmosphere(has_100m=True, has_gusts=True, has_dew=False,
                                             has_mslp=True, has_cape=True,
                                             has_visibility=False, has_sun=True),
    # DWD removed visibility from ICON after 30 Nov 2026.
    "dwd_icon_eu_native": _atmosphere(has_100m=False, has_gusts=True, has_dew=False,
                                      has_mslp=True, has_cape=True, has_visibility=False,
                                      has_sun=False),
    # The 0.11 degree surface dataset; gusts, pressure and CAPE are only in the 0.25 one.
    "ncep_gfs013": _atmosphere(has_100m=False, has_gusts=False, has_dew=False, has_mslp=False,
                               has_cape=False, has_visibility=False, has_sun=True),
}

ATMOSPHERE_LICENCE = {
    "ecmwf_ifs": "CC BY 4.0",
    "meteofrance_arpege_europe": "Licence Ouverte (Etalab 2.0)",
    "dwd_icon_eu_native": "CC BY 4.0",
    "ncep_gfs013": "Public domain (NOAA)",
}


def _from_provider(spec: ProviderSpec) -> Dataset:
    ds = spec.grid_dataset or ""
    return Dataset(
        id=ds, label=f"{spec.short} {spec.grid_label.split()[-2]} km" if spec.grid_label else spec.short,
        short=spec.grid_label or spec.short, kind="atmosphere", grid_kind=spec.grid_kind or "regular",
        native_res_km=spec.native_res_km or 0.0, steps=spec.steps, credit=spec.credit or spec.short,
        licence=ATMOSPHERE_LICENCE.get(ds, spec.licence or ""), source_id="open_meteo_bucket",
        recipes=ATMOSPHERE_RECIPES.get(ds, {}), provider=spec.id, heights=True)


def _waves(prefix: str = "") -> dict[str, Recipe]:
    r: dict[str, Recipe] = {}
    for ours, theirs in (("wave", "wave"), ("swell", "swell_wave"), ("wind_wave", "wind_wave")):
        r[f"{ours}_height"] = direct(f"{theirs}_height")
        r[f"{ours}_dir"] = Recipe("toward", (f"{theirs}_direction",))
        r[f"{ours}_period"] = direct(f"{theirs}_period")
    return r


SEA_AND_AIR: tuple[Dataset, ...] = (
    Dataset("dwd_ewam", "DWD EWAM waves 5 km", "EWAM 5 km", "waves", "regular", 5.5,
            ((78, 1),), "DWD EWAM via Open-Meteo, CC BY 4.0", "CC BY 4.0", "open_meteo_bucket",
            _waves(), note="Hourly to 78 hours; the waves layer goes on with MFWAM after it"),
    Dataset("meteofrance_wave", "Météo-France MFWAM waves 9 km", "MFWAM 9 km", "waves",
            "regular", 9.0, ((240, 3),),
            "Météo-France MFWAM, E.U. Copernicus Marine Service, via Open-Meteo",
            "Copernicus Marine Service licence", "open_meteo_bucket", _waves(),
            note="Three hourly to 10 days"),
    Dataset("meteofrance_sea_surface_temperature", "Météo-France sea temperature 9 km",
            "Météo-France 9 km", "sea", "regular", 9.0, ((240, 6),),
            "Météo-France, E.U. Copernicus Marine Service, via Open-Meteo",
            "Copernicus Marine Service licence", "open_meteo_bucket",
            {"sst": direct("sea_surface_temperature")}, note="Six hourly"),
    Dataset("cams_europe", "CAMS Europe air quality 10 km", "CAMS Europe 10 km", "air",
            "regular", 11.0, ((96, 1),), "CAMS Europe via Open-Meteo, Copernicus",
            "Copernicus licence, free with attribution", "open_meteo_bucket",
            {"pm2_5": direct("pm2_5"), "pm10": direct("pm10")},
            note="Generated using Copernicus Atmosphere Monitoring Service information"),
    Dataset("cams_global", "CAMS global atmosphere 40 km", "CAMS global 40 km", "air",
            "regular", 44.0, ((120, 1),), "CAMS global via Open-Meteo, Copernicus",
            "Copernicus licence, free with attribution", "open_meteo_bucket",
            {"dust": direct("dust"), "uv": direct("uv_index")},
            note="Generated using Copernicus Atmosphere Monitoring Service information"),
)

# The Cyprus Department of Meteorology's own WRF-ARW forecast, fetched from its WIS2 files rather
# than the bucket (chatbot/fields/dom_wrf.py). Grid only: it has no point API, so it is not a
# provider of chatbot/weather_forecast.py, whose providers the admin can make the point forecast.
# Four quantities, every 3 hours to 120 hours, kept on the 0.02 degree lattice; no ground height
# is published with it, so its temperature is the model's own at its 2.5 km ground.
DOM_WRF = Dataset(
    "dom_wrf", "Cyprus Department of Meteorology WRF 2.5 km", "Cyprus Met WRF 2.5 km",
    "atmosphere", "mercator", 2.5, ((120, 3),), "Cyprus Department of Meteorology",
    "WMO WIS2 core data: free and unrestricted, attribution requested", "model_dom_wrf",
    {"wind10m": Recipe("vector", ("u10", "v10")), "temp2m": direct("t2m"),
     "precip": Recipe("rate", ("rain",)), "precip_accum": Recipe("accum", ("rain",)),
     "mslp": direct("mslp")},
    note="The Department's own WRF-ARW run over the island: 2.5 km, every 3 hours to 5 days",
    fetcher="dom", lattice="cyprus_2km",
    field_notes={"wind10m": "The wind at the moment of each frame, 10 m above the ground."})

# The weather models in the order the model picker lists them: the default first.
DATASETS: tuple[Dataset, ...] = (
    *(_from_provider(p) for p in sorted(
        (p for p in PROVIDERS if p.grid_dataset),
        key=lambda p: ("ecmwf_ifs", "meteofrance_arpege_europe", "dwd_icon_eu_native",
                       "ncep_gfs013").index(p.grid_dataset)
        if p.grid_dataset in ATMOSPHERE_RECIPES else 99)),
    DOM_WRF,
    *SEA_AND_AIR,
)

BY_ID: dict[str, Dataset] = {d.id: d for d in DATASETS}

# Which dataset a variable comes from when the page names none, in order: a later one takes over
# where an earlier one's frames end (waves: EWAM to 78 hours, then MFWAM), and is named as it does.
DEFAULT_MODEL = "ecmwf_ifs"
PREFERENCE: dict[str, tuple[str, ...]] = {
    **{v: ("dwd_ewam", "meteofrance_wave") for v in _waves()},
    "sst": ("meteofrance_sea_surface_temperature",),
    "pm2_5": ("cams_europe",),
    "pm10": ("cams_europe",),
    "dust": ("cams_global",),
    "uv": ("cams_global",),
}


def models_for(variable: str) -> list[str]:
    """Every dataset that has the variable, the preferred ones first."""
    first = list(PREFERENCE.get(variable, (DEFAULT_MODEL,)))
    rest = [d.id for d in DATASETS if variable in d.recipes and d.id not in first]
    return [m for m in first if m in BY_ID and variable in BY_ID[m].recipes] + rest


def sources_of(ds: Dataset, variables: list[str] | None = None) -> list[str]:
    """The dataset's own variable names its recipes read, once each."""
    names: dict[str, None] = {}
    for v, r in ds.recipes.items():
        if variables is None or v in variables:
            for s in r.sources:
                names[s] = None
    return list(names)
