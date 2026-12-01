/* Vega-Lite charts on the stage: the console theme, and the wiring that links a chart to the
   map (hovering a row highlights its device) and to time (a rule at "now" or the time-lapse). */
import type { Result } from "vega-embed"

import { useClock } from "@/lib/clock"
import {
  hoverTime, linkHover, registerChart, registerTimeChart, scrubInstant, unregisterView, SODIUM,
  type ChartLink,
} from "@/lib/map/engine"
import { createWheelStepper, nearestInstant, parsePlotInstant, stepInstant } from "@/lib/plot-time"

/* eslint-disable @typescript-eslint/no-explicit-any */
const INK = "#e4ebf4"
const MUTED = "#8798b0"
const SANS = "Sofia Sans Variable"
const CONDENSED = "Sofia Sans Condensed Variable"
const GRID = "rgba(138,160,190,0.14)"
const DOMAIN = "rgba(138,160,190,0.34)"

// Series colours tuned for the night console: sodium leads, the rest stay clear of it.
export const CATEGORICAL = ["#ffae45", "#6cb4ff", "#6fdcbf", "#ff8a7a", "#c49bff", "#f2d06b", "#5fd0ef", "#ff9ccb", "#a8b5c7", "#7fd18a"]

// Room above the plot for a scrubber's flag (the time and value at the moment on show).
const FLAG_ROOM = 18

function config(height: number, flag: boolean) {
  return {
    background: null,
    font: SANS,
    padding: { left: 2, right: 8, top: 6 + (flag ? FLAG_ROOM : 0), bottom: 2 },
    view: { stroke: null, continuousHeight: height },
    axis: {
      labelColor: MUTED, labelFont: CONDENSED, labelFontSize: 12, labelPadding: 4,
      titleColor: "#aebbcc", titleFont: SANS, titleFontSize: 12, titleFontWeight: 500, titlePadding: 8,
      gridColor: GRID, domainColor: DOMAIN, tickColor: DOMAIN,
    },
    legend: {
      labelColor: "#c3cedb", labelFont: CONDENSED, labelFontSize: 12,
      titleColor: MUTED, titleFont: SANS, titleFontSize: 11.5, titleFontWeight: 500,
    },
    header: { labelColor: "#c3cedb", titleColor: MUTED, labelFont: SANS },
    title: { color: INK, subtitleColor: MUTED, font: SANS, fontWeight: 600, fontSize: 14, anchor: "start" },
    range: { category: CATEGORICAL },
    mark: { color: SODIUM },
    bar: { color: SODIUM, cornerRadiusEnd: 2 },
    line: { color: SODIUM, strokeWidth: 2 },
    area: { color: SODIUM, fillOpacity: 0.28, line: true },
    point: { color: SODIUM, filled: true },
    rule: { color: DOMAIN },
    text: { color: INK, font: CONDENSED },
    arc: { stroke: "#15233a", strokeWidth: 1 },
  }
}

function xEncodingOf(spec: any) {
  const unit = spec.encoding ? spec : (spec.layer || []).find((l: any) => l.encoding?.x)
  return unit?.encoding?.x || {}
}

function xScale(view: any) {
  try { return view.scale("x") } catch { return null }
}

// The pointer's x inside the plot area, or null outside it. Lines and areas have no single
// mark under the pointer, so charts over time work from this position instead.
function pointerX(view: any, event: MouseEvent) {
  const svg = view.container()?.querySelector("svg")
  if (!svg) return null
  const x = event.clientX - svg.getBoundingClientRect().left - view.origin()[0]
  return x >= 0 && x <= view.width() ? x : null
}

// The row under the pointer in a time-lapse chart over frame numbers or frame labels.
function rowAtX(view: any, event: MouseEvent, rows: any[], field: string) {
  const x = pointerX(view, event), scale = xScale(view)
  if (x === null || !scale || !rows.length) return null
  if (typeof scale.invert === "function") {
    const want = +scale.invert(x)
    return rows.reduce((best, r) => (Math.abs(r[field] - want) < Math.abs(best[field] - want) ? r : best), rows[0])
  }
  if (typeof scale.step === "function") {
    const domain = scale.domain()
    const i = Math.floor((x - Math.min(...scale.range())) / scale.step())
    const label = domain[Math.max(0, Math.min(domain.length - 1, i))]
    return rows.find((r) => r[field] === label) || null
  }
  return null
}

function wireChart(view: any, link: ChartLink, spec: any): () => void {
  const c = registerChart(view, link)
  const rows = spec.data?.values || []
  if (link.key === "frame") {
    const field = xEncodingOf(spec).field
    const frames = [...new Set<number>(
      rows.map((r: any) => Number(r?.frame)).filter(Number.isFinite),
    )].sort((a, b) => a - b)
    let curFrame: number | null = frames.length ? frames[0] : null
    const container = view.container() as HTMLElement | null
    if (container) {
      container.style.cursor = "ew-resize"
      container.style.touchAction = "pan-y"
    }
    const jump = (event: MouseEvent, item: any) => {
      const row = ["frame", "label"].includes(field) ? rowAtX(view, event, rows, field) : item?.datum
      if (row && row.frame !== undefined) {
        curFrame = Number(row.frame)
        linkHover("frame", row.frame, c)
      }
    }
    view.addEventListener("pointermove", jump)
    view.addEventListener("pointerdown", jump)
    const onWheel = createWheelStepper((dir) => {
      if (!frames.length) return
      const idx = curFrame === null ? 0 : frames.indexOf(curFrame)
      const nextIdx = Math.max(0, Math.min(frames.length - 1, (idx < 0 ? 0 : idx) + dir))
      curFrame = frames[nextIdx]
      linkHover("frame", curFrame, c)
    })
    container?.addEventListener("wheel", onWheel, { passive: false })
    return () => { container?.removeEventListener("wheel", onWheel) }
  } else {
    view.addEventListener("pointermove", (_: unknown, item: any) => linkHover(link.key, item?.datum?.[link.key] ?? null, c))
    view.addEventListener("pointerout", () => linkHover(link.key, null, c))
  }
  return () => {}
}

