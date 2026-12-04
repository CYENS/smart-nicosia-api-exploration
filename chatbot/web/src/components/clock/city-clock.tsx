/* The city clock: one time control for the whole twin. Folded into the now line by default; shown,
   it runs across the top of the open map. Live by default; drag the track (or use the arrow
   keys) back to any moment the twin's memory holds, or go to a day: years back where the memory
   holds the weather (the devices read as unknown there).
   A replay from the chat is a range on it with play, pause and speed. Compare holds a second
   moment and splits the map with a swipe. */
import {
  CalendarIcon, ChevronUpIcon, CloudSunIcon, ColumnsIcon, EllipsisIcon, FilmIcon, HistoryIcon,
  PauseIcon, PlayIcon, RadioIcon, XIcon,
} from "lucide-react"
import { useState, type FormEvent } from "react"

import { ClockTrack } from "@/components/clock/track"
import { CLOCK_ID } from "@/components/shell/now-line"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Kbd } from "@/components/ui/kbd"
import { Label } from "@/components/ui/label"
import { Popover, PopoverContent, PopoverDescription, PopoverHeader, PopoverTitle, PopoverTrigger } from "@/components/ui/popover"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  SPANS, clearRange, compareAt, compareName, cycleSpeed, devicesFrom, earliest, fmtMoment, focusClock,
  fromWall, goLive, isFutureAt, latest, relativeMoment, setAt, setCompare, setExpanded, setSpan, toWall,
  togglePlay, useClock, type Compare, type Span,
} from "@/lib/clock"
import { useGeometry } from "@/lib/geometry"
import { CLOCK_H } from "@/lib/layout"
import { useMapUi } from "@/lib/map/engine"
import { cn } from "@/lib/utils"

const DAY = 24 * 3600e3

function nothingRecorded(strip: ReturnType<typeof useClock.getState>["strip"]) {
  if (!strip || strip.live) return false
  return [strip.lights, strip.parking, strip.bins, strip.air].every((r) => !r || r.unknown)
}

function MomentLabel() {
  const at = useClock((s) => s.at)
  const now = useClock((s) => s.now)
  const rangeForecast = useClock((s) => !!s.range?.geometry && s.range.end > s.now)
  const future = isFutureAt(at, now)
  const loading = useClock((s) => s.loading)
  const strip = useClock((s) => s.strip)
  const empty = at !== null && !future && !loading && nothingRecorded(strip)
  const weatherOnly = empty && !!strip?.weather // years back, the memory may hold only the weather
  return (
    <div className="flex min-w-0 flex-col justify-center gap-0.5 leading-none">
      {at === null ? (
        <span className="flex items-center gap-1.5 text-[12px] text-sodium">
          <span className="live-dot size-2 rounded-full bg-sodium" aria-hidden="true" />
          Live
        </span>
      ) : future ? (
        <span className="flex items-center gap-1 truncate text-[12px] text-forecast">
          <CloudSunIcon className="size-3.5 shrink-0" aria-hidden="true" />
          {loading ? "Reading the forecast" : `Forecast, ${relativeMoment(at, now)}`}
        </span>
      ) : (
        <span className={cn("flex items-center gap-1 truncate text-[12px]", empty && !weatherOnly ? "text-signal" : "text-muted-foreground")}>
          <HistoryIcon className="size-3.5 shrink-0" aria-hidden="true" />
          {rangeForecast ? "Forecast" : weatherOnly ? "Only the weather is held" : empty ? "No record of this moment" : loading ? "Reading the twin's memory" : relativeMoment(at, now)}
        </span>
      )}
      <span className={cn("truncate font-readout text-[17px] font-semibold", future ? "text-forecast" : at !== null && "text-sodium")}>
        {fmtMoment(at ?? now)}
      </span>
    </div>
  )
}

function Chip({ icon: Icon, children, onClose, closeLabel }: {
  icon: React.ComponentType<{ className?: string }>; children: React.ReactNode; onClose: () => void; closeLabel: string
}) {
  return (
    <span className="flex h-7 min-w-0 items-center gap-1.5 rounded-md border border-line bg-night/60 pr-0.5 pl-2 text-[12.5px]">
      <Icon className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate">{children}</span>
      <Button variant="ghost" size="icon-xs" aria-label={closeLabel} onClick={onClose}><XIcon /></Button>
    </span>
  )
}

