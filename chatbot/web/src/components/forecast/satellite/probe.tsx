/* A click or tap on the map while the satellite is on show reads the point: the cloud the
   infrared sees there (the opacity the map draws, in words and as a number) and the nearest
   flashes in the 30 minutes up to the moment, from /api/satellite/point, with one action: the
   spot forecast for the point. The card sits beside the point, never on its name; Esc closes it
   and gives the keyboard back to the map. */
import { MapPinnedIcon, XIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { forecastId } from "@/components/forecast/probe"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { fmtMoment, fmtTime, useClock } from "@/lib/clock"
import { KINDS } from "@/lib/entities"
import { useSatellite, type SatProbe } from "@/lib/forecast/satellite/store"
import { useGeometry } from "@/lib/geometry"
import { inspect } from "@/lib/inspector"
import { getMap } from "@/lib/map/engine"

const W = 252

let abort: AbortController | null = null

export function openSatProbe(at: [number, number], focus: boolean) {
  const c = useClock.getState()
  const moment = c.at ?? c.now
  const base: SatProbe = { at, moment, focus, status: "loading", cloud: null, cloudAt: null, lightning: null, lightningTo: null, error: null }
  useSatellite.setState({ probe: base })
  abort?.abort()
  const ac = (abort = new AbortController())
  const q = new URLSearchParams({ lat: at[1].toFixed(5), lon: at[0].toFixed(5), at: new Date(moment).toISOString().slice(0, 16) + "Z" })
  fetch(`/api/satellite/point?${q}`, { signal: ac.signal })
    .then(async (r) => {
      const b = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(typeof b.error === "string" ? b.error : `The twin's server answered ${r.status}`)
      if (useSatellite.getState().probe?.at !== at) return
      const ir = b.infrared ?? {}, li = b.lightning ?? {}
      useSatellite.setState({
        probe: {
          ...base, status: "ready",
          cloud: typeof ir.cloud === "number" ? ir.cloud : null, cloudAt: typeof ir.at === "number" ? ir.at * 1000 : null,
          lightning: li.nearest ? { km: li.nearest.km, t: li.nearest.t * 1000, strength: li.nearest.strength } : null,
          lightningTo: typeof li.to === "number" ? li.to * 1000 : null,
          error: ir.error ?? null,
        },
      })
    })
    .catch((e) => {
      if (ac.signal.aborted || useSatellite.getState().probe?.at !== at) return
      useSatellite.setState({ probe: { ...base, status: "error", error: (e as Error).message } })
    })
}

export function closeSatProbe() {
  abort?.abort()
  useSatellite.setState({ probe: null })
}

const sky = (c: number) => (c < 0.15 ? "Clear" : c < 0.45 ? "Thin or broken cloud" : c < 0.8 ? "Cloud" : "Thick, cold cloud")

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

export function SatelliteProbe() {
  const probe = useSatellite((s) => s.probe)
  const g = useGeometry()
  const p = useScreenPoint(probe?.at ?? null)
  const heading = useRef<HTMLHeadingElement>(null)
  const moment = useClock((s) => s.at ?? s.now)

  useEffect(() => {
    const pr = useSatellite.getState().probe
    if (pr && Math.abs(pr.moment - moment) > 60e3) openSatProbe(pr.at, false)
  }, [moment])
  useEffect(() => { if (probe?.focus) heading.current?.focus({ preventScroll: true }) }, [probe?.at, probe?.focus])
  const open = !!probe
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return
      const a = document.activeElement
      if (a && a !== document.body && !a.classList.contains("maplibregl-canvas")) return
      e.preventDefault()
      closeSatProbe()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [open])

  if (!probe || !p) return null
  const map = getMap()
  const vw = map?.getContainer().clientWidth ?? window.innerWidth
  const pad = map?.getPadding() ?? { left: 0, right: 0, top: 0, bottom: 0 }
  const leftSide = p.x + 18 + W > vw - (pad.right ?? 0) - 8
  const style = g.desktop
    ? { left: leftSide ? p.x - 18 - W : p.x + 18, top: Math.max((pad.top ?? 0) + 8, p.y - 28), width: W }
    : { left: 8, right: 8, bottom: g.sheetH + 76 }
  const close = () => {
    closeSatProbe()
    document.querySelector<HTMLElement>(".maplibregl-canvas")?.focus({ preventScroll: true })
  }
  const [lon, lat] = probe.at
  return (
    <>
      <span aria-hidden="true" className="pointer-events-none absolute z-20 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-sodium bg-night/40 shadow-[0_0_0_2px_rgb(14_24_40/0.7)]" style={{ left: p.x, top: p.y }} />
      <div
        role="region" aria-labelledby="satellite-probe-title" data-satellite-probe
        className="panel-float pointer-events-auto absolute z-30 flex flex-col gap-2 rounded-xl p-3 motion-safe:animate-in motion-safe:fade-in-0"
        style={style}
        onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close() } }}
      >
        <div className="flex items-start gap-2">
          <h3 ref={heading} id="satellite-probe-title" tabIndex={-1} className="min-w-0 flex-1 text-[13px] leading-snug font-semibold outline-none">
            From space, here
            <span className="block text-[12px] font-normal text-muted-foreground">{fmtMoment(probe.moment)}</span>
          </h3>
          <Button variant="ghost" size="icon-xs" aria-label="Close the reading" onClick={close}><XIcon /></Button>
        </div>
        <div aria-live="polite" className="flex flex-col gap-1">
          {probe.status === "loading" ? (
            <Skeleton className="h-7 w-36" />
          ) : probe.status === "error" ? (
            <p className="text-[12.5px] leading-snug text-muted-foreground">Couldn't read the satellite here: {probe.error}.</p>
          ) : (
            <>
              {probe.cloud !== null ? (
                <p className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-[15px] font-semibold">{sky(probe.cloud)}</span>
                  <span className="font-readout text-[12.5px] text-muted-foreground tabular-nums">{probe.cloud.toFixed(2)} on 0 to 1</span>
                </p>
              ) : (
                <p className="text-[12.5px] text-muted-foreground">{probe.error ?? "The infrared has no picture here"}.</p>
              )}
              {probe.cloudAt !== null && <p className="text-[12px] text-muted-foreground">As the infrared saw it at {fmtTime(probe.cloudAt)}</p>}
              <p className="text-[12.5px] leading-snug text-muted-foreground">
                {probe.lightning
                  ? `Lightning ${probe.lightning.km < 1 ? "here" : `${Math.round(probe.lightning.km)} km away`} at ${fmtTime(probe.lightning.t)}, ${probe.lightning.strength}`
                  : probe.lightningTo !== null ? `No lightning seen in the 30 minutes to ${fmtTime(probe.lightningTo)}` : null}
              </p>
            </>
          )}
        </div>
        {!!KINDS.forecast && (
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
