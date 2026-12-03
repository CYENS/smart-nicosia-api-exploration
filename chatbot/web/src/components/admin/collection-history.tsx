import { ChevronDownIcon, CircleAlertIcon, RefreshCwIcon } from "lucide-react"
import { useEffect, useState } from "react"

import { CallRequest } from "@/components/admin/call-request"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import {
  loadCollectionDetails, loadCollectionHistory, number,
  type CollectionCall, type CollectionDetails, type CollectionRun, type CollectorJob, type RunOutcome,
} from "@/lib/collectors"

export const COLLECTION_HISTORY_URL = "/admin?view=history"

const OUTCOMES: Record<RunOutcome, string> = { ok: "Completed", partial: "Partial", error: "Failed" }
const DATE_TIME = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Nicosia", dateStyle: "medium", timeStyle: "short",
})
const CALL_TIME = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Nicosia", timeStyle: "medium",
})

function duration(seconds: number) {
  if (seconds < 60) return `${number(seconds)} s`
  const minutes = Math.floor(seconds / 60)
  return `${number(minutes)} min ${Math.floor(seconds % 60)} s`
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <span className="flex flex-col gap-0.5 text-xs text-muted-foreground">
      {label}
      <span className="text-sm text-foreground tabular-nums">{value || "Unavailable"}</span>
    </span>
  )
}

function ReadError({ message, retry }: { message: string; retry: () => void }) {
  return (
    <Alert variant="destructive" role="alert">
      <CircleAlertIcon />
      <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
        {message}
        <Button variant="outline" size="sm" onClick={retry}>Try again</Button>
      </AlertDescription>
    </Alert>
  )
}

