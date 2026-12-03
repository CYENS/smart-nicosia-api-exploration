/* Backfill controls on /admin: BackfillDialog (configure and start a gentle history fetch)
   and BackfillStatusCard (live progress, row counts, stop, continue, and dismiss). Composed
   from shadcn Dialog, Field, Checkbox, ToggleGroup, Collapsible, Card, Progress, and Alert. */
import { ChevronDownIcon, HistoryIcon, SquareIcon, TriangleAlertIcon } from "lucide-react"
import { useState, type FormEvent } from "react"
import { toast } from "sonner"

import { Dot, type Tone } from "@/components/admin/job-row"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import {
  Field, FieldContent, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  ago, clockTime, number, startBackfill, stopBackfill, useCollectors,
  type BackfillReport, type BackfillRequest, type BackfillWhat, type CollectorsReport,
} from "@/lib/collectors"
import { cn } from "@/lib/utils"

const WHAT_OPTIONS: { id: BackfillWhat; label: string; description: string }[] = [
  {
    id: "traffic",
    label: "Traffic counts",
    description: "Daily per camera and hourly city-wide counts (back to Dec 2022).",
  },
  {
    id: "speed",
    label: "City speed",
    description: "Five-minute city-wide average speed (back to Oct 2023).",
  },
  {
    id: "events",
    label: "City alert log",
    description: "Platform alert log, about two weeks per request.",
  },
  {
    id: "telemetry",
    label: "Sensor telemetry",
    description: "Per-device readings. Uses more requests; pick sensor types below.",
  },
]

const DEVICE_TYPES: { type: string; label: string }[] = [
  { type: "Parking", label: "Parking bays" },
  { type: "Lighting", label: "Street lights" },
  { type: "Wastebin", label: "Waste bins" },
  { type: "smartsense", label: "Air stations" },
  { type: "InfoPoints", label: "Info screens" },
  { type: "Camera", label: "Traffic cameras" },
]

const REQUEST_CAPS = [150, 500, 1500, 5000]

const STEP_LABELS: Record<string, string> = {
  traffic: "Traffic counts",
  speed: "City speed",
  events: "City alert log",
  telemetry: "Sensor telemetry",
}

const ROW_LABELS: Record<string, string> = {
  traffic_counts: "traffic rows",
  speeds: "speed buckets",
  events: "alert events",
  telemetry: "sensor readings",
  state_changes: "state changes",
}

function todayLocalIso(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Nicosia" })
}

function defaultCustomDate(): string {
  const d = new Date(Date.now() - 30 * 86_400_000)
  return d.toLocaleDateString("en-CA", { timeZone: "Asia/Nicosia" })
}

function initialFormState(report: CollectorsReport, seed?: BackfillReport["options"]) {
  if (seed) {
    const rangeMode = seed.since_days && ["7", "30", "90"].includes(String(seed.since_days))
      ? String(seed.since_days)
      : seed.since && /^\d{4}-\d{2}-\d{2}$/.test(seed.since)
        ? "custom"
        : "30"
    const customDate = seed.since && /^\d{4}-\d{2}-\d{2}$/.test(seed.since)
      ? seed.since
      : defaultCustomDate()
    return {
      what: seed.what,
      types: seed.types.length ? seed.types : report.backfill.defaults.types,
      rangeMode,
      customDate,
      maxRequests: REQUEST_CAPS.includes(seed.max_requests) ? seed.max_requests : 500,
      concurrency: seed.concurrency,
      reset: false,
      advancedOpen: seed.concurrency === 2,
    }
  }
  return {
    what: report.backfill.defaults.what,
    types: report.backfill.defaults.types,
    rangeMode: String(report.backfill.defaults.since_days),
    customDate: defaultCustomDate(),
    maxRequests: report.backfill.defaults.max_requests,
    concurrency: 1 as 1 | 2,
    reset: false,
    advancedOpen: false,
  }
}

export function BackfillDialog({
  open,
  onOpenChange,
  report,
  initialOptions,
  formKey = 0,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  report: CollectorsReport
  initialOptions?: BackfillReport["options"]
  formKey?: number
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <BackfillForm
          key={formKey}
          onClose={() => onOpenChange(false)}
          report={report}
          initialOptions={initialOptions}
        />
      </DialogContent>
    </Dialog>
  )
}

