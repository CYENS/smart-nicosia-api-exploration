/* Webcams around Cyprus on the map.

   The Layers row's cameras are buttons over the map (not a painted layer), so the keyboard reaches
   them: Tab enters on one, the arrow keys move between them in reading order, Home and End go to
   the first and the last, Enter opens the camera in the inspector, Esc gives the keyboard back to
   the map. Hover or focus shows a small preview (the picture where the twin has one, else how the
   camera is shown); hover is never the only way, since Enter and a click open it all.

   The marker is a picture frame with a hill and a sun in a rounded square: it reads as a picture,
   not as a traffic camera (a CCTV glyph) or an enforcement camera (a red badge). Aqua for a camera
   with a live picture, an aqua outline where only its operator's player or page shows it, dimmed
   for an old picture, grey when offline, sodium when it is the one open in the inspector. At
   island zoom cameras that would overlap gather into one round button that counts them; it zooms
   in to where they part. Where a camera's heading is known its view is drawn as a cone.

   An answer's cameras (find_webcams) are drawn by a layer renderer below: the same badge and
   cone, painted, opening like every answer layer through its features' ids. */
import maplibregl, { type GeoJSONSource, type Map as MlMap } from "maplibre-gl"

import { useInspector, inspectId } from "@/lib/inspector"
import { getMap, onStyleReady, registerLayerRenderer, firstLabelLayer, themedPaint, SODIUM, type LayerData } from "@/lib/map/engine"
import { registerActiveSources } from "@/lib/sources"
import {
  WEBCAM_COLOR, coneRing, freshness, gather, pictureUsable, type Webcam,
} from "@/lib/webcams/logic"
import { loadWebcams, rememberOn, useWebcams } from "@/lib/webcams/store"

/* eslint-disable @typescript-eslint/no-explicit-any */

const NIGHT = "#0e1828"
const CONES = "webcams/cones"
const CONE_FILL = "webcams/cone-fill"
const CONE_LINE = "webcams/cone-line"
const GROUP_PX = 38
const SPREAD_ZOOM = 16.5 // past this, every camera stands on its own
const GLYPH = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2.5"/><circle cx="9" cy="9.5" r="1.8"/><path d="m21 16-4.5-4.5L7 20"/></svg>'
const reduced = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches

// `box` is what MapLibre places (its own classes position it); `el` the button inside it.
type Item = { key: string; cams: Webcam[]; box: HTMLDivElement; el: HTMLButtonElement; marker: maplibregl.Marker; preview: HTMLDivElement | null }

const items = new Map<string, Item>()
let activeKey: string | null = null

function selectedId(): string | null {
  const id = useInspector.getState().open ? useInspector.getState().target?.id ?? null : null
  return id && id.startsWith("webcam-") ? id : null
}

// -- the look ---------------------------------------------------------------------------------------

function look(c: Webcam): "live" | "outline" | "old" | "off" {
  if (c.status === "offline") return "off"
  if (c.show === "image") return c.status === "stale" ? "old" : "live"
  return "outline"
}

const LOOKS: Record<ReturnType<typeof look>, string> = {
  live: "bg-[#6fd3c1] text-night border-night",
  outline: "bg-night/90 text-[#6fd3c1] border-[#6fd3c1]",
  old: "bg-[#6fd3c1]/55 text-night border-night",
  off: "bg-[#5b6b80] text-night border-night",
}

function badgeClass(c: Webcam, selected: boolean) {
  return [
    "webcam-marker relative flex size-[30px] items-center justify-center rounded-[9px] border-2 shadow-md outline-none select-none cursor-pointer",
    "transition-transform motion-reduce:transition-none hover:scale-110 focus-visible:scale-110",
    "focus-visible:ring-2 focus-visible:ring-sodium focus-visible:ring-offset-2 focus-visible:ring-offset-night",
    selected ? "bg-sodium text-night border-night ring-[3px] ring-sodium/45" : LOOKS[look(c)],
  ].join(" ")
}

const CLUSTER_CLASS = [
  "webcam-cluster relative flex size-[34px] items-center justify-center rounded-full border-2 border-night bg-[#6fd3c1] text-night shadow-md",
  "font-readout text-[13px] font-bold tabular-nums outline-none select-none cursor-pointer",
  "transition-transform motion-reduce:transition-none hover:scale-110 focus-visible:scale-110",
  "focus-visible:ring-2 focus-visible:ring-sodium focus-visible:ring-offset-2 focus-visible:ring-offset-night",
].join(" ")

