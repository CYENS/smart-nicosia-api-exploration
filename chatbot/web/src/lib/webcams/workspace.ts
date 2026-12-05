/* The webcam gallery's workspace: opening it puts the cameras on the map (and takes them off again
   on leaving, if they were off), keeps the list fresh while it is open, and gives the keyboard
   back to whatever opened it when it closes. */
import { openWorkspace, useWorkspace } from "@/lib/registries/workspaces"
import { setGalleryOpen, setWebcamsOn } from "@/lib/webcams/map"
import { useWebcams } from "@/lib/webcams/store"

export const GALLERY_WORKSPACE = "webcams"

let opener: HTMLElement | null = null
let layerWasOn = false

export function rememberGalleryOpener(el?: Element | null) {
  const a = (el ?? document.activeElement) as HTMLElement | null
  if (a && a !== document.body && !a.closest("[data-workspace]")) opener = a
}

export function enterGallery() {
  rememberGalleryOpener()
  layerWasOn = useWebcams.getState().on
  if (!layerWasOn) setWebcamsOn(true)
  setGalleryOpen(true)
}

export function leaveGallery() {
  setGalleryOpen(false)
  if (!layerWasOn) setWebcamsOn(false)
}

export function openWebcamGallery(from?: Element | null) {
  rememberGalleryOpener(from)
  if (useWorkspace.getState().active !== GALLERY_WORKSPACE) openWorkspace(GALLERY_WORKSPACE)
}

export function closeWebcamGallery() {
  const inside = document.activeElement?.closest("[data-workspace]")
  openWorkspace("live")
  if (!inside) return
  const back = opener?.isConnected ? opener : document.querySelector<HTMLElement>(".maplibregl-canvas")
  opener = null
  back?.focus({ preventScroll: true })
}
