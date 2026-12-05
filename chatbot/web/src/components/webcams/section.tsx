/* The inspector's sections for a webcam: the camera itself (its live picture, or its operator's
   player, or a link out), when the picture was taken (read out politely as it refreshes), a plain
   note when the city clock is elsewhere than now, the snow line from the sibling feature when it
   answers, the day's timelapse in the operator's own player (in a dialog, loaded only when asked
   for) and the courtesy line; then the weather there at the clock's moment from the nearest
   station, with the spot forecast one press away. Where it looks and how high it stands are its
   attributes, read by the inspector's own section below. */
import { CloudSunIcon, ExternalLinkIcon, FilmIcon, SnowflakeIcon } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"

import { PlayerFrame, WebcamPicture, operatorName } from "@/components/webcams/picture"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { fmtMoment, useClock } from "@/lib/clock"
import { fetchEntity, type Entity } from "@/lib/entities"
import { inspectId, useInspector } from "@/lib/inspector"
import { registerInspectorSection, type SectionProps } from "@/lib/registries/inspector-sections"
import { WINDY_COURTESY, clockNote, freshness, snowLine, timelapseCovers, type Webcam } from "@/lib/webcams/logic"
import { useNow, useSnowAt, useWebcam } from "@/lib/webcams/store"

type WebcamEntity = Entity & { webcam?: Webcam }

function Courtesy({ cam }: { cam: Webcam }) {
  if (cam.source === "fake") return <p className="text-[12px] text-muted-foreground">{cam.credit}</p>
  if (cam.source !== "windy") return <p className="text-[12px] text-muted-foreground">Webcam: {cam.operator}</p>
  return (
    <p className="text-[12px] text-muted-foreground">
      {WINDY_COURTESY.replace("windy.com", "")}
      <a className="underline decoration-dotted underline-offset-2 hover:text-foreground" href="https://www.windy.com/" target="_blank" rel="noopener noreferrer">windy.com</a>
      {", "}
      <a className="underline decoration-dotted underline-offset-2 hover:text-foreground" href="https://www.windy.com/webcams/add" target="_blank" rel="noopener noreferrer">add a webcam</a>
    </p>
  )
}

function Timelapse({ cam, offer }: { cam: Webcam; offer: boolean }) {
  const [open, setOpen] = useState(false)
  // The keyboard starts on the title, never inside the player's frame (where Esc can't reach us).
  const title = useRef<HTMLHeadingElement>(null)
  if (!cam.player_url || (cam.show === "player" && !offer)) return null
  return (
    <>
      <Button size="sm" variant={offer ? "default" : "outline"} onClick={() => setOpen(true)}>
        <FilmIcon data-icon="inline-start" />
        Play the last day
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-3xl" initialFocus={title}>
          <DialogHeader>
            <DialogTitle ref={title} tabIndex={-1} className="outline-none">{cam.name}: the last day</DialogTitle>
            <DialogDescription>
              {cam.source === "fake" ? "A generated test timelapse." : `In ${operatorName(cam)}'s own player.`} Esc closes it; inside the player, Tab out first.
            </DialogDescription>
          </DialogHeader>
          {open && <PlayerFrame cam={cam} title={`${cam.name}: the last day in ${operatorName(cam)}'s player`} />}
        </DialogContent>
      </Dialog>
    </>
  )
}

