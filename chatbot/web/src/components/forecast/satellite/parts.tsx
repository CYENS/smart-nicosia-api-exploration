/* The satellite in the Weather workspace: its section in the panel (the picture on show, its time
   and age said through aria-live, what to do ahead of now or before the first picture, the
   service's state, "Play the last 3 hours", the credit), its legend at the map's right edge (a
   strip on a phone) and the Layers sheet row's line. */
import { AlertCircleIcon, CloudIcon, PauseIcon, PlayIcon, RadioIcon, RefreshCwIcon } from "lucide-react"

import { FromSources } from "@/components/sources/from-sources"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Progress, ProgressLabel, ProgressValue } from "@/components/ui/progress"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { fmtMoment, fmtTime, goLive, pause, useClock } from "@/lib/clock"
import { useOverlayLegendLines } from "@/lib/forecast/overlays"
import { lightningOn } from "@/lib/forecast/satellite/lightning"
import { playLastHours, satelliteOption } from "@/lib/forecast/satellite/map"
import { ageWords } from "@/lib/forecast/satellite/rules"
import { loadSatCatalog, useSatellite } from "@/lib/forecast/satellite/store"
import { setOption, useForecast } from "@/lib/forecast/store"
import { cn } from "@/lib/utils"

const CREDIT = "Contains EUMETSAT Meteosat data"
const HOURS = 3

function useOption() {
  const o = useForecast((s) => s.options.satellite)
  return o === "infrared" ? "infrared" : "visible"
}

// Once the page has redrawn, put the keyboard on what replaced the button just pressed.
function focusSoon(selector: string) {
  requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true })))
}

const toNewest = () => { goLive(); focusSoon("#wx-satellite") }
const toClouds = () => { setOption("clouds", "total"); focusSoon('[data-workspace] [data-key="clouds"]') }

// The picture on show, in words: "Visible, 08:50, 25 minutes old".
function useFrameWords() {
  const shown = useSatellite((s) => s.shown)
  const now = useClock((s) => s.now)
  if (!shown) return null
  return { time: fmtTime(shown.t), when: fmtMoment(shown.t), age: ageWords(now - shown.t), layer: shown.layer }
}

// -- the panel's section ---------------------------------------------------------------------------

export function SatellitePanel() {
  const status = useSatellite((s) => s.catalogStatus)
  const catalogError = useSatellite((s) => s.catalogError)
  const catalog = useSatellite((s) => s.catalog)
  const want = useSatellite((s) => s.want)
  const loading = useSatellite((s) => s.loading)
  const error = useSatellite((s) => s.error)
  const option = useOption()
  const words = useFrameWords()
  const at = useClock((s) => s.at ?? s.now)
  const now = useClock((s) => s.now)
  const shownT = useSatellite((s) => s.shown?.t ?? null)
  const layer = catalog?.layers[option]

  return (
    <section aria-labelledby="wx-satellite" className="flex flex-col gap-3">
      <h3 id="wx-satellite" tabIndex={-1} className="text-[13px] font-semibold outline-none">From space</h3>
      {status === "loading" && !catalog ? (
        <div className="flex flex-col gap-2" aria-label="Reading which pictures the satellite has">
          <Skeleton className="h-5 w-3/4" />
          <Skeleton className="h-8 w-full" />
        </div>
      ) : status === "error" && !catalog ? (
        <Alert>
          <AlertCircleIcon />
          <AlertTitle>Couldn't read the satellite's pictures</AlertTitle>
          <AlertDescription>
            {catalogError}. Check the twin's server is running, then try again.
            <Button variant="outline" size="sm" className="mt-1.5" onClick={() => void loadSatCatalog(true)}><RefreshCwIcon data-icon="inline-start" />Try again</Button>
          </AlertDescription>
        </Alert>
      ) : (
        <>
          <div aria-live="polite" className="flex flex-col gap-1.5">
            {want.kind === "future" ? (
              <Future at={at} />
            ) : want.kind === "before" ? (
              <Alert>
                <AlertCircleIcon />
                <AlertTitle>No pictures from that far back</AlertTitle>
                <AlertDescription>
                  The satellite's pictures the twin can read begin on {fmtMoment(want.first, { year: true })}.
                  <Button variant="outline" size="sm" className="mt-1.5" onClick={toNewest}><RadioIcon data-icon="inline-start" />Go to the newest picture</Button>
                </AlertDescription>
              </Alert>
            ) : words ? (
              <p className="text-[12.5px] leading-snug text-muted-foreground">
                <span className="font-readout text-[15px] font-semibold text-foreground tabular-nums">{words.time}</span>
                {" "}{want.kind === "frame" && want.live ? "The newest picture" : "The picture"}, {words.when.split(", ")[0]}, {words.age}
                {loading && want.kind === "frame" && want.t !== shownT ? `. Getting ${fmtTime(want.t)}` : ""}.
              </p>
            ) : loading ? (
              <p className="flex items-center gap-2 text-[12.5px] text-muted-foreground"><Spinner className="size-3.5" />Getting the picture from the satellite</p>
            ) : null}
            {error && want.kind === "frame" && (
              <Alert>
                <AlertCircleIcon />
                <AlertTitle>The picture of {fmtTime(want.t)} didn't come</AlertTitle>
                <AlertDescription>
                  {error}{words ? `. The map still shows ${words.time}` : ""}.
                  <Button variant="outline" size="sm" className="mt-1.5" onClick={() => { useSatellite.setState({ error: null }); void loadSatCatalog(true) }}><RefreshCwIcon data-icon="inline-start" />Try again</Button>
                </AlertDescription>
              </Alert>
            )}
            {catalog?.status === "down" && layer?.newestHeld && (
              <p className="rounded-lg border border-line bg-night/50 px-3 py-2 text-[12.5px] leading-snug text-muted-foreground">
                EUMETSAT's view service isn't answering. The pictures the twin holds still show: the newest is of {fmtTime(layer.newestHeld)}, {ageWords(now - layer.newestHeld)}.
              </p>
            )}
            {layer?.status === "stale" && catalog?.status !== "down" && (
              <p className="text-[12.5px] leading-snug text-muted-foreground">The newest picture is {ageWords(now - layer.newest)}: the service is running behind.</p>
            )}
            {catalog && catalog.allowance.usedToday >= catalog.allowance.perDay && (
              <p className="text-[12.5px] leading-snug text-muted-foreground">The twin has fetched its {catalog.allowance.perDay} pictures for today. The ones it holds still show; new ones come after midnight UTC.</p>
            )}
          </div>
          <PlayLast />
        </>
      )}
      <p className="text-[12.5px] leading-snug text-muted-foreground">
        {option === "infrared"
          ? "Infrared sees cloud by the cold of its top, day and night alike."
          : "Visible shows the sky as the eye would by day, and the city lights at night."}
        {" "}Left and Right on the clock step 10 minutes, a picture at a time.
      </p>
      <div className="flex flex-col gap-0.5 text-[12px] leading-snug text-muted-foreground">
        <FromSources ids={["eumetsat_view"]} />
        <p>{CREDIT}</p>
      </div>
    </section>
  )
}

