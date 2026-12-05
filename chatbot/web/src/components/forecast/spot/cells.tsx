/* What each kind of row draws in its cell: arrows that point downwind, ribbon cells from the wind
   ramp, temperatures in theirs, sky icons, three thin cloud bars, rain and wave bars, the UV
   index and the dust in their bands, and the sun and moon once a day. Every colour is the Weather
   workspace's own ramp at the legend's steps (lib/forecast/spot/ramps.ts), so a cell and the
   map's legend agree. The words for each cell are in lib/forecast/spot/table.ts. */
import {
  ArrowUpIcon, CloudDrizzleIcon, CloudFogIcon, CloudIcon, CloudLightningIcon, CloudMoonIcon, CloudMoonRainIcon,
  CloudRainIcon, CloudSnowIcon, CloudSunIcon, CloudSunRainIcon, MoonIcon, SunIcon, type LucideIcon,
} from "lucide-react"
import type { CSSProperties, ReactNode } from "react"

import { MoonGlyph } from "@/components/moon-glyph"
import type { RampId } from "@/lib/forecast/ramps"
import { LINE, cellFill, stepColor } from "@/lib/forecast/spot/ramps"
import { breezeShare } from "@/lib/forecast/spot/sport"
import {
  cellText, cmpValue, dayMiddle, downwind, gusty, kiteAt, rainShare, skyKind, waveShare, type CellOptions, type RowDef, type SkyKind,
  type WindUnit,
} from "@/lib/forecast/spot/table"
import { tideMark, tidePoints, tideScale } from "@/lib/forecast/spot/tide"
import type { SpotForecast } from "@/lib/forecast/spot/types"
import { cn } from "@/lib/utils"

const SKY_ICONS: Record<SkyKind, [LucideIcon, LucideIcon]> = { // [day, night]
  clear: [SunIcon, MoonIcon], partly: [CloudSunIcon, CloudMoonIcon], cloudy: [CloudIcon, CloudIcon],
  fog: [CloudFogIcon, CloudFogIcon], drizzle: [CloudDrizzleIcon, CloudDrizzleIcon], rain: [CloudRainIcon, CloudRainIcon],
  showers: [CloudSunRainIcon, CloudMoonRainIcon], thunder: [CloudLightningIcon, CloudLightningIcon], snow: [CloudSnowIcon, CloudSnowIcon],
}
const WET: SkyKind[] = ["drizzle", "rain", "showers", "thunder", "snow"]

export function SkyIcon({ code, cloud, night, className }: { code: number | null; cloud: number | null; night: boolean; className?: string }) {
  const kind = skyKind(code, cloud)
  const Icon = SKY_ICONS[kind][night ? 1 : 0]
  return <Icon aria-hidden="true" className={cn("size-[18px]", className)} style={{ color: WET.includes(kind) ? LINE.bar : undefined }} />
}

export function Arrow({ fromDeg, size = 14, className }: { fromDeg: number | null; size?: number; className?: string }) {
  if (fromDeg === null) return null
  return (
    <ArrowUpIcon aria-hidden="true" className={cn("shrink-0", className)} strokeWidth={2.4}
      style={{ width: size, height: size, transform: `rotate(${downwind(fromDeg)}deg)` }} />
  )
}

// A ribbon cell's fill: its step colour in the middle, blending into its neighbours' at the
// edges, so a run of hours reads as one ribbon.
export function ribbon(id: RampId, prev: number | null, v: number | null, next: number | null, cb: boolean): CSSProperties {
  const f = cellFill(id, v, cb)
  if (!f) return {}
  const edge = (n: number | null) => {
    const g = cellFill(id, n ?? v, cb)
    return g ? `color-mix(in srgb, ${g.background} 50%, ${f.background})` : f.background
  }
  return { background: `linear-gradient(90deg, ${edge(prev)} 0%, ${f.background} 35%, ${f.background} 65%, ${edge(next)} 100%)`, color: f.color }
}

function filled(id: RampId, v: number | null, cb: boolean): CSSProperties {
  const f = cellFill(id, v, cb)
  return f ? { background: f.background, color: f.color } : {}
}

