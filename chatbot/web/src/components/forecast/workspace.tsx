/* The Weather workspace: the forecast over Cyprus. Its right column (a sheet on a phone) holds
   the layers (one colour field at a time, the open one's sub options inline under it), the model
   (named with its grid, and what to do when it lacks the layer), the clock's step, the wind's
   unit and the colour blind friendly ramps. Over the map: the legend at the right edge (a strip
   on a phone) and the probe. Esc or the close button goes back to Live and gives the keyboard
   back to whatever opened the workspace. */
import { AlertCircleIcon, CloudSunIcon, RefreshCwIcon, XIcon } from "lucide-react"
import { useEffect, useRef } from "react"

import { LAYER_ICONS } from "@/components/forecast/icons"
import { LegendMissing, LegendStack, LegendStrip, modelCaption, showOffered } from "@/components/forecast/parts"
import { ForecastProbe } from "@/components/forecast/probe"
import { FromSources } from "@/components/sources/from-sources"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Kbd } from "@/components/ui/kbd"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { fmtMoment, setAt, useClock } from "@/lib/clock"
import { modelById, type ModelRun } from "@/lib/forecast/catalog"
import { LAYERS, lacksLayer, lacksOption, optionAvailable, type ForecastLayer } from "@/lib/forecast/layers"
import { retryField } from "@/lib/forecast/map"
import { useMeasuredParts } from "@/lib/forecast/measured"
import { appliesTo, overlayOn } from "@/lib/forecast/overlay-state"
import { useOverlayHints, useOverlays } from "@/lib/forecast/overlays"
import {
  loadCatalog, setColourBlind, setLayer, setModel, setOption, setOverlay, setSpeedUnit, setStepH, useForecast, useShown, type Shown,
} from "@/lib/forecast/store"
import { finestStep, runMarks } from "@/lib/forecast/time"
import { SPEED_UNITS, type SpeedUnit } from "@/lib/forecast/units"
import { closeWeather } from "@/lib/forecast/workspace"
import { useGeometry } from "@/lib/geometry"
import { typing } from "@/lib/hooks"
import { GAP, STRIP_H } from "@/lib/layout"
import { useRovingList } from "@/lib/roving"
import { cn } from "@/lib/utils"

// -- the layer list -----------------------------------------------------------------------------------