// Ahead of now: nothing measured yet. One action shows the forecast's clouds for that moment.
function Future({ at }: { at: number }) {
  return (
    <Alert>
      <CloudIcon />
      <AlertTitle>The satellite shows only what has happened</AlertTitle>
      <AlertDescription>
        {fmtMoment(at)} is ahead of now, so there is no picture of it. The forecast's clouds show what the model expects then.
        <span className="mt-1.5 flex flex-wrap gap-1.5">
          <Button variant="outline" size="sm" onClick={toClouds}><CloudIcon data-icon="inline-start" />Show the forecast clouds</Button>
          <Button variant="ghost" size="sm" onClick={toNewest}><RadioIcon data-icon="inline-start" />Go to the newest picture</Button>
        </span>
      </AlertDescription>
    </Alert>
  )
}

// "Play the last 3 hours": the clock's range over them, every picture fetched first.
function PlayLast() {
  const prefetch = useSatellite((s) => s.prefetch)
  const playing = useClock((s) => s.playing)
  const range = useClock((s) => s.range)
  const mine = !!range?.title.startsWith("The last") && range.title.endsWith("from space")
  if (prefetch) {
    const pct = prefetch.of ? Math.round((prefetch.done / prefetch.of) * 100) : 0
    return (
      <Progress value={pct} className="gap-1.5" aria-label="Getting the pictures">
        <ProgressLabel className="text-[12.5px] font-normal text-muted-foreground">Getting the pictures</ProgressLabel>
        <ProgressValue className="font-readout text-[12.5px]">{() => `${prefetch.done} of ${prefetch.of}`}</ProgressValue>
      </Progress>
    )
  }
  if (playing && mine) {
    return (
      <Button variant="outline" size="sm" className="self-start" onClick={() => pause()}>
        <PauseIcon data-icon="inline-start" />Pause
      </Button>
    )
  }
  return (
    <Button variant="outline" size="sm" className="self-start" onClick={() => void playLastHours(HOURS, { lightning: lightningOn() })}>
      <PlayIcon data-icon="inline-start" />Play the last {HOURS} hours
    </Button>
  )
}

// -- the legend --------------------------------------------------------------------------------------

