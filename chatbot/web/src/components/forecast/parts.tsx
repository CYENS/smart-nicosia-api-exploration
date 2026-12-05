/* Pieces of the forecast that several places show: the legend (a vertical stack of labelled
   boxes at the map's right edge, a horizontal strip on a phone, a slim ramp in the Layers sheet),
   its unit menu, the quiet line naming the model, grid and run, the footnotes honesty needs, the
   Layers sheet row's summary and the Outside card's section. Colour never carries a value alone:
   every box prints its number. */
import { CheckIcon, ChevronDownIcon, CloudSunIcon } from "lucide-react"
import { useMemo } from "react"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { fmtMoment, useClock } from "@/lib/clock"
import { runLine, type ModelRun } from "@/lib/forecast/catalog"
import { hexRgb, inkOn, lightness, mixRgb, rgbHex } from "@/lib/forecast/color"
import { listWords, modelGives, type LayerId } from "@/lib/forecast/layers"
import { totalSpan } from "@/lib/forecast/map"
import { useMeasuredParts } from "@/lib/forecast/measured"
import { useOverlayLegendLines } from "@/lib/forecast/overlays"
import { cssGradient, legendBoxes, rampFor, type LegendBox } from "@/lib/forecast/ramps"
import { setModel, setSpeedUnit, useForecast, useShown, type Shown } from "@/lib/forecast/store"
import {
  BEAUFORT_MS, SPEED_UNITS, UNIT_LABEL, baseUnit, convert, fmtValue, type SpeedUnit, type Unit,
} from "@/lib/forecast/units"
import { stepAt } from "@/lib/forecast/time"
import { openWeather } from "@/lib/forecast/workspace"
import { cn } from "@/lib/utils"

const CONSOLE = "#15233a"

// The unit the reader sees the open layer in.
export function useUnit(sh: Shown | null): Unit {
  const speed = useForecast((s) => s.speedUnit)
  if (!sh) return "ms"
  return sh.option.quantity === "speed" ? speed : baseUnit(sh.option.quantity)
}

type Box = { key: string; label: string; fill: string; ink: string; empty: boolean; band?: string; title: string }

// The legend's boxes in the reader's unit, lowest first. Beaufort has its own boxes, one a force.
export function useBoxes(sh: Shown | null, unit: Unit): Box[] {
  const colourBlind = useForecast((s) => s.colourBlind)
  return useMemo(() => {
    if (!sh) return []
    const ramp = rampFor(sh.option.ramp, colourBlind)
    const toBox = (b: LegendBox, label: string): Box => {
      // The colour as it shows on the dark map: composited over the console's own colour.
      const shownRgb = mixRgb(hexRgb(CONSOLE), hexRgb(b.color), b.alpha)
      const fill = rgbHex(shownRgb)
      return {
        key: `${b.v}`, label, fill, ink: inkOn(fill), empty: b.alpha < 0.08, band: b.band,
        title: b.band ? `${b.band}: from ${label} ${UNIT_LABEL[unit]}` : `${label} ${UNIT_LABEL[unit]}`,
      }
    }
    if (unit === "bft") {
      // Forces 0 to 11, each box coloured at the middle of its speeds.
      return BEAUFORT_MS.map((hi, f) => {
        const lo = f === 0 ? 0 : BEAUFORT_MS[f - 1]
        const mid = (lo + hi) / 2
        const b = legendBoxes({ ...ramp, legend: [mid] })[0]
        return toBox({ ...b, v: mid }, String(f))
      })
    }
    return legendBoxes(ramp).map((b) => toBox(b, fmtValue(convert(b.v, unit), unit)))
  }, [sh, unit, colourBlind])
}

// The unit chip: one box and one place for a fixed unit ("°C") and for the wind's unit menu
// ("m/s" with its chevron), as wide as the legend's boxes on a desktop.
const CHIP = "inline-flex h-6 shrink-0 items-center justify-center gap-0.5 rounded-md border border-line bg-console px-1 font-readout text-[12.5px] leading-none font-semibold text-foreground shadow-sm"