function LayerRow({ layer, sh }: { layer: ForecastLayer; sh: Shown | null }) {
  const active = sh?.layer.id === layer.id
  const catalog = useForecast((s) => s.catalog)
  const options = useForecast((s) => s.options)
  const chosenId = useForecast((s) => s.models[layer.group])
  const Icon = LAYER_ICONS[layer.id]
  const optionId = options[layer.id] ?? layer.options[0].id
  const option = layer.options.find((o) => o.id === optionId) ?? layer.options[0]
  // The model the reader chose for this layer's group, when it has none of the layer (the
  // Department's WRF has no cloud): said on the row before the layer is picked.
  const chosen = catalog && chosenId ? modelById(catalog, chosenId) : null
  const missing = !!catalog && !!chosen && lacksLayer(layer, catalog.variables, chosen.id)
  // The open layer the chosen model lacks: the way on, one Tab from the row.
  const offerHere = active && sh && !sh.model && sh.chosen && sh.offer ? sh : null
  return (
    <div role="listitem" className="flex flex-col gap-1.5">
      <button
        type="button"
        data-row=""
        data-key={layer.id}
        aria-pressed={active}
        onClick={() => setLayer(active ? null : layer.id)}
        className={cn(
          "group/row flex w-full items-center gap-3 rounded-lg border border-transparent px-2 py-1.5 text-left outline-none transition-colors",
          "hover:bg-accent/60 focus-visible:ring-[3px] focus-visible:ring-ring/50 active:bg-accent",
          "aria-pressed:border-sodium/40 aria-pressed:bg-sodium/10 aria-pressed:hover:bg-sodium/15",
        )}
      >
        <Icon className="size-[18px] shrink-0 text-muted-foreground group-aria-pressed/row:text-sodium" aria-hidden="true" />
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block text-[14px]">{layer.label}</span>
          <span className="block truncate text-[12.5px] text-muted-foreground">
            {missing && chosen ? `Not in ${chosen.short}` : active && layer.options.length > 1 && option.title !== layer.label ? option.title : layer.hint}
          </span>
        </span>
      </button>
      {active && layer.options.length > 1 && (
        <ToggleGroup
          aria-label={`${layer.label}: which`}
          variant="outline" size="sm" spacing={0}
          className="ml-9 w-[calc(100%-2.25rem)]"
          value={[option.id]}
          onValueChange={(v) => { if (v[0]) setOption(layer.id, v[0] as string) }}
        >
          {layer.options.map((o) => {
            const none = !optionAvailable(layer, o, catalog?.variables ?? null)
            const lacks = !none && !!catalog && !!chosen && lacksOption(o, catalog.variables, chosen.id)
            return (
              <ToggleGroupItem key={o.id} value={o.id} disabled={none} className={cn("h-7 flex-1 px-1.5 text-[12.5px]", lacks && "text-muted-foreground")}
                aria-label={none ? `${o.label}: in no model yet` : lacks && chosen ? `${o.label}: not in ${chosen.short}` : o.label}
                title={lacks && chosen ? `Not in ${chosen.short}` : undefined}>
                {o.label}
              </ToggleGroupItem>
            )
          })}
        </ToggleGroup>
      )}
      {offerHere && (
        <div className="ml-9 flex flex-col items-start gap-1">
          <p className="text-[12.5px] leading-snug text-muted-foreground">{offerHere.chosen!.short} has no {offerHere.option.title.toLowerCase()}.</p>
          <Button variant="outline" size="sm" onClick={() => showOffered(offerHere)}>Show it from {offerHere.offer!.short}</Button>
        </div>
      )}
    </div>
  )
}

function LayerList({ sh }: { sh: Shown | null }) {
  const { ref, onKeyDown, onFocus } = useRovingList<HTMLDivElement>()
  return (
    <div ref={ref} role="list" aria-label="Layers, one at a time" onKeyDown={onKeyDown} onFocus={onFocus} className="-mx-1 flex flex-col gap-0.5">
      {LAYERS.map((l) => <LayerRow key={l.id} layer={l} sh={sh} />)}
    </div>
  )
}

// -- overlays over the field (registered by later features: lib/forecast/overlays.ts) ------------------------

function OverlaySection({ sh }: { sh: Shown }) {
  const list = useOverlays((s) => s.list)
  const choices = useForecast((s) => s.overlays)
  const hints = useOverlayHints()
  const mine = list.filter((o) => appliesTo(o, sh.layer.id))
  if (!mine.length) return null
  return (
    <section aria-labelledby="wx-overlays" className="flex flex-col gap-3">
      <h3 id="wx-overlays" className="text-[13px] font-semibold">Over the {sh.layer.label.toLowerCase()}</h3>
      {mine.map((o) => {
        const id = `wx-overlay-${o.id}`
        return (
          <Field key={o.id} orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor={id}>{o.label}</FieldLabel>
              <FieldDescription>{hints[o.id] ?? o.hint}</FieldDescription>
            </FieldContent>
            <Switch id={id} checked={overlayOn(choices, o, sh.layer.id)} onCheckedChange={(v) => setOverlay(sh.layer.id, o, v)} />
          </Field>
        )
      })}
    </section>
  )
}

// -- the model -------------------------------------------------------------------------------------------

// "Hourly" or "Every 3 hours", for a model whose steps never change.
function firstStep(times: number[]) {
  const h = Math.round((times[1] - times[0]) / 3600e3)
  return h <= 1 ? "Hourly" : `Every ${h} hours`
}

function modelStatus(m: ModelRun) {
  if (m.times.length) return m.stale ? "stale" : null
  if (m.status === "fetching") return "reading"
  return "no run yet"
}

