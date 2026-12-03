import {
  ChartSplineIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon,
  Maximize2Icon, Minimize2Icon, PauseIcon, PlayIcon, RadioIcon, ShapesIcon,
} from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"

import { FromSources } from "@/components/sources/from-sources"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { drawChart, type ChartPayload } from "@/lib/charts"
import { focusStage, setStageOpen, toggleStageExpanded, useStage, type StageItem } from "@/lib/chat"
import { fmtMoment, fmtTime, goLive, playTimes, stepToTimes, togglePlay, useClock } from "@/lib/clock"
import { useGeometry } from "@/lib/geometry"
import { GAP, PHONE_GAP, STRIP_H, useLayout } from "@/lib/layout"
import { registerVisual, unregisterVisual, type Visual } from "@/lib/map/engine"
import { createWheelStepper, extractChartTimes, extractVisualTimes } from "@/lib/plot-time"
import { cn } from "@/lib/utils"
import { visualDoc, type VisualPayload } from "@/lib/visual"

function Problem({ title, text }: { title: string; text: string }) {
  return (
    <Alert variant="destructive">
      <AlertTitle>{title}</AlertTitle>
      <AlertDescription className="font-condensed">{text}</AlertDescription>
    </Alert>
  )
}

function ChartView({ chart, size }: { chart: ChartPayload; size: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const el = ref.current!
    let cleanup: (() => void) | null = null
    let cancelled = false
    const parent = el.parentElement
    // Room for the axes and a legend under the plot itself (more compact on phone screens).
    const reserve = (parent?.clientWidth ?? 600) < 500 ? 64 : 84
    const height = Math.max(115, (parent?.clientHeight ?? 280) - reserve)
    drawChart(el, chart, height)
      .then((c) => { if (cancelled) c(); else cleanup = c })
      .catch((e: Error) => setError(e.message))
    return () => { cancelled = true; cleanup?.() }
  }, [chart, size])
  if (error) return <Problem title="This chart didn't draw" text={error} />
  return <div ref={ref} className="w-full" />
}

function VisualView({ visual, size }: { visual: VisualPayload; size: string }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const box = useRef<HTMLDivElement>(null)
  // An error belongs to the drawing it came from: redrawn at a new size, the visual starts clean.
  const [failure, setFailure] = useState<{ size: string; text: string } | null>(null)
  const error = failure?.size === size ? failure.text : null
  useEffect(() => {
    const iframe = frame.current!, container = box.current!
    // The visual fills the stage inside its vertical padding: WIDTH and HEIGHT are the space it has.
    const height = Math.max(120, (container.parentElement?.clientHeight ?? visual.height) - 18)
    iframe.style.height = `${height}px`
    const onError = (text: string) => setFailure({ size, text })
    const times = extractVisualTimes(visual, { title: visual.title })
    const v: Visual = {
      iframe, title: visual.title, times,
      onSize: (h) => { iframe.style.height = `${Math.max(80, Math.min(4000, h))}px` },
      onError,
    }
    registerVisual(v)
    visualDoc(visual, Math.max(200, container.clientWidth), height, useClock.getState().at)
      .then((doc) => { iframe.srcdoc = doc })
      .catch((e: Error) => onError(e.message))
    return () => unregisterVisual(v)
  }, [visual, size])
  return (
    <div ref={box} className="flex flex-col gap-2">
      {error && <Problem title="This visual hit an error" text={error} />}
      <iframe
        ref={frame}
        sandbox="allow-scripts"
        title={visual.title}
        referrerPolicy="no-referrer"
        className="block w-full rounded-md border-0 bg-console"
      />
    </div>
  )
}

const KIND = {
  chart: { icon: ChartSplineIcon, label: "Chart" },
  visual: { icon: ShapesIcon, label: "Custom visual" },
}

