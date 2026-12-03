/* The weather's history on /admin: what the twin's memory holds of the weather over central
   Nicosia (hour by hour, from Open-Meteo), year by year, and the weather backfill that fills older
   years a month at a time. The weather job that keeps the hours as they pass is a row in the jobs
   list (group "Weather"); this section is the history behind it. Composed from shadcn Card,
   Dialog, Field, ToggleGroup, Switch, Input, Progress, Alert, Badge and Empty. The data and the
   changes go through lib/collectors.ts (chatbot/collectors.py on the server). */
import { CloudSunIcon, HistoryIcon, SquareIcon, TriangleAlertIcon } from "lucide-react"
import { useEffect, useState, type FormEvent } from "react"
import { toast } from "sonner"

import { Dot, type Tone } from "@/components/admin/job-row"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  ago, clockTime, estimateWeather, number, startWeatherBackfill, stopWeatherBackfill, useCollectors,
  type CollectorsReport, type WeatherBackfill, type WeatherEstimate, type WeatherReport,
} from "@/lib/collectors"
import { cn } from "@/lib/utils"

const CAPS = [500, 1500, 3000, 6000]

// "1 Jul 1999" from an ISO day or instant (the server's days are UTC days).
function day(iso: string | null): string {
  if (!iso) return ""
  return new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso).toLocaleDateString("en-GB", {
    timeZone: "UTC", day: "numeric", month: "short", year: "numeric",
  })
}

function yearsAgo(today: string, years: number): string {
  const d = new Date(`${today}T00:00:00Z`)
  d.setUTCFullYear(d.getUTCFullYear() - years)
  return d.toISOString().slice(0, 10)
}

// -- what the memory holds -------------------------------------------------------------------

// One square a year, from the oldest year held to this one: full sodium when the memory holds
// every hour of it, fainter for part of it, an outline for none. The text beside says the same.
function Years({ w }: { w: WeatherReport }) {
  const { years } = w.held
  if (!years.length) return null
  const thisYear = Number(w.limits.today.slice(0, 4))
  const first = years[0].year
  const byYear = new Map(years.map((y) => [y.year, y]))
  const all = Array.from({ length: thisYear - first + 1 }, (_, i) => first + i)
  const full = years.filter((y) => y.hours >= y.of).length
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap gap-[3px]" aria-hidden="true">
        {all.map((year) => {
          const y = byYear.get(year)
          const share = y ? y.hours / y.of : 0
          return (
            <span
              key={year}
              title={`${year}: ${y ? `${number(y.hours)} of ${number(y.of)} hours` : "nothing held"}`}
              className={cn(
                "size-3 rounded-[3px]",
                share >= 0.999 ? "bg-sodium" : share > 0 ? "bg-sodium/40" : "border border-muted-foreground/40",
              )}
            />
          )
        })}
      </div>
      <p className="text-xs text-muted-foreground">
        One square a year from {first}: {full === 1 ? "1 year" : `${full} years`} held in full
        {years.length > full ? `, ${years.length - full} in part` : ""}.
      </p>
    </div>
  )
}