function ModelSection({ sh }: { sh: Shown }) {
  const field = useForecast((s) => s.field)
  const catalog = useForecast((s) => s.catalog)
  const models = sh.models
  const value = sh.chosen?.id ?? ""
  const lacks = (m: ModelRun) => !!sh.variable && !sh.variable.models.includes(m.id)
  const marks = sh.model ? runMarks(sh.model.run, sh.model.times) : []
  const coarser = marks.filter((m) => m.kind === "coarser")
  return (
    <section aria-labelledby="wx-model" className="flex flex-col gap-2">
      <h3 id="wx-model" className="text-[13px] font-semibold">Model</h3>
      <Select value={value} onValueChange={(v) => { if (v) setModel(sh.layer.group, v as string) }}>
        <SelectTrigger size="sm" className="w-full" aria-labelledby="wx-model">
          <SelectValue>{sh.chosen ? sh.chosen.short : "Choose a model"}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {models.map((m) => {
            const note = lacks(m) ? `no ${sh.option.title.toLowerCase()}` : modelStatus(m)
            return (
              <SelectItem key={m.id} value={m.id}>
                {m.short}
                {note && <span className="ml-1 text-muted-foreground">({note})</span>}
              </SelectItem>
            )
          })}
        </SelectContent>
      </Select>
      {sh.model && (
        <p className="text-[12.5px] leading-snug text-muted-foreground" aria-live="polite">
          {modelCaption(sh.model)}.
          {coarser.length ? ` Hourly to ${fmtMoment(coarser[0].t)}, then every ${coarser[0].everyH} hours` : ""}
          {!coarser.length && sh.model.times.length > 1 ? ` ${firstStep(sh.model.times)}` : ""}
          {sh.model.times.length ? `${coarser.length ? "," : ""} to ${fmtMoment(sh.model.times[sh.model.times.length - 1])}.` : ""}
        </p>
      )}
      {field.status === "missing" && sh.chosen && (
        <Alert>
          <AlertCircleIcon />
          <AlertTitle>{sh.chosen.short} has no {sh.option.title.toLowerCase()}</AlertTitle>
          <AlertDescription>
            {sh.offer ? (
              <Button variant="outline" size="sm" className="mt-1" onClick={() => setModel(sh.layer.group, sh.offer!.id)}>
                Show it from {sh.offer.short}
              </Button>
            ) : "No model has it yet. Choose another layer."}
          </AlertDescription>
        </Alert>
      )}
      {field.status === "outside" && sh.model && <Outside sh={sh} first={field.first} last={field.last} catalogModels={catalog?.models ?? []} />}
    </section>
  )
}

// The clock stands beyond the model's hours: say so, and offer what can be done.
function Outside({ sh, first, last, catalogModels }: { sh: Shown; first: number; last: number; catalogModels: ModelRun[] }) {
  const t = useClock((s) => s.at ?? s.now)
  const before = t < first
  const other = sh.variable
    ? sh.variable.models.map((id) => modelById({ models: catalogModels } as never, id)).find((m): m is ModelRun => !!m && m.id !== sh.model?.id && m.times.length > 0 && t >= m.times[0] && t <= m.times[m.times.length - 1]) ?? null
    : null
  return (
    <Alert>
      <AlertCircleIcon />
      <AlertTitle>{before ? `${sh.model!.short} starts at ${fmtMoment(first)}` : `${sh.model!.short} ends at ${fmtMoment(last)}`}</AlertTitle>
      <AlertDescription>
        <span>Nothing is drawn for {fmtMoment(t)}: the model doesn't reach it, and the map never stretches a model past its hours.</span>
        <span className="mt-1.5 flex flex-wrap gap-1.5">
          <Button variant="outline" size="sm" onClick={() => setAt(before ? first : last)}>Go to its {before ? "first" : "last"} hour</Button>
          {other && <Button variant="outline" size="sm" onClick={() => setModel(sh.layer.group, other.id)}>Show it from {other.short}</Button>}
        </span>
      </AlertDescription>
    </Alert>
  )
}

// -- how the field is getting on --------------------------------------------------------------------

