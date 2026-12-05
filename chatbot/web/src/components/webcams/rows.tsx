/* Webcams in the Layers sheet: one row under Environment, off by default (the first screen stays
   calm) and remembered on this device. Its line says how many cameras there are and how they show
   ("16 around Cyprus: 12 play in Windy's player, 4 link to their operators", or with a key "16
   around Cyprus, 14 live"); its key shows the markers' looks and opens the gallery. */
import { LayoutGridIcon } from "lucide-react"
import { useEffect } from "react"

import { Button } from "@/components/ui/button"
import { layerToggle, registerSystemLayer } from "@/lib/registries/layers"
import { NO_KEY_NOTE, summaryLine } from "@/lib/webcams/logic"
import { setWebcamsOn } from "@/lib/webcams/map"
import { loadWebcams, useWebcams } from "@/lib/webcams/store"
import { openWebcamGallery } from "@/lib/webcams/workspace"

const GLYPH = (
  <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="18" height="16" rx="2.5" /><circle cx="9" cy="9.5" r="1.8" /><path d="m21 16-4.5-4.5L7 20" />
  </svg>
)

export function MarkerSwatch({ look }: { look: "live" | "outline" | "old" | "off" | "selected" }) {
  const cls = {
    live: "bg-[#6fd3c1] text-night border-night",
    outline: "bg-night text-[#6fd3c1] border-[#6fd3c1]",
    old: "bg-[#6fd3c1]/55 text-night border-night",
    off: "bg-[#5b6b80] text-night border-night",
    selected: "bg-sodium text-night border-night",
  }[look]
  return <span className={`flex size-[18px] shrink-0 items-center justify-center rounded-[6px] border-[1.5px] ${cls}`} aria-hidden="true">{GLYPH}</span>
}

function Summary() {
  const st = useWebcams()
  useEffect(() => { void loadWebcams() }, [])
  if (st.status === "error" && !st.summary) return <span aria-live="polite">Couldn't read the webcams: {st.error}. Switch it off and on to try again</span>
  if (!st.summary) return <span aria-live="polite">{st.on ? "Reading the island's webcams" : "Live pictures from public webcams around the island"}</span>
  return <span aria-live="polite">{summaryLine(st.summary)}</span>
}

function Legend() {
  const summary = useWebcams((s) => s.summary)
  const pictures = !!summary && summary.pictures > 0
  return (
    <div className="flex flex-col gap-2.5">
      <ul className="flex flex-col gap-1.5 text-[12.5px] text-muted-foreground" aria-label="Webcams legend">
        {pictures && <li className="flex items-center gap-2"><MarkerSwatch look="live" />A live picture, taken in the last hour</li>}
        {pictures && <li className="flex items-center gap-2"><MarkerSwatch look="old" />Its last picture is older</li>}
        <li className="flex items-center gap-2"><MarkerSwatch look="outline" />Shown in its operator's player or on its page</li>
        {pictures && <li className="flex items-center gap-2"><MarkerSwatch look="off" />Offline</li>}
        <li className="flex items-center gap-2"><MarkerSwatch look="selected" />The one open now</li>
        <li className="flex items-center gap-2">
          <span className="block h-3 w-[18px] shrink-0 bg-[#6fd3c1]/35 [clip-path:polygon(0_100%,50%_0,100%_100%)]" aria-hidden="true" />
          Which way it looks, where that is known
        </li>
      </ul>
      {summary && summary.provider === "curated" && <p className="text-[12px] leading-snug text-muted-foreground">{NO_KEY_NOTE}</p>}
      <Button size="sm" variant="outline" className="self-start" onClick={(e) => openWebcamGallery(e.currentTarget)}>
        <LayoutGridIcon data-icon="inline-start" />
        Open the gallery
      </Button>
    </div>
  )
}

registerSystemLayer({
  id: "webcams", group: "environment", order: 40, label: "Webcams",
  ...layerToggle(useWebcams, (s) => s.on),
  setOn: setWebcamsOn,
  Summary,
  Legend,
})
