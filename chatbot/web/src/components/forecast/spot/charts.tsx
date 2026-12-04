/* The spot's two charts, on the city clock's time line: the meteogram (temperature and dew point,
   rain, the wind with its direction) and the nearest station's measured wind and temperature
   against what was forecast for them. Both register with the map engine's time charts, so the
   moment the rest of the twin shows is drawn here as a dashed sodium line; now is a solid one.
   Tab focuses a chart, Left and Right move its cursor, Enter (or a click) sets the clock there,
   and the readout above says what is under the cursor. Missing data is a gap, never a line. */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react"

import { setAt, useClock, wallMs } from "@/lib/clock"
import { legendBoxes, rampFor } from "@/lib/forecast/ramps"
import { LINE, stepColor } from "@/lib/forecast/spot/ramps"
import { compass, downwind, instantOfWallMs, weekdayOf } from "@/lib/forecast/spot/table"
import type { SpotForecast, Verify } from "@/lib/forecast/spot/types"
import { unitLabel, windText, type WindUnit } from "@/lib/forecast/spot/table"
import { useForecast } from "@/lib/forecast/store"
import { convert } from "@/lib/forecast/units"
import { hoverTime, registerTimeChart, unregisterView } from "@/lib/map/engine"

const INK = "#e4ebf4"
const MUTED = "#8798b0"
const GRID = "rgba(138,160,190,0.16)"
const TEMP = "#ff8a7a"
const DEW = "#6fdcbf"
const SODIUM = "var(--sodium)"
const HOUR = 3600e3
const RAIN_COLOR = LINE.bar

// A wind in the reader's unit for plotting (Beaufort as its force).
function windIn(ms: number | null | undefined, unit: WindUnit): number | null {
  return ms === null || ms === undefined || !Number.isFinite(ms) ? null : convert(ms, unit)
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(320)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, Math.round(e.contentRect.width))))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, w] as const
}

// The moment the rest of the twin is looking at (the clock's, a hovered one, or now), as an instant.
function useSharedTime(min: number, max: number) {
  const [t, setT] = useState<number | null>(null)
  useEffect(() => {
    if (!Number.isFinite(min) || !Number.isFinite(max)) return
    const view = { signal: (_n: string, v: number | null) => ({ runAsync: () => { setT(v === null ? null : instantOfWallMs(v)); return Promise.resolve() } }) }
    registerTimeChart(view, wallMs(min), wallMs(max))
    return () => unregisterView(view)
  }, [min, max])
  return t
}

type Pt = { t: number; v: number | null }

// A line through points, broken where a value is missing or the gap between points is long.
function path(pts: Pt[], x: (t: number) => number, y: (v: number) => number, maxGap: number) {
  let d = ""
  let prev: Pt | null = null
  for (const p of pts) {
    if (p.v === null) { prev = null; continue }
    const move = !prev || p.t - prev.t > maxGap
    d += `${move ? "M" : "L"}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`
    prev = p
  }
  return d
}

function area(pts: Pt[], x: (t: number) => number, y: (v: number) => number, base: number, maxGap: number) {
  const runs: Pt[][] = []
  let run: Pt[] = []
  let prev: Pt | null = null
  for (const p of pts) {
    if (p.v === null || (prev && p.t - prev.t > maxGap)) { if (run.length > 1) runs.push(run); run = [] }
    if (p.v !== null) run.push(p)
    prev = p.v === null ? null : p
  }
  if (run.length > 1) runs.push(run)
  return runs.map((r) => `M${x(r[0].t).toFixed(1)},${base}` + r.map((p) => `L${x(p.t).toFixed(1)},${y(p.v!).toFixed(1)}`).join("") + `L${x(r[r.length - 1].t).toFixed(1)},${base}Z`).join("")
}