const QUIET: Partial<Record<string, string>> = {
  wind: "the air is calm everywhere", rain: "it is dry everywhere", rain_total: "no rain adds up to a millimetre",
  cloud: "the sky is clear everywhere", cloud_low: "no low cloud", cloud_mid: "no middle cloud", cloud_high: "no high cloud",
  waves: "the sea is calm everywhere", pm2_5: "the air is good everywhere", pm10: "the air is good everywhere",
  dust: "there is no desert dust", uv: "the sun's UV is low or it is night", cape: "there is no energy for storms",
}

function FieldStatus() {
  const field = useForecast((s) => s.field)
  const sh = useShown()
  const at = useClock((s) => s.at ?? s.now)
  if (field.status === "ready" && field.quiet && sh) {
    return (
      <p className="rounded-lg border border-line bg-night/50 px-3 py-2 text-[12.5px] leading-snug text-muted-foreground" aria-live="polite">
        Nothing to show for {sh.option.title.toLowerCase()} at {fmtMoment(at)}: {QUIET[sh.option.ramp] ?? "it is below the legend's first step everywhere"}. The map stays clear where nothing is happening; move the clock to look ahead.
      </p>
    )
  }
  if (field.status === "loading") {
    return (
      <p className="flex items-center gap-2 text-[12.5px] text-muted-foreground" aria-live="polite">
        <Spinner className="size-3.5" />
        Loading the forecast{field.of ? `: ${field.days} of ${field.of} days in` : ""}
      </p>
    )
  }
  if (field.status === "fetching") {
    return (
      <p className="flex items-center gap-2 text-[12.5px] leading-snug text-muted-foreground" aria-live="polite">
        <Spinner className="size-3.5 shrink-0" />
        The server is reading the newest run from the open data; the map fills in by itself in a minute or two.
      </p>
    )
  }
  if (field.status === "error") {
    return (
      <Alert>
        <AlertCircleIcon />
        <AlertTitle>The forecast didn't load</AlertTitle>
        <AlertDescription>
          {field.error}.
          <Button variant="outline" size="sm" className="mt-1.5" onClick={retryField}><RefreshCwIcon data-icon="inline-start" />Try again</Button>
        </AlertDescription>
      </Alert>
    )
  }
  return null
}

function CatalogState() {
  const status = useForecast((s) => s.catalogStatus)
  const error = useForecast((s) => s.catalogError)
  const drawing = useForecast((s) => s.drawing)
  return (
    <>
      {drawing === "simple" && (
        <p className="rounded-lg border border-line bg-night/50 px-3 py-2 text-[12.5px] leading-snug text-muted-foreground">
          This browser draws a simpler forecast: without WebGL2 the field is coarser and steps from hour to hour instead of gliding.
        </p>
      )}
      {status === "fetching" && (
        <p className="flex items-center gap-2 rounded-lg border border-line bg-night/50 px-3 py-2 text-[12.5px] leading-snug text-muted-foreground" aria-live="polite">
          <Spinner className="size-3.5 shrink-0" />
          The server is reading the models' newest runs from the open data. The layers fill in as they come.
        </p>
      )}
      {status === "error" && (
        <Alert>
          <AlertCircleIcon />
          <AlertTitle>Couldn't read the forecast's models</AlertTitle>
          <AlertDescription>
            {error}. Check the twin's server is running, then try again.
            <Button variant="outline" size="sm" className="mt-1.5" onClick={() => void loadCatalog(true)}><RefreshCwIcon data-icon="inline-start" />Try again</Button>
          </AlertDescription>
        </Alert>
      )}
    </>
  )
}

// -- the panel ---------------------------------------------------------------------------------------------

