/* The Weather workspace's layers, first wave, in the order the list shows them. Each layer has
   sub options (Wind: 10 m, gusts, 100 m), and each option names the server's variable (the first
   of its candidates the catalogue has), its ramp, the quantity its numbers are in, whether it is
   for the sea only or corrected for the height of the ground, and the footnotes honesty needs.
   Pure, for Node's tests. */
import type { RampId } from "./ramps.ts"
import type { Quantity } from "./units.ts"

export type LayerId = "wind" | "temperature" | "rain" | "clouds" | "satellite" | "waves" | "sea_temp" | "air" | "thunder"
export type ModelGroup = "weather" | "marine" | "air"

export type LayerOption = {
  id: string
  label: string // in the inline toggle group: "10 m", "Gusts"
  title: string // the legend's and the probe's heading: "Wind at 10 m"
  vars: string[] // the server's variable, first found wins
  ramp: RampId
  quantity: Quantity
  sea?: boolean // drawn over the sea only
  lapse?: boolean // corrected for the height of the ground
  total?: boolean // added up over the clock's range from the rate's frames
  notes: string[] // the legend's footnotes
}

export type ForecastLayer = {
  id: LayerId
  label: string
  rowLabel: string // the Layers sheet's row, and what the chat's context hears
  hint: string // one muted line under the layer in the list
  group: ModelGroup
  options: LayerOption[]
  // Measured, not forecast (the satellite): drawn by its own module (lib/forecast/measured.ts)
  // instead of the colour field, from frames that come every stepMs, which the clock then steps by.
  measured?: { stepMs: number }
}

const SMOOTH = "Drawn smooth between the model's points."