function dayMarks(min: number, max: number) {
  const out: { t: number; label: string }[] = []
  const fmt = (t: number) => new Date(t).toLocaleDateString("en-GB", { timeZone: "Asia/Nicosia", weekday: "short" })
  // Nicosia midnights between min and max.
  let t = min - (min % HOUR)
  while (t <= max) {
    const hm = new Date(t).toLocaleTimeString("en-GB", { timeZone: "Asia/Nicosia", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    if (hm === "00:00" && t > min) out.push({ t, label: fmt(t) })
    t += HOUR
  }
  return out
}

const hm = (t: number) => new Date(t).toLocaleTimeString("en-GB", { timeZone: "Asia/Nicosia", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })

function nearestIndex(ts: number[], t: number) {
  let best = 0
  for (let i = 1; i < ts.length; i++) if (Math.abs(ts[i] - t) < Math.abs(ts[best] - t)) best = i
  return best
}

// A keyboard and pointer cursor over a chart's moments.
function useCursor(ts: number[], invert: (px: number) => number) {
  const [cursor, setCursor] = useState<number | null>(null)
  const onKey = (e: KeyboardEvent) => {
    if (!ts.length) return
    const i = cursor === null ? nearestIndex(ts, Date.now()) : cursor
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault()
      const n = Math.max(0, Math.min(ts.length - 1, i + (e.key === "ArrowRight" ? 1 : -1)))
      setCursor(n)
      hoverTime(wallMs(ts[n]))
    } else if (e.key === "Home" || e.key === "End") {
      e.preventDefault()
      setCursor(e.key === "Home" ? 0 : ts.length - 1)
    } else if (e.key === "Enter" && cursor !== null) {
      e.preventDefault()
      setAt(ts[cursor])
    } else if (e.key === "Escape" && cursor !== null) {
      e.stopPropagation() // the first Esc lets go of the cursor; the next closes the inspector
      setCursor(null)
      hoverTime(null)
    }
  }
  const fromPointer = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect()
    return nearestIndex(ts, invert(e.clientX - box.left))
  }
  const handlers = {
    onPointerMove: (e: PointerEvent<SVGSVGElement>) => { const i = fromPointer(e); setCursor(i); hoverTime(wallMs(ts[i])) },
    onPointerLeave: () => { setCursor(null); hoverTime(null) },
    onClick: (e: PointerEvent<SVGSVGElement>) => setAt(ts[fromPointer(e)]),
  }
  return { cursor, setCursor, onKey, handlers }
}

// -- the meteogram ----------------------------------------------------------------------------------

