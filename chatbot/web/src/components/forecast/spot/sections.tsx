/* The inspector's sections for a spot forecast (kind `forecast`): its heights and nearest station,
   the model, step, unit and follow controls, the table, the notes, the meteogram, and the nearest
   station's measured wind against the forecast. A weather station gets that last chart too. */
import { RotateCwIcon, SlidersHorizontalIcon } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"

import { Meteogram, StationChart } from "@/components/forecast/spot/charts"
import { SpotTable, SpotTableSkeleton } from "@/components/forecast/spot/spot-table"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Label } from "@/components/ui/label"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import type { Entity } from "@/lib/entities"
import { fetchSpot, fetchVerify, SpotError } from "@/lib/forecast/spot/api"
import { setFollow, setModel, setStep, setUnit, useSpotChoices } from "@/lib/forecast/spot/store"
import { wallToMs, weekdayOf } from "@/lib/forecast/spot/table"
import type { SpotForecast, Verify } from "@/lib/forecast/spot/types"
import { WIND_UNITS, type WindUnit } from "@/lib/forecast/spot/units"
import { useGeometry } from "@/lib/geometry"
import { useNow } from "@/lib/hooks"
import { inspectId } from "@/lib/inspector"
import { registerInspectorSection, type SectionProps } from "@/lib/registries/inspector-sections"

const MODEL_LABELS: Record<string, string> = {
  ecmwf_ifs: "ECMWF 9 km", icon_eu: "ICON-EU 6 km", arpege_europe: "ARPEGE 10 km", gfs_seamless: "GFS 13 km",
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section aria-label={title} className="flex flex-col gap-2.5">
      <h3 className="text-[12.5px] text-muted-foreground">{title}</h3>
      {children}
    </section>
  )
}

type Load<T> = { status: "loading" | "ready" | "error"; data: T | null; error: string | null }

// A read keyed by what it asks for: while a new key loads, the last answer for the same spot
// stays up (dimmed), so switching the model or the step doesn't blank the table.
function useSpot(id: string, model: string, step: 1 | 3) {
  const [n, setN] = useState(0)
  const key = `${id}|${model}|${step}|${n}`
  const [state, setState] = useState<Load<SpotForecast> & { key: string }>({ key: "", status: "loading", data: null, error: null })
  useEffect(() => {
    const ctrl = new AbortController()
    fetchSpot(id, model, step, ctrl.signal)
      .then((data) => setState({ key, status: "ready", data, error: null }))
      .catch((e: unknown) => {
        if (ctrl.signal.aborted) return
        const label = MODEL_LABELS[model] ?? model
        const msg = e instanceof SpotError && e.status !== 502 ? e.message : `The forecast could not be loaded from ${label}. Try another model or try again.`
        setState({ key, status: "error", data: null, error: msg })
      })
    return () => ctrl.abort()
  }, [id, model, step, key])
  const view: Load<SpotForecast> = state.key === key ? state
    : { status: "loading", data: state.data && state.data.id === id ? state.data : null, error: null }
  return [view, useCallback(() => setN((k) => k + 1), [])] as const
}

function ago(min: number | null) {
  if (min === null) return ""
  if (min < 2) return "just now"
  if (min < 90) return `${min} minutes ago`
  return `${Math.round(min / 60)} hours ago`
}