function Filmstrip({ items, focusId }: { items: StageItem[]; focusId: string }) {
  return (
    <nav
      aria-label="Visuals in this conversation"
      className="flex shrink-0 gap-1.5 border-line p-2 max-md:overflow-x-auto max-md:border-t md:w-48 md:flex-col md:overflow-y-auto md:border-l"
    >
      {items.map((it) => {
        const Icon = KIND[it.kind].icon
        const on = it.id === focusId
        return (
          <button
            key={it.id}
            type="button"
            aria-current={on}
            onClick={() => focusStage(it.id)}
            className={cn(
              "flex items-start gap-2 rounded-lg border px-2.5 py-2 text-left text-[12.5px] leading-snug transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50 max-md:w-44 max-md:shrink-0",
              on ? "border-sodium/50 bg-sodium/[0.07]" : "border-line hover:bg-accent/60",
            )}
          >
            <Icon className={cn("mt-0.5 size-3.5 shrink-0", on ? "text-sodium" : "text-muted-foreground")} />
            <span className="line-clamp-2">{it.title}</span>
          </button>
        )
      })}
    </nav>
  )
}

function StageTimeBar({ times, title, className }: { times: number[]; title: string; className?: string }) {
  const at = useClock((s) => s.at)
  const playing = useClock((s) => s.playing)
  const now = useClock((s) => s.now)
  const pastCount = useMemo(() => times.filter((t) => t <= now + 60e3).length, [times, now])
  if (pastCount < 2) return null

  const dayKey = (t: number) => new Date(t).toLocaleDateString("en-CA", { timeZone: "Asia/Nicosia" })
  const multiDay = dayKey(times[0]) !== dayKey(times[times.length - 1])

  return (
    <div className={cn("flex shrink-0 items-center gap-1 rounded-lg border border-line bg-night/55 px-1.5 py-0.5", className)}>
      {at !== null ? (
        <>
          <span className="px-1 font-readout text-[12px] font-semibold text-sodium tabular-nums">
            {multiDay ? fmtMoment(at, { weekday: false }) : fmtTime(at)}
          </span>
          <Tooltip>
            <TooltipTrigger render={(
              <Button variant="ghost" size="xs" className="h-6 gap-1 px-1.5 text-[11.5px] text-muted-foreground hover:text-foreground" onClick={goLive}>
                <RadioIcon className="size-3 text-sodium" />
                Live
              </Button>
            )} />
            <TooltipContent>Back to live now</TooltipContent>
          </Tooltip>
        </>
      ) : (
        <span className="hidden px-1.5 font-condensed text-[11.5px] text-muted-foreground xl:inline">
          Scroll plot to scrub map
        </span>
      )}
      <Tooltip>
        <TooltipTrigger render={(
          <Button variant="ghost" size="icon-xs" aria-label="Step back in time" onClick={() => stepToTimes(times, -1)}>
            <ChevronLeftIcon />
          </Button>
        )} />
        <TooltipContent>Previous moment</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger render={(
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={playing ? "Pause time playback" : "Play across plot"}
            onClick={() => (playing ? togglePlay() : playTimes(times, title))}
          >
            {playing ? <PauseIcon /> : <PlayIcon />}
          </Button>
        )} />
        <TooltipContent>{playing ? "Pause" : "Play across this plot"}</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger render={(
          <Button variant="ghost" size="icon-xs" aria-label="Step forward in time" onClick={() => stepToTimes(times, 1)}>
            <ChevronRightIcon />
          </Button>
        )} />
        <TooltipContent>Next moment</TooltipContent>
      </Tooltip>
    </div>
  )
}

function StageMobileHint({ times }: { times: number[] }) {
  const at = useClock((s) => s.at)
  const now = useClock((s) => s.now)
  const pastCount = useMemo(() => times.filter((t) => t <= now + 60e3).length, [times, now])
  if (pastCount < 2) return null
  return (
    <span className="truncate font-condensed text-[12px] text-muted-foreground">
      {at === null ? "Drag plot to scrub map" : "Showing this moment on map"}
    </span>
  )
}