function label(c: Webcam) {
  return `Webcam: ${c.name}. ${freshness(c, Date.now())}.`
}

// -- the preview ------------------------------------------------------------------------------------

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!)
}

function previewHtml(cams: Webcam[], keyboard: boolean) {
  if (cams.length > 1) {
    const names = cams.slice(0, 4).map((c) => `<li class="truncate">${escapeHtml(c.name)}</li>`).join("")
    return `<p class="text-[13px] font-semibold">${cams.length} webcams here</p><ul class="mt-1 flex flex-col gap-0.5 text-[12.5px] text-muted-foreground">${names}${cams.length > 4 ? `<li>and ${cams.length - 4} more</li>` : ""}</ul><p class="mt-1.5 text-[12px] text-muted-foreground">${keyboard ? "Enter" : "Click"} to zoom in to them</p>`
  }
  const c = cams[0]
  const pic = pictureUsable(c) && (c.thumb_url || c.image_url)
    ? `<img src="${escapeHtml(c.thumb_url || c.image_url!)}" alt="" class="mb-2 aspect-video w-full rounded-md bg-night object-cover" />`
    : ""
  return `${pic}<p class="text-[13px] leading-snug font-semibold">${escapeHtml(c.name)}</p><p class="text-[12.5px] leading-snug text-muted-foreground">${escapeHtml(freshness(c, Date.now()))}</p><p class="mt-1 text-[12px] text-muted-foreground">${keyboard ? "Enter" : "Click"} to open</p>`
}

function showPreview(it: Item, keyboard: boolean) {
  hidePreviews(it.key)
  let p = it.preview
  if (!p) {
    p = document.createElement("div")
    p.setAttribute("role", "tooltip")
    p.id = `webcam-preview-${it.key.replace(/[^a-z0-9-]/gi, "")}`
    p.className = "panel-float pointer-events-none absolute bottom-[calc(100%+10px)] z-10 w-[220px] rounded-lg p-2.5 text-left text-foreground"
    it.box.appendChild(p)
    it.preview = p
    it.el.setAttribute("aria-describedby", p.id)
  }
  p.innerHTML = previewHtml(it.cams, keyboard)
  // Keep it on screen: centred over the marker, or held in from the map's edge.
  const map = getMap()
  const x = map ? map.project(it.marker.getLngLat()).x : 0
  const w = map?.getContainer().clientWidth ?? 1000
  p.style.left = x < 124 ? "-4px" : x > w - 124 ? "auto" : "50%"
  p.style.right = x > w - 124 && x >= 124 ? "-4px" : "auto"
  p.style.transform = x < 124 || x > w - 124 ? "none" : "translateX(-50%)"
  p.hidden = false
  it.box.style.zIndex = "3" // over the markers around it
}

function hidePreview(it: Item) {
  if (it.preview) it.preview.hidden = true
  const sel = selectedId()
  it.box.style.zIndex = sel && it.cams.some((c) => c.id === sel) ? "2" : ""
}

function hidePreviews(except?: string) {
  for (const it of items.values()) if (it.preview && it.key !== except) hidePreview(it)
}

// -- the markers -------------------------------------------------------------------------------------

function readingOrder(): Item[] {
  const map = getMap()
  if (!map) return []
  return [...items.values()].filter((it) => it.box.style.display !== "none")
    .map((it) => ({ it, p: map.project(it.marker.getLngLat()) }))
    .sort((a, b) => Math.round(a.p.y / 24) - Math.round(b.p.y / 24) || a.p.x - b.p.x)
    .map((x) => x.it)
}

function roving() {
  const order = readingOrder()
  if (!order.some((it) => it.key === activeKey)) activeKey = order[0]?.key ?? null
  for (const it of items.values()) it.el.tabIndex = it.key === activeKey ? 0 : -1
}

// Markers off the map's edge leave the page (and the keyboard's way) until they come back.
function cull() {
  const map = getMap()
  if (!map) return
  const { clientWidth: w, clientHeight: h } = map.getContainer()
  for (const it of items.values()) {
    const p = map.project(it.marker.getLngLat())
    const off = p.x < -24 || p.y < -24 || p.x > w + 24 || p.y > h + 24
    if (off && it.box.contains(document.activeElement)) continue // never pull the focus away
    it.box.style.display = off ? "none" : ""
  }
  roving()
}

