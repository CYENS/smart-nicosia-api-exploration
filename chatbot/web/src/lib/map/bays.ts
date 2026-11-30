/* The city's parking bays on the map, in the symbol chosen in the settings (Map, Parking bays),
   kept on this device. Every symbol keeps the bay's state colour (green free, red taken, grey for
   no reading, as at a clock moment the twin's memory holds nothing for); most add a second cue
   so free and taken tell apart without colour too:

   - kerb bay (the default): a bay seen from above with its painted lines, empty when free and
     with a car in it when taken; upright, so a single bay stays apart from a car park's badge
   - sensor puck: round like the sensor in the road, a P when free and a car when taken
   - free bays stand out: a P badge on a free bay, a small dot on a taken one
   - badge: an upright badge, a P when free and a car when taken
   - dots: plain dots, as the map first drew them

   The images keep their names whatever the symbol (bay-free, bay-occupied, bay-unknown), so a
   change of symbol redraws the images and every bay layer follows. The legends draw the same
   pictures (`bayUrl`). */
import type { Map as MlMap } from "maplibre-gl"
import { create } from "zustand"

/* eslint-disable @typescript-eslint/no-explicit-any */

export type BayState = "free" | "occupied" | "unknown"
export const BAY_STATES: BayState[] = ["free", "occupied", "unknown"]

export type BaySymbol = "kerb" | "puck" | "free" | "badge" | "dots"
export const BAY_SYMBOLS: { id: BaySymbol; label: string; description: string }[] = [
  { id: "kerb", label: "Kerb bay", description: "A bay seen from above: empty when free, a car in it when taken" },
  { id: "puck", label: "Sensor puck", description: "Round like the sensor in the road, with a P when free and a car when taken" },
  { id: "free", label: "Free bays stand out", description: "A P badge on free bays and a small dot on taken ones, so free spaces jump out" },
  { id: "badge", label: "Badge", description: "An upright badge with a P when free and a car when taken" },
  { id: "dots", label: "Dots", description: "Plain dots in the bay's colour, as the map first drew them" },
]

// As STATE_COLORS in chatbot/store.py, so the pictures match the layers' legends.
const COLORS: Record<BayState, string> = { free: "#16a34a", occupied: "#dc2626", unknown: "#a3a3a3" }
const NIGHT = "#0e1828"
const PAINT = "#ffffff"

// -- the choice, kept on this device ------------------------------------------------------------

const KEY = "twin.map.bays"

function readSymbol(): BaySymbol {
  try {
    const v = localStorage.getItem(KEY)
    return BAY_SYMBOLS.some((s) => s.id === v) ? (v as BaySymbol) : "kerb"
  } catch {
    return "kerb"
  }
}

export const useBaySymbol = create<{ symbol: BaySymbol }>(() => ({ symbol: readSymbol() }))

export function setBaySymbol(symbol: BaySymbol) {
  if (symbol === useBaySymbol.getState().symbol) return
  useBaySymbol.setState({ symbol })
  try { localStorage.setItem(KEY, symbol) } catch { /* private mode: kept for this visit */ }
  for (const map of maps) redrawImages(map)
}

// -- on the map -----------------------------------------------------------------------------------

// A bay feature, however the layer carries it: a device id (YP123) or its kind.
export const IS_BAY: any = ["any",
  ["==", ["get", "kind"], "parking_sensor"],
  ["==", ["get", "entity_kind"], "parking_sensor"],
  ["==", ["slice", ["to-string", ["coalesce", ["get", "id"], ""]], 0, 2], "YP"],
]

// Any state but free or taken ("unknown", "no reading") draws as no reading.
export const BAY_ICON: any = ["match", ["get", "state"], "free", "bay-free", "occupied", "bay-occupied", "bay-unknown"]

// Every symbol is about as wide as a dot of another device at each zoom.
export const BAY_SIZE: any = ["interpolate", ["linear"], ["zoom"], 11, 0.38, 14, 0.6, 17, 0.95, 19, 1.1]

// Free bays sit on top where two overlap: the one you're looking for shows.
export const BAY_SORT: any = ["match", ["get", "state"], "free", 2, "occupied", 1, 0]