function WebcamCamera({ entity }: SectionProps) {
  const seed = (entity as WebcamEntity).webcam ?? null
  const { cam, status, error, reload } = useWebcam(entity.id, seed)
  const at = useClock((s) => s.at)
  const snow = snowLine(useSnowAt(cam?.lat ?? null, cam?.lon ?? null))
  const onFail = useCallback(() => reload(), [reload])
  const now = useNow()
  if (!cam) {
    if (status === "error") {
      return (
        <Alert variant="destructive">
          <AlertTitle>The camera couldn't be read</AlertTitle>
          <AlertDescription>{error}. <Button variant="link" size="sm" className="h-auto px-0" onClick={reload}>Try again</Button></AlertDescription>
        </Alert>
      )
    }
    return <div className="flex flex-col gap-2" aria-busy="true"><Skeleton className="aspect-video w-full rounded-lg" /><Skeleton className="h-4 w-40" /></div>
  }
  const past = at !== null
  return (
    <section aria-label="The camera" className="flex flex-col gap-2.5">
      <WebcamPicture cam={cam} onFail={onFail} play />
      {cam.show !== "link" && (
        <p className="text-[13px] leading-snug" aria-live="polite">
          <span className={cam.status === "live" ? "text-sodium" : cam.status === "offline" ? "text-muted-foreground" : undefined}>
            {freshness(cam, now)}
          </span>
          {cam.show === "image" && cam.taken_at && (
            <span className="text-muted-foreground"> ({new Date(cam.taken_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })})</span>
          )}
        </p>
      )}
      {cam.status === "stale" && cam.show === "image" && (
        <p className="text-[12.5px] leading-snug text-muted-foreground">The camera hasn't sent a new picture since. It may be off, or its link down.</p>
      )}
      {past && <p className="rounded-md border border-line bg-night/50 p-2.5 text-[12.5px] leading-snug">{clockNote(cam, fmtMoment(at!, { weekday: true }), now)}</p>}
      {snow && (
        <p className="flex items-center gap-2 text-[13px]">
          <SnowflakeIcon className="size-4 shrink-0 text-[#cfe2f8]" aria-hidden="true" />
          {snow}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Timelapse cam={cam} offer={past && timelapseCovers(at)} />
        {cam.show !== "link" && (
          <Button size="sm" variant="outline" nativeButton={false} render={<a href={cam.page_url} target="_blank" rel="noopener noreferrer" />}>
            Open on {operatorName(cam)}
            <ExternalLinkIcon data-icon="inline-end" />
          </Button>
        )}
        {cam.operator_url && cam.operator_url !== cam.page_url && cam.source !== "fake" && (
          <Button size="sm" variant="ghost" nativeButton={false} render={<a href={cam.operator_url} target="_blank" rel="noopener noreferrer" />}>
            {cam.operator}
            <ExternalLinkIcon data-icon="inline-end" />
          </Button>
        )}
      </div>
      <Courtesy cam={cam} />
    </section>
  )
}

// -- the weather there --------------------------------------------------------------------------

const FIRST = ["temperature_c", "wind_kmh", "humidity_pct", "rain_mm", "rain_last_hour_mm"]

function WebcamWeather({ entity }: SectionProps) {
  const station = entity.relations.find((r) => (r.kind as string | undefined) === "weather_station" && r.id)
  const forecast = entity.relations.find((r) => r.relation === "forecast" && r.id)
  const moment = useInspector((s) => s.moment)
  const key = `${station?.id ?? ""}@${moment ?? "now"}`
  const [read, setRead] = useState<{ key: string; e: Entity | null; status: "ready" | "error" } | null>(null)
  useEffect(() => {
    if (!station?.id) return
    const ctrl = new AbortController()
    fetchEntity(station.id, null, ctrl.signal, moment)
      .then((e) => setRead({ key, e, status: "ready" }))
      .catch((err: Error) => { if (err.name !== "AbortError") setRead({ key, e: null, status: "error" }) })
    return () => ctrl.abort()
  }, [station?.id, moment, key])
  const st = read?.key === key ? read : { e: null, status: "loading" as const }
  if (!station && !forecast) return null
  const rank = (k: string) => { const i = FIRST.indexOf(k); return i < 0 ? FIRST.length : i }
  const readings = [...(st.e?.readings ?? [])].sort((a, b) => rank(a.key) - rank(b.key)).slice(0, 3)
  const km = station?.distance_m !== undefined ? (station.distance_m / 1000).toFixed(1) : null
  return (
    <section aria-label="The weather there" className="flex flex-col gap-2.5">
      <h3 className="text-[12.5px] text-muted-foreground">The weather there {moment ? "then" : "now"}</h3>
      {station && (st.status === "loading" ? (
        <Skeleton className="h-10 w-full" />
      ) : readings.length ? (
        <div className="flex flex-col gap-1">
          <dl className="flex flex-wrap gap-x-5 gap-y-1">
            {readings.map((r) => (
              <div key={r.key} className="flex flex-col">
                <dt className="font-condensed text-[12px] text-muted-foreground">{r.label}</dt>
                <dd className="font-readout text-[17px] font-semibold tabular-nums">{typeof r.value === "number" ? r.value.toLocaleString("en-GB", { maximumFractionDigits: 1 }) : r.value} <span className="text-[12px] font-normal text-muted-foreground">{r.unit}</span></dd>
              </div>
            ))}
          </dl>
          <p className="text-[12px] text-muted-foreground">Measured at {station.name}{km ? `, ${km} km away` : ""}</p>
        </div>
      ) : (
        <p className="text-[12.5px] text-muted-foreground">{station.name}{km ? `, ${km} km away,` : ""} has no reading {moment ? "for that moment" : "just now"}.</p>
      ))}
      {forecast && (
        <Button size="sm" variant="outline" className="self-start" onClick={(e) => inspectId(forecast.id!, { fly: false, focus: true, opener: e.currentTarget })}>
          <CloudSunIcon data-icon="inline-start" />
          The spot forecast here
        </Button>
      )}
    </section>
  )
}

registerInspectorSection({ id: "webcam", order: 11, kinds: ["webcam"], Component: WebcamCamera })
registerInspectorSection({ id: "webcam-weather", order: 14, kinds: ["webcam"], Component: WebcamWeather })
