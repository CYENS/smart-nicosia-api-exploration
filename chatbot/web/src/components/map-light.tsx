/* The map's light, for the reader: the three choices (follow the sun, hold the map on Night, hold
   it on Day), what the light is at the clock's moment in words, and, in the Outside card, the
   clock's day of light at Nicosia: when each twilight begins and ends, sunrise, sunset and the
   golden hours, on a strip of the day with the clock's moment marked. */
import { MoonIcon, SunIcon, SunsetIcon } from "lucide-react"
import { useMemo } from "react"

import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useClock } from "@/lib/clock"
import type { Basemap } from "@/lib/map/basemap"
import { nicosiaTime, setBasemapMode, useMapUi } from "@/lib/map/engine"
import { PHASE_WORDS, phaseOf, type Phase } from "@/lib/map/light"
import { dayTimes, nicosiaWallToDate, type DayTimes, type Sky } from "@/lib/map/sky"
import { useSky } from "@/lib/readouts"
import { registerTopicSection } from "@/lib/registries/topics"
import { cn } from "@/lib/utils"

type Mode = "auto" | Basemap

const CHOICES: { value: Mode; label: string; Icon: typeof SunIcon }[] = [
  { value: "auto", label: "Follow the sun", Icon: SunsetIcon },
  { value: "night", label: "Night", Icon: MoonIcon },
  { value: "day", label: "Day", Icon: SunIcon },
]

// The sun's height in words: "the sun 12° up", "the sun 4° down".
function sunWords(sky: Sky) {
  const a = Math.round(sky.sun.altitude)
  return a >= 0 ? `the sun ${a}° up` : `the sun ${-a}° down`
}

// What the light is at the clock's moment: "Golden hour, the sun 3° up. Dark at 17:06".
export function lightWords(sky: Sky) {
  const next = `${sky.dark ? "Light at" : "Dark at"} ${nicosiaTime(sky.next.at)}`
  return `${PHASE_WORDS[phaseOf(sky.sun.altitude)]}, ${sunWords(sky)}. ${next}`
}

export function useLightDescription() {
  const mode = useMapUi((s) => s.basemapMode)
  const at = useClock((s) => s.at)
  const sky = useSky()
  if (mode === "night") return "Night colours, whatever the time"
  if (mode === "day") return "Day colours, whatever the time"
  return `Follows the sun${at === null ? "" : " at the clock's moment"}: ${lightWords(sky)}`
}