export const LAYERS: ForecastLayer[] = [
  {
    id: "wind", label: "Wind", rowLabel: "Wind forecast", hint: "Speed at 10 m, gusts, or at 100 m", group: "weather",
    options: [
      { id: "10m", label: "10 m", title: "Wind at 10 m", vars: ["wind10m", "wind_10m", "wind"], ramp: "wind", quantity: "speed", notes: ["The mean wind of the hour, 10 m above the ground.", SMOOTH] },
      { id: "gusts", label: "Gusts", title: "Gusts", vars: ["gust10m", "gusts10m", "wind_gusts_10m", "gusts", "gust"], ramp: "wind", quantity: "speed", notes: ["The strongest gusts of the hour, in the wind's colours so the two compare.", SMOOTH] },
      { id: "100m", label: "100 m", title: "Wind at 100 m", vars: ["wind100m", "wind_100m"], ramp: "wind", quantity: "speed", notes: ["The wind 100 m up: what a drone or a turbine meets.", SMOOTH] },
    ],
  },
  {
    id: "temperature", label: "Temperature", rowLabel: "Temperature forecast", hint: "The air, or how it feels", group: "weather",
    options: [
      { id: "air", label: "Air", title: "Temperature", vars: ["temp2m", "temperature_2m", "t2m", "temperature"], ramp: "temperature", quantity: "temperature", lapse: true, notes: ["Air at 2 m above the ground.", SMOOTH] },
      { id: "feels", label: "Feels like", title: "Feels like", vars: ["feels2m", "apparent2m", "apparent_temperature", "feels_like"], ramp: "temperature", quantity: "temperature", lapse: true, notes: ["How the air feels with the wind, the sun and the humidity.", SMOOTH] },
    ],
  },
  {
    id: "rain", label: "Rain", rowLabel: "Rain forecast", hint: "As it falls, or added up over the clock's range", group: "weather",
    options: [
      { id: "rate", label: "Rate", title: "Rain", vars: ["precip", "precipitation", "rain"], ramp: "rain", quantity: "rain_rate", notes: ["Rain and snow as water, in the hour before.", SMOOTH] },
      { id: "total", label: "Added up", title: "Rain added up", vars: ["precip", "precipitation", "rain"], ramp: "rain_total", quantity: "rain_total", total: true, notes: [SMOOTH] },
    ],
  },
  {
    id: "clouds", label: "Clouds", rowLabel: "Cloud forecast", hint: "All cloud, or low, middle and high", group: "weather",
    options: [
      { id: "total", label: "All", title: "Cloud", vars: ["cloud", "cloud_cover", "clouds"], ramp: "cloud", quantity: "percent", notes: ["The whiter, the more of the sky is covered.", SMOOTH] },
      { id: "low", label: "Low", title: "Low cloud", vars: ["cloud_low", "cloud_cover_low"], ramp: "cloud_low", quantity: "percent", notes: ["Cloud and fog up to about 3 km.", SMOOTH] },
      { id: "mid", label: "Middle", title: "Middle cloud", vars: ["cloud_mid", "cloud_cover_mid"], ramp: "cloud_mid", quantity: "percent", notes: ["Cloud from about 3 to 8 km.", SMOOTH] },
      { id: "high", label: "High", title: "High cloud", vars: ["cloud_high", "cloud_cover_high"], ramp: "cloud_high", quantity: "percent", notes: ["Cloud above about 8 km: thin veils the stars can show through.", SMOOTH] },
    ],
  },
  {
    // The sky from space (lib/forecast/satellite): no variable, ramp or model of its own; the
    // infrared is drawn as the clouds' white, so ramp and quantity name the Clouds layer's.
    id: "satellite", label: "Satellite", rowLabel: "Satellite pictures", hint: "Measured from space, every 10 minutes", group: "weather",
    measured: { stepMs: 10 * 60e3 },
    options: [
      { id: "visible", label: "Visible", title: "Satellite, visible", vars: [], ramp: "cloud", quantity: "percent", notes: ["By day as the eye would see it from space; by night the city lights, with the cloud the infrared sees."] },
      { id: "infrared", label: "Infrared", title: "Satellite, infrared", vars: [], ramp: "cloud", quantity: "percent", notes: ["Cloud by the cold of its top, day and night alike: the colder and higher, the whiter."] },
    ],
  },
  {
    id: "waves", label: "Waves", rowLabel: "Wave forecast", hint: "All waves, the swell, or the wind's own", group: "marine",
    options: [
      { id: "all", label: "All", title: "Waves", vars: ["waves", "wave_height", "swh"], ramp: "waves", quantity: "height", sea: true, notes: ["Significant height: the mean of the highest third of the waves.", "Waves are modelled offshore; bays and harbours are calmer."] },
      { id: "swell", label: "Swell", title: "Swell", vars: ["swell", "swell_wave_height", "swell_height"], ramp: "waves", quantity: "height", sea: true, notes: ["Long waves from far away, raised by wind elsewhere.", "Waves are modelled offshore; bays and harbours are calmer."] },
      { id: "wind", label: "Wind waves", title: "Wind waves", vars: ["wind_waves", "wind_wave_height", "windsea"], ramp: "waves", quantity: "height", sea: true, notes: ["Short waves raised by the wind here and now.", "Waves are modelled offshore; bays and harbours are calmer."] },
    ],
  },
  {
    id: "sea_temp", label: "Sea temperature", rowLabel: "Sea temperature forecast", hint: "At the surface", group: "marine",
    options: [
      { id: "surface", label: "Surface", title: "Sea temperature", vars: ["sst", "sea_surface_temperature", "sea_temp"], ramp: "sea_temp", quantity: "temperature", sea: true, notes: ["The water at the surface, offshore.", SMOOTH] },
    ],
  },
  {
    id: "air", label: "Air", rowLabel: "Air quality forecast", hint: "Particles, dust and the sun's UV", group: "air",
    options: [
      { id: "pm2_5", label: "PM2.5", title: "PM2.5", vars: ["pm2_5", "pm25"], ramp: "pm2_5", quantity: "concentration", notes: ["Fine particles, in the European Air Quality Index's bands (EEA, 2024). Clear where the air is good.", SMOOTH] },
      { id: "pm10", label: "PM10", title: "PM10", vars: ["pm10"], ramp: "pm10", quantity: "concentration", notes: ["Coarse particles, in the European Air Quality Index's bands (EEA, 2024). Clear where the air is good.", SMOOTH] },
      { id: "dust", label: "Dust", title: "Dust", vars: ["dust"], ramp: "dust", quantity: "concentration", notes: ["Desert dust near the ground, most of it from the Sahara.", SMOOTH] },
      { id: "uv", label: "UV", title: "UV index", vars: ["uv", "uv_index"], ramp: "uv", quantity: "uv", notes: ["The sun's burning strength under the forecast cloud, in the WHO's bands.", SMOOTH] },
    ],
  },
  {
    id: "thunder", label: "Thunder", rowLabel: "Thunderstorm forecast", hint: "Energy for storms (CAPE)", group: "weather",
    options: [
      { id: "cape", label: "CAPE", title: "Storm energy (CAPE)", vars: ["cape"], ramp: "cape", quantity: "energy", notes: ["Energy a rising parcel of air could gain. Storms also need something to set them off.", SMOOTH] },
    ],
  },
]

export function layerById(id: string | null | undefined) {
  return LAYERS.find((l) => l.id === id) ?? null
}

