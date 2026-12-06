import type { StyleSpecification, LayerSpecification } from "maplibre-gl"

import { cssColour, inkOf, labelFade, labelHalo, labelText, mix, parseColour, tone, type RGBA } from "./colour.ts"
import type { MapLight } from "./light.ts"

/* The base map: one map whose colours follow the light (lib/map/light.ts), from Night (the
   console palette, navy and slate) through the blue hour and the golden hour to Day (OpenFreeMap's
   Liberty as published). It is Liberty's layers throughout, each with its night colours set here
   by what it draws (ground, water, a road of a class, a label), and every colour of every layer is
   worked out from the light of the moment: nothing is swapped, so dawn and dusk come smoothly.

   `Basemap` is now the side of the switch the map is on (night or day): the labels', halos' and
   casings' side, which flips while the ground is dark (lib/map/colour.ts). Things that can only
   be one or the other (an icon drawn for one side) follow it; colours follow the light. */
export type Basemap = "night" | "day"

export const BASEMAP_URL = "https://tiles.openfreemap.org/styles/liberty"

// The night palette: the console's night, as the Night base map has always been.
export const NIGHT = {
  ground: "#0e1828",
  residential: "#101c2e",
  landuse: "#111d30",
  green: "#0f2027",
  greenEdge: "#132733",
  sand: "#111c2e",
  water: "#08192d",
  waterLine: "#0c2440",
  building: "#16233a",
  buildingEdge: "#1d2d47",
  path: "#17253a",
  minor: "#1a2a42",
  major: "#24364f",
  motorway: "#2c4060",
  casing: "rgba(88, 112, 146, 0.32)",
  minorCasing: "#132036",
  rail: "#1e2c42",
  boundary: "#2b3c55",
  label: "#7d8fa8",
  placeLabel: "#93a4bb",
  waterLabel: "#5b7fa8",
  halo: "#0e1828",
}

// How a layer's paint follows the light: a colour from night's to day's (by the palette, or by
// the labels' switch for letters, halos and casings), a number from night's to day's, a share of
// day's opacity kept at night (what has no place at night: shops' icons, a city's black dot),
// or the street lights' wash.
type Rule = Record<string, string | number | { fade: number } | "lamps">
const fade = (night: number) => ({ fade: night })

// The roads of Liberty by class: tunnel_, road_ and bridge_ layers, their casings and fills.
function roadRule(id: string): Rule | null {
  const m = /^(tunnel|road|bridge)_(.+?)(_casing)?$/.exec(id)
  if (!m) return null
  const cls = m[2], casing = !!m[3]
  const kind = /motorway/.test(cls) ? "motorway"
    : /trunk|primary|secondary|tertiary|^link$/.test(cls) ? "major"
      : /rail/.test(cls) ? "rail"
        : /minor|street/.test(cls) ? "minor"
          : /area/.test(cls) ? "area" : "path"
  if (kind === "area") return { "fill-opacity": fade(0) } // a pattern
  if (kind === "rail") return { "line-color": NIGHT.rail }
  if (casing) return { "line-color": kind === "motorway" || kind === "major" ? NIGHT.casing : NIGHT.minorCasing }
  return { "line-color": kind === "motorway" ? NIGHT.motorway : kind === "major" ? NIGHT.major : kind === "minor" ? NIGHT.minor : NIGHT.path }
}