export function UnitMenu({ sh, unit, className }: { sh: Shown; unit: Unit; className?: string }) {
  if (sh.option.quantity !== "speed") {
    return <span className={cn(CHIP, className)} title={`In ${UNIT_LABEL[unit]}`}>{UNIT_LABEL[unit]}</span>
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="outline" size="xs" aria-label={`Unit: ${SPEED_UNITS.find((u) => u.id === unit)?.long}. Change it`}
          className={cn(CHIP, "hover:bg-accent dark:border-line dark:bg-console dark:hover:bg-accent data-popup-open:bg-accent", className)} />}
      >
        {UNIT_LABEL[unit]}
        <ChevronDownIcon data-icon="inline-end" className="size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Wind in</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={unit} onValueChange={(v) => setSpeedUnit(v as SpeedUnit)}>
            {SPEED_UNITS.map((u) => (
              <DropdownMenuRadioItem closeOnClick key={u.id} value={u.id}>
                <span className="font-readout">{u.label}</span>
                <span className="text-muted-foreground">{u.long}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// The model, its grid and run, in one quiet line; a stale run with its age.
export function modelCaption(m: ModelRun | null) {
  if (!m) return null
  const age = m.run !== null ? Math.round((Date.now() - m.run) / 3600e3) : null
  const stale = m.stale ? `, ${age ?? "many"} hours old and no newer run has come` : ""
  return `${m.name}${m.grid ? ` ${m.grid}` : ""}, ${runLine(m)}${stale}`
}

// The footnotes for the layer on show.
export function useNotes(sh: Shown | null) {
  const at = useClock((s) => s.at)
  const now = useClock((s) => s.now)
  const range = useClock((s) => s.range)
  void at; void now; void range // the rain total's span follows the clock
  if (!sh) return []
  const notes = [...sh.option.notes]
  // The model's own word for what the field is, when the usual one doesn't hold (the WRF's wind
  // is the value at each frame).
  const own = sh.model && sh.variable ? sh.model.fieldNotes?.[sh.variable.id] : undefined
  if (own) notes[0] = own
  // A rain rate over a step longer than an hour is the step's mean (the WRF's, every 3 hours).
  const step = sh.option.quantity === "rain_rate" && sh.model ? stepAt(sh.model.times, at ?? now) : null
  if (step && step > 1) notes[0] = `Rain and snow as water, the mean rate over the ${step} hours before.`
  // A model that publishes no ground height (the Department's WRF) is drawn as it is, and the
  // legend (which shows two notes) says so second.
  if (sh.option.lapse && sh.model && !sh.model.heights) notes.splice(1, 0, `The model's own temperature at its ${sh.model.grid || "own"} ground, not adjusted for height.`)
  else if (sh.option.lapse) notes.push("Adjusted for the height of the ground (6.5 °C for every 1,000 m); on calm, clear nights valleys can be colder than shown.")
  if (sh.option.total) {
    const span = totalSpan()
    if (span.to > span.from) notes.unshift(`Rain added up from ${fmtMoment(span.from)} to ${fmtMoment(span.to)}.`)
    else notes.unshift("Move the clock ahead to add up the rain from now.")
  }
  return notes
}

// The legend: a vertical stack at the map's right edge on a desktop.
export function LegendStack({ sh }: { sh: Shown }) {
  const unit = useUnit(sh)
  const boxes = useBoxes(sh, unit)
  const notes = useNotes(sh)
  const caption = modelCaption(sh.model)
  const overlays = useOverlayLegendLines()
  return (
    <figure aria-label={`Legend: ${sh.option.title} in ${UNIT_LABEL[unit]}`} className="pointer-events-auto flex flex-col items-end gap-1.5">
      <div className="flex flex-col items-end gap-1">
        <figcaption className="rounded-md bg-console/85 px-2 py-0.5 text-[12.5px] font-semibold shadow-sm backdrop-blur-sm">{sh.option.title}</figcaption>
        <UnitMenu sh={sh} unit={unit} className="w-[46px]" />
      </div>
      <ol className="flex w-[46px] flex-col-reverse overflow-hidden rounded-md border border-line shadow-md" aria-label="Colours, lowest at the bottom">
        {boxes.map((b) => (
          <li
            key={b.key}
            title={b.title}
            className={cn("flex h-[18px] items-center justify-center font-readout text-[12px] leading-none font-semibold tabular-nums", b.empty && "bg-[repeating-linear-gradient(135deg,rgb(135_152_176/0.18)_0_2px,transparent_2px_6px)] font-medium text-muted-foreground")}
            style={b.empty ? { backgroundColor: CONSOLE } : { backgroundColor: b.fill, color: b.ink }}
          >
            <span className="sr-only">{b.band ? `${b.band}, from ` : ""}</span>
            {b.label}
          </li>
        ))}
      </ol>
      <div className="max-w-[216px] rounded-md bg-console/85 px-2 py-1 text-right text-[11.5px] leading-snug text-muted-foreground shadow-sm backdrop-blur-sm">
        {caption && <p className="text-foreground/80">{caption}</p>}
        {overlays.map((n) => <p key={n}>{n}.</p>)}
        {notes.slice(0, 2).map((n) => <p key={n}>{n}</p>)}
      </div>
    </figure>
  )
}

// The legend on a phone: one strip of boxes above the sheet, the unit at its start, the model
// and the first footnote under it.
export function LegendStrip({ sh }: { sh: Shown }) {
  const unit = useUnit(sh)
  const boxes = useBoxes(sh, unit)
  const notes = useNotes(sh)
  const caption = modelCaption(sh.model)
  const overlays = useOverlayLegendLines()
  return (
    <figure aria-label={`Legend: ${sh.option.title} in ${UNIT_LABEL[unit]}`} className="pointer-events-auto flex flex-col gap-1 rounded-lg bg-console/90 p-1.5 shadow-md backdrop-blur-sm">
      <div className="flex items-center gap-1.5">
        <figcaption className="shrink-0 text-[12px] font-semibold">{sh.option.title}</figcaption>
        <UnitMenu sh={sh} unit={unit} />
        <ol className="flex min-w-0 flex-1 overflow-hidden rounded border border-line" aria-label="Colours, lowest first">
          {boxes.map((b) => (
            <li key={b.key} title={b.title}
              className={cn("flex h-[18px] min-w-0 flex-1 items-center justify-center font-readout text-[11px] leading-none font-semibold tabular-nums", b.empty && "font-medium text-muted-foreground")}
              style={b.empty ? { backgroundColor: CONSOLE } : { backgroundColor: b.fill, color: b.ink }}>
              {b.label}
            </li>
          ))}
        </ol>
      </div>
      <p className="truncate text-[11px] leading-tight text-muted-foreground">{[caption, ...overlays, notes[0]].filter(Boolean).join(". ")}</p>
    </figure>
  )
}

// In the legend's place when the chosen model lacks the layer: what is missing, what the model
// gives instead, and the one way on, where the reader is looking (the panel keeps its notice).
// The words are announced as they appear; the button is in the Tab order, and after it the
// keyboard goes to the model select, which now names the model drawn.
// Show the layer from the model offered, and give the keyboard to the model select, which then
// names it (the button that was pressed goes away with the notice).
export function showOffered(sh: Shown) {
  if (!sh.offer) return
  setModel(sh.layer.group, sh.offer.id)
  requestAnimationFrame(() => requestAnimationFrame(() => {
    document.querySelector<HTMLElement>('[role="combobox"][aria-labelledby="wx-model"]')?.focus()
  }))
}

export function LegendMissing({ sh, phone = false }: { sh: Shown; phone?: boolean }) {
  const catalog = useForecast((s) => s.catalog)
  if (!sh.chosen) return null
  const gives = catalog ? modelGives(catalog.variables, sh.chosen.id) : []
  const offer = sh.offer
  const show = () => showOffered(sh)
  return (
    <section aria-label={`${sh.option.title}: not in ${sh.chosen.short}`}
      className={cn("pointer-events-auto flex flex-col gap-1.5 rounded-lg border border-line bg-console/90 shadow-md backdrop-blur-sm",
        phone ? "p-2" : "w-[232px] p-2.5")}>
      <p role="status" aria-live="polite" className="flex flex-col gap-0.5 text-[12px] leading-snug text-muted-foreground">
        <span className="text-[13px] font-semibold text-foreground">{sh.chosen.short} has no {sh.option.title.toLowerCase()}</span>
        {gives.length > 0 && <span>It gives {listWords(gives)}.</span>}
        {!offer && <span>No model has this layer yet; choose another.</span>}
      </p>
      {offer && (
        <Button variant="outline" size="sm" className="self-start" onClick={show}>
          Show it from {offer.short}
        </Button>
      )}
    </section>
  )
}

// A slim ramp with its ends, for the Layers sheet's row and the chat's layer key.
export function ForecastRowLegend() {
  const sh = useShown()
  const unit = useUnit(sh)
  const colourBlind = useForecast((s) => s.colourBlind)
  const measured = useMeasuredParts(sh?.layer.measured ? sh.layer.id : null)
  if (measured) return measured.RowLegend ? <measured.RowLegend /> : null
  if (!sh) return null
  const ramp = rampFor(sh.option.ramp, colourBlind)
  const vis = ramp.stops.filter((s) => (s.a ?? 1) > 0)
  const lo = vis[0].v, hi = vis[vis.length - 1].v
  return (
    <div className="flex flex-col gap-1">
      <div className="h-2 rounded-full border border-line" style={{ background: cssGradient(ramp) }} aria-hidden="true" />
      <div className="flex justify-between gap-2 font-readout text-[12px] text-muted-foreground">
        <span>{fmtValue(convert(lo, unit), unit)}</span>
        <span className="truncate">{sh.option.title} in {UNIT_LABEL[unit]}</span>
        <span>{fmtValue(convert(hi, unit), unit)}</span>
      </div>
    </div>
  )
}

export function ForecastKey() {
  return <ForecastRowLegend />
}

export function ForecastRowSummary({ layer }: { layer: LayerId }) {
  const sh = useShown()
  const open = useForecast((s) => s.open)
  const on = open && sh?.layer.id === layer
  const measured = useMeasuredParts(on && sh?.layer.measured ? layer : null)
  if (measured?.RowSummary) return <measured.RowSummary />
  if (!on || !sh) return <>{LAYER_HINTS[layer]}</>
  if (!sh.model) return <>{sh.option.title}: {sh.chosen ? `${sh.chosen.short} doesn't have it` : "no model has it yet"}</>
  return <>{sh.option.title} from {sh.model.short}</>
}

const LAYER_HINTS: Record<LayerId, string> = {
  wind: "The wind over Cyprus by the hour, in its workspace",
  temperature: "Air temperature, corrected for the ground's height",
  rain: "Rain as it falls, or added up",
  clouds: "All cloud, or low, middle and high",
  satellite: "The sky from space: visible or infrared, measured",
  waves: "Waves, swell and wind waves over the sea",
  sea_temp: "The sea's surface temperature",
  air: "PM2.5, PM10, Saharan dust and UV",
  thunder: "Energy for storms (CAPE)",
}

// The Outside card's way into the forecast.
export function OutsideForecast() {
  return (
    <div className="flex flex-col gap-2">
      <p className="text-[13px] leading-snug text-muted-foreground">
        The week over Cyprus: wind, rain, cloud, waves and air for the whole island and its sea, hour by hour.
      </p>
      <Button variant="outline" size="sm" className="self-start" onClick={() => openWeather()}>
        <CloudSunIcon data-icon="inline-start" />
        Open the forecast
      </Button>
    </div>
  )
}

// A tick mark for "on" in a list (kept here so the panel's rows match the sheet's).
export function OnMark({ on }: { on: boolean }) {
  return on ? <CheckIcon className="size-4 text-sodium" aria-hidden="true" /> : null
}

// Whether a colour is light enough to need dark ink (for the probe's swatch).
export const isLight = (hex: string) => lightness(hex) > 0.68