function rainBar(mm: number | null, spanH: number, text: string, cb: boolean) {
  const share = rainShare(mm)
  const rate = mm === null ? null : mm / spanH // the ramp's mm an hour
  return {
    style: {}, className: "items-end",
    body: (
      <>
        {share > 0 && <span aria-hidden="true" className="absolute inset-x-1 bottom-0 rounded-t-[2px]" style={{ height: `${share * 100}%`, background: stepColor("rain", rate, cb) ?? LINE.bar }} />}
        <span className="relative text-[11.5px]">{text}</span>
      </>
    ),
  }
}

const TIDE_H = 28

// A column's stretch of the modelled tide: a thin line about the cell's middle, a dot at high
// or low water.
function TideCell({ spot, i }: { spot: SpotForecast; i: number }) {
  const tide = spot.tide
  const col = spot.columns[i]
  if (!tide) return null
  const span = i + 1 < spot.columns.length ? spot.columns[i + 1].ms - col.ms : col.span_h * 3600e3
  const pts = tidePoints(tide, col.ms, span)
  if (pts.length < 2) return null
  const top = tideScale(tide)
  const y = (m: number) => TIDE_H / 2 - (m / top) * (TIDE_H / 2 - 5)
  const mark = tideMark(tide, col.ms, span / 3600e3)
  return (
    <>
      <svg aria-hidden="true" className="absolute inset-0 h-full w-full overflow-visible" viewBox={`0 0 100 ${TIDE_H}`} preserveAspectRatio="none">
        <line x1="0" x2="100" y1={TIDE_H / 2} y2={TIDE_H / 2} stroke="currentColor" strokeOpacity="0.12" vectorEffect="non-scaling-stroke" />
        <polyline points={pts.map((p) => `${(p.x * 100).toFixed(2)},${y(p.m).toFixed(2)}`).join(" ")} fill="none"
          stroke={LINE.bar} strokeWidth="1.6" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      </svg>
      {mark && ( // high water a filled dot, low water a ring: round, whatever the column's width
        <span aria-hidden="true" className="absolute size-[7px] -translate-x-1/2 -translate-y-1/2 rounded-full"
          style={{ left: `${((mark.ms - col.ms) / span) * 100}%`, top: y(mark.m),
            background: mark.kind === "high" ? LINE.ink : "transparent", boxShadow: `inset 0 0 0 1.5px ${LINE.ink}` }} />
      )}
    </>
  )
}

