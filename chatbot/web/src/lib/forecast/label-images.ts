/* Labels drawn as images for the map's symbol layers, in the page's own type: Sofia Sans
   Condensed with tabular figures (each figure in a cell as wide as the widest, so a column of
   numbers lines up), which the base map's glyphs don't have. A symbol layer names an image by an
   id that says all it shows; the first time the map needs one it asks (`styleimagemissing`) and
   the overlay that owns the id's prefix draws it, once. The isobars' pills, the H and L marks, the
   freezing line's label and the values on the map are drawn here. */
import type { Map as MlMap, MapStyleImageMissingEvent } from "maplibre-gl"

export const LABEL_FONT = '"Sofia Sans Condensed Variable", "Sofia Sans Condensed", "Sofia Sans Variable", sans-serif'

let fonts: Promise<void> | null = null

// The page's condensed face, loaded before anything is drawn with it (a label drawn before would
// keep the fallback face for good).
export function fontsReady(): Promise<void> {
  fonts ??= Promise.all([
    document.fonts.load(`600 13px ${LABEL_FONT}`, "0123456789"),
    document.fonts.load(`700 18px ${LABEL_FONT}`, "HL"),
  ]).then(() => undefined, () => undefined)
  return fonts
}

export type Row = { text: string; size: number; weight: number }

export type LabelStyle = {
  ink: string
  halo?: string // a halo around the letters, for text straight on the field
  haloWidth?: number
  fill?: string // a pill behind the text
  stroke?: string
  padX?: number
  padY?: number
}

export type LabelImage = { width: number; height: number; data: Uint8ClampedArray }

const ratio = () => Math.min(3, Math.max(1, Math.round(window.devicePixelRatio || 1)))

function font(r: Row) {
  return `${r.weight} ${r.size}px ${LABEL_FONT}`
}

// Each figure in a cell as wide as the widest figure; other letters at their own width.
function cells(ctx: CanvasRenderingContext2D, text: string) {
  const figure = Math.max(...[..."0123456789"].map((d) => ctx.measureText(d).width))
  return [...text].map((ch) => ({ ch, w: /\d/.test(ch) ? figure : ctx.measureText(ch).width, figure: /\d/.test(ch) }))
}

function rowWidth(ctx: CanvasRenderingContext2D, r: Row) {
  ctx.font = font(r)
  return cells(ctx, r.text).reduce((a, c) => a + c.w, 0)
}

function drawRow(ctx: CanvasRenderingContext2D, r: Row, cx: number, y: number, how: "stroke" | "fill") {
  ctx.font = font(r)
  const cs = cells(ctx, r.text)
  let x = cx - cs.reduce((a, c) => a + c.w, 0) / 2
  for (const c of cs) {
    const at = c.figure ? x + (c.w - ctx.measureText(c.ch).width) / 2 : x
    if (how === "stroke") ctx.strokeText(c.ch, at, y)
    else ctx.fillText(c.ch, at, y)
    x += c.w
  }
}

// Rows of text, centred one under the other, with a halo or on a pill.
export function drawLabel(rows: Row[], st: LabelStyle): LabelImage {
  const k = ratio()
  const c = document.createElement("canvas")
  const ctx = c.getContext("2d")!
  const halo = st.halo ? (st.haloWidth ?? 2) : 0
  const padX = st.padX ?? 0, padY = st.padY ?? 0
  const heights = rows.map((r) => Math.ceil(r.size * 1.02))
  const textW = Math.max(...rows.map((r) => rowWidth(ctx, r)))
  const w = Math.ceil(textW + 2 * (padX + halo) + 2)
  const h = Math.ceil(heights.reduce((a, b) => a + b, 0) + 2 * (padY + halo) + 2)
  c.width = w * k
  c.height = h * k
  ctx.scale(k, k)
  if (st.fill) {
    const rr = Math.min(h / 2, 6)
    ctx.beginPath()
    ctx.roundRect(0.5, 0.5, w - 1, h - 1, rr)
    ctx.fillStyle = st.fill
    ctx.fill()
    if (st.stroke) { ctx.strokeStyle = st.stroke; ctx.lineWidth = 1; ctx.stroke() }
  }
  ctx.textBaseline = "middle"
  ctx.lineJoin = "round"
  let y = 1 + padY + halo
  rows.forEach((r, i) => {
    const mid = y + heights[i] / 2 + r.size * 0.04
    if (halo && st.halo) {
      ctx.strokeStyle = st.halo
      ctx.lineWidth = halo * 2
      drawRow(ctx, r, w / 2, mid, "stroke")
    }
    ctx.fillStyle = st.ink
    drawRow(ctx, r, w / 2, mid, "fill")
    y += heights[i]
  })
  const data = ctx.getImageData(0, 0, c.width, c.height).data
  return { width: c.width, height: c.height, data }
}

// -- images asked for by id ----------------------------------------------------------------------------

type Maker = (id: string) => LabelImage | null
const makers = new Map<string, Maker>()
const hooked = new WeakSet<MlMap>()

function missing(this: MlMap, e: MapStyleImageMissingEvent) {
  for (const [prefix, make] of makers) {
    if (!e.id.startsWith(prefix)) continue
    if (this.hasImage(e.id)) return
    const img = make(e.id)
    if (img) this.addImage(e.id, img, { pixelRatio: ratio() })
    return
  }
}

// Draw the images whose ids start with `prefix` when the map first needs them. Returns how to
// stop, which also takes the prefix's images off the map (after its layers are gone).
export function provideImages(map: MlMap, prefix: string, make: Maker): () => void {
  makers.set(prefix, make)
  if (!hooked.has(map)) {
    hooked.add(map)
    map.on("styleimagemissing", (e) => missing.call(map, e))
  }
  return () => {
    if (makers.get(prefix) === make) makers.delete(prefix)
    for (const id of map.listImages()) if (id.startsWith(prefix) && map.hasImage(id)) map.removeImage(id)
  }
}

// Forget the prefix's images so they are drawn again.
export function redrawImages(map: MlMap, prefix: string) {
  for (const id of map.listImages()) if (id.startsWith(prefix)) map.removeImage(id)
}

// Draw the prefix's images again in place (the light moved their colours): an image of the same
// size is patched where it is, so no label is placed again; one that changed size is drawn anew.
export function refreshImages(map: MlMap, prefix: string) {
  const make = makers.get(prefix)
  if (!make) return
  for (const id of map.listImages()) {
    if (!id.startsWith(prefix)) continue
    const img = make(id)
    const had = map.getImage(id)?.data
    if (img && had && had.width === img.width && had.height === img.height) map.updateImage(id, img)
    else map.removeImage(id)
  }
}

// An id that can carry any text: the prefix, then the text percent encoded.
export const imageId = (prefix: string, text: string) => `${prefix}${encodeURIComponent(text)}`
export const imageText = (prefix: string, id: string) => decodeURIComponent(id.slice(prefix.length))