export function Meteogram({ spot, unit, height = 176 }: { spot: SpotForecast; unit: WindUnit; height?: number }) {
  const [box, width] = useWidth()
  const cb = useForecast((s) => s.colourBlind)
  const now = useClock((s) => s.now)
  const cols = spot.columns
  const ts = useMemo(() => cols.map((c) => c.ms), [cols])
  const min = ts[0], max = ts[ts.length - 1]
  const shared = useSharedTime(min, max)
  const PAD_L = 30, PAD_R = 26, H = height
  const x = (t: number) => PAD_L + ((t - min) / Math.max(1, max - min)) * (width - PAD_L - PAD_R)
  const invert = (px: number) => min + ((px - PAD_L) / Math.max(1, width - PAD_L - PAD_R)) * (max - min)
  const { cursor, setCursor, onKey, handlers } = useCursor(ts, invert)
  const r = spot.rows
  const temps = [...r.temp, ...r.dew].filter((v): v is number => v !== null)
  const tLo = Math.floor(Math.min(...temps, 0) - 1), tHi = Math.ceil(Math.max(...temps, 1) + 1)
  const A0 = 18, A1 = 98 // temperature panel
  const B0 = 120, B1 = 166 // wind panel
  const yT = (v: number) => A1 - ((v - tLo) / Math.max(1, tHi - tLo)) * (A1 - A0)
  const rainMax = Math.max(2, ...r.rain.filter((v): v is number => v !== null))
  const winds = [...r.wind, ...r.gust].map((v) => windIn(v, unit)).filter((v): v is number => v !== null)
  const wHi = Math.max(unit === "bft" ? 6 : 8, ...winds) * 1.08
  const yW = (v: number) => B1 - (v / wHi) * (B1 - B0)
  const pts = (k: string, f = (v: number | null) => v) => cols.map((c, i) => ({ t: c.ms, v: f(r[k][i]) }))
  const maxGap = 6.5 * HOUR
  const days = dayMarks(min, max)
  const every = Math.max(1, Math.ceil(cols.length / Math.max(4, Math.floor((width - PAD_L - PAD_R) / 22))))
  const cur = cursor ?? (shared !== null ? nearestIndex(ts, shared) : null)
  const readout = cursor !== null ? describe(spot, cursor, unit) : null
  return (
    <section aria-label="Meteogram" className="flex flex-col gap-1.5">
      <h3 className="text-[12.5px] text-muted-foreground">Meteogram, {spot.model.label}</h3>
      <p aria-live="polite" className="min-h-[18px] text-[12px] text-foreground/90">{readout ?? "Temperature, dew point and rain above; the wind and its gusts below."}</p>
      <div ref={box} className="w-full">
        <svg
          width={width} height={H} role="img" tabIndex={0} aria-label={`Meteogram for ${spot.name}: left and right arrows move through the hours, Enter moves the city clock there`}
          className="cursor-ew-resize touch-pan-y rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onKeyDown={onKey} onBlur={() => setCursor(null)} {...handlers}
        >
          {days.map((d) => (
            <g key={d.t}>
              <line x1={x(d.t)} x2={x(d.t)} y1={10} y2={B1} stroke={GRID} />
              <text x={x(d.t) + 3} y={10} fontSize={10.5} fill={MUTED}>{d.label}</text>
            </g>
          ))}
          {[tLo, Math.round((tLo + tHi) / 2), tHi].map((v) => (
            <text key={v} x={PAD_L - 4} y={yT(v) + 3} fontSize={10} fill={MUTED} textAnchor="end">{v}°</text>
          ))}
          <text x={width - PAD_R + 4} y={A1} fontSize={10} fill={RAIN_COLOR}>{rainMax.toFixed(rainMax < 10 ? 1 : 0)}</text>
          <text x={width - PAD_R + 4} y={A1 + 10} fontSize={9} fill={MUTED}>mm</text>
          {cols.map((c, i) => {
            const mm = r.rain[i]
            if (mm === null || mm < 0.1) return null
            const w = Math.max(2, ((c.span_h * HOUR) / (max - min)) * (width - PAD_L - PAD_R) - 1)
            const h = (Math.min(mm, rainMax) / rainMax) * (A1 - A0) * 0.6
            return <rect key={c.ms} x={x(c.ms) - w} y={A1 - h} width={w} height={h} fill={RAIN_COLOR} fillOpacity={0.55} />
          })}
          <path d={path(pts("dew"), x, yT, maxGap)} fill="none" stroke={DEW} strokeWidth={1.5} strokeDasharray="3 2" />
          <path d={path(pts("temp"), x, yT, maxGap)} fill="none" stroke={TEMP} strokeWidth={2} />
          <text x={PAD_L - 4} y={B0 + 4} fontSize={10} fill={MUTED} textAnchor="end">{Math.round(wHi / 1.08)}</text>
          <text x={PAD_L - 4} y={B1} fontSize={9.5} fill={MUTED} textAnchor="end">{unitLabel(unit)}</text>
          <path d={area(pts("wind", (v) => windIn(v, unit)), x, yW, B1, maxGap)} fill="#2f63bb" fillOpacity={0.28} />
          <path d={path(pts("gust", (v) => windIn(v, unit)), x, yW, maxGap)} fill="none" stroke={MUTED} strokeWidth={1.2} strokeDasharray="2 2" />
          <path d={path(pts("wind", (v) => windIn(v, unit)), x, yW, maxGap)} fill="none" stroke={INK} strokeWidth={1.6} />
          {cols.map((c, i) => (i % every === 0 && r.wind_dir[i] !== null ? (
            <g key={c.ms} transform={`translate(${x(c.ms)},${B0 - 8}) rotate(${downwind(r.wind_dir[i]!)})`}>
              <path d="M0,-5 L3.2,3.5 L0,1.8 L-3.2,3.5 Z" fill={stepColor("wind", r.wind[i], cb) ?? MUTED} />
            </g>
          ) : null))}
          {now >= min && now <= max && <line x1={x(now)} x2={x(now)} y1={14} y2={B1} stroke={SODIUM} strokeWidth={2} />}
          {shared !== null && Math.abs(shared - now) > 15 * 60e3 && shared >= min && shared <= max && (
            <line x1={x(shared)} x2={x(shared)} y1={14} y2={B1} stroke={SODIUM} strokeWidth={1.5} strokeDasharray="4 3" />
          )}
          {cur !== null && cursor !== null && <line x1={x(ts[cur])} x2={x(ts[cur])} y1={14} y2={B1} stroke={INK} strokeOpacity={0.55} />}
        </svg>
      </div>
      <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11.5px] text-muted-foreground" aria-hidden="true">
        <Key color={TEMP}>Temperature</Key><Key color={DEW} dashed>Dew point</Key><Key color={RAIN_COLOR}>Rain</Key>
        <Key color={INK}>Wind</Key><Key color={MUTED} dashed>Gusts</Key>
      </p>
    </section>
  )

  function describe(s: SpotForecast, i: number, u: WindUnit) {
    const c = s.columns[i]
    const bits = [`${weekdayOf(c.t, false)} ${c.t.slice(11, 16)}`]
    if (r.temp[i] !== null) bits.push(`${Math.round(r.temp[i]!)} °C, dew point ${r.dew[i] !== null ? Math.round(r.dew[i]!) : "unknown"} °C`)
    if (r.wind[i] !== null) bits.push(`wind ${windText(r.wind[i], u)} ${unitLabel(u)}${r.wind_dir[i] !== null ? ` from the ${compass(r.wind_dir[i]!)}` : ""}${r.gust[i] !== null ? `, gusts ${windText(r.gust[i], u)}` : ""}`)
    bits.push(r.rain[i] && r.rain[i]! >= 0.1 ? `rain ${r.rain[i]} mm` : "dry")
    return bits.join(", ")
  }
}