// The fill and text of a cell, and what it draws, for one row and column.
export function cellLook(row: RowDef, spot: SpotForecast, i: number, unit: WindUnit, cb = false, opts: CellOptions = {}): { style: CSSProperties; body: ReactNode; className?: string } {
  const r = spot.rows
  const text = cellText(row, spot, i, unit, opts)
  const col = spot.columns[i]
  switch (row.key) {
    case "cmp": {
      const v = cmpValue(row, spot, i)
      const at = (k: number) => (k < 0 || k >= spot.columns.length ? null : cmpValue(row, spot, k))
      if (row.quantity === "wind" || row.quantity === "gust") {
        return { style: ribbon("wind", at(i - 1), v, at(i + 1), cb), body: text, className: row.quantity === "wind" ? "font-semibold" : "text-[11.5px]" }
      }
      if (row.quantity === "temp") return { style: filled("temperature", v, cb), body: text, className: "font-semibold" }
      return rainBar(v, col.span_h, text, cb)
    }
    case "kite": {
      const k = kiteAt(spot, i, opts.kg)
      return { style: {}, body: text, className: k.state === "ok" ? "text-[11.5px] font-semibold" : "text-[11px] text-muted-foreground" }
    }
    case "breeze": {
      const share = breezeShare(spot.sport?.breeze.levels[i])
      return {
        style: {}, className: "items-end",
        body: share > 0 ? <span aria-hidden="true" className="absolute inset-x-0 bottom-1 rounded-[1px]" style={{ height: share * 8, background: LINE.dew, opacity: share === 1 ? 0.9 : 0.5 }} /> : null,
      }
    }
    case "tide":
      return { style: {}, body: <TideCell spot={spot} i={i} /> }
    case "arrow":
      return { style: {}, body: <Arrow fromDeg={r.wind_dir[i]} /> }
    case "wind":
      return { style: ribbon("wind", r.wind[i - 1] ?? null, r.wind[i], r.wind[i + 1] ?? null, cb), body: text, className: "font-semibold" }
    case "gust":
      return {
        style: ribbon("wind", r.gust[i - 1] ?? null, r.gust[i], r.gust[i + 1] ?? null, cb), className: "text-[11.5px]",
        body: (
          <>
            {text}
            {gusty(r.wind[i], r.gust[i]) && <span aria-hidden="true" className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-current opacity-80" />}
          </>
        ),
      }
    case "temp":
      return { style: filled("temperature", r.temp[i], cb), body: text, className: "font-semibold" }
    case "feels":
      return { style: {}, body: text, className: "text-muted-foreground" }
    case "water": {
      const day = spot.days.find((d) => d.date === col.day)
      return { style: text ? filled("sea_temp", day?.water_c ?? null, cb) : {}, body: text, className: "overflow-visible rounded-sm" }
    }
    case "sky":
      return { style: {}, body: <SkyIcon code={r.code[i]} cloud={r.cloud[i]} night={col.night} /> }
    case "clouds":
      return {
        style: {},
        body: (
          <span aria-hidden="true" className="flex w-full flex-col gap-[2px] px-1">
            {(["cloud_high", "cloud_mid", "cloud_low"] as const).map((id) => (
              <span key={id} className="h-1 rounded-[1px] bg-white/5" style={{ background: stepColor(id, r[id][i], cb) ?? undefined }} />
            ))}
          </span>
        ),
      }
    case "rain":
      return rainBar(r.rain[i], col.span_h, text, cb)
    case "chance":
    case "snow":
      return { style: {}, body: text, className: "text-[11.5px] text-muted-foreground" }
    case "pm10":
      return { style: filled("pm10", r.pm10[i], cb), body: text, className: "text-[11.5px]" }
    case "waves": {
      const share = waveShare(r.wave_h[i])
      return {
        style: {}, className: "flex-col justify-end gap-0.5",
        body: r.wave_h[i] === null ? null : (
          <>
            <Arrow fromDeg={r.wave_dir[i]} size={11} className="relative" />
            <span aria-hidden="true" className="w-3 rounded-t-[2px]" style={{ height: `${share * 14}px`, background: stepColor("waves", Math.max(r.wave_h[i]!, 0.25), cb) ?? LINE.bar }} />
          </>
        ),
      }
    }
    case "wave_hp":
      return { style: {}, body: <TwoLines text={text} />, className: "text-[11px]" }
    case "swell":
      return {
        style: {}, className: "gap-0.5 text-[11px]",
        body: r.swell_h[i] === null ? null : (<><Arrow fromDeg={r.swell_dir[i]} size={10} /><span>{text}</span></>),
      }
    case "uv":
      return { style: filled("uv", r.uv[i], cb), body: text, className: "text-[11.5px]" }
    case "dust":
      return { style: filled("dust", r.dust[i], cb), body: text, className: "text-[11.5px]" }
    case "sun":
      return { style: {}, body: <TwoLines text={text} />, className: "overflow-visible text-[11px] text-muted-foreground" }
    case "moon": {
      const day = spot.days.find((d) => d.date === col.day)
      if (!day || dayMiddle(spot.columns, i) !== i) return { style: {}, body: null }
      return {
        style: {}, className: "overflow-visible flex-col gap-0 text-[10.5px] text-muted-foreground",
        body: (<><MoonGlyph phase={day.moon.phase} className="size-3.5" /><span>{text}</span></>),
      }
    }
  }
}

function TwoLines({ text }: { text: string }) {
  if (!text) return null
  const [a, b] = text.split("\n")
  return (
    <span className="flex flex-col items-center leading-[1.05]">
      <span>{a}</span>
      <span className="text-muted-foreground">{b}</span>
    </span>
  )
}