function open(it: Item) {
  const map = getMap()
  if (!map) return
  if (it.cams.length > 1) {
    const b = new maplibregl.LngLatBounds()
    for (const c of it.cams) b.extend([c.lon, c.lat])
    map.fitBounds(b, { padding: 90, maxZoom: Math.min(SPREAD_ZOOM + 1, 18), duration: reduced() ? 0 : 700 })
    return
  }
  inspectId(it.cams[0].id, { fly: true, focus: true, opener: it.el })
}

function keydown(e: KeyboardEvent, it: Item) {
  if (e.altKey || e.ctrlKey || e.metaKey) return
  if (e.key === "Escape") {
    if (it.preview && !it.preview.hidden) { hidePreview(it); e.preventDefault(); e.stopPropagation(); return }
    if (useInspector.getState().open) return // Esc closes the inspector first
    e.preventDefault()
    getMap()?.getCanvas().focus()
    return
  }
  const order = readingOrder()
  const i = order.findIndex((x) => x.key === it.key)
  const steps: Record<string, number> = {
    ArrowRight: Math.min(i + 1, order.length - 1), ArrowDown: Math.min(i + 1, order.length - 1),
    ArrowLeft: Math.max(i - 1, 0), ArrowUp: Math.max(i - 1, 0), Home: 0, End: order.length - 1,
  }
  const j = steps[e.key]
  if (j === undefined) return
  e.preventDefault()
  e.stopPropagation()
  const to = order[j]
  if (!to) return
  activeKey = to.key
  roving()
  to.el.focus()
}

function make(key: string, cams: Webcam[]): Item {
  const box = document.createElement("div")
  const el = document.createElement("button")
  el.type = "button"
  box.appendChild(el)
  const marker = new maplibregl.Marker({ element: box, anchor: "center" })
  // MapLibre names its element a "Map marker" button; the button inside says what it is.
  for (const a of ["role", "aria-label", "tabindex"]) box.removeAttribute(a)
  const it: Item = { key, cams, box, el, marker, preview: null }
  for (const type of ["mousedown", "pointerdown", "touchstart", "dblclick", "click"] as const) {
    box.addEventListener(type, (e) => e.stopPropagation(), { passive: type === "touchstart" })
  }
  el.addEventListener("click", () => { activeKey = it.key; roving(); open(it) })
  el.addEventListener("mouseenter", () => showPreview(it, false))
  el.addEventListener("mouseleave", () => { if (document.activeElement !== el) hidePreview(it) })
  el.addEventListener("focus", () => { activeKey = it.key; roving(); if (el.matches(":focus-visible")) showPreview(it, true) })
  el.addEventListener("blur", () => hidePreview(it))
  el.addEventListener("keydown", (e) => keydown(e, it))
  return it
}

function dress(it: Item) {
  const sel = selectedId()
  const [first] = it.cams
  if (it.cams.length > 1) {
    it.el.className = CLUSTER_CLASS
    const has = sel && it.cams.some((c) => c.id === sel)
    if (has) it.el.className += " ring-[3px] ring-sodium"
    it.el.innerHTML = `<span aria-hidden="true">${it.cams.length}</span>`
    it.el.setAttribute("aria-label", `${it.cams.length} webcams here: ${it.cams.slice(0, 3).map((c) => c.name).join(", ")}${it.cams.length > 3 ? " and more" : ""}. Zoom in to them`)
  } else {
    it.el.className = badgeClass(first, sel === first.id)
    it.el.innerHTML = GLYPH
    it.el.setAttribute("aria-label", label(first))
    if (sel === first.id) it.el.setAttribute("aria-current", "true")
    else it.el.removeAttribute("aria-current")
  }
  it.el.dataset.webcam = it.cams.map((c) => c.id).join(" ")
  it.box.style.zIndex = sel && it.cams.some((c) => c.id === sel) ? "2" : ""
}