function SpanToggle({ className }: { className?: string }) {
  const span = useClock((s) => s.span)
  return (
    <ToggleGroup
      aria-label="How much time the track shows"
      size="sm"
      spacing={0}
      variant="outline"
      value={[span]}
      onValueChange={(v) => { if (v[0]) setSpan(v[0] as Span) }}
      className={className}
    >
      {SPANS.map((s) => (
        <ToggleGroupItem
          key={s.id}
          value={s.id}
          className="h-7 px-2 font-condensed text-[12.5px] hover:text-foreground"
        >
          {s.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

function compareValue(c: Compare | null) {
  if (!c) return "off"
  if ("offset" in c) return c.offset === -DAY ? "yesterday" : c.offset === -7 * DAY ? "last_week" : "held"
  return "held"
}

function CompareMenu() {
  const compare = useClock((s) => s.compare)
  const at = useClock((s) => s.at)
  const now = useClock((s) => s.now)
  const value = compareValue(compare)
  const on = compare !== null
  const choose = (v: string) => {
    if (v === "off") setCompare(null)
    else if (v === "yesterday") setCompare({ offset: -DAY })
    else if (v === "last_week") setCompare({ offset: -7 * DAY })
    else if (v === "held") setCompare({ at: at ?? Math.floor(now / 900e3) * 900e3 })
  }
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger
          render={
            <DropdownMenuTrigger
              render={
                <Button
                  data-clock-part="compare"
                  variant={on ? "secondary" : "ghost"}
                  size="sm"
                  aria-label={on ? "Compare two moments (on)" : "Compare two moments"}
                  className={cn("h-7 gap-1.5 px-2 data-popup-open:bg-accent", on && "bg-sodium/[0.14] inset-ring-1 inset-ring-sodium/55 hover:bg-sodium/20 *:[svg]:text-sodium")}
                />
              }
            />
          }
        >
          <ColumnsIcon data-icon="inline-start" />
          <span className="hidden @[520px]:inline">Compare</span>
        </TooltipTrigger>
        <TooltipContent>Compare two moments with a swipe across the map</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Compare the clock's moment with</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={value} onValueChange={choose}>
            <DropdownMenuRadioItem closeOnClick value="last_week">The same time last week</DropdownMenuRadioItem>
            <DropdownMenuRadioItem closeOnClick value="yesterday">The same time yesterday</DropdownMenuRadioItem>
            <DropdownMenuRadioItem closeOnClick value="held">{value === "held" ? "The moment held" : "This moment, held while you move the clock"}</DropdownMenuRadioItem>
            <DropdownMenuSeparator />
            <DropdownMenuRadioItem closeOnClick value="off">Nothing (no comparison)</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const dayLabel = (t: number) =>
  new Date(t).toLocaleDateString("en-GB", { timeZone: "Asia/Nicosia", day: "numeric", month: "short", year: "numeric" })

// Go to a day, at the same time of day as the clock shows: back to the oldest weather the memory
// holds, or ahead to the active weather forecast horizon.
function GoToDay() {
  const [open, setOpen] = useState(false)
  const [value, setValue] = useState("")
  const now = useClock((s) => s.now)
  const floor = useClock((s) => earliest(s))
  const ceiling = useClock((s) => latest(s))
  const devices = useClock((s) => devicesFrom(s))
  const geometry = useClock((s) => !!s.range?.geometry)
  if (geometry) return null
  const min = toWall(floor).slice(0, 10)
  const max = toWall(ceiling).slice(0, 10)
  const hasForecast = ceiling > now + 3600e3
  const quickDays = [
    { label: "Today", day: toWall(now).slice(0, 10) },
    { label: "Tomorrow", day: toWall(now + DAY).slice(0, 10) },
    { label: "+3 days", day: toWall(now + 3 * DAY).slice(0, 10) },
    { label: "+7 days", day: toWall(now + 7 * DAY).slice(0, 10) },
  ].filter((q) => q.day <= max)
  const bad = !value
    ? "Choose a day."
    : value < min
      ? `The clock goes back to ${dayLabel(floor)}.`
      : value > max
        ? (hasForecast ? `The weather forecast reaches to ${dayLabel(ceiling)}.` : "That day hasn't come yet.")
        : null

  function jumpTo(dayStr: string) {
    const s = useClock.getState()
    setAt(fromWall(`${dayStr}T${toWall(s.at ?? s.now).slice(11)}`))
    setOpen(false)
    if (!s.expanded) setExpanded(true)
    focusClock("track")
  }

  function go(e: FormEvent) {
    e.preventDefault()
    if (bad) return
    jumpTo(value)
  }

  return (
    <Popover open={open} onOpenChange={(o) => {
      setOpen(o)
      if (o) { const s = useClock.getState(); setValue(toWall(s.at ?? s.now).slice(0, 10)) }
    }}>
      <Tooltip>
        <TooltipTrigger render={<PopoverTrigger render={<Button variant="ghost" size="sm" aria-label="Go to a day" className="h-7 gap-1.5 px-2 data-popup-open:bg-accent" />} />}>
          <CalendarIcon data-icon="inline-start" />
          <span className="hidden @[720px]:inline">Day</span>
        </TooltipTrigger>
        <TooltipContent>Go to a day</TooltipContent>
      </Tooltip>
      <PopoverContent align="end" className="w-76">
        <form onSubmit={go} className="flex flex-col gap-3">
          <PopoverHeader>
            <PopoverTitle>Go to a day</PopoverTitle>
            <PopoverDescription>
              Back to {dayLabel(floor)}{hasForecast ? `, or ahead to ${dayLabel(ceiling)} for the weather forecast` : ""}.
              {floor < devices ? ` Before ${dayLabel(devices)} only the weather is held.` : ""}
            </PopoverDescription>
          </PopoverHeader>
          {quickDays.length > 1 && (
            <div className="flex flex-wrap gap-1.5">
              {quickDays.map((q) => (
                <Button key={q.label} type="button" variant={value === q.day ? "secondary" : "outline"} size="xs"
                  onClick={() => jumpTo(q.day)}>
                  {q.label}
                </Button>
              ))}
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="clock-day">Day</Label>
            <Input id="clock-day" type="date" min={min} max={max} value={value} aria-invalid={!!value && !!bad}
              aria-describedby={value && bad ? "clock-day-error" : undefined} onChange={(e) => setValue(e.target.value)} />
            {value && bad && <p id="clock-day-error" className="text-xs text-signal">{bad}</p>}
          </div>
          <Button type="submit" size="sm" disabled={!!bad}>Go</Button>
        </form>
      </PopoverContent>
    </Popover>
  )
}

// On a narrow clock: the span and the speed, in a menu.
function MoreMenu() {
  const span = useClock((s) => s.span)
  const speed = useClock((s) => s.speed)
  const geometry = useClock((s) => s.range?.geometry)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label="More clock settings" className="@[640px]:hidden" />}>
        <EllipsisIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        {geometry ? (
          <DropdownMenuItem onClick={() => { clearRange(); goLive(); focusClock("play") }}>
            Close playback range
          </DropdownMenuItem>
        ) : <DropdownMenuGroup>
          <DropdownMenuLabel>The track shows</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={span} onValueChange={(v) => setSpan(v as Span)}>
            {SPANS.map((s) => <DropdownMenuRadioItem closeOnClick key={s.id} value={s.id}>{s.label === "6 h" ? "6 hours" : `A ${s.label.toLowerCase()}`}</DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>}
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>Playback speed</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={String(speed)} onValueChange={(v) => useClock.setState({ speed: Number(v) })}>
            {[1, 2, 4, 8].map((x) => <DropdownMenuRadioItem closeOnClick key={x} value={String(x)}>{x}×</DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function LiveButton() {
  const live = useClock((s) => s.at === null)
  if (live) return null
  return (
    <Tooltip>
      <TooltipTrigger render={<Button size="sm" className="h-7 gap-1.5 px-2 @[460px]:px-2.5" onClick={() => { goLive(); focusClock(useClock.getState().expanded ? "track" : "toggle") }} />}>
        <RadioIcon data-icon="inline-start" />
        <span className="hidden @[460px]:inline">Back to live</span>
        <span className="@[460px]:hidden">Live</span>
      </TooltipTrigger>
      <TooltipContent>Back to now <Kbd>L</Kbd></TooltipContent>
    </Tooltip>
  )
}

function PlayButton() {
  const playing = useClock((s) => s.playing)
  const hasRange = useClock((s) => s.range !== null)
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            data-clock-part="play"
            size="icon-sm"
            variant="secondary"
            className={cn("shrink-0 rounded-full", playing && "bg-sodium text-night hover:bg-sodium/85")}
            aria-label={playing ? "Pause" : hasRange ? "Play the replay" : "Play from here"}
            onClick={togglePlay}
          />
        }
      >
        {playing ? <PauseIcon /> : <PlayIcon />}
      </TooltipTrigger>
      <TooltipContent>{playing ? "Pause" : hasRange ? "Play the replay" : "Play the city forward from this moment"} <Kbd>Space</Kbd></TooltipContent>
    </Tooltip>
  )
}

// The city clock's console: across the top of the open map, under the top band, while shown. The
// now line (components/shell/now-line.tsx) is the clock folded up, and holds its keys.
export function CityClock() {
  const g = useGeometry()
  const expanded = useClock((s) => s.expanded)
  const at = useClock((s) => s.at)
  const now = useClock((s) => s.now)
  const future = isFutureAt(at, now)
  const strip = useClock((s) => s.strip)
  const forecastProvider = useClock((s) => s.track?.forecastProvider)
  const providerShort = strip?.forecast?.short ?? forecastProvider?.short
  const range = useClock((s) => s.range)
  const speed = useClock((s) => s.speed)
  const playing = useClock((s) => s.playing)
  const compare = useClock((s) => s.compare)
  const other = useClock((s) => compareAt(s))
  const replay = useMapUi((s) => (range?.ref ? s.replays[range.ref] : null))

  if (!expanded) return null
  const place = { top: g.clockTop, left: g.clockLeft, right: g.clockRight }
  const vs = compareName(compare, other)

  return (
    <div className="pointer-events-none absolute z-20 flex justify-center" style={place}>
      <section
        id={CLOCK_ID}
        aria-label="City clock"
        className={cn(
          "@container panel-float pointer-events-auto flex w-full max-w-[860px] flex-col justify-between rounded-xl px-2.5 pt-2 pb-1.5 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-top-1",
          future && "border-forecast/50",
        )}
        style={{ height: CLOCK_H }}
        onKeyDown={(e) => {
          if (e.key === "Escape" && !e.defaultPrevented && !(e.target as HTMLElement).closest("[role=menu]")) {
            e.preventDefault()
            setExpanded(false)
            focusClock("toggle")
          }
        }}
      >
        <div className="flex h-[34px] min-w-0 items-center gap-1.5">
          <PlayButton />
          <div className="min-w-0 flex-1 pl-1"><MomentLabel /></div>
          <div className="flex shrink-0 items-center justify-end gap-1">
            {future && providerShort && (
              <Badge variant="outline" className="hidden h-6 border-forecast/40 bg-forecast/10 text-forecast @[760px]:inline-flex">
                {providerShort}
              </Badge>
            )}
            {range && (
              <span className="hidden min-w-0 @[560px]:flex">
                <Chip icon={FilmIcon} onClose={() => { clearRange(); goLive(); focusClock("play") }} closeLabel="Close the replay">
                  {range.title}
                  {replay?.reading && <span className="ml-1.5 font-readout font-semibold">{replay.reading}</span>}
                </Chip>
              </span>
            )}
            {vs && (
              <span className="hidden min-w-0 @[460px]:flex">
                <Chip icon={ColumnsIcon} onClose={() => { setCompare(null); focusClock("compare") }} closeLabel="Stop comparing">vs {vs}</Chip>
              </span>
            )}
            {(range || playing) && (
              <Tooltip>
                <TooltipTrigger render={<Button variant="ghost" size="sm" aria-label={`Playback speed ${speed}×, change it`} className={cn("hidden h-7 px-2 font-readout @[640px]:inline-flex", speed > 1 && "text-sodium")} onClick={cycleSpeed} />}>
                  {speed}×
                </TooltipTrigger>
                <TooltipContent>Playback speed</TooltipContent>
              </Tooltip>
            )}
            {!range?.geometry && <SpanToggle className="hidden @[640px]:flex" />}
            <GoToDay />
            <CompareMenu />
            {/* On a desktop the now line keeps its Live button beside it; a phone's console stands in for the now line. */}
            {!g.desktop && <LiveButton />}
            <MoreMenu />
            <Tooltip>
              <TooltipTrigger render={<Button data-clock-part="toggle" variant="ghost" size="icon-sm" aria-label="Hide the city clock" aria-expanded onClick={() => { setExpanded(false); focusClock("toggle") }} />}>
                <ChevronUpIcon />
              </TooltipTrigger>
              <TooltipContent>Hide the city clock <Kbd>Esc</Kbd></TooltipContent>
            </Tooltip>
          </div>
        </div>
        <ClockTrack />
      </section>
    </div>
  )
}