function ruleFor(layer: LayerSpecification): Rule {
  const id = layer.id
  if (layer.type === "background") return { "background-color": NIGHT.ground }
  if (layer.type === "raster") return { "raster-opacity": fade(0) } // the shaded relief: Liberty's by day
  if (layer.type === "symbol") {
    const label = { "text-color": NIGHT.label, "text-halo-color": NIGHT.halo, "text-halo-width": 1.4 }
    if (/^(waterway_line_label|water_name)/.test(id)) return { ...label, "text-color": NIGHT.waterLabel }
    if (/^poi/.test(id)) return { ...label, "text-opacity": fade(0), "icon-opacity": fade(0) }
    if (/shield/.test(id)) return { "icon-opacity": fade(0.55), "text-opacity": fade(0.55) }
    if (/one_way|oneway/.test(id)) return { "icon-opacity": fade(0.3) }
    if (/^airport/.test(id)) return { ...label, "icon-opacity": fade(0.5) }
    if (/^(label|place)/.test(id)) return { ...label, "text-color": NIGHT.placeLabel, "icon-opacity": fade(0) }
    return label
  }
  const road = roadRule(id)
  if (road) return road
  if (/^park$/.test(id)) return { "fill-color": NIGHT.green, "fill-outline-color": NIGHT.greenEdge, "fill-opacity": 1 }
  if (/^park_outline$/.test(id)) return { "line-color": NIGHT.greenEdge }
  if (/^landuse_residential$/.test(id)) return { "fill-color": NIGHT.residential }
  if (/^landcover_(wood|grass|farmland)/.test(id)) return { "fill-color": NIGHT.green }
  if (/^landcover_(ice|sand|glacier)/.test(id)) return { "fill-color": NIGHT.sand }
  if (/^landcover_wetland/.test(id)) return { "fill-opacity": fade(0) } // a pattern
  if (/^waterway/.test(id)) return { "line-color": NIGHT.waterLine }
  if (/^water/.test(id)) return { "fill-color": NIGHT.water }
  if (/^aeroway_(runway|taxiway)/.test(id)) return { "line-color": NIGHT.major }
  if (/^building/.test(id)) return { "fill-color": NIGHT.building, "fill-outline-color": NIGHT.buildingEdge }
  if (/^boundary/.test(id)) return { "line-color": NIGHT.boundary }
  if (layer.type === "fill") return { "fill-color": NIGHT.landuse } // other land use, aeroways
  if (layer.type === "line") return { "line-color": NIGHT.path }
  return {}
}

// Street lighting on every street: a faint warm wash along the roads, as many of the lamps as are
// on (lib/map/light.ts `lamps`), brighter on wet roads.
export const STREET_GLOW_OPACITY = [12, 0.1, 14, 0.16, 15, 0.14, 16, 0.1, 17, 0.07, 18, 0.05]
export const STREET_GLOW_ID = "street-glow"
const STREET_GLOW: LayerSpecification = {
  id: STREET_GLOW_ID,
  type: "line",
  source: "openmaptiles",
  "source-layer": "transportation",
  minzoom: 12,
  filter: ["match", ["get", "class"], ["primary", "secondary", "tertiary", "minor", "trunk", "service"], true, false],
  layout: { "line-join": "round", "line-cap": "round" },
  paint: {
    "line-color": "#ffb45a",
    "line-opacity": 0, // set from the light
    "line-width": ["interpolate", ["linear"], ["zoom"], 12, 3, 14, 7, 16, 14, 18, 28],
    "line-blur": ["interpolate", ["linear"], ["zoom"], 12, 3, 14, 6, 16, 12, 18, 24],
  },
}

// The vector tiles the base map draws.
export const BASE_SOURCE = "openmaptiles"

// Where the tiles are: two addresses with the same data, in the order to try them. On 25 Nov 2026
// EasyPrivacy, a filter list of uBlock Origin, Brave and other content blockers, blocked
// tiles.openfreemap.org/planet on every site (easylist/easylist#26522), and OpenFreeMap added
// /backup_planet for maps to use meanwhile. The published styles name one or the other, and
// browsers keep a style for a day, so the address in it can be the blocked one: it isn't used.
export const BASE_SOURCE_URLS = ["https://tiles.openfreemap.org/backup_planet", "https://tiles.openfreemap.org/planet"]

// The base map's layers are named with this in front, so they can be told from what the twin
// draws (and the weather and the features' layers find their place among them).
export const BASE_PREFIX = "base/"
export const isBaseLayer = (id: string) => id.startsWith(BASE_PREFIX)

// The base map's first street layer (tunnels, roads, bridges, runways, buildings): the relief goes
// just under it, over the land and the water.
export function firstStreetLayer(order: string[]) {
  return order.find((id) => isBaseLayer(id) && /^(tunnel|road|bridge|highway|aeroway_runway|building)/.test(id.slice(BASE_PREFIX.length)))
}

// One thing the light sets: a paint property of a base layer, with its night and day values.
export type PaintPlan = {
  layer: string
  prop: string
  night: unknown
  day: unknown // as published: a value, or an expression of the zoom
  how: "colour" | "number" | "fade" | "lamps"
  dip?: boolean // a label's letters: their opacity dips as they cross between night's and day's
}

export type BasePlan = { layers: LayerSpecification[]; paints: PaintPlan[] }

const defaultOf = (prop: string): unknown =>
  prop.endsWith("-opacity") ? 1 : prop === "text-halo-color" || prop === "icon-halo-color" ? "rgba(255,255,255,0)" : prop === "text-color" ? "#000000" : prop === "text-halo-width" ? 0 : undefined