function wireTimeChart(view: any, spec: any, field: string): () => void {
  const toMs = (v: unknown) => (typeof v === "number" ? v : Date.parse(String(v)))
  const rawValues = spec.data?.values || []
  const byWall = new Map<number, { wall: number; instant: number }>()
  for (const r of rawValues) {
    const wall = toMs(r?.[field])
    const instant = parsePlotInstant(r?.[field])
    if (Number.isFinite(wall) && instant !== null && !byWall.has(wall)) {
      byWall.set(wall, { wall, instant })
    }
  }
  const pts = [...byWall.values()].sort((a, b) => a.instant - b.instant)
  if (!pts.length) return () => {}
  const times = pts.map((p) => p.wall)
  const instants = pts.map((p) => p.instant)
  let step = Infinity
  for (let i = 1; i < times.length; i++) if (times[i] > times[i - 1]) step = Math.min(step, times[i] - times[i - 1])
  if (!Number.isFinite(step)) step = 3600e3
  // The last row covers one step (an hourly bucket, a day), so the rule may sit inside it.
  registerTimeChart(view, times[0], times[times.length - 1] + step)
  // A time unit without the date (e.g. hour of day) has no single moment.
  const unit = xEncodingOf(spec).timeUnit
  if (unit && !/^yearmonthdate/.test(String(unit.unit ?? unit))) return () => {}

  const container = view.container() as HTMLElement | null
  if (container) {
    container.style.cursor = "ew-resize"
    container.style.touchAction = "pan-y"
  }
  const nearestAt = (event: MouseEvent) => {
    const x = pointerX(view, event), scale = xScale(view)
    if (x === null || typeof scale?.invert !== "function") return null
    const want = +scale.invert(x)
    return pts.reduce((best, p) => (Math.abs(p.wall - want) < Math.abs(best.wall - want) ? p : best), pts[0])
  }

  let dragging = false
  let futureCursor: number | null = null
  const onDown = (event: MouseEvent) => {
    const p = nearestAt(event)
    if (!p) return
    dragging = true
    futureCursor = p.instant
    scrubInstant(p.instant)
  }
  const onMove = (event: MouseEvent) => {
    const p = nearestAt(event)
    if (!p) return
    if (dragging) {
      futureCursor = p.instant
      scrubInstant(p.instant)
    } else {
      hoverTime(p.wall)
    }
  }
  const onUp = () => { dragging = false }
  const onLeave = () => { if (!dragging) hoverTime(null) }
  const onWheel = createWheelStepper((dir) => {
    const clockAt = useClock.getState().at
    const next = stepInstant(instants, clockAt, dir, useClock.getState().now)
    if (next !== null) {
      scrubInstant(next)
      return
    }
    // Forecast-only chart (all points in the future): step the visual cursor smoothly anyway.
    const cur = futureCursor !== null ? nearestInstant(instants, futureCursor) : instants[0]
    const idx = instants.indexOf(cur)
    const picked = instants[Math.max(0, Math.min(instants.length - 1, idx + dir))]
    futureCursor = picked
    scrubInstant(picked)
  })

  view.addEventListener("pointerdown", onDown)
  view.addEventListener("pointermove", onMove)
  window.addEventListener("pointerup", onUp)
  window.addEventListener("pointercancel", onUp)
  container?.addEventListener("mouseleave", onLeave)
  container?.addEventListener("wheel", onWheel, { passive: false })

  return () => {
    window.removeEventListener("pointerup", onUp)
    window.removeEventListener("pointercancel", onUp)
    container?.removeEventListener("mouseleave", onLeave)
    container?.removeEventListener("wheel", onWheel)
  }
}

export type ChartPayload = {
  title: string; spec: any; link?: ChartLink | null; time_field?: string | null
  scrub?: boolean // has a flag above the plot at the moment on show
  sources?: string[] // where its rows come from (lib/sources.ts)
}

// Draw a chart into `el`; returns a function that takes it down again.
export async function drawChart(el: HTMLElement, chart: ChartPayload, height: number): Promise<() => void> {
  const { default: embed } = await import("vega-embed") // Vega loads with the first chart
  const res: Result = await embed(el, chart.spec, {
    actions: { export: true, source: false, compiled: false, editor: false },
    renderer: "svg",
    config: config(height - (chart.scrub ? FLAG_ROOM : 0), Boolean(chart.scrub)) as any,
    tooltip: { theme: "dark" },
  })
  const view = res.view
  const cleanups: (() => void)[] = []
  if (chart.link) cleanups.push(wireChart(view, chart.link, chart.spec))
  if (chart.time_field) cleanups.push(wireTimeChart(view, chart.spec, chart.time_field))
  return () => {
    for (const fn of cleanups) fn()
    unregisterView(view)
    res.finalize()
  }
}