function Controls({ spot, phone }: { spot: SpotForecast | null; phone: boolean }) {
  const { model, step, unit, follow } = useSpotChoices()
  const models = spot?.models ?? Object.keys(MODEL_LABELS).map((id) => ({ id, label: MODEL_LABELS[id], ends: null, hours: 0 }))
  const ends = (iso: string | null) => (iso ? `${weekdayOf(iso, false)} ${Number(iso.slice(8, 10))} ${new Date(`${iso.slice(0, 10)}T12:00Z`).toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" })}` : null)
  const body = (
    <div className={phone ? "flex flex-col gap-3" : "flex flex-wrap items-center gap-x-2 gap-y-2"}>
      <Select value={model} onValueChange={(v) => v && setModel(String(v))}>
        <SelectTrigger size="sm" aria-label="Model" className="w-[9.5rem]" data-spot-model>
          <SelectValue>{MODEL_LABELS[model] ?? model}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {models.map((m) => (
              <SelectItem key={m.id} value={m.id}>
                {m.label}{m.ends ? <span className="text-muted-foreground"> to {ends(m.ends)}</span> : null}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
      <ToggleGroup value={[String(step)]} onValueChange={(v) => { const last = v[v.length - 1]; if (last) setStep(Number(last) === 1 ? 1 : 3) }}
        variant="outline" size="sm" aria-label="Step between columns">
        <ToggleGroupItem value="1" className="h-7 px-2 text-[12px]" aria-label="Every hour for two days">1 h</ToggleGroupItem>
        <ToggleGroupItem value="3" className="h-7 px-2 text-[12px]" aria-label="Every 3 hours">3 h</ToggleGroupItem>
      </ToggleGroup>
      <Select value={unit} onValueChange={(v) => v && setUnit(v as WindUnit)}>
        <SelectTrigger size="sm" aria-label="Wind unit" className="w-[5.2rem]">
          <SelectValue>{WIND_UNITS.find((u) => u.id === unit)?.label}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {WIND_UNITS.map((u) => <SelectItem key={u.id} value={u.id}>{u.label}</SelectItem>)}
          </SelectGroup>
        </SelectContent>
      </Select>
      <div className="flex items-center gap-1.5">
        <Switch id="spot-follow" checked={follow} onCheckedChange={(on) => setFollow(on)} size="sm" />
        <Label htmlFor="spot-follow" className="text-[12.5px] font-normal">Follow the clock</Label>
      </div>
    </div>
  )
  if (!phone) return body
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="outline" size="sm" className="w-fit" data-spot-model />}>
        <SlidersHorizontalIcon aria-hidden="true" /> Options: {MODEL_LABELS[model]}, {step} h
      </PopoverTrigger>
      <PopoverContent className="w-64">{body}</PopoverContent>
    </Popover>
  )
}

function SpotForecastSection({ entity }: SectionProps) {
  const g = useGeometry()
  const phone = !g.desktop
  const { model, step, unit } = useSpotChoices()
  const [state, retry] = useSpot(entity.id, model, step)
  const head = useRef<HTMLDivElement>(null)
  const spot = state.data
  const focusHeader = () => head.current?.querySelector<HTMLElement>("[data-spot-model]")?.focus()
  return (
    <section aria-label="Spot forecast" className="flex flex-col gap-3" data-spot-forecast>
      <div ref={head} className="flex flex-col gap-2">
        {spot ? <Heights spot={spot} /> : <Skeleton className="h-4 w-48" />}
        <Controls spot={spot} phone={phone} />
      </div>
      {state.status === "loading" && !spot && <SpotTableSkeleton phone={phone} />}
      {state.status === "error" && (
        <Empty className="border border-line p-4">
          <EmptyHeader>
            <EmptyTitle className="text-[14px]">The forecast didn't load</EmptyTitle>
            <EmptyDescription className="text-[13px]">{state.error}</EmptyDescription>
          </EmptyHeader>
          <Button variant="outline" size="sm" onClick={retry}><RotateCwIcon aria-hidden="true" /> Try again</Button>
        </Empty>
      )}
      {spot && spot.empty && (
        <Empty className="border border-line p-4">
          <EmptyHeader>
            <EmptyTitle className="text-[14px]">No forecast here yet</EmptyTitle>
            <EmptyDescription className="text-[13px]">No forecast for this point yet. Try a point at sea or on land nearby.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {spot && !spot.empty && (
        <div aria-busy={state.status === "loading"} className={state.status === "loading" ? "opacity-70" : undefined}>
          <SpotTable spot={spot} phone={phone} onEscape={focusHeader} />
        </div>
      )}
      {spot && spot.notes.length > 0 && (
        <ul className="flex flex-col gap-1 text-[12px] leading-snug text-muted-foreground">
          {spot.notes.map((n) => <li key={n}>{n}</li>)}
        </ul>
      )}
      {spot && !spot.empty && <Meteogram spot={spot} unit={unit} />}
      {spot && (
        <p className="text-[11.5px] text-muted-foreground">
          {spot.model.name} through Open-Meteo, read {spot.fetched_at ? spot.fetched_at.slice(11, 16) : "now"}
          {spot.sea ? "; waves from Open-Meteo's marine models" : ""}{spot.air ? "; dust and UV from CAMS" : ""}. CC BY 4.0.
        </p>
      )}
    </section>
  )
}

function Heights({ spot }: { spot: SpotForecast }) {
  const st = spot.station
  const h = spot.height_m
  const ground = spot.model.ground_m
  return (
    <div className="flex flex-col gap-0.5 text-[12.5px]">
      <p>
        <span className="font-readout text-[15px] font-semibold">{h === null ? "Height unknown" : h <= 2 ? "Sea level" : `${h.toLocaleString("en-GB")} m`}</span>
        {ground !== null && <span className="text-muted-foreground">, {spot.model.label.split(" ")[0]}'s ground {ground.toLocaleString("en-GB")} m</span>}
        {spot.sea && <span className="text-muted-foreground">, waves {spot.sea.km} km out</span>}
      </p>
      {st && (
        <p className="text-muted-foreground">
          Nearest station:{" "}
          <Button variant="link" size="sm" className="h-auto p-0 text-[12.5px]" onClick={() => inspectId(st.id, { fly: true, focus: true })}>{st.name}</Button>
          , {st.km} km, {st.stopped ? (st.reported ? `no reports since ${st.reported.slice(11, 16)}` : "no reports yet") : `reported ${ago(st.age_min)}`}
        </p>
      )}
    </div>
  )
}

function useVerify(station: string, model: string): Load<Verify> {
  const key = `${station}|${model}`
  const [state, setState] = useState<Load<Verify> & { key: string }>({ key: "", status: "loading", data: null, error: null })
  useEffect(() => {
    const ctrl = new AbortController()
    fetchVerify(station, model, ctrl.signal)
      .then((data) => setState({ key, status: "ready", data, error: null }))
      .catch((e: unknown) => { if (!ctrl.signal.aborted) setState({ key, status: "error", data: null, error: e instanceof Error ? e.message : String(e) }) })
    return () => ctrl.abort()
  }, [station, model, key])
  return state.key === key ? state : { status: "loading", data: null, error: null }
}

function Measured({ stationId, distanceKm }: { stationId: string; distanceKm?: number | null }) {
  const { model, unit } = useSpotChoices()
  const state = useVerify(stationId, model)
  const now = useNow()
  const v = state.data
  if (state.status === "loading") return <div className="flex flex-col gap-1.5" aria-busy="true"><Skeleton className="h-4 w-56" /><Skeleton className="h-44 w-full" /></div>
  if (state.status === "error" || !v) return <p className="text-[12.5px] text-muted-foreground">{state.error ?? "The measured wind could not be loaded."} </p>
  const title = [v.station.name, distanceKm != null ? `${distanceKm} km away` : null, v.station.height_m != null ? `${v.station.height_m.toLocaleString("en-GB")} m` : null,
    v.stopped ? v.stopped.text : v.newest ? `updated ${ago(Math.round((now - wallToMs(v.newest)) / 60000))}` : null].filter(Boolean).join(", ")
  return (
    <div className="flex flex-col gap-2">
      <p className="text-[12.5px]">{title}</p>
      <p className="text-[13.5px] leading-snug font-medium">{v.verdict.text}</p>
      <StationChart data={v} unit={unit} />
      <p className="text-[11.5px] leading-snug text-muted-foreground">
        Measured by the {v.station.operator}; forecast by {v.model_label}, as issued a day before for the hours behind and the latest run ahead. {v.gusts_note}
      </p>
    </div>
  )
}

function NearestStationSection({ entity }: SectionProps) {
  const spot = (entity as Entity & { spot?: { station?: { id: string; km: number } | null } }).spot
  const st = spot?.station
  if (!st) return null
  return (
    <Section title="Measured against forecast">
      <Measured stationId={st.id} distanceKm={st.km} />
    </Section>
  )
}

function StationVerifySection({ entity }: SectionProps) {
  return (
    <Section title="Measured against forecast">
      <Measured stationId={entity.id} />
    </Section>
  )
}

registerInspectorSection({ id: "spot-forecast", order: 15, kinds: ["forecast"], Component: SpotForecastSection })
registerInspectorSection({ id: "spot-forecast-station", order: 30, kinds: ["forecast"], Component: NearestStationSection })
registerInspectorSection({ id: "station-verify", order: 35, kinds: ["weather_station"], Component: StationVerifySection })