export function SatelliteLegend({ phone }: { phone: boolean }) {
  const option = useOption()
  const words = useFrameWords()
  const want = useSatellite((s) => s.want)
  const overlays = useOverlayLegendLines()
  const title = option === "infrared" ? "Satellite, infrared" : "Satellite, visible"
  const when = want.kind === "future" ? "No picture ahead of now" : want.kind === "before" ? "No picture that far back"
    : words ? `${words.time}, ${words.age}` : "Getting the picture"
  if (phone) {
    return (
      <figure aria-label={`Legend: ${title}`} className="pointer-events-auto flex flex-col gap-1 rounded-lg bg-console/90 p-1.5 shadow-md backdrop-blur-sm">
        <div className="flex items-center gap-1.5">
          <figcaption className="shrink-0 text-[12px] font-semibold">{title}</figcaption>
          <span className="font-readout text-[12px] text-foreground/85 tabular-nums">{when}</span>
          {option === "infrared" && want.kind === "frame" && <CloudRamp className="ml-auto w-24" />}
        </div>
        <LegendAction want={want.kind} phone />
        <p className="truncate text-[11px] leading-tight text-muted-foreground">{[CREDIT, ...overlays].join(". ")}</p>
      </figure>
    )
  }
  return (
    <figure aria-label={`Legend: ${title}`} className="pointer-events-auto flex flex-col items-end gap-1.5">
      <figcaption className="rounded-md bg-console/85 px-2 py-0.5 text-[12.5px] font-semibold shadow-sm backdrop-blur-sm">{title}</figcaption>
      <div className="flex flex-col items-end rounded-md border border-line bg-console/85 px-2 py-1 shadow-md backdrop-blur-sm">
        {words && want.kind === "frame" ? (
          <>
            <span className="font-readout text-[20px] leading-none font-semibold tabular-nums">{words.time}</span>
            <span className="font-readout text-[12px] text-muted-foreground tabular-nums">{words.age}</span>
          </>
        ) : (
          <span className="max-w-[148px] text-right text-[12px] leading-snug text-muted-foreground">{when}</span>
        )}
      </div>
      <LegendAction want={want.kind} phone={false} />
      {option === "infrared" && (
        <div className="flex w-[148px] flex-col gap-0.5 rounded-md bg-console/85 px-2 py-1 shadow-sm backdrop-blur-sm">
          <CloudRamp />
          <div className="flex justify-between text-[11px] text-muted-foreground"><span>Warm, clear</span><span>Cold cloud</span></div>
        </div>
      )}
      <div className="max-w-[216px] rounded-md bg-console/85 px-2 py-1 text-right text-[11.5px] leading-snug text-muted-foreground shadow-sm backdrop-blur-sm">
        <p className="text-foreground/80">Meteosat, measured; a picture every 10 minutes</p>
        {overlays.map((n) => <p key={n}>{n}.</p>)}
        <p>{CREDIT}</p>
      </div>
    </figure>
  )
}

// Where the reader is looking when there is no picture: what to do instead, one action away (the
// panel's section says the same, further down).
function LegendAction({ want, phone }: { want: string; phone: boolean }) {
  if (want !== "future" && want !== "before") return null
  const future = want === "future"
  return (
    <div className={cn("flex items-center gap-1.5", phone ? "flex-wrap" : "max-w-[216px] flex-col items-end rounded-md bg-console/85 px-2 py-1.5 text-right shadow-md backdrop-blur-sm")}>
      <span className="text-[12px] leading-snug text-muted-foreground">
        {future ? "The satellite shows only what has happened." : "The pictures don't reach back that far."}
      </span>
      {future ? (
        <Button variant="outline" size="xs" onClick={toClouds}><CloudIcon data-icon="inline-start" />Show the forecast clouds</Button>
      ) : (
        <Button variant="outline" size="xs" onClick={toNewest}><RadioIcon data-icon="inline-start" />Go to the newest picture</Button>
      )}
    </div>
  )
}

// The infrared's look: clear (the map shows through) to the cloud's white.
function CloudRamp({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn("h-2.5 rounded-sm border border-line bg-[linear-gradient(90deg,rgb(238_243_250/0)_0%,rgb(238_243_250/0.35)_35%,rgb(238_243_250/1)_100%),repeating-linear-gradient(135deg,rgb(135_152_176/0.18)_0_2px,transparent_2px_6px)]", className)}
    />
  )
}

// -- the Layers sheet row -----------------------------------------------------------------------------

export function SatelliteRowSummary() {
  const words = useFrameWords()
  const want = useSatellite((s) => s.want)
  const option = satelliteOption() === "infrared" ? "Infrared" : "Visible"
  if (want.kind === "future") return <>{option}: no picture ahead of now</>
  return <>{option}{words ? `, ${words.time}, ${words.age}` : ", getting the picture"}</>
}

export function SatelliteRowLegend() {
  const words = useFrameWords()
  return (
    <p className="font-readout text-[12px] text-muted-foreground">
      {words ? `Picture of ${words.time}, ${words.age}. ` : ""}{CREDIT}
    </p>
  )
}