function Key({ color, dashed, children }: { color: string; dashed?: boolean; children: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <svg width="14" height="6" aria-hidden="true"><line x1="0" x2="14" y1="3" y2="3" stroke={color} strokeWidth="2" strokeDasharray={dashed ? "3 2" : undefined} /></svg>
      {children}
    </span>
  )
}

// -- measured against forecast ----------------------------------------------------------------------

type Hour = { t: number; meas?: Verify["hours"][number]; fc?: Verify["forecast"][number] }

// Each hour once, with what was measured and what was forecast for it.
function mergeHours(data: Verify): Hour[] {
  const m = new Map<number, Hour>()
  for (const h of data.hours) m.set(h.ms, { t: h.ms, meas: h })
  for (const f of data.forecast) m.set(f.ms, { ...(m.get(f.ms) ?? { t: f.ms }), fc: f })
  return [...m.values()].sort((a, b) => a.t - b.t)
}

export function StationChart({ data, unit }: { data: Verify; unit: WindUnit }) {
  const [box, width] = useWidth()
  const cb = useForecast((s) => s.colourBlind)
  const bands = legendBoxes(rampFor("wind", cb)) // the measured fill in the map's wind steps
  const now = useClock((s) => s.now)
  const toMs = (wall: string) => data.forecast.find((f) => f.t === wall)?.ms ?? data.hours.find((h) => h.t === wall)?.ms ?? null
  const start = data.hours[0]?.ms ?? data.forecast[0]?.ms ?? now - 24 * HOUR
  const end = data.forecast[data.forecast.length - 1]?.ms ?? now + 36 * HOUR
  const endMs = toMs(data.end) ?? now
  const shared = useSharedTime(start, end)
  const PAD_L = 30, PAD_R = 8, H = 214
  const x = (t: number) => PAD_L + ((t - start) / Math.max(1, end - start)) * (width - PAD_L - PAD_R)
  const invert = (px: number) => start + ((px - PAD_L) / Math.max(1, width - PAD_L - PAD_R)) * (end - start)
  const hours = mergeHours(data)
  const ts = hours.map((h) => h.t)
  const { cursor, setCursor, onKey, handlers } = useCursor(ts, invert)
  const S0 = 16, S1 = 30 // direction strip
  const W0 = 38, W1 = 140 // wind
  const T0 = 158, T1 = 204 // temperature
  const winds = [...data.readings.map((p) => p.wind), ...data.hours.map((h) => h.peak), ...data.forecast.map((f) => f.gust)]
    .map((v) => windIn(v, unit)).filter((v): v is number => v !== null)
  const wHi = Math.max(unit === "bft" ? 5 : 6, ...winds) * 1.1
  const yW = (v: number) => W1 - (v / wHi) * (W1 - W0)
  const temps = [...data.readings.map((p) => p.temp), ...data.forecast.map((f) => f.temp)].filter((v): v is number => v !== null)
  const tLo = Math.floor(Math.min(...temps, 10) - 1), tHi = Math.ceil(Math.max(...temps, 11) + 1)
  const yT = (v: number) => T1 - ((v - tLo) / Math.max(1, tHi - tLo)) * (T1 - T0)
  const measured = data.readings.map((p) => ({ t: p.ms, v: windIn(p.wind, unit) }))
  const measuredT = data.readings.map((p) => ({ t: p.ms, v: p.temp }))
  const fcWind = data.forecast.map((f) => ({ t: f.ms, v: windIn(f.wind, unit) }))
  const fcGust = data.forecast.map((f) => ({ t: f.ms, v: windIn(f.gust, unit) }))
  const fcTemp = data.forecast.map((f) => ({ t: f.ms, v: f.temp }))
  const gradId = `wind-band-${data.station.code}`
  const days = dayMarks(start, end)
  const every = Math.max(1, Math.ceil(hours.length / Math.max(6, Math.floor((width - PAD_L - PAD_R) / 14))))
  const readout = cursor !== null ? describe(hours[cursor]) : null
  return (
    <div className="flex flex-col gap-1.5">
      <p aria-live="polite" className="min-h-[18px] text-[12px] text-foreground/90">
        {readout ?? "Measured wind as a filled line, each hour's highest 10 minute wind as ticks; the forecast dashed."}
      </p>
      <div ref={box} className="w-full">
        <svg
          width={width} height={H} role="img" tabIndex={0}
          aria-label={`${data.station.name}: the measured wind and temperature of the last day against ${data.model_label}. Left and right arrows move through the hours, Enter moves the city clock there`}
          className="cursor-ew-resize touch-pan-y rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onKeyDown={onKey} onBlur={() => setCursor(null)} {...handlers}
        >
          <defs>
            <linearGradient id={gradId} gradientUnits="userSpaceOnUse" x1="0" x2="0" y1={W1} y2={W0}>
              {bands.flatMap((b, k) => {
                const lo = Math.min(1, (windIn(b.v, unit) ?? 0) / wHi), hi = Math.min(1, (windIn(bands[k + 1]?.v ?? b.v * 4, unit) ?? 0) / wHi)
                return [<stop key={`${k}a`} offset={lo} stopColor={b.color} stopOpacity={0.8 * b.alpha} />, <stop key={`${k}b`} offset={hi} stopColor={b.color} stopOpacity={0.8 * b.alpha} />]
              })}
            </linearGradient>
          </defs>
          {days.map((d) => (
            <g key={d.t}>
              <line x1={x(d.t)} x2={x(d.t)} y1={10} y2={T1} stroke={GRID} />
              <text x={x(d.t) + 3} y={10} fontSize={10.5} fill={MUTED}>{d.label}</text>
            </g>
          ))}
          {hours.map((h, k) => {
            if (k % every) return null
            const dir = h.t <= endMs ? (data.readings.find((p) => Math.abs(p.ms - h.t) < 5 * 60e3)?.dir ?? null) : h.fc?.dir ?? null
            if (dir === null || dir === undefined) return null
            const past = h.t <= endMs
            return (
              <g key={h.t} transform={`translate(${x(h.t)},${(S0 + S1) / 2}) rotate(${downwind(dir)})`}>
                <path d="M0,-5 L3.2,3.5 L0,1.8 L-3.2,3.5 Z" fill={past ? INK : "none"} stroke={INK} strokeWidth={past ? 0 : 1} />
              </g>
            )
          })}
          <text x={PAD_L - 4} y={W0 + 4} fontSize={10} fill={MUTED} textAnchor="end">{Math.round(wHi / 1.1)}</text>
          <text x={PAD_L - 4} y={W1} fontSize={9.5} fill={MUTED} textAnchor="end">{unitLabel(unit)}</text>
          <path d={area(measured, x, yW, W1, 25 * 60e3)} fill={`url(#${gradId})`} />
          <path d={path(measured, x, yW, 25 * 60e3)} fill="none" stroke={INK} strokeWidth={1.4} />
          {data.hours.map((h) => (h.peak === null ? null : (
            <line key={h.ms} x1={x(h.ms)} x2={x(h.ms)} y1={yW(windIn(h.peak, unit)!) - 4} y2={yW(windIn(h.peak, unit)!)} stroke={INK} strokeWidth={1.4} />
          )))}
          <path d={path(fcGust, x, yW, 3.5 * HOUR)} fill="none" stroke={MUTED} strokeWidth={1.1} strokeDasharray="1.5 2.5" />
          <path d={path(fcWind, x, yW, 3.5 * HOUR)} fill="none" stroke={INK} strokeOpacity={0.85} strokeWidth={1.4} strokeDasharray="5 3" />
          {[tLo, tHi].map((v) => <text key={v} x={PAD_L - 4} y={yT(v) + 3} fontSize={10} fill={MUTED} textAnchor="end">{v}°</text>)}
          <path d={path(measuredT, x, yT, 25 * 60e3)} fill="none" stroke={TEMP} strokeWidth={1.6} />
          <path d={path(fcTemp, x, yT, 3.5 * HOUR)} fill="none" stroke={TEMP} strokeOpacity={0.8} strokeWidth={1.3} strokeDasharray="5 3" />
          {data.stopped && data.newest && (
            <rect x={x(toMs(data.newest) ?? start)} y={W0} width={Math.max(0, x(endMs) - x(toMs(data.newest) ?? start))} height={W1 - W0} fill="rgba(14,24,40,0.55)" />
          )}
          {now >= start && now <= end && (
            <g>
              <line x1={x(now)} x2={x(now)} y1={14} y2={T1} stroke={SODIUM} strokeWidth={2} />
              <text x={x(now) + 3} y={S0 - 2} fontSize={10} fill={SODIUM}>Now</text>
            </g>
          )}
          {shared !== null && Math.abs(shared - now) > 15 * 60e3 && shared >= start && shared <= end && (
            <line x1={x(shared)} x2={x(shared)} y1={14} y2={T1} stroke={SODIUM} strokeWidth={1.5} strokeDasharray="4 3" />
          )}
          {cursor !== null && <line x1={x(ts[cursor])} x2={x(ts[cursor])} y1={14} y2={T1} stroke={INK} strokeOpacity={0.55} />}
        </svg>
      </div>
      <p className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11.5px] text-muted-foreground" aria-hidden="true">
        <Key color={INK}>Measured wind</Key><Key color={INK} dashed>Forecast</Key><Key color={MUTED} dashed>Forecast gusts</Key>
        <Key color={TEMP}>Temperature</Key>
      </p>
    </div>
  )

  function describe(h: Hour) {
    const bits = [hm(h.t)]
    const m = h.meas
    if (m && m.wind !== null) bits.push(`measured ${windText(m.wind, unit)} ${unitLabel(unit)}, highest 10 minutes ${windText(m.peak, unit)}`)
    else if (h.t <= endMs) bits.push("nothing measured")
    if (h.fc?.wind !== null && h.fc?.wind !== undefined) bits.push(`forecast ${windText(h.fc.wind, unit)}${h.fc.gust !== null ? `, gusts ${windText(h.fc.gust, unit)}` : ""}`)
    const temp = [m?.temp !== null && m?.temp !== undefined ? `${Math.round(m.temp)} °C` : null, h.fc?.temp != null ? `forecast ${Math.round(h.fc.temp)}` : null].filter(Boolean)
    if (temp.length) bits.push(`temperature ${temp.join(", ")}`)
    return bits.join(". ")
  }
}