export function optionOf(layer: ForecastLayer, id: string | null | undefined) {
  return layer.options.find((o) => o.id === id) ?? layer.options[0]
}

// The variable an option draws: the first of its candidates the catalogue has.
export function variableFor<T extends { id: string }>(option: LayerOption, variables: T[]): T | null {
  for (const v of option.vars) {
    const found = variables.find((x) => x.id === v)
    if (found) return found
  }
  return null
}

// Whether an option can be chosen: a forecast option needs a model with its variable (none
// while the catalogue is still on its way); a measured layer's options always can.
export function optionAvailable(layer: ForecastLayer, option: LayerOption, variables: { id: string }[] | null) {
  return !!layer.measured || !variables || !!variableFor(option, variables)
}

// -- what a model has ----------------------------------------------------------------------------

type ModelsOf = { id: string; models: string[] }

// Whether a model lacks an option: the catalogue has the option's variable, and not from it. (An
// option no model has at all isn't the model's lack.)
export function lacksOption(option: LayerOption, variables: ModelsOf[], model: string | null | undefined) {
  if (!model) return false
  const v = variableFor(option, variables)
  return !!v && !v.models.includes(model)
}

// Whether a model lacks every option of a layer that some model has: the layer's row says so
// while that model is chosen, before the reader picks it.
export function lacksLayer(layer: ForecastLayer, variables: ModelsOf[], model: string | null | undefined) {
  const known = layer.options.filter((o) => !!variableFor(o, variables))
  return !!model && known.length > 0 && known.every((o) => lacksOption(o, variables, model))
}

// What a model gives, in words for a sentence: its layers in the list's order, then isobars
// when it has the pressure ("wind, temperature, rain and isobars").
export function modelGives(variables: ModelsOf[], model: string): string[] {
  const out = LAYERS.filter((l) => l.options.some((o) => {
    const v = variableFor(o, variables)
    return !!v && v.models.includes(model)
  })).map((l) => l.label.toLowerCase())
  if (variables.some((v) => v.id === "mslp" && v.models.includes(model))) out.push("isobars")
  return out
}

// "a, b and c"
export function listWords(words: string[]) {
  return words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`
}

// The models known by name, for when the catalogue doesn't say: what it is and its grid.
export const MODEL_NAMES: Record<string, { name: string; grid: string; group: ModelGroup }> = {
  ecmwf_ifs: { name: "ECMWF IFS", grid: "9 km", group: "weather" },
  meteofrance_arpege_europe: { name: "ARPEGE", grid: "10 km", group: "weather" },
  dwd_icon_eu_native: { name: "ICON-EU", grid: "7 km", group: "weather" },
  ncep_gfs013: { name: "GFS", grid: "13 km", group: "weather" },
  dom_wrf: { name: "Cyprus Department of Meteorology WRF", grid: "2.5 km", group: "weather" },
  meteofrance_sea_surface_temperature: { name: "Météo-France", grid: "9 km", group: "marine" },
  ecmwf_ifs04: { name: "ECMWF IFS", grid: "44 km", group: "weather" },
  ecmwf_ifs025: { name: "ECMWF IFS", grid: "25 km", group: "weather" },
  ecmwf_aifs025: { name: "ECMWF AIFS", grid: "25 km", group: "weather" },
  arpege_europe: { name: "ARPEGE", grid: "10 km", group: "weather" },
  icon_eu: { name: "ICON-EU", grid: "6 km", group: "weather" },
  icon_global: { name: "ICON", grid: "13 km", group: "weather" },
  gfs: { name: "GFS", grid: "13 km", group: "weather" },
  gfs013: { name: "GFS", grid: "13 km", group: "weather" },
  gfs025: { name: "GFS", grid: "25 km", group: "weather" },
  ewam: { name: "DWD EWAM", grid: "5 km", group: "marine" },
  dwd_ewam: { name: "DWD EWAM", grid: "5 km", group: "marine" },
  mfwam: { name: "Météo-France MFWAM", grid: "8 km", group: "marine" },
  meteofrance_wave: { name: "Météo-France MFWAM", grid: "8 km", group: "marine" },
  cams_europe: { name: "CAMS Europe", grid: "11 km", group: "air" },
  cams_global: { name: "CAMS global", grid: "44 km", group: "air" },
}

// The grid in km, from a label such as "9 km" (for "the nearest model").
export function gridKm(grid: string | null | undefined) {
  const m = /([\d.]+)\s*km/.exec(grid ?? "")
  return m ? Number(m[1]) : null
}