function ApiCall({ call, runId, index }: { call: CollectionCall; runId: number; index: number }) {
  const outcome = call.outcomes.at(-1) ?? "Interrupted"
  return (
    <li>
      <Collapsible>
        <div className="grid gap-2 px-3 py-2.5 text-sm sm:grid-cols-[minmax(0,1fr)_auto]">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-medium wrap-anywhere">GET {call.endpoint}</span>
              <Badge variant={outcome === "OK" ? "secondary" : "destructive"}>{outcome}</Badge>
              {call.request && <span className="text-xs text-muted-foreground">{call.request.host}</span>}
            </div>
            {Object.keys(call.params).length > 0 && (
              <p className="mt-1 text-xs text-muted-foreground wrap-anywhere">
                {Object.entries(call.params).map(([key, value]) => `${key}=${value}`).join(" · ")}
              </p>
            )}
            {call.outcomes.length > 1 && (
              <p className="mt-1 text-xs text-muted-foreground">
                Attempts {call.outcomes.join(" → ")}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
            <time dateTime={call.started}>{CALL_TIME.format(new Date(call.started))}</time>
            <span>{number(call.duration_ms)} ms</span>
            {call.entries !== null && <span>{number(call.entries)} entries</span>}
            {call.request && (
              <CollapsibleTrigger render={<Button variant="ghost" size="xs" />} className="group">
                Request details
                <ChevronDownIcon data-icon="inline-end" className="group-data-[panel-open]:rotate-180" />
              </CollapsibleTrigger>
            )}
          </div>
        </div>
        {call.request && (
          <CollapsibleContent>
            <CallRequest request={call.request} runId={runId} index={index} />
          </CollapsibleContent>
        )}
      </Collapsible>
    </li>
  )
}

function CallDetails({ id }: { id: number }) {
  const [data, setData] = useState<CollectionDetails | null>(null)
  const [page, setPage] = useState({ offset: 0 })
  const [pending, setPending] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    void loadCollectionDetails(id, page.offset, controller.signal).then((result) => {
      if (controller.signal.aborted) return
      setData((previous) => ({
        ...result, calls: page.offset && previous ? [...previous.calls, ...result.calls] : result.calls,
      }))
      setPending(false)
    }).catch((error: Error) => {
      if (controller.signal.aborted) return
      setError(error.message)
      setPending(false)
    })
    return () => controller.abort()
  }, [id, page])

  function read(offset: number) {
    setPending(true)
    setError(null)
    setPage({ offset })
  }

  return (
    <div className="flex flex-col gap-3" aria-busy={pending}>
      {error && <ReadError message={error} retry={() => read(page.offset)} />}
      {!data && pending && <Skeleton className="h-24 rounded-lg" aria-label="Loading API calls" />}
      {data && (
        <>
          {Object.keys(data.additions).length > 0 && (
            <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs">
              <p className="text-muted-foreground">Rows added by table</p>
              <dl className="flex flex-wrap gap-x-4 gap-y-1">
                {Object.entries(data.additions).map(([table, count]) => (
                  <div key={table} className="flex items-baseline gap-1.5">
                    <dt className="text-muted-foreground">{table}</dt>
                    <dd className="tabular-nums">{number(count)}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
          <h3 className="text-sm font-medium">API calls</h3>
          {data.total_calls === 0 ? <p className="text-sm text-muted-foreground">No API calls were made.</p> : (
            <>
              <p className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                {Object.entries(data.endpoints).map(([endpoint, count]) => (
                  <span key={endpoint}>{endpoint} <span className="tabular-nums">× {number(count)}</span></span>
                ))}
              </p>
              <ul className="divide-y divide-border rounded-lg border bg-night">
                {data.calls.map((call, index) => <ApiCall key={index} call={call} runId={id} index={index} />)}
              </ul>
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-xs text-muted-foreground" role="status">
                  Showing {number(data.calls.length)} of {number(data.total_calls)} calls
                </span>
                {data.next_offset !== null && (
                  <Button variant="outline" size="sm" aria-disabled={pending} onClick={() => {
                    if (!pending && data.next_offset !== null) read(data.next_offset)
                  }}>Show more API calls</Button>
                )}
              </div>
            </>
          )}
        </>
      )}
    </div>
  )
}

function RunRow({ run, title }: { run: CollectionRun; title: string }) {
  const outcome = OUTCOMES[run.status] ?? run.status
  return (
    <li>
      <Collapsible>
        <CollapsibleTrigger className="group grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-md px-4 py-3 text-left hover:bg-muted/35 focus-visible:ring-2 focus-visible:ring-sodium focus-visible:outline-none md:grid-cols-[minmax(0,1.1fr)_minmax(0,1.9fr)_auto]">
          <span className="col-start-1 row-start-1 min-w-0">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-sm font-medium">{title}</span>
              <Badge variant={run.status === "error" ? "destructive" : run.status === "partial" ? "outline" : "secondary"}>
                {outcome}
              </Badge>
            </span>
            {run.started && (
              <time dateTime={run.started} className="mt-1 block text-xs text-muted-foreground tabular-nums">
                {DATE_TIME.format(new Date(run.started))}
              </time>
            )}
          </span>
          <span className="col-span-2 col-start-1 row-start-2 grid grid-cols-2 gap-2 min-[420px]:grid-cols-4 md:col-span-1 md:col-start-2 md:row-start-1">
            <Metric label="API attempts" value={number(run.requests)} />
            <Metric label="Entries retrieved" value={number(run.entries)} />
            <Metric label={run.added === null ? "Rows written" : "Rows added"} value={number(run.added ?? run.rows)} />
            <Metric label="Duration" value={run.seconds === null ? "" : duration(run.seconds)} />
          </span>
          <ChevronDownIcon aria-hidden="true" className="col-start-2 row-start-1 size-4 text-muted-foreground group-data-[panel-open]:rotate-180 md:col-start-3" />
        </CollapsibleTrigger>
        <CollapsibleContent className="border-t bg-background/35 p-4">
          <div className="flex flex-col gap-3">
            {run.errors ? <p className="text-sm text-signal">{number(run.errors)} {run.errors === 1 ? "error" : "errors"}</p> : null}
            {run.message && <p className="text-sm text-muted-foreground wrap-anywhere">{run.message}</p>}
            {run.added === null
              ? <p className="text-sm text-muted-foreground">Call details and rows added are recorded for newer runs.</p>
              : <CallDetails id={run.id} />}
          </div>
        </CollapsibleContent>
      </Collapsible>
    </li>
  )
}

function HistoryList({ jobs, job, outcome }: { jobs: Record<string, string>; job: string; outcome: RunOutcome | "" }) {
  const [runs, setRuns] = useState<CollectionRun[]>([])
  const [next, setNext] = useState<number | null>(null)
  const [page, setPage] = useState<{ before: number | null }>({ before: null })
  const [pending, setPending] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    void loadCollectionHistory(job, outcome, page.before, controller.signal).then((result) => {
      if (controller.signal.aborted) return
      setRuns((previous) => page.before === null ? result.runs : [...previous, ...result.runs])
      setNext(result.next_before)
      setPending(false)
    }).catch((error: Error) => {
      if (controller.signal.aborted) return
      setError(error.message)
      setPending(false)
    })
    return () => controller.abort()
  }, [job, outcome, page])

  function read(before: number | null) {
    setPending(true)
    setError(null)
    setPage({ before })
  }

  return (
    <div className="flex flex-col gap-3" aria-busy={pending}>
      {error && <ReadError message={error} retry={() => read(page.before)} />}
      {runs.length === 0 && pending && <Skeleton className="h-56 rounded-xl" aria-label="Loading collection history" />}
      {runs.length === 0 && !pending && !error && (
        <Empty className="border border-dashed">
          <EmptyHeader>
            <EmptyTitle>{job || outcome ? "No matching runs" : "No runs recorded yet"}</EmptyTitle>
            <EmptyDescription>
              {job || outcome ? "Change the filters to see more runs." : "Completed and failed collections will appear here."}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {runs.length > 0 && (
        <>
          <ul className="divide-y divide-border rounded-xl bg-card ring-1 ring-foreground/10">
            {runs.map((run) => <RunRow key={run.id} run={run} title={jobs[run.job] ?? run.job} />)}
          </ul>
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs text-muted-foreground" role="status">
              Showing {number(runs.length)} {runs.length === 1 ? "run" : "runs"}
            </span>
            {next !== null && (
              <Button variant="outline" size="sm" aria-disabled={pending} onClick={() => {
                if (!pending) read(next)
              }}>Show older runs</Button>
            )}
          </div>
        </>
      )}
    </div>
  )
}

export function CollectionHistory({ jobs }: { jobs: CollectorJob[] }) {
  const [job, setJob] = useState("")
  const [outcome, setOutcome] = useState<RunOutcome | "">("")
  const [refresh, setRefresh] = useState(0)
  const titles: Record<string, string> = {
    ...Object.fromEntries(jobs.map((j) => [j.name, j.title])), backfill: "Backfill",
  }

  return (
    <section className="flex min-w-0 flex-col gap-4" aria-labelledby="collection-history-heading">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="collection-history-heading" className="text-xl font-semibold">Collection history</h2>
          <p className="mt-1 text-sm text-muted-foreground">Open a run to see its requests, retries and database additions. Times are in Nicosia.</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => setRefresh((n) => n + 1)}>
          <RefreshCwIcon data-icon="inline-start" />
          Refresh history
        </Button>
      </div>
      <div className="flex flex-wrap gap-2">
        <Select value={job} onValueChange={(value) => setJob(value ?? "")}>
          <SelectTrigger aria-label="Filter by collector" className="w-44"><SelectValue>{titles[job] ?? "All collectors"}</SelectValue></SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="">All collectors</SelectItem>
              {Object.entries(titles).map(([name, title]) => <SelectItem key={name} value={name}>{title}</SelectItem>)}
            </SelectGroup>
          </SelectContent>
        </Select>
        <Select value={outcome} onValueChange={(value) => setOutcome((value ?? "") as RunOutcome | "")}>
          <SelectTrigger aria-label="Filter by outcome" className="w-36"><SelectValue>{outcome ? OUTCOMES[outcome] : "All outcomes"}</SelectValue></SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectItem value="">All outcomes</SelectItem>
              {Object.entries(OUTCOMES).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
            </SelectGroup>
          </SelectContent>
        </Select>
      </div>
      <HistoryList key={`${job}/${outcome}/${refresh}`} jobs={titles} job={job} outcome={outcome} />
    </section>
  )
}