// The layout a bay layer needs; every bay always shows, as dots do.
export const bayLayout = (): any => ({
  "icon-image": BAY_ICON, "icon-size": BAY_SIZE, "icon-allow-overlap": true, "icon-ignore-placement": true,
  "symbol-sort-key": BAY_SORT,
})

const maps = new Set<MlMap>()

export function ensureBayImages(map: MlMap) {
  const symbol = useBaySymbol.getState().symbol
  for (const s of BAY_STATES) {
    if (!map.hasImage(`bay-${s}`)) map.addImage(`bay-${s}`, badge(symbol, s).image, { pixelRatio: 2 })
  }
}

// A new symbol: the same names, new pictures; the layers using them lay out again.
function redrawImages(map: MlMap) {
  for (const s of BAY_STATES) if (map.hasImage(`bay-${s}`)) map.removeImage(`bay-${s}`)
  ensureBayImages(map)
}

// A new style forgets its images; a bay layer asking for one gets them all back.
export function watchBayImages(map: MlMap) {
  if (maps.has(map)) return
  maps.add(map)
  map.on("styleimagemissing", (e: any) => { if (String(e.id).startsWith("bay-")) ensureBayImages(map) })
}

// -- the pictures ---------------------------------------------------------------------------------

function rounded(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath()
  g.roundRect(x, y, w, h, r)
}

function disc(g: CanvasRenderingContext2D, cx: number, cy: number, r: number, state: BayState, line: number) {
  g.beginPath()
  g.arc(cx, cy, r, 0, Math.PI * 2)
  g.fillStyle = COLORS[state]
  g.fill()
  g.lineWidth = line
  g.strokeStyle = NIGHT
  g.stroke()
}

// Glyphs on a 24-unit grid in night ink, `size` CSS pixels across at (x, y): a P when free, a car
// from the front when taken (its windscreen and lamps cut out in the badge's colour), a question
// mark for no reading.
function glyph(g: CanvasRenderingContext2D, state: BayState, x: number, y: number, size: number) {
  g.save()
  g.translate(x, y)
  g.scale(size / 24, size / 24)
  g.lineJoin = "round"
  g.strokeStyle = NIGHT
  g.fillStyle = NIGHT
  if (state === "free") {
    g.lineWidth = 3.4
    g.lineCap = "butt"
    g.stroke(new Path2D("M8.5 20.5 V4.5 H13 a4.6 4.6 0 0 1 0 9.2 H8.5"))
  } else if (state === "occupied") {
    g.fill(new Path2D("M7.4 5 H16.6 a1.6 1.6 0 0 1 1.5 1.1 L19.8 11 H20.2 a1.3 1.3 0 0 1 1.3 1.3 V17.2 a1 1 0 0 1 -1 1 H19.5 V20 a1 1 0 0 1 -1 1 H16.6 a1 1 0 0 1 -1 -1 V18.2 H8.4 V20 a1 1 0 0 1 -1 1 H5.5 a1 1 0 0 1 -1 -1 V18.2 H3.5 a1 1 0 0 1 -1 -1 V12.3 a1.3 1.3 0 0 1 1.3 -1.3 H4.2 L5.9 6.1 A1.6 1.6 0 0 1 7.4 5 Z"))
    g.fillStyle = COLORS[state]
    g.fill(new Path2D("M8.1 7 H15.9 L17.1 10.6 H6.9 Z"))
    g.beginPath(); g.arc(6.4, 14.3, 1.45, 0, Math.PI * 2); g.fill()
    g.beginPath(); g.arc(17.6, 14.3, 1.45, 0, Math.PI * 2); g.fill()
  } else {
    g.lineWidth = 3
    g.lineCap = "round"
    g.stroke(new Path2D("M8.3 8.6 a3.9 3.9 0 1 1 5.6 3.5 c-1.2 .6 -1.9 1.4 -1.9 2.7 V15.4"))
    g.beginPath(); g.arc(12, 19.6, 1.75, 0, Math.PI * 2); g.fill()
  }
  g.restore()
}

