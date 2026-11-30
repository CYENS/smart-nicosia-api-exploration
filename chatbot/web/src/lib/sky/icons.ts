/* Aircraft icons, one silhouette per type family (the server's `family`), pointing north and
   rotated on the map by track. Each is drawn in ALT_STEPS altitude colours, plus muted for the
   ground and sodium for the selected plane, lazily when the map first asks for one. */
import type { Map as MlMap } from "maplibre-gl"

import { ALT_STEPS, GROUND_COLOR, SELECTED_COLOR, altitudeColor, stepAltitude } from "@/lib/sky/altitude"

export type Family = "narrow" | "wide" | "regional" | "bizjet" | "heli" | "light"
export const FAMILIES: Family[] = ["narrow", "wide", "regional", "bizjet", "heli", "light"]

export const FAMILY_LABELS: Record<Family, string> = {
  narrow: "Airliner",
  wide: "Wide-body",
  regional: "Regional or turboprop",
  bizjet: "Business jet",
  heli: "Helicopter",
  light: "Light aircraft",
}

/** How big each family draws, relative to an airliner. */
export const FAMILY_SCALE: Record<Family, number> = {
  narrow: 1, wide: 1.18, regional: 0.92, bizjet: 0.82, heli: 0.86, light: 0.74,
}

const SIZE = 48
const NIGHT = "#0e1828"
const PREFIX = "sky-ac-"

type Pt = [number, number]
const SHAPES: Record<Exclude<Family, "heli">, Pt[][]> = {
  narrow: [[
    [24, 4], [26, 8], [26.5, 18], [42, 26], [42, 29], [26.5, 25], [26, 35], [31, 39], [31, 41.5],
    [24, 40], [17, 41.5], [17, 39], [22, 35], [21.5, 25], [6, 29], [6, 26], [21.5, 18], [22, 8],
  ]],
  wide: [[
    [24, 2], [26.8, 7], [27.5, 17], [45, 27.5], [45, 31], [27.5, 26], [27, 36], [33, 40.5],
    [33, 43], [24, 41], [15, 43], [15, 40.5], [21, 36], [20.5, 26], [3, 31], [3, 27.5],
    [20.5, 17], [21.2, 7],
  ], [[13.2, 24], [15.6, 24], [15.6, 29.5], [13.2, 29.5]], [[32.4, 24], [34.8, 24], [34.8, 29.5], [32.4, 29.5]]],
  regional: [[
    [24, 6], [25.6, 9], [26, 17], [41, 18], [41, 21.5], [26, 22], [25.5, 35], [30.5, 36.5],
    [30.5, 39], [24, 38.5], [17.5, 39], [17.5, 36.5], [22.5, 35], [22, 22], [7, 21.5], [7, 18],
    [22, 17], [22.4, 9],
  ], [[16.3, 13.5], [18.7, 13.5], [18.7, 21], [16.3, 21]], [[29.3, 13.5], [31.7, 13.5], [31.7, 21], [29.3, 21]]],
  bizjet: [[
    [24, 8], [25.5, 12], [25.8, 21], [36, 27], [36, 29.5], [25.8, 26.5], [25.5, 33], [29.5, 37.5],
    [29.5, 39.5], [24, 38.5], [18.5, 39.5], [18.5, 37.5], [22.5, 33], [22.2, 26.5], [12, 29.5],
    [12, 27], [22.2, 21], [22.5, 12],
  ], [[19.6, 28.5], [21.8, 28.5], [21.8, 33.5], [19.6, 33.5]], [[26.2, 28.5], [28.4, 28.5], [28.4, 33.5], [26.2, 33.5]]],
  light: [[
    [24, 10], [25.5, 12], [25.5, 17], [40, 17], [40, 20.5], [25.5, 20.5], [25, 33], [29, 34],
    [29, 36.5], [24, 36], [19, 36.5], [19, 34], [23, 33], [22.5, 20.5], [8, 20.5], [8, 17],
    [22.5, 17], [22.5, 12],
  ]],
}

function drawShape(g: CanvasRenderingContext2D, family: Family, color: string) {
  g.lineJoin = "round"
  g.fillStyle = color
  g.strokeStyle = NIGHT
  g.lineWidth = 1.7
  if (family === "heli") {
    // Rotor disc, body, tail boom and tail rotor.
    g.beginPath()
    g.arc(24, 21, 14, 0, Math.PI * 2)
    g.globalAlpha = 0.28
    g.fill()
    g.globalAlpha = 1
    g.beginPath()
    g.ellipse(24, 22, 5, 7.5, 0, 0, Math.PI * 2)
    g.rect(22.8, 28, 2.4, 13)
    g.rect(19.5, 39, 9, 2.4)
    g.stroke()
    g.fill()
    g.beginPath()
    g.moveTo(12, 9)
    g.lineTo(36, 33)
    g.moveTo(36, 9)
    g.lineTo(12, 33)
    g.lineWidth = 1.6
    g.strokeStyle = color
    g.stroke()
    return
  }
  for (const poly of SHAPES[family]) {
    g.beginPath()
    poly.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)))
    g.closePath()
    g.stroke()
    g.fill()
  }
}

function canvasFor(family: Family, color: string) {
  const c = document.createElement("canvas")
  c.width = SIZE
  c.height = SIZE
  drawShape(c.getContext("2d")!, family, color)
  return c
}

export function iconId(family: Family, variant: number | "g" | "s") {
  return `${PREFIX}${family}-${variant}`
}

function colorFor(variant: string) {
  if (variant === "g") return GROUND_COLOR
  if (variant === "s") return SELECTED_COLOR
  return altitudeColor(stepAltitude(Number(variant)))
}

/** Adds the icon the map asked for, if it is one of ours. */
export function addMissingIcon(map: MlMap, id: string): boolean {
  if (!id.startsWith(PREFIX) || map.hasImage(id)) return false
  const [fam, variant] = id.slice(PREFIX.length).split("-") as [Family, string]
  if (!FAMILIES.includes(fam) || variant === undefined) return false
  if (variant !== "g" && variant !== "s" && !(Number(variant) >= 0 && Number(variant) < ALT_STEPS)) return false
  const c = canvasFor(fam, colorFor(variant))
  map.addImage(id, c.getContext("2d")!.getImageData(0, 0, SIZE, SIZE), { pixelRatio: 2 })
  return true
}

const urls = new Map<string, string>()
/** A small image of an icon, for the legend. */
export function iconDataUrl(family: Family, color: string) {
  const key = `${family}:${color}`
  let url = urls.get(key)
  if (!url) {
    url = canvasFor(family, color).toDataURL("image/png")
    urls.set(key, url)
  }
  return url
}