export function WeatherPanel() {
  const g = useGeometry()
  const sh = useShown()
  const status = useForecast((s) => s.catalogStatus)
  const catalog = useForecast((s) => s.catalog)
  const stepH = useForecast((s) => s.stepH)
  const finest = sh?.model ? finestStep(sh.model.times) : 1
  const speedUnit = useForecast((s) => s.speedUnit)
  const colourBlind = useForecast((s) => s.colourBlind)
  const layer = useForecast((s) => s.layer)
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => { title.current?.focus({ preventScroll: true }) }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !typing(e) && !g.inspecting && document.activeElement?.closest("[data-workspace]")
        && !document.activeElement?.closest("[role=listbox],[role=menu]")) closeWeather()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [g.inspecting])

  if (g.inspecting) return null
  const style = g.desktop
    ? { top: STRIP_H + GAP, right: GAP, width: g.workspaceW, maxHeight: `calc(100% - ${STRIP_H + 2 * GAP + g.layersBottom}px)` }
    : { left: 8, right: 8, bottom: 8, height: g.sheetH }
  const loading = status === "loading" && !catalog

  return (
    <aside data-workspace aria-labelledby="weather-title" className={cn("panel-float absolute flex flex-col overflow-hidden rounded-xl", g.desktop ? "z-10" : "z-20")} style={style}>
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-line pr-2 pl-4">
        <CloudSunIcon className="size-[18px] text-sodium" aria-hidden="true" />
        <div className="min-w-0 flex-1 leading-tight">
          <h2 ref={title} tabIndex={-1} id="weather-title" className="text-[14.5px] font-semibold outline-none">Weather</h2>
          <p className="truncate text-[12.5px] text-muted-foreground">The forecast over Cyprus and its sea</p>
        </div>
        <Tooltip>
          <TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Close Weather" onClick={closeWeather} />}>
            <XIcon />
          </TooltipTrigger>
          <TooltipContent>Back to Live <Kbd>Esc</Kbd></TooltipContent>
        </Tooltip>
      </div>
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto p-4">
        <CatalogState />
        <section aria-labelledby="wx-layers" className="flex flex-col gap-2">
          <h3 id="wx-layers" className="text-[13px] font-semibold">On the map</h3>
          {loading ? (
            <div className="flex flex-col gap-2" aria-label="Loading the layers">
              {LAYERS.map((l) => <Skeleton key={l.id} className="h-10 w-full" />)}
            </div>
          ) : (
            <LayerList sh={sh} />
          )}
          {!layer && !loading && (
            <p className="text-[12.5px] leading-snug text-muted-foreground">No layer is on. Pick one to colour the map with the forecast; the clock above moves it through the days.</p>
          )}
          <FieldStatus />
        </section>
        {sh && catalog && <OverlaySeparated sh={sh} />}
        {sh?.layer.measured ? <MeasuredSection sh={sh} /> : sh && catalog && (
          <>
            <Separator />
            <ModelSection sh={sh} />
          </>
        )}
        {!sh?.layer.measured && (<>{/* a measured layer steps by its own frames and says so */}
        <Separator />
        <section aria-labelledby="wx-time" className="flex flex-col gap-2">
          <h3 id="wx-time" className="text-[13px] font-semibold">Time</h3>
          <Field>
            <FieldLabel id="wx-step" className="text-[12.5px] font-normal text-muted-foreground">The clock steps by</FieldLabel>
            <ToggleGroup aria-labelledby="wx-step" variant="outline" size="sm" spacing={0} className="w-full"
              value={[String(Math.max(stepH, finest))]} onValueChange={(v) => { if (v[0]) setStepH(v[0] === "3" ? 3 : 1) }}>
              <ToggleGroupItem value="1" className="flex-1" disabled={finest >= 3}>1 hour</ToggleGroupItem>
              <ToggleGroupItem value="3" className="flex-1">3 hours</ToggleGroupItem>
            </ToggleGroup>
            <FieldDescription>
              {finest >= 3 && sh?.model ? `${sh.model.short} has a frame every ${finest} hours, so the clock steps by ${finest}. ` : ""}
              Left and Right on the clock's track step it, Space plays the days ahead.
            </FieldDescription>
          </Field>
        </section>
        </>)}
        <Separator />
        <section aria-labelledby="wx-show" className="flex flex-col gap-4">
          <h3 id="wx-show" className="text-[13px] font-semibold">Units and colours</h3>
          <Field>
            <FieldLabel id="wx-wind-unit" className="text-[12.5px] font-normal text-muted-foreground">Wind in</FieldLabel>
            <ToggleGroup aria-labelledby="wx-wind-unit" variant="outline" size="sm" spacing={0} className="w-full"
              value={[speedUnit]} onValueChange={(v) => { if (v[0]) setSpeedUnit(v[0] as SpeedUnit) }}>
              {SPEED_UNITS.map((u) => <ToggleGroupItem key={u.id} value={u.id} aria-label={u.long} className="flex-1 font-readout">{u.label}</ToggleGroupItem>)}
            </ToggleGroup>
            <FieldDescription>Temperatures in °C, rain in mm, waves in metres.</FieldDescription>
          </Field>
          <Field orientation="horizontal">
            <FieldContent>
              <FieldLabel htmlFor="wx-cvd">Colour blind friendly ramps</FieldLabel>
              <FieldDescription>Perceptually even colours (viridis), with the same numbers on the legend</FieldDescription>
            </FieldContent>
            <Switch id="wx-cvd" checked={colourBlind} onCheckedChange={(v) => setColourBlind(v)} />
          </Field>
        </section>
        {sh?.model && (
          <>
            <Separator />
            <div className="flex flex-col gap-1 text-[12px] leading-snug text-muted-foreground">
              <FromSources ids={[sh.model.source ?? "open_meteo"]} />
              {sh.model.credit && <p>{sh.model.credit}</p>}
            </div>
          </>
        )}
      </div>
    </aside>
  )
}

