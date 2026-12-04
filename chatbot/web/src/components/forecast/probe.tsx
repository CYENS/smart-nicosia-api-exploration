/* The probe: a click or tap on the map in the Weather workspace shows the open layer's value
   there at the clock's moment, the wind, and the nearest weather station with its distance and
   age, with one action: open the spot forecast (when the spot forecast is on the page). The card
   sits beside the point, not on it, so it never covers the place name under it; a ring marks
   the point. The number comes from the server's point forecast; while it is on its way the map's
   own grid stands in, and says so. Esc closes it and gives the keyboard back to the map. */
import { MapPinnedIcon, XIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { useUnit } from "@/components/forecast/parts"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { fmtMoment, useClock } from "@/lib/clock"
import { KINDS } from "@/lib/entities"
import { closeProbe, openProbe } from "@/lib/forecast/map"
import { legendBoxes, rampFor } from "@/lib/forecast/ramps"
import { useForecast, useShown } from "@/lib/forecast/store"
import { BEAUFORT_NAMES, beaufort, compassPoint, fmtWithUnit } from "@/lib/forecast/units"
import { useGeometry } from "@/lib/geometry"
import { inspect } from "@/lib/inspector"
import { getMap } from "@/lib/map/engine"

const W = 252

// A point's spot forecast id, as the server writes it: latitude then longitude, five decimals.
export function forecastId(lat: number, lon: number) {
  return `fc-${lat.toFixed(5)}-${lon.toFixed(5)}`
}

// Where a point is on screen, again whenever the map moves.
function useScreenPoint(at: [number, number] | null) {
  const [, setTick] = useState(0)
  useEffect(() => {
    const map = getMap()
    if (!map || !at) return
    const bump = () => setTick((n) => n + 1)
    map.on("move", bump)
    map.on("resize", bump)
    return () => { map.off("move", bump); map.off("resize", bump) }
  }, [at])
  const map = getMap()
  if (!map || !at) return null
  const q = map.project(at)
  return { x: q.x, y: q.y }
}

function minutesAgo(m: number | null) {
  if (m === null) return null
  if (m < 2) return "just now"
  if (m < 60) return `${Math.round(m)} minutes ago`
  return `${Math.round(m / 60)} hours ago`
}

export function ForecastProbe() {
  const probe = useForecast((s) => s.probe)
  const sh = useShown()
  const unit = useUnit(sh)
  const speedUnit = useForecast((s) => s.speedUnit)
  const g = useGeometry()
  const p = useScreenPoint(probe?.at ?? null)
  const card = useRef<HTMLDivElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const at = useClock((s) => s.at)
  const now = useClock((s) => s.now)
  const moment = at ?? now

  // The clock moved: ask again at the same point.
  useEffect(() => {
    const pr = useForecast.getState().probe
    if (pr && Math.abs(pr.moment - moment) > 60e3) openProbe(pr.at)
  }, [moment])
  // A new layer: read the same point for it.
  useEffect(() => {
    const pr = useForecast.getState().probe
    if (pr) openProbe(pr.at)
  }, [sh?.option.id, sh?.layer.id, sh?.model?.id])
  useEffect(() => {
    if (probe?.focus) heading.current?.focus({ preventScroll: true })
  }, [probe?.at, probe?.focus])
  // Esc on the map (the keyboard is on its canvas after a click) closes the reading too.
  const open = !!probe
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return
      const a = document.activeElement
      if (a && a !== document.body && !a.classList.contains("maplibregl-canvas")) return
      e.preventDefault()
      closeProbe()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [open])

  if (!probe || !p || !sh) return null
  const map = getMap()
  const el = map?.getContainer()
  const vw = el?.clientWidth ?? window.innerWidth
  const pad = map?.getPadding() ?? { left: 0, right: 0, top: 0, bottom: 0 }
  const rightEdge = vw - (pad.right ?? 0)
  const leftSide = p.x + 18 + W > rightEdge - 8
  const left = g.desktop ? (leftSide ? p.x - 18 - W : p.x + 18) : 8
  const top = g.desktop ? Math.max((pad.top ?? 0) + 8, p.y - 28) : undefined
  // On a phone the card sits over the sheet's top edge, above the legend's strip.
  const style = g.desktop ? { left, top, width: W } : { left: 8, right: 8, bottom: g.sheetH + 76 }

  const close = () => {
    closeProbe()
    document.querySelector<HTMLElement>(".maplibregl-canvas")?.focus({ preventScroll: true })
  }
  const value = probe.value
  const ramp = rampFor(sh.option.ramp)
  const band = value !== null && ramp.bands
    ? (() => {
      const boxes = legendBoxes(ramp)
      const i = boxes.map((b) => b.v).filter((v) => v <= value).length - 1
      return i < 0 ? (sh.option.ramp === "uv" ? "Low" : "Good") : boxes[i].band
    })()
    : null
  const readout = value === null ? null : fmtWithUnit(value, unit, { fine: true })
  const force = sh.option.quantity === "speed" && value !== null ? BEAUFORT_NAMES[beaufort(value)] : null
  const canOpen = !!KINDS.forecast
  const [lon, lat] = probe.at

  return (
    <>
      <span aria-hidden="true" className="pointer-events-none absolute z-20 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-sodium bg-night/40 shadow-[0_0_0_2px_rgb(14_24_40/0.7)]" style={{ left: p.x, top: p.y }} />
      <div
        ref={card}
        data-forecast-probe
        role="region"
        aria-labelledby="forecast-probe-title"
        className="panel-float pointer-events-auto absolute z-30 flex flex-col gap-2 rounded-xl p-3 motion-safe:animate-in motion-safe:fade-in-0"
        style={style}
        onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close() } }}
      >
        <div className="flex items-start gap-2">
          <h3 ref={heading} id="forecast-probe-title" tabIndex={-1} className="min-w-0 flex-1 text-[13px] leading-snug font-semibold outline-none">
            {sh.option.title}
            <span className="block text-[12px] font-normal text-muted-foreground">
              {fmtMoment(probe.moment)}{sh.model ? `, ${sh.model.short}` : ""}
            </span>
          </h3>
          <Button variant="ghost" size="icon-xs" aria-label="Close the reading" onClick={close}><XIcon /></Button>
        </div>
        <div aria-live="polite" className="flex flex-col gap-1">
          {probe.status === "loading" && value === null ? (
            <Skeleton className="h-7 w-28" />
          ) : probe.status === "error" ? (
            <p className="text-[12.5px] leading-snug text-muted-foreground">Couldn't read the forecast here: {probe.error}.</p>
          ) : value === null ? (
            <p className="text-[12.5px] leading-snug text-muted-foreground">The model says nothing here{sh.option.sea ? ": this layer is for the sea" : ""}.</p>
          ) : (
            <p className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-readout text-[24px] leading-none font-semibold tabular-nums">{readout}</span>
              {band && <span className="text-[12.5px] text-muted-foreground">{band}</span>}
              {force && unit !== "bft" && <span className="text-[12.5px] text-muted-foreground">{force.toLowerCase()}</span>}
            </p>
          )}
          {sh.layer.id === "wind" && probe.wind?.from !== null && probe.wind?.from !== undefined && (
            <p className="text-[12.5px] text-muted-foreground">From the {compassPoint(probe.wind.from)}</p>
          )}
          {sh.layer.id !== "wind" && probe.wind && (
            <p className="text-[12.5px] text-muted-foreground">
              Wind {fmtWithUnit(probe.wind.speed, speedUnit, { fine: true })}
              {probe.wind.from !== null ? ` from the ${compassPoint(probe.wind.from)}` : ""}
            </p>
          )}
          {probe.station && (
            <p className="text-[12.5px] leading-snug text-muted-foreground">
              Nearest station: {probe.station.name}, {probe.station.km < 1 ? "under 1" : Math.round(probe.station.km)} km
              {probe.station.ageMin !== null ? `, ${minutesAgo(probe.station.ageMin)}` : ""}
              {probe.station.reading ? `: ${probe.station.reading} measured` : ""}
            </p>
          )}
          {probe.status === "ready" && value !== null && !probe.exact && (
            <p className="text-[11.5px] text-muted-foreground">Read off the map's grid; the exact figure didn't come.</p>
          )}
        </div>
        {canOpen && (
          <Button variant="outline" size="sm" className="self-start"
            onClick={(e) => inspect({ id: forecastId(lat, lon), at: probe.at }, { fly: false, focus: true, opener: e.currentTarget })}>
            <MapPinnedIcon data-icon="inline-start" />
            Forecast for this point
          </Button>
        )}
      </div>
    </>
  )
}