function Held({ w }: { w: WeatherReport }) {
  const h = w.held // lib/collectors.ts keeps the last one read while the memory is busy
  if (!h.readable && !h.hours) {
    return <p className="text-sm text-muted-foreground">The memory is busy for a moment; what it holds shows again shortly.</p>
  }
  if (!h.hours) {
    return (
      <Empty className="border border-dashed py-6">
        <EmptyHeader>
          <EmptyMedia variant="icon"><CloudSunIcon /></EmptyMedia>
          <EmptyTitle>No weather kept yet</EmptyTitle>
          <EmptyDescription>
            Backfill past years to replay their weather on the city clock, and start collecting to keep each hour
            as it passes.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }
  const parts = (["history", "forecast", "era5"] as const)
    .filter((k) => h.by_source[k])
    .map((k) => `${number(h.by_source[k])} from the ${w.sources[k]}`)
  return (
    <div className="flex flex-col gap-3">
      <p className="font-readout text-lg">
        {number(h.hours)} hours, {day(h.from)} to {day(h.to)}
      </p>
      <Years w={w} />
      <ul className="flex flex-col gap-0.5 text-sm text-muted-foreground">
        {parts.map((p) => <li key={p}>{p}</li>)}
        <li>
          {h.air_hours
            ? `Dust for ${number(h.air_hours)} hours, from ${day(h.air_from)}`
            : "No dust yet: it starts in 2019"}
        </li>
        {h.missing_hours > 0 && <li>{number(h.missing_hours)} hours in between aren't held</li>}
      </ul>
    </div>
  )
}

// -- the running backfill --------------------------------------------------------------------

function badge(b: WeatherBackfill): { tone: Tone; label: string; variant: "secondary" | "outline" | "destructive" } {
  if (b.elsewhere_now) return { tone: "live", label: "Running from the command line", variant: "secondary" }
  if (b.status === "running") return { tone: "live", label: "Running", variant: "secondary" }
  if (b.status === "stopping") return { tone: "live", label: "Stopping", variant: "secondary" }
  if (b.status === "stopped") return { tone: "idle", label: "Stopped", variant: "outline" }
  if (b.status === "error") return { tone: "error", label: "Failed", variant: "destructive" }
  if (b.stopped_by_cap || b.stopped_by_limit) return { tone: "ok", label: "Paused at a limit", variant: "outline" }
  return { tone: "ok", label: "Finished", variant: "outline" }
}

function title(b: WeatherBackfill): string {
  if (b.elsewhere_now) return "A weather backfill command is running"
  if (b.status === "running") return b.month ? `Fetching ${b.month}` : "Starting"
  if (b.status === "stopping") return "Stopping after this month"
  if (b.status === "stopped") return "Weather backfill stopped"
  if (b.status === "error") return "The weather backfill failed"
  if (b.stopped_by_limit) return "Open-Meteo's free calls are spent for today"
  if (b.stopped_by_cap) return "Stopped at its call limit"
  return "Weather backfill finished"
}

function Progressing({ r, onContinue }: { r: CollectorsReport; onContinue: () => void }) {
  const b = r.weather.backfill
  const stopping = useCollectors((s) => !!s.pending.weather_backfill_stop)
  const active = b.status === "running" || b.status === "stopping"
  const looked = b.months_done + b.months_held
  const pct = b.months_total ? Math.round((looked / b.months_total) * 100) : 0
  const meta = badge(b)
  const canContinue = !active && (b.status === "stopped" || b.stopped_by_cap || b.stopped_by_limit)

  async function stop() {
    if (stopping) return
    if (await stopWeatherBackfill()) toast.success("Stopping after this month; what's fetched is kept")
    else toast.error(useCollectors.getState().error ?? "The backfill couldn't be stopped.")
  }

  return (
    <div className="flex flex-col gap-3 rounded-lg border border-border/70 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p aria-live="polite" className="flex items-center gap-2 font-medium">
          {active ? <Spinner aria-hidden="true" /> : <Dot tone={meta.tone} />}
          {title(b)}
        </p>
        <Badge variant={meta.variant}>{meta.label}</Badge>
      </div>
      {!b.elsewhere_now && b.months_total > 0 && (
        <Progress value={pct} aria-label="Months of the weather backfill looked at">
          <ProgressLabel>{b.options ? `${day(b.options.first)} to ${day(b.options.last ?? null)}` : "Months"}</ProgressLabel>
          <ProgressValue className="font-readout">{() => `${number(looked)} of ${number(b.months_total)} months`}</ProgressValue>
        </Progress>
      )}
      <p className="font-readout text-sm text-muted-foreground">
        {number(b.hours)} hours of weather, {number(b.air_hours)} of dust, {number(b.calls)} Open-Meteo calls
        {b.months_held ? `, ${number(b.months_held)} months already held` : ""}
        {b.reached ? `. Back to ${day(b.reached)}` : ""}
        {b.finished_at ? `. Finished ${ago(b.finished_at)}` : ""}
      </p>
      {b.errors.length > 0 && (
        <Alert variant={b.status === "error" ? "destructive" : "default"}>
          <TriangleAlertIcon />
          <AlertTitle>{b.errors.length === 1 ? "A month couldn't be fetched" : `${b.errors.length} months couldn't be fetched`}</AlertTitle>
          <AlertDescription className="break-words">
            {b.errors[0]}. Run the backfill again later to fill what's missing.
          </AlertDescription>
        </Alert>
      )}
      {!b.elsewhere_now && (active || canContinue) && (
        <div className="flex flex-wrap gap-2">
          {active ? (
            <Button variant="outline" size="sm" disabled={!r.admin.unlocked || b.status === "stopping"}
              aria-disabled={stopping || undefined} onClick={() => void stop()}>
              {b.status === "stopping" || stopping ? <Spinner data-icon="inline-start" /> : <SquareIcon data-icon="inline-start" />}
              {b.status === "stopping" ? "Stopping" : "Stop"}
            </Button>
          ) : (
            <Button variant="outline" size="sm" disabled={!r.admin.unlocked} onClick={onContinue}>
              <HistoryIcon data-icon="inline-start" />
              Continue
            </Button>
          )}
        </div>
      )}
    </div>
  )
}

// -- the section -----------------------------------------------------------------------------

export function WeatherSection({ r }: { r: CollectorsReport }) {
  const w = r.weather
  const b = w.backfill
  const [open, setOpen] = useState(false)
  const [formKey, setFormKey] = useState(0)
  const [seed, setSeed] = useState<WeatherBackfill["options"]>(null)
  const active = b.status === "running" || b.status === "stopping" || b.elsewhere_now
  const job = r.jobs.find((j) => j.name === "weather")
  const keeping = r.collecting && job?.enabled

  function openDialog(from: WeatherBackfill["options"]) {
    setSeed(from)
    setFormKey((k) => k + 1)
    setOpen(true)
  }

  return (
    <section aria-labelledby="weather-title" className="flex flex-col gap-2">
      <h2 id="weather-title" className="font-medium">Weather history</h2>
      <Card>
        <CardHeader>
          <CardDescription>The weather over the centre, hour by hour</CardDescription>
          <CardTitle className="flex items-center gap-2">
            <Dot tone={keeping ? "live" : "idle"} />
            {keeping ? "Keeping each hour as it passes" : "Not keeping new hours"}
          </CardTitle>
          <CardAction>
            <Button variant="outline" size="sm" disabled={!r.admin.unlocked || active} onClick={() => openDialog(null)}>
              {active ? <Spinner data-icon="inline-start" /> : <HistoryIcon data-icon="inline-start" />}
              {active ? "Backfill running" : "Backfill weather"}
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">
            {keeping
              ? "The weather job asks Open-Meteo every hour. "
              : job?.enabled === false
                ? "The weather job is switched off below. "
                : "Start collecting to keep the hours as they pass. "}
            The city clock replays the weather of any hour held here, years back too.
          </p>
          <Held w={w} />
          {(active || b.status !== "idle") && <Progressing r={r} onContinue={() => openDialog(b.options)} />}
        </CardContent>
        {b.last_run?.started && b.status === "idle" && (
          <CardFooter className="text-xs text-muted-foreground">
            <span title={clockTime(b.last_run.started)}>Last weather backfill {ago(b.last_run.started)}.</span>
          </CardFooter>
        )}
      </Card>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
          <WeatherBackfillForm key={formKey} r={r} seed={seed} onClose={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </section>
  )
}

// -- the backfill's form ---------------------------------------------------------------------

type Range = "year" | "detail" | "2000" | "1940" | "custom"

function WeatherBackfillForm({ r, seed, onClose }: {
  r: CollectorsReport; seed: WeatherBackfill["options"]; onClose: () => void
}) {
  const { limits } = r.weather
  const pending = useCollectors((s) => !!s.pending.weather_backfill)
  const presets: { id: Range; label: string; first: string }[] = [
    { id: "year", label: "Last year", first: yearsAgo(limits.today, 1) },
    { id: "detail", label: "Since April 2021", first: limits.history_from },
    { id: "2000", label: "Since 2000", first: "2000-01-01" },
    { id: "1940", label: "Since 1940", first: limits.earliest },
  ]
  const [range, setRange] = useState<Range>(seed ? "custom" : "detail")
  const [first, setFirst] = useState(seed?.first ?? limits.history_from)
  const [last, setLast] = useState(seed?.last ?? limits.today)
  const [air, setAir] = useState(seed?.air ?? true)
  const [redo, setRedo] = useState(false)
  const [cap, setCap] = useState(seed && CAPS.includes(seed.max_calls) ? seed.max_calls : limits.default_max_calls)
  // The estimate and the error, with the choice they were worked out for: a new choice hides them.
  const [estimate, setEstimate] = useState<{ key: string; value: WeatherEstimate } | null>(null)
  const [estimateError, setEstimateError] = useState<{ key: string; message: string } | null>(null)

  const from = range === "custom" ? first : presets.find((p) => p.id === range)!.first
  const to = range === "custom" ? last : limits.today
  let dateError: string | null = null
  if (!from || !to) dateError = "Choose both days."
  else if (from < limits.earliest) dateError = "The weather archive starts on 1 Jan 1940."
  else if (to > limits.today) dateError = "The last day can't be after today."
  else if (from > to) dateError = "The first day comes after the last."

  // What it would fetch, against what the memory holds: asked again a moment after a change.
  const key = `${from}|${to}|${air}|${redo}`
  useEffect(() => {
    if (dateError) return
    const ctl = new AbortController()
    const t = window.setTimeout(() => {
      estimateWeather({ first: from, last: to, air, redo }, ctl.signal)
        .then((value) => setEstimate({ key, value }))
        .catch((e: Error) => { if (!ctl.signal.aborted) setEstimateError({ key, message: e.message }) })
    }, 250)
    return () => { ctl.abort(); window.clearTimeout(t) }
  }, [key, from, to, air, redo, dateError])

  const shown = !dateError && estimate?.key === key ? estimate.value : null
  const failed = !dateError && estimateError?.key === key ? estimateError.message : null
  const nothing = shown !== null && shown.months === 0
  const overCap = shown !== null && shown.calls > cap

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (dateError || nothing || pending || !r.admin.unlocked) return
    if (await startWeatherBackfill({ first: from, last: to, air, redo, max_calls: cap })) {
      onClose()
      toast.success("Weather backfill started")
    } else {
      toast.error(useCollectors.getState().error ?? "The weather backfill couldn't start.")
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <DialogHeader>
        <DialogTitle>Backfill weather</DialogTitle>
        <DialogDescription>
          Fetch the weather of past days from Open-Meteo into the twin's memory, a month at a time, so the city clock
          can replay it. Months already held are skipped, so you can stop and continue later.
        </DialogDescription>
      </DialogHeader>

      <FieldGroup className="gap-4">
        <Field data-invalid={dateError ? true : undefined}>
          <FieldLabel>How far back</FieldLabel>
          <ToggleGroup variant="outline" size="sm" className="flex-wrap" value={[range]}
            onValueChange={(v) => { if (v[0]) setRange(v[0] as Range) }}>
            {presets.map((p) => <ToggleGroupItem key={p.id} value={p.id}>{p.label}</ToggleGroupItem>)}
            <ToggleGroupItem value="custom">Pick days</ToggleGroupItem>
          </ToggleGroup>
          {range === "custom" && (
            <div className="grid grid-cols-2 gap-2">
              <Field>
                <FieldLabel htmlFor="wx-first">From</FieldLabel>
                <Input id="wx-first" type="date" min={limits.earliest} max={limits.today} value={first}
                  onChange={(e) => setFirst(e.target.value)} aria-invalid={dateError ? true : undefined} />
              </Field>
              <Field>
                <FieldLabel htmlFor="wx-last">To</FieldLabel>
                <Input id="wx-last" type="date" min={limits.earliest} max={limits.today} value={last}
                  onChange={(e) => setLast(e.target.value)} aria-invalid={dateError ? true : undefined} />
              </Field>
            </div>
          )}
          <FieldDescription>
            From April 2021 every hour has all the map draws. Before that it comes from ERA5: a coarser grid, and no
            visibility, so no fog.
          </FieldDescription>
          {dateError && <FieldError>{dateError}</FieldError>}
        </Field>

        <Field orientation="horizontal">
          <Switch id="wx-air" checked={air} onCheckedChange={setAir} />
          <FieldContent>
            <FieldLabel htmlFor="wx-air">Saharan dust too</FieldLabel>
            <FieldDescription>Dust from 2019 and its haze from 2023, from the CAMS air model.</FieldDescription>
          </FieldContent>
        </Field>

        <Field>
          <FieldLabel>Calls to spend at most</FieldLabel>
          <ToggleGroup variant="outline" size="sm" className="flex-wrap" value={[String(cap)]}
            onValueChange={(v) => { if (v[0]) setCap(Number(v[0])) }}>
            {CAPS.map((c) => (
              <ToggleGroupItem key={c} value={String(c)}><span className="font-readout">{number(c)}</span></ToggleGroupItem>
            ))}
          </ToggleGroup>
          <FieldDescription>
            Open-Meteo allows {number(limits.free_calls_per_day)} calls a day for free, and the live twin needs a few
            hundred of them. It counts a month of weather as about 4 calls, and its dust as 2 more.
          </FieldDescription>
        </Field>

        <Field orientation="horizontal">
          <Switch id="wx-redo" checked={redo} onCheckedChange={setRedo} />
          <FieldContent>
            <FieldLabel htmlFor="wx-redo">Fetch held months again</FieldLabel>
            <FieldDescription>Only if the weather held looks wrong.</FieldDescription>
          </FieldContent>
        </Field>

        <div aria-live="polite" className="text-sm">
          {failed ? (
            <p className="text-signal">{failed}</p>
          ) : shown === null ? (
            dateError ? null : <p className="text-muted-foreground">Working out what it would fetch...</p>
          ) : nothing ? (
            <p className="text-muted-foreground">
              The memory already holds every hour of these days{air ? ", with the dust" : ""}. Nothing to fetch.
            </p>
          ) : (
            <p className="font-readout">
              {number(shown.months)} {shown.months === 1 ? "month" : "months"} to fetch
              {shown.months_held ? `, ${number(shown.months_held)} already held` : ""}: about {number(Math.round(shown.calls))} calls,
              about {shown.minutes} {shown.minutes === 1 ? "minute" : "minutes"}.
              {shown.held_unknown && " The memory was busy, so months already held weren't counted: it skips them anyway."}
            </p>
          )}
        </div>
        {overCap && (
          <Alert>
            <TriangleAlertIcon />
            <AlertTitle>It stops at {number(cap)} calls</AlertTitle>
            <AlertDescription>
              The newest months come first. Continue another day for the rest, or raise the limit.
            </AlertDescription>
          </Alert>
        )}
      </FieldGroup>

      <DialogFooter>
        <DialogClose render={<Button variant="outline" type="button" />}>Cancel</DialogClose>
        <Button type="submit" disabled={!r.admin.unlocked || !!dateError || nothing} aria-disabled={pending || undefined}>
          {pending && <Spinner data-icon="inline-start" />}
          Start backfill
        </Button>
      </DialogFooter>
    </form>
  )
}
