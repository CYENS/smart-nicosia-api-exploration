/* From the spot to the map: "Show on the map" opens the Weather workspace on the layer that
   matches the row the reader was last on (the wind when none), leaves the clock where it is, and
   once the field is drawn reads the spot with the workspace's probe, whose "Forecast for this
   point" comes back. */
import type { LayerId } from "@/lib/forecast/layers"
import { openProbe } from "@/lib/forecast/map"
import { useSpotChoices } from "@/lib/forecast/spot/store"
import type { RowKind } from "@/lib/forecast/spot/table"
import { setLayer, setOption, setProbe, useForecast } from "@/lib/forecast/store"
import { openWeather } from "@/lib/forecast/workspace"
import { closeInspector } from "@/lib/inspector"

// Each row's layer and option on the map.
export const ROW_LAYER: Record<RowKind, [LayerId, string]> = {
  arrow: ["wind", "10m"], wind: ["wind", "10m"], gust: ["wind", "gusts"],
  temp: ["temperature", "air"], feels: ["temperature", "feels"], water: ["sea_temp", "surface"],
  sky: ["clouds", "total"], clouds: ["clouds", "total"], rain: ["rain", "rate"], chance: ["rain", "rate"], snow: ["rain", "rate"],
  waves: ["waves", "all"], wave_hp: ["waves", "all"], swell: ["waves", "swell"],
  uv: ["air", "uv"], dust: ["air", "dust"], pm10: ["air", "pm10"],
  sun: ["wind", "10m"], moon: ["wind", "10m"],
  kite: ["wind", "10m"], breeze: ["wind", "10m"], tide: ["waves", "all"], cmp: ["wind", "10m"],
}

let pending: (() => void) | null = null

export function layerForRow(row: RowKind | null): [LayerId, string] {
  return row ? ROW_LAYER[row] : ["wind", "10m"]
}

// Whether the probe could read the field: before the field is drawn it says to choose a layer.
function probed(lat: number, lon: number) {
  openProbe([lon, lat], { focus: true })
  const p = useForecast.getState().probe
  const ok = !(p?.status === "error" && /choose a layer/i.test(p.error ?? ""))
  if (!ok) setProbe(null) // not yet: no card saying so
  return ok
}

export function showSpotOnMap(lat: number, lon: number) {
  const [layer, option] = layerForRow(useSpotChoices.getState().lastRow)
  setLayer(layer)
  setOption(layer, option)
  closeInspector({ returnFocus: false })
  openWeather()
  // Read the spot with the probe once the field is drawn (or give up after a while: the map shows
  // the layer either way).
  pending?.()
  let tries = 0
  const timer = window.setInterval(() => {
    tries += 1
    const f = useForecast.getState().field.status
    if ((f === "ready" || f === "outside") && probed(lat, lon)) stop()
    else if (f === "missing" || f === "error" || tries > 80) stop()
  }, 250)
  const stop = () => {
    window.clearInterval(timer)
    pending = null
  }
  pending = stop
}
