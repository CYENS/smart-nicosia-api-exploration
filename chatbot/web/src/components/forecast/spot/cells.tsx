/* What each kind of row draws in its cell: arrows that point downwind, ribbon cells from the wind
   ramp, tinted temperatures, sky icons, three thin cloud bars, rain and wave bars, the UV index in
   its bands, and the sun and moon once a day. The words for each cell are in lib/forecast/spot. */
import {
  ArrowUpIcon, CloudDrizzleIcon, CloudFogIcon, CloudIcon, CloudLightningIcon, CloudMoonIcon, CloudMoonRainIcon,
  CloudRainIcon, CloudSnowIcon, CloudSunIcon, CloudSunRainIcon, MoonIcon, SunIcon, type LucideIcon,
} from "lucide-react"
import type { CSSProperties, ReactNode } from "react"

import { MoonGlyph } from "@/components/moon-glyph"
import {
  DUST, RAIN_COLOR, SWELL_COLOR, TEMPERATURE, UV, WAVE_COLOR, WIND, stepColor, textOn, withAlpha,
} from "@/lib/forecast/spot/ramps"
import {
  cellText, dayMiddle, downwind, gusty, rainShare, skyKind, waveShare, type RowDef, type SkyKind,
} from "@/lib/forecast/spot/table"
import type { SpotForecast } from "@/lib/forecast/spot/types"
import type { WindUnit } from "@/lib/forecast/spot/units"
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
  return <Icon aria-hidden="true" className={cn("size-[18px]", className)} style={{ color: WET.includes(kind) ? RAIN_COLOR : undefined }} />
}

export function Arrow({ fromDeg, size = 14, className }: { fromDeg: number | null; size?: number; className?: string }) {
  if (fromDeg === null) return null
  return (
    <ArrowUpIcon aria-hidden="true" className={cn("shrink-0", className)} strokeWidth={2.4}
      style={{ width: size, height: size, transform: `rotate(${downwind(fromDeg)}deg)` }} />
  )
}

// The fill a ribbon cell takes: its step colour in the middle, blending into its neighbours' at
// the edges, so a run of hours reads as one ribbon.
export function ribbon(prev: number | null, v: number | null, next: number | null): CSSProperties {
  const c = stepColor(WIND, v)
  if (c === "transparent") return {}
  const p = stepColor(WIND, prev ?? v)
  const n = stepColor(WIND, next ?? v)
  const mix = (a: string) => (a === "transparent" ? c : `color-mix(in srgb, ${a} 50%, ${c})`)
  return { background: `linear-gradient(90deg, ${mix(p)} 0%, ${c} 35%, ${c} 65%, ${mix(n)} 100%)`, color: textOn(c) }
}

// The fill and text of a cell, and what it draws, for one row and column.
export function cellLook(row: RowDef, spot: SpotForecast, i: number, unit: WindUnit): { style: CSSProperties; body: ReactNode; className?: string } {
  const r = spot.rows
  const text = cellText(row, spot, i, unit)
  const col = spot.columns[i]
  switch (row.key) {
    case "arrow":
      return { style: {}, body: <Arrow fromDeg={r.wind_dir[i]} /> }
    case "wind":
      return { style: ribbon(r.wind[i - 1] ?? null, r.wind[i], r.wind[i + 1] ?? null), body: text, className: "font-semibold" }
    case "gust":
      return {
        style: ribbon(r.gust[i - 1] ?? null, r.gust[i], r.gust[i + 1] ?? null), className: "text-[11.5px]",
        body: (
          <>
            {text}
            {gusty(r.wind[i], r.gust[i]) && <span aria-hidden="true" className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-current opacity-80" />}
          </>
        ),
      }
    case "temp": {
      const c = stepColor(TEMPERATURE, r.temp[i])
      return { style: { background: withAlpha(c, 0.34) }, body: text, className: "font-semibold" }
    }
    case "feels":
      return { style: {}, body: text, className: "text-muted-foreground" }
    case "water":
      return { style: {}, body: text, className: "overflow-visible text-[#7fc4e8]" }
    case "sky":
      return { style: {}, body: <SkyIcon code={r.code[i]} cloud={r.cloud[i]} night={col.night} /> }
    case "clouds":
      return {
        style: {},
        body: (
          <span aria-hidden="true" className="flex w-full flex-col gap-[2px] px-1">
            {[r.cloud_high[i], r.cloud_mid[i], r.cloud_low[i]].map((v, k) => (
              <span key={k} className="h-1 rounded-[1px]" style={{ background: `rgb(228 235 244 / ${v === null ? 0 : 0.1 + 0.85 * (v / 100)})` }} />
            ))}
          </span>
        ),
      }
    case "rain": {
      const share = rainShare(r.rain[i])
      return {
        style: {}, className: "items-end",
        body: (
          <>
            {share > 0 && <span aria-hidden="true" className="absolute inset-x-1 bottom-0 rounded-t-[2px]" style={{ height: `${share * 100}%`, background: withAlpha(RAIN_COLOR, 0.55) }} />}
            <span className="relative text-[11.5px]">{text}</span>
          </>
        ),
      }
    }
    case "chance":
    case "snow":
    case "pm10":
      return { style: {}, body: text, className: "text-[11.5px] text-muted-foreground" }
    case "waves": {
      const share = waveShare(r.wave_h[i])
      return {
        style: {}, className: "flex-col justify-end gap-0.5",
        body: r.wave_h[i] === null ? null : (
          <>
            <Arrow fromDeg={r.wave_dir[i]} size={11} className="relative" />
            <span aria-hidden="true" className="w-3 rounded-t-[2px]" style={{ height: `${share * 14}px`, background: WAVE_COLOR }} />
          </>
        ),
      }
    }
    case "wave_hp":
      return { style: {}, body: <TwoLines text={text} />, className: "text-[11px]" }
    case "swell":
      return {
        style: {}, className: "gap-0.5 text-[11px]",
        body: r.swell_h[i] === null ? null : (<><Arrow fromDeg={r.swell_dir[i]} size={10} className="text-[#7fb7e6]" /><span style={{ color: SWELL_COLOR }}>{text}</span></>),
      }
    case "uv": {
      const c = stepColor(UV, r.uv[i])
      return { style: c === "transparent" ? {} : { background: c, color: textOn(c) }, body: text, className: "text-[11.5px]" }
    }
    case "dust": {
      const c = stepColor(DUST, r.dust[i])
      return { style: c === "transparent" ? {} : { background: c, color: textOn(c) }, body: text, className: "text-[11.5px]" }
    }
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