// The upright badge (18 by 22) with its glyph.
function uprightBadge(g: CanvasRenderingContext2D, state: BayState) {
  rounded(g, 1, 1, 16, 20, 4.5)
  g.fillStyle = COLORS[state]
  g.fill()
  g.lineWidth = 1.7
  g.strokeStyle = NIGHT
  g.stroke()
  glyph(g, state, 2.5, 4.5, 13)
}

// The kerb bay (18 by 24): the bay's painted lines, open at the bottom where a car drives in, and
// what stands in it.
function kerbBay(g: CanvasRenderingContext2D, state: BayState) {
  rounded(g, 1, 1, 16, 22, 4)
  g.fillStyle = COLORS[state]
  g.fill()
  g.lineWidth = 1.6
  g.strokeStyle = NIGHT
  g.stroke()
  g.strokeStyle = PAINT
  g.lineWidth = 1.5
  g.lineCap = "butt"
  g.lineJoin = "miter"
  g.stroke(new Path2D("M4.3 21.2 V4.3 H13.7 V21.2"))
  if (state === "occupied") {
    // A car from above: its body in night ink, the windscreen and rear window cut out.
    rounded(g, 5.7, 6, 6.6, 13.6, 2.4)
    g.fillStyle = NIGHT
    g.fill()
    g.fillStyle = COLORS[state]
    rounded(g, 6.7, 8.5, 4.6, 2.4, 0.9)
    g.fill()
    rounded(g, 7, 16.2, 4, 1.6, 0.7)
    g.fill()
  } else if (state === "unknown") {
    glyph(g, state, 3.2, 6.5, 11.6)
  }
  // A free bay stays empty.
}

// Each symbol's size in CSS pixels for a state, and how it draws.
const SYMBOLS: Record<BaySymbol, { size: (s: BayState) => [number, number]; draw: (g: CanvasRenderingContext2D, s: BayState) => void }> = {
  kerb: { size: () => [18, 24], draw: kerbBay },
  puck: {
    size: () => [20, 20],
    draw: (g, s) => { disc(g, 10, 10, 9, s, 1.6); glyph(g, s, 3.4, 3.4, 13.2) },
  },
  free: {
    size: (s) => (s === "free" ? [18, 22] : [12, 12]),
    draw: (g, s) => (s === "free" ? uprightBadge(g, s) : disc(g, 6, 6, s === "occupied" ? 4.6 : 3.9, s, 1.4)),
  },
  badge: { size: () => [18, 22], draw: uprightBadge },
  dots: { size: () => [20, 20], draw: (g, s) => disc(g, 10, 10, 8.6, s, 1.6) },
}

// One picture at `scale` canvas pixels per CSS pixel.
function badge(symbol: BaySymbol, state: BayState, scale = 2) {
  const one = SYMBOLS[symbol]
  const [w, h] = one.size(state)
  const c = document.createElement("canvas")
  c.width = w * scale
  c.height = h * scale
  const g = c.getContext("2d")!
  g.scale(scale, scale)
  one.draw(g, state)
  return { canvas: c, image: g.getImageData(0, 0, c.width, c.height) }
}

// A picture's size in CSS pixels (they differ: a kerb bay is taller than a dot).
export function baySize(symbol: BaySymbol, state: BayState): [number, number] {
  return SYMBOLS[symbol].size(state)
}

// The same picture, for legends and the settings beside the map.
const urls = new Map<string, string>()
export function bayUrl(state: BayState, symbol: BaySymbol = useBaySymbol.getState().symbol): string {
  const key = `${symbol}-${state}`
  let url = urls.get(key)
  if (!url) {
    url = badge(symbol, state).canvas.toDataURL()
    urls.set(key, url)
  }
  return url
}

// A legend key that names a bay's state ("free", "bay taken"), or null. "unknown" only counts
// in a layer of nothing but bays: elsewhere it is another device's too.
export function bayStateOfKey(key: string, allBays: boolean): BayState | null {
  const k = key.toLowerCase().replace(/_/g, " ").replace(/^bay /, "")
  if (k === "free") return "free"
  if (k === "occupied" || k === "taken") return "occupied"
  if ((k === "unknown" || k === "no reading") && allBays) return "unknown"
  return null
}