function regroup() {
  const map = getMap()
  if (!map) return
  const { on, cams } = useWebcams.getState()
  if (!on) { clearMarkers(); return }
  const z = map.getZoom()
  const pts = cams.map((c) => ({ item: c, ...map.project([c.lon, c.lat]) }))
  const groups = z >= SPREAD_ZOOM ? cams.map((c) => [c]) : gather(pts, GROUP_PX)
  const seen = new Set<string>()
  for (const g of groups) {
    const key = g.length === 1 ? g[0].id : `group:${g.map((c) => c.id).sort().join(",")}`
    seen.add(key)
    let it = items.get(key)
    if (!it) { it = make(key, g); items.set(key, it) }
    it.cams = g
    const lon = g.reduce((s, c) => s + c.lon, 0) / g.length
    const lat = g.reduce((s, c) => s + c.lat, 0) / g.length
    it.marker.setLngLat([lon, lat])
    if (!it.marker.getElement().isConnected) {
      it.marker.addTo(map)
      for (const a of ["role", "aria-label", "tabindex"]) it.box.removeAttribute(a)
    }
    dress(it)
  }
  for (const [key, it] of items) {
    if (!seen.has(key)) {
      const hadFocus = it.box.contains(document.activeElement)
      it.marker.remove()
      items.delete(key)
      if (hadFocus) {
        const next = [...items.values()].find((x) => x.cams.some((c) => it.cams.some((d) => d.id === c.id)))
        if (next) { activeKey = next.key; next.el.focus() }
      }
    }
  }
  cull()
  syncCones()
  syncAnswerBadges()
}

function clearMarkers() {
  for (const it of items.values()) it.marker.remove()
  items.clear()
  syncCones()
  syncAnswerBadges()
}

// -- the view cones ---------------------------------------------------------------------------------

function conesData() {
  const { on, cams } = useWebcams.getState()
  const sel = selectedId()
  return {
    type: "FeatureCollection",
    features: on ? cams.filter((c) => c.heading_deg !== null).map((c) => ({
      type: "Feature", properties: { id: c.id, sel: c.id === sel },
      geometry: { type: "Polygon", coordinates: [coneRing(c.lat, c.lon, c.heading_deg!, c.fov_deg ?? 60)] },
    })) : [],
  }
}

function syncCones() {
  const map = getMap()
  if (!map) return
  onStyleReady(() => {
    const data = conesData() as any
    const src = map.getSource(CONES) as GeoJSONSource | undefined
    if (src) { src.setData(data); return }
    if (!data.features.length) return
    map.addSource(CONES, { type: "geojson", data })
    const before = firstLabelLayer()
    const color: any = ["case", ["get", "sel"], SODIUM, WEBCAM_COLOR]
    map.addLayer({ id: CONE_FILL, type: "fill", source: CONES, minzoom: 9,
                   paint: { "fill-color": color, "fill-opacity": ["case", ["get", "sel"], 0.22, 0.12] } }, before)
    map.addLayer({ id: CONE_LINE, type: "line", source: CONES, minzoom: 9,
                   paint: { "line-color": color, "line-opacity": 0.55, "line-width": 1.2 } }, before)
  })
}

// -- switching it on and off ---------------------------------------------------------------------------

let poll: number | undefined

function schedule() {
  window.clearTimeout(poll)
  if (!useWebcams.getState().on && !galleryOpen) return
  poll = window.setTimeout(() => { if (!document.hidden) void loadWebcams().then(schedule); else schedule() }, 60_000)
}

let galleryOpen = false
export function setGalleryOpen(open: boolean) {
  galleryOpen = open
  if (open) void loadWebcams()
  schedule()
}

export function setWebcamsOn(on: boolean) {
  rememberOn(on)
  if (on) void loadWebcams().then(regroup)
  else hidePreviews()
  regroup()
  schedule()
}

// -- an answer's cameras (find_webcams) -------------------------------------------------------------

function badgeImage() {
  const size = 30, scale = 2
  const c = document.createElement("canvas")
  c.width = c.height = size * scale
  const g = c.getContext("2d")!
  g.scale(scale, scale)
  g.beginPath()
  g.roundRect(1.5, 1.5, size - 3, size - 3, 8)
  g.fillStyle = WEBCAM_COLOR
  g.fill()
  g.lineWidth = 2
  g.strokeStyle = NIGHT
  g.stroke()
  g.translate(7, 7)
  g.scale(16 / 24, 16 / 24)
  g.lineWidth = 2.4
  g.lineCap = "round"
  g.lineJoin = "round"
  g.strokeStyle = NIGHT
  g.stroke(new Path2D("M5.5 4h13A2.5 2.5 0 0 1 21 6.5v11a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5v-11A2.5 2.5 0 0 1 5.5 4Z"))
  g.beginPath(); g.arc(9, 9.5, 1.8, 0, Math.PI * 2); g.stroke()
  g.stroke(new Path2D("m21 16-4.5-4.5L7 20"))
  return g.getImageData(0, 0, c.width, c.height)
}

