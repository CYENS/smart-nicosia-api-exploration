/* The inspector's sections for a spot forecast (kind `forecast`): its heights and nearest station,
   the model, step, unit and follow controls, "Open wide" and "Show on the map", the table, the
   notes, the meteogram, and the nearest station's measured wind against the forecast. A weather
   station gets that last chart too. "Open wide" puts the same table, meteogram and station chart
   on a sheet across the page (full height on a phone), where five days of 3 hour columns read at
   a glance; Esc or Close gives the keyboard back to "Open wide". */
import { MapIcon, Maximize2Icon, RotateCwIcon, SlidersHorizontalIcon } from "lucide-react"
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react"

import { Meteogram, StationChart } from "@/components/forecast/spot/charts"
import { SpotTable, SpotTableSkeleton } from "@/components/forecast/spot/spot-table"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Label } from "@/components/ui/label"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import type { Entity } from "@/lib/entities"
import { fetchSpot, fetchVerify, SpotError } from "@/lib/forecast/spot/api"
import { showSpotOnMap } from "@/lib/forecast/spot/map-link"
import { RIDER_WEIGHTS } from "@/lib/forecast/spot/sport"
import {
  setCompare, setFollow, setModel, setRiderKg, setSportRows, setStep, setWide, sportRowsOn, useSpotChoices,
} from "@/lib/forecast/spot/store"
import { compass, wallToMs, weekdayOf } from "@/lib/forecast/spot/table"
import { sparkPath, tideLine } from "@/lib/forecast/spot/tide"
import type { SpotForecast, Verify } from "@/lib/forecast/spot/types"
import { setSpeedUnit, useForecast } from "@/lib/forecast/store"
import { SPEED_UNITS, type SpeedUnit } from "@/lib/forecast/units"
import { useGeometry } from "@/lib/geometry"
import { useNow } from "@/lib/hooks"
import { inspectId } from "@/lib/inspector"
import { registerInspectorSection, type SectionProps } from "@/lib/registries/inspector-sections"
import { cn } from "@/lib/utils"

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
function useSpot(id: string, model: string, step: 1 | 3, sport = false) {
  const [n, setN] = useState(0)
  const key = `${id}|${model}|${step}|${sport}|${n}`
  const [state, setState] = useState<Load<SpotForecast> & { key: string }>({ key: "", status: "loading", data: null, error: null })
  useEffect(() => {
    const ctrl = new AbortController()
    fetchSpot(id, model, step, ctrl.signal, sport)
      .then((data) => setState({ key, status: "ready", data, error: null }))
      .catch((e: unknown) => {
        if (ctrl.signal.aborted) return
        const label = MODEL_LABELS[model] ?? model
        const msg = e instanceof SpotError && e.status !== 502 ? e.message : `The forecast could not be loaded from ${label}. Try another model or try again.`
        setState({ key, status: "error", data: null, error: msg })
      })
    return () => ctrl.abort()
  }, [id, model, step, sport, key])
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

function endsText(iso: string | null) {
  if (!iso) return null
  return `${weekdayOf(iso, false)} ${Number(iso.slice(8, 10))} ${new Date(`${iso.slice(0, 10)}T12:00Z`).toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" })}`
}

function Controls({ spot, folded, idPrefix }: { spot: SpotForecast | null; folded: boolean; idPrefix: string }) {
  const { model, step, follow, compare, riderKg } = useSpotChoices()
  const sportSet = useSpotChoices((s) => s.sport)
  const sportOn = !!spot?.sport_ok && sportRowsOn(sportSet, spot.id, !!spot.sport?.tagged)
  const unit = useForecast((s) => s.speedUnit)
  const models = spot?.models ?? Object.keys(MODEL_LABELS).map((id) => ({ id, label: MODEL_LABELS[id], ends: null, hours: 0 }))
  const body = (
    <div className={folded ? "flex flex-col gap-3" : "flex flex-wrap items-center gap-x-2 gap-y-2"}>
      <Select value={model} onValueChange={(v) => v && setModel(String(v))}>
        <SelectTrigger size="sm" aria-label="Model" className="w-[9.5rem]" data-spot-model>
          <SelectValue>{MODEL_LABELS[model] ?? model}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {models.map((m) => (
              <SelectItem key={m.id} value={m.id}>
                {m.label}{m.ends ? <span className="text-muted-foreground"> to {endsText(m.ends)}</span> : null}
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
      <Select value={unit} onValueChange={(v) => v && setSpeedUnit(v as SpeedUnit)}>
        <SelectTrigger size="sm" aria-label="Wind unit, the same as the map's" className="w-[5.2rem]">
          <SelectValue>{SPEED_UNITS.find((u) => u.id === unit)?.label}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectGroup>
            {SPEED_UNITS.map((u) => <SelectItem key={u.id} value={u.id}>{u.label}</SelectItem>)}
          </SelectGroup>
        </SelectContent>
      </Select>
      <div className="flex items-center gap-1.5">
        <Switch id={`${idPrefix}-follow`} checked={follow} onCheckedChange={(on) => setFollow(on)} size="sm" />
        <Label htmlFor={`${idPrefix}-follow`} className="text-[12.5px] font-normal">Follow the clock</Label>
      </div>
      <div className="flex items-center gap-1.5">
        <Switch id={`${idPrefix}-compare`} checked={compare} onCheckedChange={(on) => setCompare(on)} size="sm" data-spot-compare />
        <Label htmlFor={`${idPrefix}-compare`} className="text-[12.5px] font-normal">Compare models</Label>
      </div>
      {spot?.sport_ok && (
        <div className="flex items-center gap-1.5">
          <Switch id={`${idPrefix}-sport`} checked={sportOn} onCheckedChange={(on) => setSportRows(spot.id, on)} size="sm" data-spot-sport />
          <Label htmlFor={`${idPrefix}-sport`} className="text-[12.5px] font-normal">Kite and sea breeze</Label>
        </div>
      )}
      {sportOn && (
        <Select value={String(riderKg)} onValueChange={(v) => v && setRiderKg(Number(v))}>
          <SelectTrigger size="sm" aria-label="The rider's weight, for the kite size" className="w-[7.4rem]">
            <SelectValue>Rider {riderKg} kg</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {RIDER_WEIGHTS.map((kg) => <SelectItem key={kg} value={String(kg)}>{kg} kg</SelectItem>)}
            </SelectGroup>
          </SelectContent>
        </Select>
      )}
    </div>
  )
  if (!folded) return body
  return (
    <Popover>
      <PopoverTrigger render={<Button variant="outline" size="sm" className="w-fit" data-spot-model />}>
        <SlidersHorizontalIcon aria-hidden="true" /> Options: {compare ? "models compared" : MODEL_LABELS[model]}, {step} h
      </PopoverTrigger>
      <PopoverContent className="w-64">{body}</PopoverContent>
    </Popover>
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

// The table and what goes with it, as the inspector shows it and as the wide view does.
function SpotBody({ spot, state, retry, phone, wide, onEscape }: {
  spot: SpotForecast | null; state: Load<SpotForecast>; retry: () => void; phone: boolean; wide: boolean; onEscape: () => void
}) {
  const unit = useForecast((s) => s.speedUnit)
  return (
    <>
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
          <SpotTable spot={spot} phone={phone} wide={wide} maxH={wide ? (phone ? 560 : 470) : undefined} onEscape={onEscape} />
        </div>
      )}
      {spot && !spot.empty && <SecondWaveNotes spot={spot} />}
      {spot && spot.notes.length > 0 && (
        <ul className="flex flex-col gap-1 text-[12px] leading-snug text-muted-foreground">
          {spot.notes.map((n) => <li key={n}>{n}</li>)}
        </ul>
      )}
      <div className={cn("flex flex-col gap-4", wide && !phone && "grid grid-cols-2 items-start gap-6")}>
        {spot && !spot.empty && <Meteogram spot={spot} unit={unit} />}
        {wide && spot?.station && (
          <Section title="Measured against forecast"><Measured stationId={spot.station.id} distanceKm={spot.station.km} /></Section>
        )}
      </div>
      {spot && (
        <p className="text-[11.5px] text-muted-foreground">
          {spot.model.name} through Open-Meteo, read {spot.fetched_at ? spot.fetched_at.slice(11, 16) : "now"}
          {spot.sea ? "; waves from Open-Meteo's marine models" : ""}{spot.air ? "; dust and UV from CAMS" : ""}. CC BY 4.0.
        </p>
      )}
    </>
  )
}

// Under the table: the tide gauge's line, what the sport rows rest on, and why a row is missing
// where it matters (a harbour with no gauge near, a shore with no sea temperature).
function SecondWaveNotes({ spot }: { spot: SpotForecast }) {
  const kg = useSpotChoices((s) => s.riderKg)
  const compare = useSpotChoices((s) => s.compare)
  const sportSet = useSpotChoices((s) => s.sport)
  const now = useNow()
  const sport = spot.sport && sportRowsOn(sportSet, spot.id, !!spot.sport.tagged) ? spot.sport : null
  const tide = spot.tide
  const words = tideLine(tide, now)
  const measured = tide?.measured ?? []
  const items: React.ReactNode[] = []
  if (words) {
    items.push(
      <li key="tide" className="flex items-start gap-2">
        {measured.length > 1 && (
          <svg viewBox="0 0 72 18" className="mt-0.5 h-[18px] w-[72px] shrink-0 text-foreground/80" role="img"
            aria-label={`The ${tide?.gauge?.name} gauge over the last ${Math.round((measured[measured.length - 1].ms - measured[0].ms) / 3600e3)} hours`}>
            <line x1="0" x2="72" y1="9" y2="9" stroke="currentColor" strokeOpacity="0.15" />
            <path d={sparkPath(measured, 72, 18)} fill="none" stroke="currentColor" strokeWidth="1.3" />
          </svg>
        )}
        <span aria-live="polite">{words}{tide?.ahead?.length ? " The tide line in the table is modelled (the tide and the air's pressure), drawn about its mean." : ""}</span>
      </li>,
    )
  }
  if (sport) {
    const faces = sport.faces != null ? `the shore faces ${compass(sport.faces)}${sport.faces_from === "tag" ? "" : " (from the island's outline)"}` : null
    items.push(
      <li key="kite">
        Kite size: a rule of thumb for a {kg} kg rider, about 2.2 times the weight in kilograms over the wind in knots,
        sized from the wind to halfway to the gusts. A dash is too light or too strong; "off" is wind off the land, carrying a rider out to sea.
      </li>,
      <li key="breeze">
        {sport.breeze.note ?? `Sea breeze: likely (full bar) or possible (half bar) when the land is warmer than the sea, the wind aloft is light${
          sport.breeze.aloft_models.length ? ` (from ${sport.breeze.aloft_models.map((m) => m.split(" ")[0]).join(", ")})` : " (no model gave it, so at most possible)"
        } and the sun is out, from 2 hours after sunrise to an hour before sunset.`}{faces ? ` Here ${faces}.` : ""}
      </li>,
    )
  }
  if (compare && (spot.compare?.models.length ?? 0) >= 2) {
    items.push(<li key="compare">Models compared from the same read of Open-Meteo: your model ({spot.model.label}) is marked in amber; each day's badge says how far apart they are.</li>)
  }
  if (!items.length) return null
  return <ul className="flex flex-col gap-1 text-[12px] leading-snug text-muted-foreground">{items}</ul>
}

function SpotForecastSection({ entity }: SectionProps) {
  const g = useGeometry()
  const phone = !g.desktop
  const { model, step } = useSpotChoices()
  const wideId = useSpotChoices((s) => s.wide)
  const sportWanted = useSpotChoices((s) => s.sport[entity.id.toLowerCase()] === true)
  const [state, retry] = useSpot(entity.id, model, step, sportWanted)
  const head = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLButtonElement>(null)
  const spot = state.data
  const isWide = wideId === entity.id
  const focusHeader = () => head.current?.querySelector<HTMLElement>("[data-spot-model]")?.focus()
  const closeWide = () => setWide(null)
  // Esc in the wide view closes it, and only it: not the inspector behind.
  const onSheetKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return
    e.stopPropagation()
    e.preventDefault()
    closeWide()
  }
  const at = entity.center
  return (
    <section aria-label="Spot forecast" className="flex flex-col gap-3" data-spot-forecast>
      <div ref={head} className="flex flex-col gap-2">
        {spot ? <Heights spot={spot} /> : <Skeleton className="h-4 w-48" />}
        <Controls spot={spot} folded={phone} idPrefix="spot" />
        <div className="flex flex-wrap gap-2">
          <Button ref={opener} variant="outline" size="sm" onClick={() => setWide(entity.id)} data-spot-wide aria-haspopup="dialog">
            <Maximize2Icon aria-hidden="true" /> Open wide
          </Button>
          {at && (
            <Button variant="outline" size="sm" onClick={() => showSpotOnMap(at[1], at[0])}>
              <MapIcon aria-hidden="true" /> Show on the map
            </Button>
          )}
        </div>
      </div>
      <SpotBody spot={spot} state={state} retry={retry} phone={phone} wide={false} onEscape={focusHeader} />
      <Sheet open={isWide} onOpenChange={(o) => setWide(o ? entity.id : null)}>
        <SheetContent
          side="bottom" showOverlay={false} finalFocus={opener} onKeyDown={onSheetKey} data-spot-wide-view
          className={cn("panel-float gap-3 overflow-y-auto p-4 pt-3", phone ? "data-[side=bottom]:h-[100dvh]" : "data-[side=bottom]:h-[min(84vh,860px)] rounded-t-xl")}
        >
          <SheetHeader className="gap-1 p-0 pr-10">
            <SheetTitle className="text-[16px]">{entity.name}: the week ahead</SheetTitle>
            <SheetDescription className="sr-only">The spot forecast's table, meteogram and measured against forecast, wide.</SheetDescription>
            {spot && <Heights spot={spot} />}
          </SheetHeader>
          <div className="flex flex-wrap items-center gap-2">
            <Controls spot={spot} folded={phone} idPrefix="spot-wide" />
            {at && (
              <Button variant="outline" size="sm" onClick={() => { closeWide(); showSpotOnMap(at[1], at[0]) }}>
                <MapIcon aria-hidden="true" /> Show on the map
              </Button>
            )}
          </div>
          <SpotBody spot={spot} state={state} retry={retry} phone={phone} wide onEscape={closeWide} />
        </SheetContent>
      </Sheet>
    </section>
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
  const model = useSpotChoices((s) => s.model)
  const unit = useForecast((s) => s.speedUnit)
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