// A measured layer's own section (the satellite's frame, its age and its time), where a forecast
// layer shows its model.
function MeasuredSection({ sh }: { sh: Shown }) {
  const parts = useMeasuredParts(sh.layer.id)
  if (!parts) return null
  return (
    <>
      <Separator />
      <parts.Panel />
    </>
  )
}

// The overlay switches with their separator, or nothing while no overlay goes over this layer.
function OverlaySeparated({ sh }: { sh: Shown }) {
  const any = useOverlays((s) => s.list.some((o) => appliesTo(o, sh.layer.id)))
  if (!any) return null
  return (
    <>
      <Separator />
      <OverlaySection sh={sh} />
    </>
  )
}

// Over the map while the workspace is open: the legend and the probe.
export function WeatherPanels() {
  const g = useGeometry()
  const sh = useShown()
  const field = useForecast((s) => s.field)
  const measured = useMeasuredParts(sh?.layer.measured ? sh.layer.id : null)
  const show = !!sh && !!sh.model && field.status !== "missing" && field.status !== "idle"
  const missing = !!sh && field.status === "missing" && !!sh.chosen
  const bottom = Math.max(g.insets.bottom, g.overlayBottom) + 34
  return (
    <>
      {missing && sh && (g.desktop ? (
        <div className="pointer-events-none absolute z-10" style={{ right: g.controlsRight, bottom }}>
          <LegendMissing sh={sh} />
        </div>
      ) : (
        <div className="pointer-events-none absolute z-20" style={{ left: 8, right: 8, bottom: g.sheetH + 16 }}>
          <LegendMissing sh={sh} phone />
        </div>
      ))}
      {measured && (g.desktop ? (
        <div className="pointer-events-none absolute z-10" style={{ right: g.controlsRight, bottom }}>
          <measured.Legend phone={false} />
        </div>
      ) : (
        <div className="pointer-events-none absolute z-20" style={{ left: 8, right: 8, bottom: g.sheetH + 16 }}>
          <measured.Legend phone />
        </div>
      ))}
      {show && sh && (g.desktop ? (
        <div className="pointer-events-none absolute z-10" style={{ right: g.controlsRight, bottom }}>
          <LegendStack sh={sh} />
        </div>
      ) : (
        <div className="pointer-events-none absolute z-20" style={{ left: 8, right: 8, bottom: g.sheetH + 16 }}>
          <LegendStrip sh={sh} />
        </div>
      ))}
      {measured?.Overlay && <measured.Overlay />}
      <ForecastProbe />
    </>
  )
}