// The stage: charts and custom visuals get the width of the map instead of a chat column.
export function Stage() {
  const { items, focusId, open, expanded } = useStage()
  const chatOpen = useLayout((s) => s.chatOpen)
  const g = useGeometry()
  const bodyRef = useRef<HTMLDivElement>(null)
  const focused = items.length ? (items.find((i) => i.id === focusId) ?? items[items.length - 1]) : null
  const plotTimes = useMemo(() => {
    if (!focused) return []
    return focused.kind === "chart"
      ? extractChartTimes(focused.chart?.spec, focused.chart?.time_field, { title: focused.title })
      : extractVisualTimes(focused.visual, { title: focused.title })
  }, [focused])

  useEffect(() => {
    const el = bodyRef.current
    if (!el || plotTimes.length < 2) return
    const onWheel = createWheelStepper((dir) => stepToTimes(plotTimes, dir))
    el.addEventListener("wheel", onWheel, { passive: false })
    return () => el.removeEventListener("wheel", onWheel)
  }, [plotTimes, open, focused?.id])

  if (!focused) return null
  const { icon: Icon, label } = KIND[focused.kind]

  if (!open) {
    const collapsedStyle = g.desktop
      ? { left: g.left, bottom: GAP }
      : chatOpen
        ? { left: PHONE_GAP, top: g.belowClock }
        : { left: PHONE_GAP, bottom: PHONE_GAP }
    return (
      <Button
        variant="secondary"
        className="panel-float absolute z-10 h-10 gap-2 rounded-xl px-3.5"
        style={collapsedStyle}
        onClick={() => setStageOpen(true)}
      >
        <ChartSplineIcon data-icon="inline-start" />
        {items.length === 1 ? "Show the chart" : `Show ${items.length} visuals`}
      </Button>
    )
  }

  const size = `${g.left}:${g.right}:${g.stageH}:${expanded}`
  const style = g.desktop
    ? { left: g.left, right: g.right, bottom: GAP, top: expanded ? STRIP_H + GAP : undefined, height: expanded ? undefined : g.stageH }
    : {
        left: PHONE_GAP, right: PHONE_GAP, bottom: PHONE_GAP,
        top: expanded ? g.belowClock : undefined,
        height: expanded ? undefined : g.stageH,
      }

  return (
    <section aria-label="Visual stage" className="panel-float absolute z-10 flex overflow-hidden rounded-xl max-md:flex-col" style={style}>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-10 shrink-0 items-center gap-2 border-b border-line pr-1.5 pl-3 md:h-11 md:gap-2.5 md:pr-2 md:pl-4">
          <Icon className="size-4 shrink-0 text-sodium" />
          <h2 className="min-w-0 flex-1 truncate text-[13.5px] font-semibold md:text-[14px]">{focused.title}</h2>
          <span className="hidden shrink-0 font-condensed text-[12px] text-muted-foreground md:inline">{label}</span>
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            {plotTimes.length >= 2 && <StageTimeBar times={plotTimes} title={focused.title} className="hidden md:flex" />}
            <div className="flex shrink-0 items-center gap-0.5">
              <Tooltip>
                <TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label={expanded ? "Shrink the stage" : "Enlarge the stage"} onClick={toggleStageExpanded} />}>
                  {expanded ? <Minimize2Icon /> : <Maximize2Icon />}
                </TooltipTrigger>
                <TooltipContent>{expanded ? "Shrink the stage" : "Enlarge the stage"}</TooltipContent>
              </Tooltip>
              <Tooltip>
                <TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Hide the stage" onClick={() => setStageOpen(false)} />}>
                  <ChevronDownIcon />
                </TooltipTrigger>
                <TooltipContent>Hide the stage</TooltipContent>
              </Tooltip>
            </div>
          </div>
        </header>
        {plotTimes.length >= 2 && (
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line bg-night/35 px-3 py-1 md:hidden">
            <StageMobileHint times={plotTimes} />
            <StageTimeBar times={plotTimes} title={focused.title} />
          </div>
        )}
        <div ref={bodyRef} className="relative min-h-0 flex-1 overflow-auto px-2.5 py-2 md:px-4 md:py-3">
          {focused.kind === "chart"
            ? <ChartView key={focused.id} chart={focused.chart!} size={size} />
            : <VisualView key={focused.id} visual={focused.visual!} size={size} />}
        </div>
        <FromSources
          ids={focused.kind === "chart" ? focused.chart?.sources : focused.visual?.sources}
          className="shrink-0 truncate px-3 pb-1.5 md:px-4 md:pb-2"
        />
      </div>
      {items.length > 1 && <Filmstrip items={items} focusId={focused.id} />}
    </section>
  )
}