function ensureBadge(map: MlMap) {
  if (!map.hasImage("webcam-badge")) map.addImage("webcam-badge", badgeImage(), { pixelRatio: 2 })
}

const answerRefs = new Set<string>()

function syncAnswerBadges() {
  const map = getMap()
  if (!map) return
  const on = useWebcams.getState().on
  for (const ref of answerRefs) {
    const id = `${ref}::wc-badge`
    if (map.getLayer(id)) map.setPaintProperty(id, "icon-opacity", on ? 0 : 1)
  }
}

registerLayerRenderer({
  id: "webcams",
  claims: (d: LayerData) => !!d.meta?.webcams,
  add: (ref, source, _d, ids) => {
    const map = getMap()
    ensureBadge(map)
    map.addLayer({ id: `${ref}::wc-cone`, type: "fill", source, filter: ["==", ["get", "part"], "cone"],
                   paint: { "fill-color": WEBCAM_COLOR, "fill-opacity": 0.14 } })
    map.addLayer({
      id: `${ref}::wc-badge`, type: "symbol", source, filter: ["==", ["geometry-type"], "Point"],
      layout: {
        "icon-image": "webcam-badge", "icon-allow-overlap": true,
        "icon-size": ["interpolate", ["linear"], ["zoom"], 7, 0.75, 12, 0.95, 16, 1.1],
        "text-field": ["step", ["zoom"], "", 9.5, ["get", "label"]], "text-font": ["Noto Sans Regular"],
        "text-size": 12, "text-anchor": "top", "text-offset": [0, 1.3], "text-optional": true, "text-max-width": 10,
      },
      paint: {
        ...themedPaint(`${ref}::wc-badge`, { "text-color": { night: "#e4ebf4", day: "#0f172a" }, "text-halo-color": { night: NIGHT, day: "#ffffff" } }),
        "text-halo-width": 1.6,
      },
    })
    ids.push(`${ref}::wc-cone`, `${ref}::wc-badge`)
    answerRefs.add(ref)
    syncAnswerBadges()
    for (const id of [`${ref}::wc-badge`]) {
      map.on("mouseenter", id, () => { map.getCanvas().style.cursor = "pointer" })
      map.on("mouseleave", id, () => { map.getCanvas().style.cursor = "" })
    }
  },
  remove: (ref) => { answerRefs.delete(ref) },
})

// -- start ----------------------------------------------------------------------------------------------

let started = false
export function startWebcamsMap() {
  if (started) return
  started = true
  const wait = () => {
    const map = getMap()
    if (!map) { window.setTimeout(wait, 200); return }
    for (const ev of ["zoomend", "rotateend", "pitchend", "resize"] as const) map.on(ev, regroup)
    map.on("moveend", cull)
    map.on("styleimagemissing", (e: any) => { if (e.id === "webcam-badge") ensureBadge(map) })
    map.on("style.load", () => { if (useWebcams.getState().on) syncCones() })
    if (useWebcams.getState().on) setWebcamsOn(true)
  }
  wait()
  useWebcams.subscribe((s, p) => { if (s.cams !== p.cams || s.on !== p.on) regroup() })
  useInspector.subscribe((s, p) => {
    if (s.target?.id === p.target?.id && s.open === p.open) return
    for (const it of items.values()) dress(it)
    syncCones()
  })
  document.addEventListener("visibilitychange", () => { if (!document.hidden && (useWebcams.getState().on || galleryOpen)) void loadWebcams() })
  registerActiveSources(
    () => {
      const { on, provider } = useWebcams.getState()
      if (!on) return []
      return provider === "fake" ? ["webcam_inventory"] : ["windy_webcams", "webcam_inventory"]
    },
    (fn) => { useWebcams.subscribe((s, p) => { if (s.on !== p.on || s.provider !== p.provider) fn() }) },
  )
}