// The three choices, as a group of toggles (arrows move between them, sodium marks the one on).
export function MapLightToggle({ labelledBy, className }: { labelledBy: string; className?: string }) {
  const mode = useMapUi((s) => s.basemapMode)
  return (
    <ToggleGroup
      // Named twice over: Base UI drops aria-labelledby inside a Field, so the group's own name
      // is said outright too.
      aria-labelledby={labelledBy}
      aria-label="Map light"
      variant="outline"
      size="sm"
      spacing={0}
      className={className}
      value={[mode]}
      onValueChange={(v) => { if (v[0] && v[0] !== mode) setBasemapMode(v[0] as Mode) }}
    >
      {CHOICES.map(({ value, label, Icon }) => (
        <ToggleGroupItem key={value} value={value} className="flex-1" aria-label={value === "auto" ? "Follow the sun and the weather" : `Hold the map on ${label}`}>
          <Icon />{label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

// -- the day's light, in the Outside card ---------------------------------------------------------

// The strip's colours: the parts of the day as the map shows them, night's navy to day's blue,
// the golden hour warm (sodium is kept for the marker: the clock's moment).
const PHASE_COLOURS: Record<Phase, string> = {
  night: "#0b1322", astronomical: "#16223b", nautical: "#26365e", civil: "#4a5d98", golden: "#c08a52", day: "#7fa7d4",
}

type Span = { phase: Phase; from: number; to: number } // fractions of the day

// The day split by its parts, morning and evening, as fractions of the Nicosia day.
function spans(t: DayTimes, dayStart: number): Span[] {
  const f = (d: Date | null) => (d ? Math.min(1, Math.max(0, (d.getTime() - dayStart) / 86400e3)) : null)
  const marks: [Phase, number | null][] = [
    ["astronomical", f(t.astronomicalDawn)], ["nautical", f(t.nauticalDawn)], ["civil", f(t.civilDawn)],
    ["golden", f(t.sunrise)], ["day", f(t.goldenEnd)], ["golden", f(t.goldenStart)], ["civil", f(t.sunset)],
    ["nautical", f(t.civilDusk)], ["astronomical", f(t.nauticalDusk)], ["night", f(t.astronomicalDusk)],
  ]
  const out: Span[] = []
  let at = 0, phase: Phase = "night"
  for (const [next, x] of marks) {
    if (x === null) continue
    if (x > at) out.push({ phase, from: at, to: x })
    at = Math.max(at, x)
    phase = next
  }
  if (at < 1) out.push({ phase, from: at, to: 1 })
  return out
}

const hm = (d: Date | null) => (d ? nicosiaTime(d) : "None")

function dayLength(t: DayTimes) {
  if (!t.sunrise || !t.sunset) return null
  const m = Math.round((t.sunset.getTime() - t.sunrise.getTime()) / 60e3)
  return `${Math.floor(m / 60)} h ${m % 60} min`
}

export function DaylightSection() {
  const sky = useSky()
  const day = sky.at.toLocaleDateString("en-CA", { timeZone: "Asia/Nicosia" })
  const { t, dayStart } = useMemo(() => ({ t: dayTimes(nicosiaWallToDate(`${day}T12:00`)), dayStart: nicosiaWallToDate(`${day}T00:00`).getTime() }), [day])
  const parts = useMemo(() => spans(t, dayStart), [t, dayStart])
  const now = Math.min(1, Math.max(0, (sky.at.getTime() - dayStart) / 86400e3))
  const rows: [string, Date | null, Date | null][] = [
    ["Astronomical dawn and dusk", t.astronomicalDawn, t.astronomicalDusk],
    ["Nautical dawn and dusk", t.nauticalDawn, t.nauticalDusk],
    ["Civil dawn and dusk", t.civilDawn, t.civilDusk],
    ["Sunrise and sunset", t.sunrise, t.sunset],
    ["Golden hour ends and begins", t.goldenEnd, t.goldenStart],
  ]
  const length = dayLength(t)
  return (
    <div className="flex flex-col gap-2.5">
      <h3 className="font-condensed text-[12px] text-muted-foreground">The day's light</h3>
      <p className="-mt-1.5 text-[13.5px] leading-snug" aria-live="polite">
        <span className="font-medium">{PHASE_WORDS[phaseOf(sky.sun.altitude)]}</span>
        <span className="text-muted-foreground">, {sunWords(sky)}</span>
      </p>
      <div
        role="img"
        aria-label={`The day's light at Nicosia: first light ${hm(t.astronomicalDawn)}, sunrise ${hm(t.sunrise)}, sunset ${hm(t.sunset)}, full dark ${hm(t.astronomicalDusk)}`}
        className="relative h-3 w-full overflow-hidden rounded-full ring-1 ring-border"
      >
        {parts.map((p, i) => (
          <span key={i} className="absolute inset-y-0" style={{ left: `${p.from * 100}%`, width: `${(p.to - p.from) * 100}%`, background: PHASE_COLOURS[p.phase] }} />
        ))}
        <span className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-sodium shadow-[0_0_0_1px_rgba(14,24,40,0.8)]" style={{ left: `${now * 100}%` }} />
      </div>
      <div className="flex justify-between font-readout text-[11.5px] text-muted-foreground" aria-hidden="true">
        <span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>24:00</span>
      </div>
      <table className="w-full text-[12.5px] leading-snug">
        <caption className="sr-only">The day's twilights at Nicosia, morning and evening</caption>
        <thead>
          <tr className="text-left text-muted-foreground">
            <th scope="col" className="pb-1 font-normal">{length ? `Day ${length}` : "The day"}</th>
            <th scope="col" className="pb-1 text-right font-normal">Morning</th>
            <th scope="col" className="pb-1 text-right font-normal">Evening</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, a, b]) => (
            <tr key={label}>
              <th scope="row" className="py-0.5 text-left font-normal">{label}</th>
              <td className="py-0.5 text-right font-readout tabular-nums">{hm(a)}</td>
              <td className="py-0.5 text-right font-readout tabular-nums">{hm(b)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className={cn("text-[12.5px] leading-snug text-muted-foreground")}>
        At noon ({nicosiaTime(t.noon)}) the sun is {Math.round(t.noonAltitude)}° up. Twilights begin and end with the sun 18°, 12° and 6° below the horizon; the golden hour is the sun lower than 6°.
      </p>
    </div>
  )
}

registerTopicSection({ id: "daylight", topic: "outside", order: 12, Section: DaylightSection })
