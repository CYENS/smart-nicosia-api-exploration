"""Where the twin's data comes from: one list of its sources, for the page and the tools.

Each source says who publishes it, what it gives the twin, under which licence, where to read
more, how often the twin reads it, and a short credit for the map's corner. The page shows the
list as "Data sources" (`/api/sources`, with how fresh each live feed is) and names a source
wherever its data appears: a map layer, a chart, a readout of the strip, the inspector.

Layers and datasets learn their sources from the tool that made them: `run_tool` runs each
handler inside `during(tool)`, and the session store tags what it holds with `current()`. A
handler that knows better passes `sources=` itself.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import asdict, dataclass

CC_BY = "CC BY 4.0"
ODBL = "ODbL"
MINISTRY = "Ministry of Transport, Communications and Works, through the Cyprus National Access Point"


@dataclass(frozen=True)
class Source:
    id: str
    name: str
    short: str  # how a "From ..." line names it
    publisher: str
    gives: str  # what it gives the twin, in the user's words
    group: str
    url: str | None = None  # where to read more: the dataset page, the API docs
    licence: str | None = None  # None: the publisher's own terms
    licence_url: str | None = None
    refresh: str | None = None  # how often the twin reads it
    credit: str | None = None  # the few words the map's corner shows while its data is drawn

    def public(self) -> dict:
        return asdict(self)


GROUPS = ("City sensors", "Mobility", "Sky", "Weather", "Hazards", "Urban fabric",
          "Map, places and routes", "Buildings", "Energy", "Tonight in Nicosia",
          "Accommodation", "This twin", "Figures the scenarios assume")

SOURCES: tuple[Source, ...] = (
    Source(
        "smart_nicosia", "Smart Nicosia platform", "Smart Nicosia", "Municipality of Nicosia, on Nokia's city platform",
        "Street lights, parking bays, bins, air and noise sensors, info screens, traffic cameras "
        "and their counts, the city's speed and alarms",
        "City sensors", url="https://nokia.smartnicosia.eu/api-docs",
        refresh="Every 5 minutes while a page is open",
        credit="Smart Nicosia"),
    Source(
        "bus_live", "Live bus positions (GTFS-RT)", "the live bus feed", MINISTRY,
        "Where each bus is now, and how late it runs",
        "Mobility", url="https://traffic4cyprus.org.cy/dataset/publictransportrealtime_gtfs_rt",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Every 30 seconds at most while a page is open",
        credit="Buses: Ministry of Transport, CC BY 4.0"),
    Source(
        "bus_timetable", "Bus timetables (GTFS)", "the bus timetables", MINISTRY,
        "Lines, stops, timetables and route shapes of NPT, Intercity and Pame Express",
        "Mobility", url="https://traffic4cyprus.org.cy/dataset/publictransportstatic",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Once a day at most"),
    Source(
        "road_speeds", "Road speeds (Bluetooth travel times)", "the road detectors", "Cyprus National Access Point",
        "Speeds on the main avenues, timed between Bluetooth detectors",
        "Mobility", url="https://traffic4cyprus.org.cy/dataset/bluetooth",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Every 5 minutes",
        credit="Road speeds: traffic4cyprus, CC BY 4.0"),
    # The street rules (chatbot/streets): the National Access Point's street inventories.
    Source(
        "speed_limits", "Speed limit signs", "the speed limit inventory", "Public Works Department, through the Cyprus National Access Point",
        "Where each speed limit sign stands and what it says; the twin carries each along its street "
        "to show which stretch it governs, and how sure that is",
        "Mobility", url="https://traffic4cyprus.org.cy/dataset/speed_limits",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Once a day at most; the inventory itself changes rarely",
        credit="Speed limits: Public Works Dept., CC BY 4.0"),
    Source(
        "slow_zones", "20 and 30 km/h zones", "the slow zones inventory", "Public Works Department, through the Cyprus National Access Point",
        "The 20 and 30 km/h zones and their entrance points (Nicosia's three are listed as planned)",
        "Mobility", url="https://traffic4cyprus.org.cy/dataset/lez",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Once a day at most",
        credit="Slow zones: Public Works Dept., CC BY 4.0"),
    Source(
        "traffic_signals", "Traffic signals", "the traffic signals inventory", "Public Works Department, through the Cyprus National Access Point",
        "Every signalled junction, with the council that runs it (where they are, not their phases)",
        "Mobility", url="https://traffic4cyprus.org.cy/dataset/traffic_signals",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Once a day at most",
        credit="Signals: Public Works Dept., CC BY 4.0"),
    Source(
        "pedestrian_crossings", "Pedestrian crossings", "the crossings inventory", "Public Works Department, through the Cyprus National Access Point",
        "The marked pedestrian crossings the department lists, for how schools and bus stops are served",
        "Mobility", url="https://traffic4cyprus.org.cy/dataset/pedestrian_crossings",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Once a day at most",
        credit="Crossings: Public Works Dept., CC BY 4.0"),
    Source(
        "cycleways", "Cycleways", "the cycleways inventory", "Public Works Department, through the Cyprus National Access Point",
        "The cycle routes, joined by the twin into connected pieces to show where the network breaks",
        "Mobility", url="https://traffic4cyprus.org.cy/dataset/cycleways",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Once a day at most",
        credit="Cycleways: Public Works Dept., CC BY 4.0"),
    Source(
        "bus_lanes", "Bus lanes", "the bus lanes inventory", "Public Works Department, through the Cyprus National Access Point",
        "The bus lanes in use and those planned along the tram corridors",
        "Mobility", url="https://traffic4cyprus.org.cy/dataset/bus_lanes",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Once a day at most",
        credit="Bus lanes: Public Works Dept., CC BY 4.0"),
    Source(
        "enforcement_cameras", "Traffic enforcement cameras", "the enforcement cameras inventory",
        "Elovate, for the Ministry of Transport, through the Cyprus National Access Point",
        "Where the traffic enforcement cameras stand and which way they watch",
        "Mobility", url="https://traffic4cyprus.org.cy/dataset/traffic_enforcement_cameras",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Once a day at most",
        credit="Cameras: Elovate for the Ministry of Transport, CC BY 4.0"),
    Source(
        "waze_alerts", "Waze drivers' reports", "Waze drivers", "Waze, through FixCyprus and the Cyprus National Access Point",
        "Closures, jams, accidents and hazards (potholes, a stopped car, something on the road) "
        "that drivers report in the Waze app, each with its street and when it was reported",
        "Mobility", url="https://traffic4cyprus.org.cy/dataset/waze_alerts",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Every 3 minutes at most while a page or the watch reads them",
        credit="Road reports: Waze via traffic4cyprus, CC BY 4.0"),
    Source(
        "traffic_events", "Roadworks and diversions", "the Public Works Department",
        "Public Works Department, through the Cyprus National Access Point",
        "Roadworks, diversions and accidents its traffic operators enter, with when the works "
        "start and end and a description, often in Greek",
        "Mobility", url="https://traffic4cyprus.org.cy/dataset/trafficevents",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Every 15 minutes at most while a page or the watch reads them",
        credit="Roadworks: Public Works Department, CC BY 4.0"),
    Source(
        "waze_traffic", "Waze jam lines", "Waze traffic", "Waze, through FixCyprus and the Cyprus National Access Point",
        "Where traffic is jammed, as lines with Waze's jam level, speed and delay: a second "
        "source of congestion beside the road detectors",
        "Mobility", url="https://traffic4cyprus.org.cy/dataset/waze_traffic",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Every 3 minutes at most; every 15 while it doesn't answer",
        credit="Jams: Waze via traffic4cyprus, CC BY 4.0"),
    # Park, charge and hire (chatbot/mobility/facilities.py): one entry per publisher.
    Source(
        "nap_public_works", "Car parks, park and ride and bicycle racks", "the Public Works Department's inventory",
        "Public Works Department, through the Cyprus National Access Point",
        "Where the car parks, the park and ride sites and the public bicycle racks are. No spaces "
        "or prices: a car park's free bays come from the city's sensors beside it, where it has any",
        "Mobility", url="https://traffic4cyprus.org.cy/dataset/parking_areas",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Once a day at most; the inventory's own date is its last change",
        credit="Car parks: Public Works Dept, CC BY 4.0"),
    Source(
        "nap_chargers", "Electric vehicle chargers", "the EV charger inventory",
        "Department of Electrical and Mechanical Services, through the Cyprus National Access Point",
        "Every public charging point with its power, connectors, operator, hours and the status "
        "it is listed with each night (not whether a connector is free now)",
        "Mobility", url="https://traffic4cyprus.org.cy/dataset/electricvehiclecharges",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Once a day at most",
        credit="Chargers: EMS, CC BY 4.0"),
    Source(
        "nap_nextbike", "Nextbike stations", "the Nextbike station inventory",
        "Nextbike Cyprus, through the Cyprus National Access Point",
        "Where the Nextbike stations are, and how many docks some have",
        "Mobility", url="https://traffic4cyprus.org.cy/dataset/nextbike",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Once a day at most",
        credit="Bike stations: Nextbike, CC BY 4.0"),
    Source(
        "nextbike_live", "Nextbike live bikes (GBFS)", "Nextbike's live feed", "nextbike GmbH",
        "The bikes standing at each Nextbike station now, how many are electric, and the free docks",
        "Mobility", url="https://gbfs.nextbike.net/maps/gbfs/v2/nextbike_cy/gbfs.json",
        licence="CC0 1.0", licence_url="https://creativecommons.org/publicdomain/zero/1.0/",
        refresh="Every 2 minutes at most, while bike stations are on the map or asked about",
        credit="Live bikes: Nextbike"),
    Source(
        "nap_bolt", "Bolt scooter zones", "Bolt's zone inventory", "Bolt, through the Cyprus National Access Point",
        "The zones where Bolt's e-scooters are parked, with how many each holds. Where the scooters "
        "are now isn't published",
        "Mobility", url="https://traffic4cyprus.org.cy/dataset/bolt",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Once a day at most",
        credit="Scooter zones: Bolt, CC BY 4.0"),
    Source(
        "open_meteo", "Open-Meteo", "Open-Meteo", "Open-Meteo",
        "The weather now and by the hour, multi-model forecasts up to 16 days ahead (Best match, "
        "DWD ICON-EU, ECMWF IFS, Meteo-France ARPEGE, NOAA GFS), sunrise and sunset, modelled air "
        "quality and dust (CAMS Europe), the wind over the city, and past moments of the city clock",
        "Weather", url="https://open-meteo.com",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Every 15 to 30 minutes",
        credit="Weather: Open-Meteo"),
    Source(
        "open_meteo_bucket", "Open-Meteo open data (forecast grids)", "Open-Meteo's open data",
        "Open-Meteo, on the AWS Open Data programme; the models' own publishers: ECMWF, "
        "Météo-France, DWD, NOAA and the Copernicus services",
        "Whole forecast grids over Cyprus and its sea for the map: ECMWF IFS 9 km, ARPEGE, "
        "ICON-EU and GFS weather, DWD EWAM and Météo-France MFWAM waves, Météo-France sea "
        "temperature, CAMS air quality and dust",
        "Weather", url="https://registry.opendata.aws/open-meteo/",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="When a model run lands, polled every 15 minutes",
        credit="Forecast maps: Open-Meteo.com, CC BY 4.0"),
    # The forecast models the maps and the chat read, each credited where its numbers appear.
    Source(
        "model_ecmwf_ifs", "ECMWF IFS 9 km forecast model", "ECMWF IFS",
        "European Centre for Medium-Range Weather Forecasts (ECMWF)",
        "The forecast the Weather workspace and the chat use by default: wind, gusts, temperature, rain, "
        "cloud, pressure and storm energy over Cyprus at 9 km, hourly to 90 hours and up to 15 days",
        "Weather", url="https://www.ecmwf.int/en/forecasts/datasets/open-data",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Four runs a day, read when each lands",
        credit="Model: ECMWF IFS, CC BY 4.0"),
    Source(
        "model_meteofrance_arpege_europe", "Météo-France ARPEGE Europe forecast model", "ARPEGE",
        "Météo-France",
        "A second forecast for Cyprus at 10 km, hourly to about four days, to set beside ECMWF",
        "Weather", url="https://meteo.data.gouv.fr",
        licence="Licence Ouverte (Etalab 2.0)",
        licence_url="https://www.etalab.gouv.fr/licence-ouverte-open-licence/",
        refresh="Four runs a day, read when each lands",
        credit="Model: Météo-France ARPEGE"),
    Source(
        "model_dwd_icon_eu_native", "DWD ICON-EU forecast model", "ICON-EU",
        "Deutscher Wetterdienst (DWD)",
        "A finer forecast for Cyprus on ICON's own triangles, about 7 km, hourly to 78 hours and three "
        "hourly to five days",
        "Weather", url="https://www.dwd.de/EN/ourservices/opendata/opendata.html",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Eight runs a day, read when each lands",
        credit="Model: DWD ICON-EU, CC BY 4.0"),
    Source(
        "model_ncep_gfs013", "NOAA GFS forecast model", "GFS", "NOAA National Centers for Environmental Prediction",
        "The longest reaching forecast for Cyprus at 13 km: hourly to five days and three hourly to 16 days",
        "Weather", url="https://www.nco.ncep.noaa.gov/pmb/products/gfs/",
        licence="Public domain (NOAA)", licence_url="https://www.weather.gov/disclaimer",
        refresh="Four runs a day, read when each lands",
        credit="Model: NOAA GFS"),
    Source(
        "model_dom_wrf", "Cyprus Department of Meteorology WRF forecast model", "Cyprus Met WRF",
        "Department of Meteorology, Republic of Cyprus",
        "The Department's own forecast over the island at 2.5 km, every 3 hours to five days: wind, "
        "temperature, rain and pressure, the sharpest model over Troodos, the valleys and the "
        "coasts. Published as WMO WIS2 core data, free and unrestricted; the Department asks to be "
        "credited",
        "Weather", url="https://www.dom.org.cy/wis2/data/core/weather/prediction/forecast/short-range/"
                       "deterministic/limited-area/",
        licence="WMO WIS2 core data: free and unrestricted, attribution requested",
        licence_url="https://wis2-gdc.weather.gc.ca/collections/wis2-discovery-metadata/items/"
                    "urn:wmo:md:cy-dom:weather.prediction.deterministic.local",
        refresh="Two runs a day (00 and 12 UTC, ready about 06:10 and 18:10 UTC); asked for once an hour",
        credit="Model: Cyprus Department of Meteorology WRF"),
    Source(
        "model_dwd_ewam", "DWD EWAM wave model", "EWAM", "Deutscher Wetterdienst (DWD)",
        "Waves, swell and wind waves around Cyprus at 5 km, hourly to 78 hours",
        "Weather", url="https://www.dwd.de/EN/ourservices/opendata/opendata.html",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Twice a day, read when each run lands",
        credit="Waves: DWD EWAM, CC BY 4.0"),
    Source(
        "model_meteofrance_wave", "Météo-France MFWAM wave model", "MFWAM",
        "Météo-France, for the E.U. Copernicus Marine Service",
        "Waves, swell and wind waves around Cyprus at 9 km, three hourly to 10 days, after EWAM ends",
        "Weather", url="https://marine.copernicus.eu",
        licence="Copernicus Marine Service licence", licence_url="https://marine.copernicus.eu/user-corner/service-commitments-and-licence",
        refresh="Twice a day, read when each run lands",
        credit="Waves: Météo-France MFWAM, Copernicus Marine"),
    Source(
        "model_meteofrance_sea_surface_temperature", "Météo-France sea temperature", "the Copernicus sea temperature",
        "Météo-France, for the E.U. Copernicus Marine Service",
        "The sea's surface temperature around Cyprus at 9 km, six hourly to 10 days",
        "Weather", url="https://marine.copernicus.eu",
        licence="Copernicus Marine Service licence", licence_url="https://marine.copernicus.eu/user-corner/service-commitments-and-licence",
        refresh="Once a day, read when its run lands",
        credit="Sea temperature: Météo-France, Copernicus Marine"),
    Source(
        "model_cams_europe", "CAMS Europe air quality forecast", "CAMS Europe",
        "Copernicus Atmosphere Monitoring Service, run by ECMWF",
        "PM2.5 and PM10 over Cyprus at 10 km, hourly for four days",
        "Weather", url="https://atmosphere.copernicus.eu",
        licence="Copernicus licence, free with attribution", licence_url="https://atmosphere.copernicus.eu/data",
        refresh="Once a day, read when its run lands",
        credit="Air: CAMS Europe, Copernicus"),
    Source(
        "model_cams_global", "CAMS global atmosphere forecast", "CAMS global",
        "Copernicus Atmosphere Monitoring Service, run by ECMWF",
        "Saharan dust and the UV index over Cyprus at 40 km, hourly for five days",
        "Weather", url="https://atmosphere.copernicus.eu",
        licence="Copernicus licence, free with attribution", licence_url="https://atmosphere.copernicus.eu/data",
        refresh="Twice a day, read when each run lands",
        credit="Dust and UV: CAMS global, Copernicus"),
    Source(
        "met_norway", "MET Norway (Locationforecast 2.0)", "MET Norway",
        "Norwegian Meteorological Institute",
        "Free, commercially usable ECMWF-based hourly and 6-hourly weather forecasts up to 9 days "
        "ahead, switchable from the admin page",
        "Weather", url="https://api.met.no/weatherapi/locationforecast/2.0/documentation",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Every 30 minutes when active",
        credit="Weather: MET Norway"),
    Source(
        "openweather", "OpenWeather (One Call 3.0)", "OpenWeather", "OpenWeather",
        "Optional freemium weather forecast (48 hours hourly, 8 days daily) when "
        "OPENWEATHER_API_KEY is configured on the server",
        "Weather", url="https://openweathermap.org/api/one-call-3",
        refresh="Every 30 minutes when active",
        credit="Weather: OpenWeather"),
    Source(
        "weatherapi", "WeatherAPI.com", "WeatherAPI", "WeatherAPI.com",
        "Optional freemium hourly weather forecast (3 days free, up to 14 days on paid plans) "
        "when WEATHERAPI_API_KEY is configured on the server",
        "Weather", url="https://www.weatherapi.com/docs/",
        refresh="Every 30 minutes when active",
        credit="Weather: WeatherAPI.com"),
    Source(
        "tomorrow_io", "Tomorrow.io", "Tomorrow.io", "Tomorrow.io",
        "Optional paid weather intelligence forecast (up to 14 days) when TOMORROW_IO_API_KEY "
        "is configured on the server",
        "Weather", url="https://docs.tomorrow.io/reference/weather-forecast",
        refresh="Every 30 minutes when active",
        credit="Weather: Tomorrow.io"),
    Source(
        "weather_history", "Past weather (Open-Meteo and ERA5)", "the weather archive",
        "Open-Meteo, with the ECMWF ERA5 reanalysis from the Copernicus Climate Change Service",
        "The weather over central Nicosia hour by hour, kept in the twin's memory for the city "
        "clock: Open-Meteo's archive of past forecasts from April 2021, with every field the map "
        "draws, and the ERA5 reanalysis back to 1940, coarser and without visibility. Saharan "
        "dust from 2019 (CAMS). Filled by the weather job and the admin page's weather backfill",
        "Weather", url="https://open-meteo.com/en/docs/historical-forecast-api",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Every hour while collecting; older years when a backfill runs",
        credit="Past weather: Open-Meteo, ERA5 (Copernicus)"),
    Source(
        "rainviewer", "RainViewer rain radar", "RainViewer", "RainViewer",
        "Where it rains: the radar of the last two hours, ten minutes apart",
        "Weather", url="https://www.rainviewer.com/api.html",
        refresh="Every 5 minutes while the rain radar is on",
        credit="Radar: RainViewer"),
    # The sky from space (chatbot/satellite).
    Source(
        "eumetsat_view", "Meteosat satellite and lightning (EUMETSAT view service)", "Meteosat, through EUMETSAT",
        "EUMETSAT",
        "What the sky looked like from space over Cyprus: Meteosat Third Generation's picture (true colour by "
        "day, city lights and cloud by night) and its infrared every 10 minutes, and the Lightning Imager's "
        "flashes every 5. Read only for the times a page or the chat asks for, kept 48 hours, at most 432 "
        "frames a day. The service states no fees and no access constraints",
        "Weather", url="https://view.eumetsat.int/",
        licence="EUMETSAT data policy (the view service states no fees and no access constraints)",
        licence_url="https://www.eumetsat.int/legal-framework/data-policy",
        refresh="Only the times asked for; a new picture every 10 minutes, about 20 minutes after it is taken",
        credit="Contains EUMETSAT Meteosat data"),
    Source(
        "met_stations", "Department of Meteorology weather stations", "the Met Department's stations",
        "Department of Meteorology, Republic of Cyprus",
        "What the thermometers, rain gauges, wind and sun meters around Nicosia measure (Lefkosia, "
        "Athalassa, KEPNIC, Mammari): ground truth for the temperature surface and the weather now. "
        "Reuse: published as an open XML feed with no licence stated; the file reads \"Weather Data "
        "Copyright The Cyprus Department of Meteorology\" and is \"intended as a guide only\"",
        "Weather", url="https://www.dom.org.cy/AWS/OpenData/CyDoM.xml",
        licence="The Department's copyright, credited; intended as a guide only",
        licence_url="https://www.dom.org.cy/about.html",
        refresh="Every 10 minutes (the readings are about 10 minutes behind)",
        credit="Stations: Cyprus Department of Meteorology"),
    Source(
        "open_meteo_marine", "Open-Meteo marine forecast", "Open-Meteo's marine forecast", "Open-Meteo",
        "Waves, wind waves and swell (height, direction and period) and the sea's temperature, a week "
        "ahead, at the sea cell nearest a coastal spot (Météo-France MFWAM and the other wave models "
        "Open-Meteo blends)",
        "Weather", url="https://open-meteo.com/en/docs/marine-weather-api",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="When a coastal spot's forecast is opened, at most hourly per spot",
        credit="Waves: Open-Meteo"),
    Source(
        "ioc_sea_level", "IOC sea level gauges", "the IOC tide gauges",
        "Flanders Marine Institute (VLIZ) and UNESCO's Intergovernmental Oceanographic Commission, from the "
        "gauges' operators in Cyprus",
        "The measured sea level, minute by minute, at the island's five live tide gauges (Limassol, "
        "Larnaca, Paphos, Paralimni, Pomos), for the tide line at a harbour spot. Not quality controlled",
        "Weather", url="https://www.ioc-sealevelmonitoring.org/disclaimer.php",
        licence="IOC Oceanographic Data Exchange Policy, not for commercial use",
        licence_url="https://www.ioc-sealevelmonitoring.org/doc/IOC_Oceanographic_Data_Exchange_Policy.pdf",
        refresh="When a spot near a gauge is opened, at most every 15 minutes per gauge",
        credit="Tide: IOC Sea Level Monitoring (VLIZ)"),
    Source(
        "open_meteo_air", "Open-Meteo air quality forecast (CAMS)", "the CAMS air forecast",
        "Open-Meteo, from the Copernicus Atmosphere Monitoring Service",
        "PM2.5, PM10, Saharan dust and the UV index, four to five days ahead, at a spot (CAMS Europe "
        "at 0.1 degree, CAMS global at 0.4 degree)",
        "Weather", url="https://open-meteo.com/en/docs/air-quality-api",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="When a spot's forecast is opened, at most hourly per spot",
        credit="Air: CAMS via Open-Meteo"),
    Source(
        "open_meteo_previous_runs", "Open-Meteo Previous Runs", "Open-Meteo's past forecasts", "Open-Meteo",
        "What each model forecast a day ahead for the hours a station has measured since, to set the "
        "forecast against the measured wind and temperature",
        "Weather", url="https://open-meteo.com/en/docs/previous-runs-api",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="When a station's measured against forecast is opened, at most hourly",
        credit="Past forecasts: Open-Meteo"),
    Source(
        "cyprus_places", "Places of Cyprus (OpenStreetMap)", "OpenStreetMap's places",
        "OpenStreetMap contributors",
        "The island's 510 cities, towns and villages (every node tagged place=city, town or village), "
        "with the peaks, capes, beaches and harbours weather readers ask for, to name a spot and to "
        "find one by name",
        "Weather", url="https://www.openstreetmap.org/copyright",
        licence=ODBL, licence_url="https://opendatacommons.org/licenses/odbl/",
        refresh="Read once by hand (python -m chatbot.gazetteer build) and committed",
        credit="Places: OpenStreetMap"),
    Source(
        "eea_air", "Reference air stations (national network, through the EEA)", "the reference air stations",
        "Department of Labour Inspection's air quality network, published by the European Environment Agency",
        "Hourly NO2, O3 and PM10 at the Nicosia traffic station (Strovolos police station) and the "
        "residential station (Apostolos Loukas school): official instruments to check the city's "
        "low-cost sensors and the air model against. Two to three hours behind, not yet verified",
        "Weather", url="https://eeadmz1-downloads-webapp.azurewebsites.net/",
        licence=CC_BY, licence_url="https://www.eea.europa.eu/en/legal-notice",
        refresh="Every 20 minutes; each file comes down again only once it has changed (about hourly)",
        credit="Air reference: EEA, CC BY 4.0"),
    Source(
        "openstreetmap", "OpenStreetMap", "OpenStreetMap", "OpenStreetMap contributors",
        "Streets, places and their opening hours, the data under the base map, and the 3D "
        "buildings where the DLS has none (north of the buffer zone), in grey",
        "Map, places and routes", url="https://www.openstreetmap.org/copyright",
        licence=ODBL, licence_url="https://opendatacommons.org/licenses/odbl/",
        refresh="The places index is rebuilt weekly; buildings are read again monthly"),
    Source(
        "overture", "Overture Maps places", "Overture Maps", "Overture Maps Foundation, from Meta, "
        "Microsoft, Foursquare, AllThePlaces and others",
        "About 9,500 businesses and services the OpenStreetMap index doesn't list, such as "
        "studios, schools, clinics, clubs, shops and offices, each at its door with its address, "
        "phone and website. Some entries are out of date: a place may have closed or moved",
        "Map, places and routes", url="https://docs.overturemaps.org/attribution/",
        licence="CDLA-Permissive-2.0 (some rows Apache-2.0 or CC0-1.0)",
        licence_url="https://cdla.dev/permissive-2-0/",
        refresh="A new monthly release is read at most once a month",
        credit="Places: Overture Maps"),
    Source(
        "openfreemap", "OpenFreeMap", "OpenFreeMap", "OpenFreeMap, with OpenMapTiles",
        "The base map's tiles, by day and by night",
        "Map, places and routes", url="https://openfreemap.org",
        refresh="Tiles as you move the map"),
    Source(
        "terrain_tiles", "Ground heights (DLS terrain model, 2019)", "the DLS terrain model",
        "Department of Lands and Surveys: a 1 m grid from its 2019 LiDAR flight, served as open "
        "terrain tiles by Mapterhorn. North of the buffer zone the tiles are filled from Copernicus "
        "GLO-30 (30 m)",
        "The height of the ground: the terrain and its hillshade, the views from high places and "
        "what hides what",
        "Map, places and routes", url="https://www.data.gov.cy/el/dataset/ypsometria-inspire",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Tiles as you move the map; the server keeps each one it has read",
        credit="Ground: DLS Cyprus 2019, CC BY 4.0"),
    Source(
        "valhalla", "Valhalla routing", "Valhalla", "The Valhalla project, on FOSSGIS's public server",
        "Walking and driving routes, how far you reach on foot, walks to and from the bus, the "
        "streets traffic counts run along, and free-flow speeds for the roads",
        "Map, places and routes", url="https://github.com/valhalla/valhalla",
        refresh="Asked per route, kept when it can be",
        credit="Routes: Valhalla"),
    Source(
        "geocoding", "Address search", "address search", "Nominatim (OpenStreetMap Foundation) and Photon (Komoot)",
        "Turning names and addresses into places, and places into addresses",
        "Map, places and routes", url="https://nominatim.org",
        licence=ODBL, licence_url="https://opendatacommons.org/licenses/odbl/",
        refresh="Asked per question"),
    Source(
        "web_search", "Web search", "the web", "The web pages Claude's web search finds",
        "Places the map doesn't list, such as teachers, studios, shops and services, with their "
        "addresses, phones and websites, and events and news",
        "Map, places and routes", url="https://docs.claude.com/en/docs/agents-and-tools/tool-use/web-search-tool",
        refresh="Asked per question; places found are kept with the page they came from",
        credit="Places: from the web"),
    Source(
        "dls", "Department of Lands and Surveys (DLS)", "the DLS", "Republic of Cyprus",
        "Every building in 3D at its height and floors, the plots they stand on, and the shade "
        "they cast",
        "Buildings", url="https://eservices.dls.moi.gov.cy/inspire/",
        refresh="Fetched once per area, then kept",
        credit="Buildings: DLS Cyprus"),
    Source(
        "duty_pharmacies", "Nicosia pharmacies on duty", "the Ministry of Health roster",
        "Ministry of Health, Pharmaceutical Services, through data.gov.cy",
        "The six Nicosia pharmacies on overnight duty each night until 08:00 next morning, "
        "discovered from the quarterly Nicosia schedule with street directions and pharmacy phone",
        "Tonight in Nicosia", url="https://www.data.gov.cy/el/resource/leykosia",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Read at most once every 12 hours and stored in the twin's memory",
        credit="Duty pharmacies: data.gov.cy"),
    Source(
        "dls_addresses", "Official DLS street addresses (INSPIRE AD_Addresses)", "DLS official addresses",
        "Department of Lands and Surveys, Republic of Cyprus",
        "Official Greater Nicosia street addresses used alongside OpenStreetMap and Overture to "
        "locate duty pharmacies and venues with clear precision",
        "Tonight in Nicosia",
        url="https://eservices.dls.moi.gov.cy/inspire/rest/services/INSPIRE/AD_Addresses/MapServer",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Queried per street on demand and cached for 30 days",
        credit="Addresses: DLS INSPIRE AD_Addresses"),
    Source(
        "visit_cyprus", "Visit Cyprus events calendar", "Visit Cyprus",
        "Deputy Ministry of Tourism, Republic of Cyprus",
        "Festivals, concerts, theatre and exhibitions across Nicosia, with times and venues",
        "Tonight in Nicosia", url="https://www.visitcyprus.com/events/",
        refresh="Read at most once every 6 hours and stored in the twin's memory",
        credit="Events: Visit Cyprus"),
    Source(
        "dls_lidar", "LiDAR flight of 2019 (DLS surface model)", "the 2019 LiDAR flight",
        "Department of Lands and Surveys: the surface model (half a metre a cell) and the terrain "
        "model of its 2019 flight, published as open files",
        "Each building's height as the laser measured it in 2019, and which buildings grew, "
        "shrank or went since the 2014 survey",
        "Buildings", url="https://www.data.gov.cy/el/dataset/ypsometria-inspire",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Measured once from the sheets and kept: the flight does not change",
        credit="Heights 2019: DLS Cyprus, CC BY 4.0"),
    Source(
        "registers", "Dangerous-building registers", "the ΕΟΑ registers", "District local government organisations (ΕΟΑ) "
        "of Nicosia, Limassol, Larnaca and Famagusta",
        "Buildings declared dangerous or in need of repair",
        "Buildings", url="https://ndlgo.org.cy/en/hazardousbldslist/",
        refresh="Read again once a day, with a saved copy when a register can't be read",
        credit="Registers: ΕΟΑ"),
    Source(
        "nasa_eclipses", "NASA solar eclipse predictions", "NASA GSFC",
        "Fred Espenak, NASA's Goddard Space Flight Center",
        "Published Besselian elements underlying the sampled solar eclipse paths and shadows in the geodata catalog",
        "Weather", url="https://eclipse.gsfc.nasa.gov/SEcat5/beselm.html",
        credit="Eclipse predictions: Fred Espenak, NASA GSFC"),
    Source(
        "twin_memory", "The twin's memory", "the twin's memory", "This twin",
        "History, the usual for each hour, and the city clock: what the sources above reported, "
        "kept as it arrived",
        "This twin",
        refresh="Records while a page is open; older history is filled in by the collector"),
    Source(
        "grid_co2", "CO2 per kWh of the Cyprus grid", "the grid's emission factor",
        "Electricity Authority of Cyprus (EAC), and Ember",
        "The CO2 the lamps' electricity emits: 0.627 kg per kWh sold in EAC's 2023 energy mix, about "
        "0.49 in Ember's 2025 data as solar grows. The twin now measures the grid's carbon at each "
        "quarter hour instead (the Transmission System Operator), and these yearly figures are for comparison",
        "Figures the scenarios assume",
        url="https://eac.com.cy/EN/EAC/Sustainability/Documents/%CE%95%CE%9D%CE%95%CE%A1%CE%93%CE%95%CE%99%CE%91%CE%9A%CE%9F%20%CE%9C%CE%95%CE%99%CE%93%CE%9C%CE%91%202023%20ENG.pdf",
        refresh="A published yearly figure"),
    Source(
        "tso_grid", "The island's grid, live (Transmission System Operator)",
        "the Transmission System Operator", "Transmission System Operator of Cyprus (ΔΣΜΚ)",
        "How much power the island's grid (the Republic's side) uses every 15 minutes, and what "
        "meets it: the oil-fired stations, wind, and the operator's estimate of rooftop solar and "
        "other small plants. The twin estimates the grid's CO2 per kWh from it. Island-wide "
        "figures, not Nicosia's",
        "Energy",
        url="https://tsoc.org.cy/electrical-system/total-daily-system-generation-on-the-transmission-system/",
        licence="No licence stated: the operator publishes no terms of use, only its copyright "
                "notice. The twin shows the figures with this credit and a link to the page, and "
                "keeps them for its own clock",
        refresh="Every 15 minutes at most, as the operator publishes each quarter hour (about 12 "
                "minutes after it)",
        credit="Grid: Transmission System Operator of Cyprus"),
    Source(
        "oil_co2", "CO2 per kWh of the oil-fired stations", "the oil-fired stations' emission factor",
        "Ember (power-sector CO2 and generation, 2023), and the IPCC 2006 Guidelines (heavy fuel oil)",
        "What a kWh from the island's oil-fired stations emits: 0.70 kg CO2 (Ember: just under 3 Mt "
        "for about 4.2 TWh of fossil generation in 2023; heavy fuel oil, 77.4 t CO2 per TJ, burnt at "
        "about 40% efficiency gives the same), spanning 0.65 to 0.78",
        "Figures the scenarios assume",
        url="https://ember-energy.org/data/yearly-electricity-data/",
        refresh="A published yearly figure"),
    Source(
        "led_retrofit", "LED street lighting demonstrations", "the DOE's LED demonstrations",
        "US Department of Energy GATEWAY programme, Pacific Northwest National Laboratory",
        "How much less an LED street lamp draws than the sodium lamp it replaces: 26% to 57% in New "
        "York City's 2011 demonstration",
        "Figures the scenarios assume",
        url="https://www.pnnl.gov/main/publications/external/technical_reports/PNNL-21036.pdf",
        refresh="A published study"),
    Source(
        "emsc", "Earthquakes (EMSC, with the Geological Survey Department)", "EMSC",
        "European-Mediterranean Seismological Centre (EMSC), carrying the solutions of the Cyprus "
        "Geological Survey Department and other agencies",
        "Earthquakes around Cyprus minutes after they happen: when, where, how strong and how deep, "
        "and how many people reported feeling each one, and where (felt reports, CC BY 4.0)",
        "Hazards", url="https://www.seismicportal.eu/fdsn-wsevent.html",
        licence="Free with credit to EMSC and the agency; felt reports CC BY 4.0",
        licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Every 5 minutes while a page is open, every 15 otherwise",
        credit="Earthquakes: EMSC, GSD Cyprus"),
    Source(
        "meteoalarm", "Weather warnings (Meteoalarm)", "Meteoalarm",
        "Cyprus Department of Meteorology, through EUMETNET's Meteoalarm",
        "The official weather warnings for Cyprus: yellow, orange or red, for heat, wind, rain, "
        "thunderstorms and more, with their hours and their own words",
        "Hazards", url="https://meteoalarm.org/en/live/region/CY",
        licence="Meteoalarm's terms (equivalent to CC BY 4.0)",
        licence_url="https://meteoalarm.org/en/live/page/redistribution-of-data",
        refresh="Every 15 minutes",
        credit="Warnings: Department of Meteorology, Meteoalarm"),
    Source(
        "effis", "Fire danger (EFFIS)", "EFFIS",
        "European Forest Fire Information System, Copernicus Emergency Management Service",
        "The fire danger forecast over the island and the Nicosia district (the fire weather index, "
        "from low to very extreme), for today, the next two days and past days",
        "Hazards", url="https://forest-fire.emergency.copernicus.eu/apps/effis_current_situation/",
        licence="Copernicus: free with credit",
        refresh="Every 3 hours; a past day once, then kept",
        credit="Fire danger: EFFIS, Copernicus"),
    Source(
        "geoboundaries", "The island's and districts' outlines", "geoBoundaries",
        "geoBoundaries (William & Mary geoLab), from OpenStreetMap",
        "The outline of Cyprus and of its six districts: a warning's area, a quake's district and "
        "the district fire danger is read over",
        "Hazards", url="https://www.geoboundaries.org/",
        licence=ODBL, licence_url="https://opendatacommons.org/licenses/odbl/",
        refresh="A copy kept with the twin"),
    Source(
        "flightradar24", "Live flights (Flightradar24)", "Flightradar24",
        "Flightradar24 AB",
        "Flights over Cyprus and its approaches, and every flight to or from Larnaca and Paphos "
        "wherever it is: callsign, flight number, airline, origin and "
        "destination, aircraft type and registration, altitude, speed, vertical rate and squawk, "
        "and a flight's whole trail when it is opened. Read from the feed behind Flightradar24's "
        "own web map, which is not an open data service: the twin uses it without permission, "
        "against Flightradar24's terms, and it may stop answering at any time",
        "Sky",
        url="https://www.flightradar24.com/",
        licence="Proprietary, no reuse licence (unofficial use, against its terms)",
        licence_url="https://www.flightradar24.com/terms-and-conditions",
        refresh="One request for the whole island every 12 seconds and one for Larnaca and "
                "Paphos flights every 30 seconds at most while open; a "
                "flight's details only when it is opened, kept 5 minutes; recorded for 24 hours",
        credit="Flights: Flightradar24 (unofficial)"),
    Source(
        "adsb_lol", "Live aircraft (adsb.lol)", "adsb.lol",
        "adsb.lol community ADS-B network",
        "Aircraft over Cyprus when the Flightradar24 feed fails or is switched off (altitude, "
        "speed, track and type; community receiver coverage around Cyprus is partial, "
        "especially on quiet evenings)",
        "Sky",
        url="https://api.adsb.lol/docs",
        licence=ODBL, licence_url="https://opendatacommons.org/licenses/odbl/",
        refresh="Every 30 seconds at most while it stands in; recorded for 24 hours",
        credit="Aircraft: adsb.lol, ODbL"),
    Source(
        "celestrak_iss", "International Space Station orbit (CelesTrak)", "CelesTrak",
        "CelesTrak, from US Space Force Two-Line Elements",
        "ISS orbital elements used to compute visible twilight passes over Nicosia and forecast ground tracks",
        "Sky",
        url="https://celestrak.org/NORAD/elements/",
        refresh="Orbital elements cached for 12 hours. Predictions computed locally.",
        credit="ISS orbit: CelesTrak"),
    Source(
        "cynap_its", "PWD CCTV & traffic detector sites (CyNAP)", "CyNAP ITS sites",
        f"Public Works Department, {MINISTRY}",
        "Locations of 13 highway and arterial CCTV sites and 39 urban loop and cycle detectors "
        "in Nicosia (static site inventory; no live video is published)",
        "Mobility",
        url="https://traffic4cyprus.org.cy/dataset/cctv",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Cached once a day",
        credit="ITS sites: PWD / CyNAP, CC BY 4.0"),
    Source(
        "swarco_traffic", "Swarco traffic loop measurements (CyNAP)", "Swarco loop measurements",
        f"Public Works Department, {MINISTRY}",
        "MeasuredDataPublication feed for urban traffic counters (currently returns 92 site "
        "references with no live measured values)",
        "Mobility",
        url="https://traffic4cyprus.org.cy/dataset/trafficsensors",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Checked non-intrusively every 15 minutes while active",
        credit="Swarco feed: PWD / CyNAP, CC BY 4.0"),
    Source(
        "cynap_gradients", "Road network gradients (CyNAP)", "the road gradients feed", MINISTRY,
        "Road gradient percentages every 100 m across Cyprus, flagging moderate (>5%) and steep "
        "(>8%) stretches for step-free accessibility and cycling",
        "Urban fabric",
        url="https://traffic4cyprus.org.cy/dataset/road_network_gradients",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Read again once a day, keeping a saved copy if it cannot be read",
        credit="Slopes: traffic4cyprus, CC BY 4.0"),
    Source(
        "kontur_population", "Population hexagons (Kontur)", "Kontur 2022 population",
        "Kontur (via HDX)",
        "Modelled 2022 population in H3 resolution-8 hexagons (~0.7 km²), covering both sides of "
        "the buffer zone; produced for visualisation",
        "Urban fabric",
        url="https://data.humdata.org/dataset/kontur-population-cyprus",
        licence=CC_BY, licence_url="https://creativecommons.org/licenses/by/4.0/",
        refresh="Static 2022 release, clipped offline to Greater Nicosia",
        credit="Population: Kontur 2022, CC BY 4.0"),
    Source(
        "landsat_lst", "Summer morning ground surface temperature (Landsat 8/9)",
        "Landsat ground heat",
        "USGS, via Microsoft Planetary Computer",
        "Summer morning (~10:30 local) land surface temperature composited from clear Landsat "
        "Collection 2 Level-2 thermal scenes (100 m band, ground skin temperature, not air temperature)",
        "Urban fabric",
        url="https://planetarycomputer.microsoft.com/dataset/landsat-c2-l2",
        licence="USGS Public Domain",
        licence_url="https://www.usgs.gov/information-policies-and-copyrights",
        refresh="Seasonal summer composite, built offline",
        credit="Surface heat: USGS Landsat"),
    Source(
        "overture_base", "Overture Maps base infrastructure and land use", "Overture base layers",
        "Overture Maps Foundation",
        "Parks, green land use, schools, pedestrian crossings, benches, recycling points and kerbs "
        "across Greater Nicosia",
        "Urban fabric",
        url="https://docs.overturemaps.org/attribution/",
        licence="CDLA-Permissive-2.0 (some rows ODbL)",
        licence_url="https://cdla.dev/permissive-2-0/",
        refresh="Clipped from Overture monthly release during build",
        credit="Base layers: Overture Maps"),
    Source(
        "trivago_mcp", "Trivago accommodation search (MCP)", "Trivago MCP",
        "trivago N.V.",
        "Live accommodation rates, ratings, amenities and monthly price trends aggregated across "
        "Booking.com, Airbnb, Agoda, Trip.com and hotel sites in Nicosia and worldwide",
        "Accommodation",
        url="https://mcp.trivago.com/mcp",
        refresh="Queried live per search and cached for 15 minutes",
        credit="Stays: Trivago MCP"),
    Source(
        "stayker_mcp", "1Stay direct hotel rates (MCP)", "1Stay MCP",
        "1Stay",
        "Direct hotel rates, room bed types, nightly breakdowns and cancellation policies",
        "Accommodation",
        url="https://mcp.stayker.com/mcp",
        refresh="Queried live per search and property detail request",
        credit="Direct rates: 1Stay MCP"),
    Source(
        "booking_mcp", "Booking.com Demand API (MCP)", "Booking.com MCP",
        "Booking.com B.V.",
        "Optional official Booking.com partner inventory and rates when affiliate credentials "
        "are configured",
        "Accommodation",
        url="https://demandapi-mcp.booking.com/v1/sp/mcp/",
        refresh="Queried live per search when affiliate credentials are set",
        credit="Stays: Booking.com MCP"),
    # Webcams around Cyprus (chatbot/webcams, docs/webcams.md).
    Source(
        "windy_webcams", "Windy.com webcams", "Windy's webcams", "Windyty, SE (windy.com)",
        "Live pictures and the day's timelapse from webcams around Cyprus: through Windy's API when "
        "the twin has a key, else in Windy's own embed player, always linked to the camera's page",
        "Weather", url="https://api.windy.com/webcams/docs",
        licence="Windy's webcam terms: link or embed, with the courtesy line",
        licence_url="https://api.windy.com/webcams/terms",
        refresh="The list once a day; pictures renewed at most every 5 minutes while someone looks",
        credit="Webcams provided by windy.com"),
    Source(
        "kitas_weather", "Kitas Weather cameras", "Kitas Weather", "Kitas Weather",
        "Weather cameras on Troodos and around Limassol; most of them reach the twin through Windy, the "
        "North Face camera as a link to Kitas Weather's own page",
        "Weather", url="https://kitasweather.com/cyprus-weather-camera/",
        refresh="A link: the picture stays on the operator's page"),
    Source(
        "cyprus_ski_club", "Cyprus Ski Federation and Club camera", "the Cyprus Ski Club",
        "Cyprus Ski Federation and Club", "The North Face slopes on Troodos, as a link to the club's page",
        "Weather", url="https://www.cyprusski.com/north-face-camera",
        refresh="A link: the picture stays on the operator's page"),
    Source(
        "skicyprus", "SkiCyprus.com slope cameras", "SkiCyprus.com", "SkiCyprus.com",
        "The Zeus and Sun Valley slopes on Troodos, as links to skicyprus.com's pages",
        "Weather", url="https://www.skicyprus.com/webcam/",
        refresh="A link: the picture stays on the operator's page"),
    Source(
        "webcam_inventory", "The twin's webcam inventory", "the webcam inventory", "This twin",
        "Where each camera stands and which way it looks, read once from the operators' pages and the "
        "distances meteoblue's public webcam pages give to six towns",
        "Weather", url="https://github.com/CYENS/smart-nicosia-api-exploration/blob/main/docs/webcams.md",
        refresh="Read by hand, 5 December 2026"),
)

BY_ID: dict[str, Source] = {s.id: s for s in SOURCES}

# What each tool reads, so its layers and datasets can say where they come from.
TOOL_SOURCES: dict[str, tuple[str, ...]] = {
    "city_overview": ("smart_nicosia",),
    "find_devices": ("smart_nicosia",),
    "get_device": ("smart_nicosia",),
    "get_alarms": ("smart_nicosia",),
    "get_history": ("smart_nicosia", "twin_memory"),
    "get_traffic": ("smart_nicosia", "valhalla"),
    "get_speed": ("smart_nicosia",),
    "get_weather": ("open_meteo",),
    "set_city_time": ("twin_memory", "weather_history"),
    "geocode": ("geocoding",),
    "find_places": ("openstreetmap", "overture"),
    "locate_web_places": ("web_search", "geocoding", "openstreetmap", "overture"),
    "plan_route": ("valhalla", "openstreetmap", "overture"),
    "reachable_area": ("valhalla", "openstreetmap", "overture"),
    "find_dangerous_buildings": ("registers", "dls"),
    "get_buildings_3d": ("dls", "dls_lidar"),
    "find_height_changes": ("dls_lidar", "dls"),
    "where_am_i": ("dls", "registers", "geocoding"),
    "query_history": ("twin_memory", "smart_nicosia"),
    "run_sql": ("twin_memory",),
    "get_buses": ("bus_live", "bus_timetable"),
    "get_departures": ("bus_timetable", "bus_live"),
    "plan_transit": ("bus_timetable", "bus_live", "valhalla", "overture"),
    "get_road_speeds": ("road_speeds",),
    "get_road_reports": ("waze_alerts", "traffic_events", "waze_traffic"),
    "find_parking": ("nap_public_works", "smart_nicosia", "openstreetmap", "twin_memory"),
    "find_chargers": ("nap_chargers",),
    "find_bikes": ("nap_nextbike", "nextbike_live", "nap_bolt", "nap_public_works"),
    "list_incidents": ("twin_memory", "smart_nicosia"),
    "explain_incident": ("twin_memory", "smart_nicosia", "open_meteo", "weather_history"),
    "create_watch": ("smart_nicosia",),
    "sun_and_shade": ("dls",),
    "environment_surface": ("smart_nicosia", "open_meteo"),
    "find_high_places": ("terrain_tiles", "openstreetmap", "dls", "geocoding"),
    "view_from": ("terrain_tiles", "dls", "openstreetmap", "twin_memory"),
    "run_scenario": ("twin_memory", "smart_nicosia"),
    "compare_scenarios": ("twin_memory",),
    # The street rules (chatbot/tools/streets.py).
    "get_speed_limits": ("speed_limits", "openstreetmap"),
    "find_slow_zones": ("slow_zones", "speed_limits", "openstreetmap"),
    "find_crossings": ("pedestrian_crossings", "traffic_signals", "speed_limits", "openstreetmap", "overture"),
    "get_cycle_network": ("cycleways", "openstreetmap", "speed_limits"),
    "get_bus_lanes": ("bus_lanes",),
    "find_enforcement_cameras": ("enforcement_cameras", "traffic_signals", "speed_limits"),
    "measured_stations": ("met_stations", "eea_air", "twin_memory", "open_meteo"),
    "compare_with_reference": ("smart_nicosia", "eea_air", "met_stations", "twin_memory"),
    "get_grid": ("tso_grid", "oil_co2", "twin_memory", "openstreetmap"),
    "get_hazards": ("emsc", "meteoalarm", "effis", "geoboundaries", "twin_memory"),
    # The weather forecast over Cyprus (chatbot/tools/forecast.py).
    "forecast_map": ("open_meteo_bucket", "cyprus_places", "model_ecmwf_ifs", "model_meteofrance_arpege_europe", "model_dwd_icon_eu_native", "model_ncep_gfs013",
                     "model_dom_wrf",
                     "model_dwd_ewam", "model_meteofrance_wave", "model_meteofrance_sea_surface_temperature",
                     "model_cams_europe", "model_cams_global"),
    "forecast_at": ("open_meteo", "open_meteo_marine", "ioc_sea_level", "open_meteo_air", "cyprus_places", "terrain_tiles",
                    "model_ecmwf_ifs", "model_meteofrance_arpege_europe", "model_dwd_icon_eu_native", "model_ncep_gfs013"),
    "get_snow": ("met_stations", "twin_memory", "open_meteo_bucket", "model_ecmwf_ifs", "terrain_tiles",
                 "cyprus_places", "open_meteo"),
    "forecast_vs_measured": ("met_stations", "twin_memory", "open_meteo_previous_runs",
                             "model_ecmwf_ifs", "model_meteofrance_arpege_europe", "model_dwd_icon_eu_native", "model_ncep_gfs013"),
    # The sky from space (chatbot/tools/satellite.py).
    "satellite_map": ("eumetsat_view", "cyprus_places"),
    "whats_on_tonight": ("duty_pharmacies", "dls_addresses", "visit_cyprus", "openstreetmap"),
    "get_sky": ("flightradar24", "adsb_lol", "celestrak_iss", "twin_memory"),
    "get_its_infrastructure": ("cynap_its", "swarco_traffic"),
    "heat_exposure": ("landsat_lst", "kontur_population", "overture_base", "dls"),
    "accessibility_15min": ("openstreetmap", "overture", "overture_base", "bus_timetable", "cynap_gradients", "kontur_population"),
    "population_reach": ("kontur_population", "overture_base"),
    "geodesic_buffer": ("geocoding", "openstreetmap", "overture"),
    "search_accommodation": ("trivago_mcp", "stayker_mcp", "booking_mcp", "openstreetmap", "overture"),
    "get_accommodation_details": ("stayker_mcp", "trivago_mcp"),
    "get_accommodation_price_trends": ("trivago_mcp",),
    # Webcams around Cyprus (chatbot/tools/webcams.py).
    "find_webcams": ("windy_webcams", "kitas_weather", "cyprus_ski_club", "skicyprus", "webcam_inventory",
                     "cyprus_places", "terrain_tiles"),
}

_tool: ContextVar[str | None] = ContextVar("source_tool", default=None)


@contextmanager
def during(tool: str) -> Iterator[None]:
    """Run a tool's handler: what it stores is tagged with the tool's sources."""
    token = _tool.set(tool)
    try:
        yield
    finally:
        _tool.reset(token)


def current() -> list[str]:
    """The sources of the tool running now (none outside a tool)."""
    return list(TOOL_SOURCES.get(_tool.get() or "", ()))


def known(ids: list[str] | tuple[str, ...] | None) -> list[str]:
    """The ids that name a source, in order, once each."""
    return [i for i in dict.fromkeys(ids or ()) if i in BY_ID]
