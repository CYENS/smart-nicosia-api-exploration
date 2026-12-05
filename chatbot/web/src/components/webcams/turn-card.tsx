/* The cameras under an answer (find_webcams' `ui` command "webcams"): their live pictures where
   the twin has them, kept fresh for as long as the card is on screen, else a Play that loads the
   operator's own player in that tile only; each name opens the camera in the inspector and flies
   there. When the city clock is elsewhere than now, the card says the pictures are live. */
import { WebcamIcon } from "lucide-react"
import { useCallback } from "react"

import { Button } from "@/components/ui/button"
import { WebcamPicture } from "@/components/webcams/picture"
import { fmtMoment, useClock } from "@/lib/clock"
import { inspectId } from "@/lib/inspector"
import { registerTurnCard, type TurnCardProps } from "@/lib/registries/turn-cards"
import { cn } from "@/lib/utils"
import { WINDY_COURTESY, distanceWords, freshness, type Webcam } from "@/lib/webcams/logic"
import { pictureFailed, useListedWebcams, useNow } from "@/lib/webcams/store"

function CardTile({ cam, now }: { cam: Webcam; now: number }) {
  const onFail = useCallback(() => pictureFailed(), [])
  const far = distanceWords(cam.distance_km)
  return (
    <li className="flex min-w-0 flex-col gap-1.5">
      <WebcamPicture cam={cam} onFail={onFail} compact className="aspect-video object-cover" />
      <Button variant="link" size="sm" className="h-auto justify-start px-0 text-left text-[13px] font-semibold text-foreground"
              onClick={(e) => inspectId(cam.id, { fly: true, focus: true, opener: e.currentTarget })}>
        <span className="truncate">{cam.name}</span>
      </Button>
      <p className={cn("-mt-1 text-[12px] leading-snug", cam.status === "live" && cam.show === "image" ? "text-sodium" : "text-muted-foreground")}>
        {freshness(cam, now)}{far ? `, ${far}` : ""}
      </p>
    </li>
  )
}

function WebcamsCard({ data }: TurnCardProps) {
  const seeds = (data.cameras as Webcam[] | undefined) ?? []
  const ids = (data.ids as string[] | undefined) ?? seeds.map((c) => c.id)
  // Fresh from the shared list, keeping the distance the answer measured.
  const fresh = useListedWebcams(ids, seeds)
  const dist = new Map(seeds.map((c) => [c.id, c.distance_km]))
  const cams = fresh.map((c) => ({ ...c, distance_km: dist.get(c.id) ?? null }))
  const at = useClock((s) => s.at)
  const now = useNow()
  const more = Number(data.more ?? 0)
  const title = String(data.title ?? "Webcams")
  const windy = cams.some((c) => c.source === "windy")
  return (
    <section aria-label={title} className="flex flex-col gap-3 rounded-xl border border-line bg-console/70 p-3">
      <header className="flex items-center gap-2">
        <WebcamIcon className="size-4 text-[#6fd3c1]" aria-hidden="true" />
        <h3 className="text-[13.5px] font-semibold">{title}</h3>
      </header>
      {at !== null && (
        <p className="text-[12.5px] leading-snug text-muted-foreground">
          These are live, not at {fmtMoment(at, { weekday: true })}, where the clock is.
        </p>
      )}
      <ul className="grid grid-cols-2 gap-3" aria-label="The cameras">
        {cams.map((c) => <CardTile key={c.id} cam={c} now={now} />)}
      </ul>
      {more > 0 && <p className="text-[12.5px] text-muted-foreground">{more} more on the map.</p>}
      <p className="text-[12px] text-muted-foreground">
        {windy ? WINDY_COURTESY : String(data.credit ?? "")}
      </p>
    </section>
  )
}

registerTurnCard("webcams", WebcamsCard)