function BackfillForm({
  onClose,
  report,
  initialOptions,
}: {
  onClose: () => void
  report: CollectorsReport
  initialOptions?: BackfillReport["options"]
}) {
  const pending = useCollectors((s) => !!s.pending.backfill)
  const [init] = useState(() => initialFormState(report, initialOptions))
  const [what, setWhat] = useState<BackfillWhat[]>(init.what)
  const [types, setTypes] = useState<string[]>(init.types)
  const [rangeMode, setRangeMode] = useState<string>(init.rangeMode)
  const [customDate, setCustomDate] = useState<string>(init.customDate)
  const [maxRequests, setMaxRequests] = useState<number>(init.maxRequests)
  const [concurrency, setConcurrency] = useState<1 | 2>(init.concurrency)
  const [reset, setReset] = useState<boolean>(init.reset)
  const [advancedOpen, setAdvancedOpen] = useState<boolean>(init.advancedOpen)

  const todayIso = todayLocalIso()
  const telemetrySelected = what.includes("telemetry")
  const whatEmpty = what.length === 0
  const typesEmpty = telemetrySelected && types.length === 0

  let customDateError: string | null = null
  if (rangeMode === "custom") {
    if (!customDate) customDateError = "Choose a start date."
    else if (customDate >= todayIso) customDateError = "Start date must be before today."
    else if (customDate < "2022-12-01") customDateError = "History starts in December 2022."
  }

  const valid = !whatEmpty && !typesEmpty && customDateError === null
  const remainingBudget = Math.max(0, report.budget.limit - report.budget.last_24h)
  const overBudget = report.budget.last_24h + maxRequests > report.budget.limit
  const byTypeMap = new Map(report.backfill.progress.by_type.map((p) => [p.type, p]))

  function toggleWhat(id: BackfillWhat, checked: boolean) {
    setWhat((prev) => (checked ? (prev.includes(id) ? prev : [...prev, id]) : prev.filter((x) => x !== id)))
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!valid || pending || !report.admin.unlocked) return
    const req: BackfillRequest = {
      what,
      ...(telemetrySelected ? { types } : {}),
      ...(rangeMode === "custom" ? { since: customDate } : { since_days: Number(rangeMode) }),
      max_requests: maxRequests,
      concurrency,
      reset,
    }
    if (await startBackfill(req)) {
      onClose()
      toast.success("Backfill started")
    } else {
      toast.error(useCollectors.getState().error ?? "Couldn't start backfill.")
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Backfill history</DialogTitle>
            <DialogDescription>
              Pull older records the city platform still holds into the twin's memory. Progress is saved, so you can
              stop and continue later.
            </DialogDescription>
          </DialogHeader>

          <FieldGroup className="gap-4">
            <FieldSet data-invalid={whatEmpty || undefined}>
              <FieldLegend variant="label">What to fetch</FieldLegend>
              <FieldDescription>
                Road travel times keep no history upstream and can't be backfilled.
              </FieldDescription>
              <FieldGroup data-slot="checkbox-group" className="gap-2.5">
                {WHAT_OPTIONS.map((opt) => {
                  const id = `bf-what-${opt.id}`
                  const checked = what.includes(opt.id)
                  return (
                    <Field key={opt.id} orientation="horizontal">
                      <Checkbox
                        id={id}
                        checked={checked}
                        aria-invalid={whatEmpty || undefined}
                        onCheckedChange={(v) => toggleWhat(opt.id, v === true)}
                      />
                      <FieldContent>
                        <FieldLabel htmlFor={id}>{opt.label}</FieldLabel>
                        <FieldDescription>{opt.description}</FieldDescription>
                      </FieldContent>
                    </Field>
                  )
                })}
              </FieldGroup>
              {whatEmpty && <FieldError>Pick at least one thing to backfill.</FieldError>}
            </FieldSet>

            {telemetrySelected && (
              <Field data-invalid={typesEmpty || undefined}>
                <FieldLabel>Sensor types</FieldLabel>
                <ToggleGroup
                  multiple
                  variant="outline"
                  size="sm"
                  className="flex-wrap"
                  value={types}
                  onValueChange={(v) => setTypes(v)}
                >
                  {DEVICE_TYPES.map((dt) => {
                    const p = byTypeMap.get(dt.type)
                    const countText = p && p.total > 0 ? ` ${p.done}/${p.total}` : ""
                    return (
                      <ToggleGroupItem key={dt.type} value={dt.type}>
                        {dt.label}
                        {countText && <span className="font-readout text-muted-foreground">{countText}</span>}
                      </ToggleGroupItem>
                    )
                  })}
                </ToggleGroup>
                <FieldDescription>
                  Telemetry pages one device at a time (1,000 readings per request).
                </FieldDescription>
                {typesEmpty && <FieldError>Pick at least one sensor type.</FieldError>}
              </Field>
            )}

            <Field data-invalid={customDateError ? true : undefined}>
              <FieldLabel>How far back</FieldLabel>
              <ToggleGroup
                variant="outline"
                size="sm"
                className="flex-wrap"
                value={[rangeMode]}
                onValueChange={(v) => {
                  if (v[0]) setRangeMode(v[0])
                }}
              >
                <ToggleGroupItem value="7">7 days</ToggleGroupItem>
                <ToggleGroupItem value="30">30 days</ToggleGroupItem>
                <ToggleGroupItem value="90">90 days</ToggleGroupItem>
                <ToggleGroupItem value="custom">Custom date</ToggleGroupItem>
              </ToggleGroup>
              {rangeMode === "custom" && (
                <Input
                  id="backfill-since"
                  type="date"
                  min="2022-12-01"
                  max={todayIso}
                  value={customDate}
                  onChange={(e) => setCustomDate(e.target.value)}
                  aria-label="Start date"
                  aria-invalid={customDateError ? true : undefined}
                />
              )}
              {customDateError && <FieldError>{customDateError}</FieldError>}
            </Field>

            <Field>
              <FieldLabel>Request limit for this run</FieldLabel>
              <ToggleGroup
                variant="outline"
                size="sm"
                className="flex-wrap"
                value={[String(maxRequests)]}
                onValueChange={(v) => {
                  if (v[0]) setMaxRequests(Number(v[0]))
                }}
              >
                {REQUEST_CAPS.map((cap) => (
                  <ToggleGroupItem key={cap} value={String(cap)}>
                    <span className="font-readout">{number(cap)}</span>
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
              <FieldDescription>
                Budget left in the last 24 hours: about {number(remainingBudget)} of {number(report.budget.limit)}.
                Progress is saved if a run hits its limit.
              </FieldDescription>
            </Field>

            {overBudget && (
              <Alert>
                <TriangleAlertIcon />
                <AlertTitle>May exceed the daily budget</AlertTitle>
                <AlertDescription>
                  Sending {number(maxRequests)} requests could push 24-hour usage to{" "}
                  {number(report.budget.last_24h + maxRequests)}.
                </AlertDescription>
              </Alert>
            )}

            <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
              <CollapsibleTrigger
                render={
                  <Button
                    variant="ghost"
                    size="sm"
                    type="button"
                    className="-ml-2 text-muted-foreground"
                  />
                }
              >
                <ChevronDownIcon
                  data-icon="inline-start"
                  className={cn("transition-transform", advancedOpen && "rotate-180")}
                />
                Advanced options
              </CollapsibleTrigger>
              <CollapsibleContent className="pt-2">
                <FieldGroup className="gap-4 rounded-lg border border-border/70 p-3">
                  <Field>
                    <FieldLabel>Request speed</FieldLabel>
                    <ToggleGroup
                      variant="outline"
                      size="sm"
                      className="flex-wrap"
                      value={[String(concurrency)]}
                      onValueChange={(v) => {
                        if (v[0]) setConcurrency(Number(v[0]) as 1 | 2)
                      }}
                    >
                      <ToggleGroupItem value="1">Gentle (1 at a time)</ToggleGroupItem>
                      <ToggleGroupItem value="2">Faster (2 in parallel)</ToggleGroupItem>
                    </ToggleGroup>
                  </Field>
                  <Field orientation="horizontal">
                    <Switch id="backfill-reset" checked={reset} onCheckedChange={setReset} />
                    <FieldContent>
                      <FieldLabel htmlFor="backfill-reset">Start from scratch</FieldLabel>
                      <FieldDescription>
                        Ignore saved progress and page again from today.
                      </FieldDescription>
                    </FieldContent>
                  </Field>
                </FieldGroup>
              </CollapsibleContent>
            </Collapsible>
          </FieldGroup>

          <DialogFooter>
            <DialogClose render={<Button variant="outline" type="button" />}>Cancel</DialogClose>
            <Button
              type="submit"
              disabled={!report.admin.unlocked || !valid}
              aria-disabled={pending || undefined}
            >
              {pending && <Spinner data-icon="inline-start" />}
              Start backfill
            </Button>
          </DialogFooter>
        </form>
  )
}

function backfillBadge(bf: BackfillReport): { tone: Tone; label: string; badge: "default" | "secondary" | "outline" | "destructive" } {
  if (bf.elsewhere_now) return { tone: "live", label: "Running from CLI", badge: "secondary" }
  if (bf.status === "running") return { tone: "live", label: "Running", badge: "secondary" }
  if (bf.status === "stopping") return { tone: "live", label: "Stopping", badge: "secondary" }
  if (bf.status === "stopped") return { tone: "idle", label: "Stopped", badge: "outline" }
  if (bf.status === "error") return { tone: "error", label: "Failed", badge: "destructive" }
  if (bf.stopped_by_budget) return { tone: "ok", label: "Reached request limit", badge: "outline" }
  return { tone: "ok", label: "Completed", badge: "outline" }
}

export function BackfillStatusCard({
  report,
  dismissed,
  onDismiss,
  onContinue,
}: {
  report: CollectorsReport
  dismissed: boolean
  onDismiss: () => void
  onContinue: (options: BackfillReport["options"]) => void
}) {
  const stopPending = useCollectors((s) => !!s.pending.backfill_stop)
  const bf = report.backfill
  const active = bf.status === "running" || bf.status === "stopping" || bf.elsewhere_now

  if (!active && (bf.status === "idle" || dismissed)) return null

  const meta = backfillBadge(bf)
  const pct = bf.max_requests > 0
    ? Math.min(100, Math.round((bf.requests / bf.max_requests) * 100))
    : 0
  const rowEntries = Object.entries(bf.rows).filter(([, count]) => count > 0)
  const latestNote = bf.recent_log[bf.recent_log.length - 1]
  const canContinue = !active && (bf.stopped_by_budget || bf.status === "stopped") && report.admin.unlocked

  async function handleStop() {
    if (stopPending) return
    if (await stopBackfill()) toast.success("Stopping backfill and saving progress")
    else toast.error(useCollectors.getState().error ?? "Couldn't stop backfill.")
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <CardDescription>History backfill</CardDescription>
            <CardTitle aria-live="polite" className="flex items-center gap-2">
              {active ? <Spinner aria-hidden="true" /> : <Dot tone={meta.tone} />}
              <span>
                {bf.elsewhere_now
                  ? "A backfill command is running"
                  : bf.status === "running"
                    ? `Fetching ${STEP_LABELS[bf.step ?? ""] ?? "history"}`
                    : bf.status === "stopping"
                      ? "Stopping and saving progress"
                      : bf.status === "stopped"
                        ? "Backfill stopped"
                        : bf.status === "error"
                          ? "Backfill ran into errors"
                          : bf.stopped_by_budget
                            ? "Stopped at the request limit"
                            : "Backfill finished"}
              </span>
            </CardTitle>
          </div>
          <Badge variant={meta.badge}>{meta.label}</Badge>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {!bf.elsewhere_now && bf.max_requests > 0 && (
          <Progress value={pct} aria-label="Backfill requests used">
            <ProgressLabel>
              {bf.options ? `Since ${bf.options.since}` : "Requests"}
            </ProgressLabel>
            <ProgressValue className="font-readout">
              {() => `${number(bf.requests)} / ${number(bf.max_requests)} requests`}
            </ProgressValue>
          </Progress>
        )}

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
          {rowEntries.length > 0 ? (
            <span className="font-readout text-foreground">
              {rowEntries.map(([k, n]) => `${number(n)} ${ROW_LABELS[k] ?? k}`).join(" · ")}
            </span>
          ) : (
            <span>{active ? "Waiting for the first rows..." : "No new rows were needed."}</span>
          )}
          {(bf.devices_done > 0 || bf.devices_pending > 0) && (
            <span className="font-readout">
              {number(bf.devices_done)} devices done, {number(bf.devices_pending)} pending
            </span>
          )}
          {bf.finished_at && (
            <span title={clockTime(bf.finished_at)}>Finished {ago(bf.finished_at)}</span>
          )}
        </div>

        {latestNote && (
          <p className="text-xs text-muted-foreground">{latestNote}</p>
        )}

        {bf.errors.length > 0 && (
          <Alert variant="destructive">
            <TriangleAlertIcon />
            <AlertTitle>{bf.errors.length === 1 ? "1 error" : `${bf.errors.length} errors`}</AlertTitle>
            <AlertDescription className="break-words">{bf.errors[0]}</AlertDescription>
          </Alert>
        )}
      </CardContent>
      {!bf.elsewhere_now && (
        <CardFooter className="flex flex-wrap gap-2">
          {active ? (
            <Button
              variant="outline"
              size="sm"
              disabled={!report.admin.unlocked || bf.status === "stopping"}
              aria-disabled={stopPending || undefined}
              onClick={() => void handleStop()}
            >
              {bf.status === "stopping" || stopPending ? (
                <Spinner data-icon="inline-start" />
              ) : (
                <SquareIcon data-icon="inline-start" />
              )}
              {bf.status === "stopping" ? "Stopping" : "Stop backfill"}
            </Button>
          ) : (
            <>
              {canContinue && (
                <Button variant="outline" size="sm" onClick={() => onContinue(bf.options)}>
                  <HistoryIcon data-icon="inline-start" />
                  Continue backfill
                </Button>
              )}
              <Button variant="ghost" size="sm" onClick={onDismiss}>
                Dismiss
              </Button>
            </>
          )}
        </CardFooter>
      )}
    </Card>
  )
}
