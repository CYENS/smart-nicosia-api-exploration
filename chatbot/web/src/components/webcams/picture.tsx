/* A webcam as its operator allows it to be shown: its live picture (only with a Windy key, linked
   to the camera's page as Windy's terms ask, never stretched past its size), else the operator's
   own player (loaded only when asked for, or at once where the caller says so: the inspector),
   else a link out to the operator's page. A picture whose link has run out is never shown: the
   last good one stays while the next loads, and a failed load asks the server again. */
import { ExternalLinkIcon, ImageOffIcon, PlayIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"
import { pictureUsable, type Webcam } from "@/lib/webcams/logic"

export function operatorName(c: Webcam) {
  return c.source === "windy" || c.source === "fake" ? "Windy" : c.operator
}

// The picture, kept steady: the previous one stays until the next has loaded. Windy's link for a
// camera's picture stays the same as the picture changes (`current/original.jpg`, cached for 150
// seconds), so a new taken time loads it again into a fresh element.
function LivePicture({ cam, onFail, className }: { cam: Webcam; onFail: () => void; className?: string }) {
  const url = pictureUsable(cam) ? cam.image_url : null
  const key = url ? `${url}|${cam.taken_at ?? ""}` : null
  const [shown, setShown] = useState<{ url: string; key: string } | null>(null)
  const failed = useRef<string | null>(null)
  useEffect(() => {
    if (!url || !key || key === shown?.key) return
    const img = new Image()
    img.onload = () => setShown({ url, key })
    img.onerror = () => { if (failed.current !== key) { failed.current = key; onFail() } }
    img.src = url
    return () => { img.onload = null; img.onerror = null }
  }, [url, key, shown, onFail])
  const [w, h] = cam.image_size ?? [16, 9]
  if (!shown) return <Skeleton className={cn("w-full rounded-lg", className)} style={{ aspectRatio: `${w} / ${h}` }} aria-label="Loading the picture" />
  return (
    <a href={cam.page_url} target="_blank" rel="noopener noreferrer" className="group block overflow-hidden rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-sodium"
       aria-label={`${cam.name}: open the camera's page on ${operatorName(cam)} (a new tab)`}>
      <img key={shown.key} src={shown.url} alt={`The live picture from ${cam.name}`} width={w} height={h}
           className={cn("block h-auto w-full bg-night object-contain", className)} style={{ maxWidth: w }} />
    </a>
  )
}

export function PlayerFrame({ cam, title }: { cam: Webcam; title?: string }) {
  if (!cam.player_url) return null
  return (
    <div className="relative aspect-video w-full overflow-hidden rounded-lg bg-night">
      <iframe src={cam.player_url} title={title ?? `${cam.name} in ${operatorName(cam)}'s player`} loading="lazy"
              className="absolute inset-0 size-full border-0" allow="fullscreen" referrerPolicy="strict-origin-when-cross-origin"
              sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox" />
    </div>
  )
}

export function LinkOut({ cam, className }: { cam: Webcam; className?: string }) {
  return (
    <div className={cn("flex flex-col items-start gap-2.5 rounded-lg border border-line bg-night/60 p-3.5", className)}>
      <p className="text-[13px] leading-snug text-muted-foreground">
        {cam.operator} shows this camera on its own page, and the twin links to it rather than copying the picture.
      </p>
      <Button size="sm" variant="outline" nativeButton={false} render={<a href={cam.page_url} target="_blank" rel="noopener noreferrer" />}>
        Open on {cam.operator}
        <ExternalLinkIcon data-icon="inline-end" />
      </Button>
    </div>
  )
}

// A small tile's link out: where the picture is, and one button to go there.
function CompactLink({ cam }: { cam: Webcam }) {
  return (
    <div className="flex aspect-video w-full flex-col items-center justify-center gap-2 rounded-lg border border-line bg-night/60 p-2 text-center">
      <p className="text-[12px] leading-snug text-muted-foreground">On {cam.operator}'s page</p>
      <Button size="xs" variant="outline" nativeButton={false} aria-label={`Open ${cam.name} on ${cam.operator} (a new tab)`}
              render={<a href={cam.page_url} target="_blank" rel="noopener noreferrer" />}>
        Open
        <ExternalLinkIcon data-icon="inline-end" />
      </Button>
    </div>
  )
}

// `play`: load the operator's player at once (the inspector); else a button loads it.
// `compact`: a small tile (the card under an answer).
export function WebcamPicture({ cam, onFail, play = false, compact = false, className }: {
  cam: Webcam; onFail: () => void; play?: boolean; compact?: boolean; className?: string
}) {
  const [asked, setAsked] = useState<string | null>(null) // the camera whose Play was pressed
  const playing = play || asked === cam.id
  const setPlaying = () => setAsked(cam.id)
  if (pictureUsable(cam)) return <LivePicture cam={cam} onFail={onFail} className={className} />
  if (cam.player_url) {
    if (playing) return <PlayerFrame cam={cam} />
    return (
      <div className="flex aspect-video w-full flex-col items-center justify-center gap-2.5 rounded-lg border border-line bg-night/60 p-3 text-center">
        <p className={cn("leading-snug text-muted-foreground", compact ? "text-[12px]" : "text-[12.5px]")}>
          {cam.status === "offline" ? "Offline: its player shows its last pictures" : `In ${operatorName(cam)}'s player`}
        </p>
        <Button size="sm" variant="outline" onClick={setPlaying} aria-label={`Play ${cam.name} in ${operatorName(cam)}'s player`}>
          <PlayIcon data-icon="inline-start" />
          Play
        </Button>
      </div>
    )
  }
  if (cam.page_url) return compact ? <CompactLink cam={cam} /> : <LinkOut cam={cam} className={className} />
  return (
    <div className="flex aspect-video w-full items-center justify-center gap-2 rounded-lg border border-line text-[12.5px] text-muted-foreground">
      <ImageOffIcon className="size-4" aria-hidden="true" /> No picture to show
    </div>
  )
}
