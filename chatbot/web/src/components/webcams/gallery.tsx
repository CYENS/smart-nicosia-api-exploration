/* The webcam gallery, the classic way to read webcams: a grid of the island's cameras, nearest
   the middle of the map first, each with its live picture where the twin has one. Without a key
   it is the cameras' names by distance and how each is shown; a camera's player loads only when
   it is opened (never dozens of players at once). Arrows move through the grid, Home and End go
   to the first and the last, Enter opens the camera in the inspector and flies there; Esc or the
   close button goes back to Live. */
import { AlertCircleIcon, ExternalLinkIcon, RefreshCwIcon, WebcamIcon, XIcon } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Kbd } from "@/components/ui/kbd"
import { Skeleton } from "@/components/ui/skeleton"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { operatorName } from "@/components/webcams/picture"
import { useGeometry } from "@/lib/geometry"
import { typing } from "@/lib/hooks"
import { inspectId } from "@/lib/inspector"
import { GAP, STRIP_H } from "@/lib/layout"
import { getMap } from "@/lib/map/engine"
import { useRovingList } from "@/lib/roving"
import { cn } from "@/lib/utils"
import { NO_KEY_NOTE, WINDY_COURTESY, byDistance, distanceWords, freshness, pictureUsable, type Webcam } from "@/lib/webcams/logic"
import { loadWebcams, pictureFailed, useListedWebcams, useNow, useWebcams } from "@/lib/webcams/store"
import { closeWebcamGallery } from "@/lib/webcams/workspace"

function useMapCenter(): [number, number] | null {
  const [center, setCenter] = useState<[number, number] | null>(() => {
    const c = getMap()?.getCenter()
    return c ? [c.lng, c.lat] : null
  })
  useEffect(() => {
    const map = getMap()
    if (!map) return
    const on = () => { const c = map.getCenter(); setCenter([c.lng, c.lat]) }
    map.on("moveend", on)
    return () => { map.off("moveend", on) }
  }, [])
  return center
}

// The camera opened from the gallery: the keyboard comes back to its tile when the inspector,
// which takes the gallery's column, closes.
let returnTo: string | null = null

function Tile({ cam, now }: { cam: Webcam & { distance_km?: number | null }; now: number }) {
  const pic = pictureUsable(cam) ? cam.thumb_url || cam.image_url : null
  const far = distanceWords(cam.distance_km)
  return (
    <li className="flex min-w-0 flex-col">
      <button
        type="button" data-row data-key={cam.id}
        className={cn(
          "group flex min-w-0 flex-col overflow-hidden rounded-lg border border-line bg-night/40 text-left outline-none",
          "hover:border-[#6fd3c1]/70 focus-visible:border-sodium focus-visible:ring-2 focus-visible:ring-sodium",
        )}
        aria-label={`${cam.name}, ${cam.place}. ${freshness(cam, now)}${far ? `, ${far}` : ""}. Open it`}
        onClick={(e) => { returnTo = cam.id; inspectId(cam.id, { fly: true, focus: true, opener: e.currentTarget }) }}
      >
        {pic ? (
          <img key={`${pic}|${cam.taken_at ?? ""}`} src={pic} alt="" loading="lazy" className="aspect-video w-full bg-night object-cover" onError={pictureFailed} />
        ) : (
          <span className="flex aspect-video w-full items-center justify-center bg-night/70 text-[#6fd3c1]" aria-hidden="true">
            <WebcamIcon className="size-6 opacity-70" />
          </span>
        )}
        <span className="flex min-w-0 flex-col gap-0.5 p-2">
          <span className="truncate text-[13px] leading-snug font-semibold group-hover:text-foreground">{cam.name}</span>
          <span className={cn("truncate text-[12px] leading-snug", cam.status === "live" && cam.show === "image" ? "text-sodium" : "text-muted-foreground")}>
            {freshness(cam, now)}
          </span>
          {far && <span className="text-[12px] leading-snug text-muted-foreground">{far}</span>}
        </span>
      </button>
      {pic && (
        <a href={cam.page_url} target="_blank" rel="noopener noreferrer" tabIndex={-1}
           className="mt-1 flex items-center gap-1 self-end text-[11.5px] text-muted-foreground hover:text-foreground">
          On {operatorName(cam)} <ExternalLinkIcon className="size-3" aria-hidden="true" />
        </a>
      )}
    </li>
  )
}