// Liberty's layers, ready for the map: the labels after everything else (Liberty's one-way arrows
// sat among its bridges), so "under the labels" is one place, where answers' lines and the
// weather go; its own 3D buildings out (the city's tiles stand in for them); the street lights'
// wash under the first label; and every layer named with the prefix. With them, what the light
// sets in each.
export function basePlan(style: StyleSpecification): BasePlan {
  const kept = style.layers.filter((l) => l.type !== "fill-extrusion")
  const ordered = [...kept.filter((l) => l.type !== "symbol"), STREET_GLOW, ...kept.filter((l) => l.type === "symbol")]
  const layers: LayerSpecification[] = []
  const paints: PaintPlan[] = []
  for (const l of ordered) {
    const id = BASE_PREFIX + l.id
    const paint = { ...((l as { paint?: Record<string, unknown> }).paint ?? {}) }
    if (l === STREET_GLOW) {
      paints.push({ layer: id, prop: "line-opacity", night: 0, day: 0, how: "lamps" })
    } else {
      const rule = ruleFor(l)
      // Every label's letters fade out and back in as they cross from day's to night's.
      if ("text-color" in rule && !("text-opacity" in rule)) rule["text-opacity"] = { fade: 1 }
      for (const [prop, night] of Object.entries(rule)) {
        const day = paint[prop] ?? defaultOf(prop)
        if (day === undefined) continue
        const dip = prop === "text-opacity" && "text-color" in rule
        if (typeof night === "object") paints.push({ layer: id, prop, night: night.fade, day, how: "fade", dip })
        else if (typeof night === "number") paints.push({ layer: id, prop, night, day, how: "number" })
        else paints.push({ layer: id, prop, night, day, how: "colour" })
      }
    }
    layers.push({ ...l, id, paint } as LayerSpecification)
  }
  return { layers, paints }
}

// -- the paint at a light -------------------------------------------------------------------------

const lerp = (a: number, b: number, t: number) => a + (b - a) * t

// A value as published, its colours or numbers each passed through `f`: a plain value, or an
// interpolation or step by zoom (Liberty's only expressions in its paint).
function eachOutput(value: unknown, f: (v: unknown) => unknown): unknown {
  if (!Array.isArray(value)) return f(value)
  if (value[0] === "interpolate" || value[0] === "interpolate-hcl" || value[0] === "interpolate-lab") {
    return value.map((v, i) => (i >= 4 && i % 2 === 0 ? eachOutput(v, f) : v))
  }
  if (value[0] === "step") return value.map((v, i) => (i === 2 || (i > 2 && i % 2 === 0) ? eachOutput(v, f) : v))
  return value // something else: as published
}

// A night colour and a day colour under a light. Letters, halos and casings switch with the labels
// (`ink`); the rest goes with the palette (`day`) and takes the light's colour (`tone`).
export function lightColour(night: RGBA, day: RGBA, light: MapLight, prop = ""): RGBA {
  const ink = inkOf(night, day, prop)
  if (ink === "text") return labelText(night, day, light)
  if (ink === "halo") return labelHalo(night, day, light)
  return tone(mix(night, day, light.day), light.tone)
}

export function paintAt(p: PaintPlan, light: MapLight, streets = 1): unknown {
  if (p.how === "lamps") return ["interpolate", ["linear"], ["zoom"], ...STREET_GLOW_OPACITY.map((v, i) => (i % 2 ? Math.round(v * streets * light.lamps * 1000) / 1000 : v))]
  if (p.how === "fade") {
    const k = lerp(p.night as number, 1, light.day) * (p.dip ? labelFade(light.ink) : 1)
    return eachOutput(p.day, (v) => (typeof v === "number" ? Math.round(v * k * 1000) / 1000 : v))
  }
  if (p.how === "number") {
    const t = p.prop.startsWith("text-") ? light.ink : light.day
    return eachOutput(p.day, (v) => (typeof v === "number" ? Math.round(lerp(p.night as number, v, t) * 1000) / 1000 : v))
  }
  const n = parseColour(p.night)!
  // Only the labels' letters and halos switch with the labels; the ground, the water and the
  // roads go with the palette, whatever their colours.
  const label = p.prop.startsWith("text-")
  return eachOutput(p.day, (v) => {
    const d = parseColour(v)
    if (!d) return v
    return cssColour(label ? lightColour(n, d, light, p.prop) : tone(mix(n, d, light.day), light.tone))
  })
}
