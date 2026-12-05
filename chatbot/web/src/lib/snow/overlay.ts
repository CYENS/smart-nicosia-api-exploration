/* "Falling snow" in the Weather workspace: an overlay (lib/forecast/overlays.ts) that lets the
   flakes fall where the snow rule says snow falls, at the workspace's moment and from the field's
   model when it is a weather model (the default model otherwise). It starts on while the run on
   show snows somewhere on the island (the server's /api/snow/run), the way the freezing line
   starts on while the run freezes somewhere. "Weather on the map" off takes the flakes away here
   too; the switch's hint says so. */
import { snowfallByDefault } from "@/lib/snow/mask"
import { setWorkspaceSnow, snowAnswerAt } from "@/lib/snow/store"
import { refreshForecastOverlays, registerForecastOverlay, setOverlayHint, setOverlayLegend, type OverlayContext } from "@/lib/forecast/overlays"
import { shown, useForecast } from "@/lib/forecast/store"
import { useWeatherMap } from "@/lib/weather/map"

// The weather models that have what the snow rule reads (temperature, dew point and rain).
const SNOW_MODELS = new Set(["ecmwf_ifs", "meteofrance_arpege_europe", "dwd_icon_eu_native", "ncep_gfs013"])
const ID = "snowfall"

function runOnShow() {
  const s = useForecast.getState()
  const sh = s.catalog ? shown(s) : null
  const m = sh?.model && SNOW_MODELS.has(sh.model.id) ? sh.model : null
  return { model: m?.id ?? null, run: m?.runKey || null, key: m ? `${m.id}:${m.runKey}` : "default" }
}

// -- the default: on while the run snows somewhere ------------------------------------------------

const snows = new Map<string, boolean>()
const asking = new Set<string>()

export function snowfallOnByDefault() {
  const r = runOnShow()
  return snowfallByDefault({ snows: snows.get(r.key) })
}

function askRun() {
  const r = runOnShow()
  if (snows.has(r.key) || asking.has(r.key)) return
  asking.add(r.key)
  const q = new URLSearchParams()
  if (r.model) q.set("model", r.model)
  if (r.run) q.set("run", r.run)
  void fetch(`/api/snow/run?${q}`)
    .then((res) => (res.ok ? res.json() : null))
    .then((body: { snows?: boolean } | null) => {
      if (!body) return
      snows.set(r.key, !!body.snows)
      refreshForecastOverlays()
    })
    .catch(() => {})
    .finally(() => asking.delete(r.key))
}

useForecast.subscribe((s, p) => {
  if (s.open && (s.catalog !== p.catalog || s.layer !== p.layer || s.models !== p.models || s.open !== p.open)) askRun()
})

// -- attached -------------------------------------------------------------------------------------

function attach(ctx: OverlayContext) {
  let alive = true
  const follow = () => {
    const sh = ctx.shown()
    setWorkspaceSnow({ at: ctx.moment(), model: sh.model && SNOW_MODELS.has(sh.model) ? sh.model : null })
  }
  // Each call is numbered: a slow reply for an earlier moment never overwrites a newer one's words.
  let asked = 0
  const words = async () => {
    const mine = ++asked
    const sh = ctx.shown()
    const model = sh.model && SNOW_MODELS.has(sh.model) ? sh.model : null
    if (!useWeatherMap.getState().on) {
      setOverlayHint(ID, "Weather on the map is off: turn it on in Layers to see the flakes")
      setOverlayLegend(ID, null)
      return
    }
    setOverlayHint(ID, null)
    const a = await snowAnswerAt(ctx.moment(), model)
    if (!alive || mine !== asked) return
    if (a?.state === "snowing") {
      const from = a.basis === "measured" ? "measured" : a.model ? `from ${a.model.label}` : null
      setOverlayLegend(ID, `Snow falls${a.snow_line_m ? ` above ${a.snow_line_m.toLocaleString("en-GB")} m` : ""}${from ? `, ${from}` : ""}`)
    } else {
      setOverlayLegend(ID, null)
      setOverlayHint(ID, a?.state === "unknown" ? "Unknown at this hour: no run covers it" : "No snow on the island at this hour")
    }
  }
  follow()
  void words()
  const stop = ctx.onChange((what) => {
    if (what === "moment" || what === "field") { follow(); void words() }
  })
  const stopOn = useWeatherMap.subscribe((s, p) => { if (s.on !== p.on) void words() })
  return () => {
    alive = false
    stop()
    stopOn()
    setWorkspaceSnow(null)
    setOverlayLegend(ID, null)
    setOverlayHint(ID, null)
  }
}

registerForecastOverlay({
  id: ID,
  label: "Falling snow",
  hint: "Flakes where snow is falling",
  order: 26,
  defaultOn: () => snowfallOnByDefault(),
  attach,
})

