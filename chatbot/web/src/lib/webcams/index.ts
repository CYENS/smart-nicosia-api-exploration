/* Webcams around Cyprus plug into the twin here (docs/webcams.md):
   - the inspector kind `webcam` (ids webcam-windy-1611067697, webcam-skicyprus-zeus) and its sections
   - the Layers sheet's row under Environment, and the markers, cones and previews on the map
   - the gallery workspace (Alt 8), its Ctrl K commands, and the card under an answer
   The cameras themselves are found by the server's entity search ("webcam troodos"). */
import { LayoutGridIcon, WebcamIcon } from "lucide-react"

import "@/components/webcams/rows"
import "@/components/webcams/section"
import "@/components/webcams/turn-card"
import { WebcamGallery } from "@/components/webcams/gallery"
import { KINDS, registerPlaceholder, type Entity } from "@/lib/entities"
import { KIND_ZOOM } from "@/lib/map/engine"
import { matches, registerSearchProvider, type SearchItem } from "@/lib/registries/search"
import { registerWorkspace } from "@/lib/registries/workspaces"
import { setWebcamsOn, startWebcamsMap } from "@/lib/webcams/map"
import { knownWebcam, useWebcams } from "@/lib/webcams/store"
import { GALLERY_WORKSPACE, enterGallery, leaveGallery, openWebcamGallery } from "@/lib/webcams/workspace"

KINDS.webcam = { label: "Webcam", icon: WebcamIcon, chip: "place" }
KIND_ZOOM.webcam = 14

registerWorkspace({
  id: GALLERY_WORKSPACE, label: "Webcams", description: "Webcams: live pictures around Cyprus",
  icon: WebcamIcon, order: 27, key: "8", Side: WebcamGallery, onEnter: enterGallery, onLeave: leaveGallery,
})

// While a camera's record loads, what the list already says about it.
registerPlaceholder((id) => {
  if (!id.startsWith("webcam-")) return null
  const c = knownWebcam(id)
  if (!c) return null
  return {
    id: c.id, kind: "webcam", kind_label: "Webcam", name: c.name, subtitle: `${c.shows_label ?? "Webcam"} at ${c.place}`,
    geometry: { type: "Point", coordinates: [c.lon, c.lat] }, center: [c.lon, c.lat], footprints: [], state: null,
    readings: [], attributes: [], relations: [], sources: [], as_of: c.taken_at, has_series: false, webcam: c,
  } as Entity
})

registerSearchProvider({
  id: "webcam-commands",
  heading: "Commands",
  order: 23,
  search: (q) => {
    if (!q) return []
    const on = useWebcams.getState().on
    const items: (SearchItem & { words: string })[] = [
      {
        key: "cmd:webcams", icon: WebcamIcon, group: "Commands",
        title: on ? "Hide the webcams" : "Show the webcams",
        detail: "Live pictures from public webcams around Cyprus", run: () => setWebcamsOn(!on),
        words: "webcam webcams camera cameras live picture view troodos snow sea windy",
      },
      {
        key: "cmd:webcam-gallery", icon: LayoutGridIcon, group: "Commands", opens: true,
        title: "Open the webcam gallery", detail: "Every camera's picture, nearest the middle of the map first",
        run: () => openWebcamGallery(), words: "webcam webcams gallery grid pictures cameras",
      },
    ]
    return items.filter((c) => matches(q, c.title, c.detail, c.words))
  },
})

startWebcamsMap()