export function WebcamGallery() {
  const g = useGeometry()
  const { status, error, summary } = useWebcams()
  const cams = useListedWebcams(null)
  const center = useMapCenter()
  const now = useNow()
  const sorted = useMemo(() => byDistance(cams, center), [cams, center])
  const { ref: listRef, onKeyDown, onFocus } = useRovingList<HTMLUListElement>({ orientation: "both" })
  const title = useRef<HTMLHeadingElement>(null)
  useEffect(() => { title.current?.focus({ preventScroll: true }) }, [])
  useEffect(() => {
    if (g.inspecting || !returnTo) return
    const key = returnTo
    returnTo = null
    document.querySelector<HTMLElement>(`[data-workspace] [data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true })
  }, [g.inspecting])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented && !typing(e) && !g.inspecting && document.activeElement?.closest("[data-workspace]")) closeWebcamGallery()
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [g.inspecting])

  if (g.inspecting) return null
  const style = g.desktop
    ? { top: STRIP_H + GAP, right: GAP, width: g.workspaceW, maxHeight: `calc(100% - ${STRIP_H + 2 * GAP + g.layersBottom}px)` }
    : { left: 8, right: 8, bottom: 8, height: g.sheetH }
  const loading = (status === "loading" || status === "idle") && !cams.length
  const windy = cams.some((c) => c.source === "windy")

  return (
    <aside data-workspace aria-labelledby="webcams-title" className={cn("panel-float absolute flex flex-col overflow-hidden rounded-xl", g.desktop ? "z-10" : "z-20")} style={style}>
      <div className="flex h-14 shrink-0 items-center gap-3 border-b border-line pr-2 pl-4">
        <WebcamIcon className="size-[18px] text-sodium" aria-hidden="true" />
        <div className="min-w-0 flex-1 leading-tight">
          <h2 ref={title} tabIndex={-1} id="webcams-title" className="text-[14.5px] font-semibold outline-none">Webcams</h2>
          <p className="truncate text-[12.5px] text-muted-foreground">Around Cyprus, nearest the middle of the map first</p>
        </div>
        <Tooltip>
          <TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Close Webcams" onClick={closeWebcamGallery} />}>
            <XIcon />
          </TooltipTrigger>
          <TooltipContent>Back to Live <Kbd>Esc</Kbd></TooltipContent>
        </Tooltip>
      </div>
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto p-4">
        {summary?.provider === "curated" && (
          <p className="rounded-md border border-line bg-night/50 p-2.5 text-[12.5px] leading-snug text-muted-foreground">{NO_KEY_NOTE}</p>
        )}
        {status === "error" && !cams.length ? (
          <Alert variant="destructive">
            <AlertCircleIcon />
            <AlertTitle>The webcams couldn't be read</AlertTitle>
            <AlertDescription className="flex flex-col items-start gap-2">
              {error}. The server may be restarting.
              <Button size="sm" variant="outline" onClick={() => void loadWebcams(true)}><RefreshCwIcon data-icon="inline-start" />Try again</Button>
            </AlertDescription>
          </Alert>
        ) : loading ? (
          <div className="grid grid-cols-2 gap-2.5" aria-busy="true" aria-label="Loading the webcams">
            {Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="aspect-[4/3] w-full rounded-lg" />)}
          </div>
        ) : !sorted.length ? (
          <Empty className="border border-dashed border-line">
            <EmptyHeader>
              <EmptyMedia variant="icon"><WebcamIcon /></EmptyMedia>
              <EmptyTitle>No webcams to show</EmptyTitle>
              <EmptyDescription>None answered just now. Try again in a minute, or ask the chat what it looks like somewhere.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ul ref={listRef} onKeyDown={onKeyDown} onFocus={onFocus} aria-label="Webcams, nearest first"
              className="grid grid-cols-2 gap-2.5">
            {sorted.map((c) => <Tile key={c.id} cam={c} now={now} />)}
          </ul>
        )}
        {windy && (
          <p className="text-[12px] text-muted-foreground">
            {WINDY_COURTESY.replace("windy.com", "")}
            <a className="underline decoration-dotted underline-offset-2 hover:text-foreground" href="https://www.windy.com/" target="_blank" rel="noopener noreferrer">windy.com</a>
            {", "}
            <a className="underline decoration-dotted underline-offset-2 hover:text-foreground" href="https://www.windy.com/webcams/add" target="_blank" rel="noopener noreferrer">add a webcam</a>
          </p>
        )}
      </div>
    </aside>
  )
}
