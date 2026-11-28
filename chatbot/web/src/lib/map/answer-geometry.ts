import type { Feature, Geometry, Position } from "geojson"

export type Playback = { start: string; end: string; step_seconds: number }
export type GeometryDetails = {
  bbox: [number, number, number, number]
  source: string
  precision: string
}
type When = { from: string; to: string } | { samples: { at: string; coordinates: Position }[] }
export type AnswerFeature = Feature<Geometry, Record<string, string | number | boolean>> & { when?: When }

export const geometryPart = (id: string) => /::geometry-(fill|outline|line|point|label)$/.test(id)

const wrap = (lon: number) => ((lon + 180) % 360 + 360) % 360 - 180
const unwrap = (lon: number, near: number) => near + wrap(lon - near)

function splitLine(line: Position[]) {
  const parts: Position[][] = []
  let part: Position[] = [line[0]]
  for (let i = 1; i < line.length; i++) {
    const a = part[part.length - 1]
    const b = line[i]
    if (Math.abs(a[0] - b[0]) > 180) {
      const end = unwrap(b[0], a[0])
      const edge = a[0] > b[0] ? 180 : -180
      const share = end === a[0] ? 0 : (edge - a[0]) / (end - a[0])
      const lat = a[1] + (b[1] - a[1]) * share
      if (share > 0) part.push([edge, lat])
      if (part.length > 1) parts.push(part)
      part = share === 1 ? [b] : [[-edge, lat], b]
    } else {
      part.push(b)
    }
  }
  if (part.length > 1) parts.push(part)
  return parts
}

function unwrapPolygon(polygon: Position[][]) {
  const anchor = polygon[0][0][0]
  return polygon.map((ring) => {
    let near = anchor
    return ring.map((p) => {
      near = unwrap(p[0], near)
      return [near, ...p.slice(1)]
    })
  })
}

export function mapGeometry(geometry: Geometry): Geometry {
  switch (geometry.type) {
    case "LineString": {
      const parts = splitLine(geometry.coordinates)
      return parts.length === 1 ? { type: "LineString", coordinates: parts[0] } : { type: "MultiLineString", coordinates: parts }
    }
    case "MultiLineString":
      return { ...geometry, coordinates: geometry.coordinates.flatMap(splitLine) }
    case "Polygon":
      return { ...geometry, coordinates: unwrapPolygon(geometry.coordinates) }
    case "MultiPolygon":
      return { ...geometry, coordinates: geometry.coordinates.map(unwrapPolygon) }
    default:
      return geometry
  }
}

export function compileGeometry(features: AnswerFeature[], title: string) {
  const compiled = features.map(({ geometry, properties, when }) => {
    const label = String(properties.label ?? properties.name ?? "")
    const feature: AnswerFeature = {
      type: "Feature",
      geometry: mapGeometry(geometry),
      properties: { ...properties, _geometry_label: label, _geometry_title: title },
    }
    if (!when) return () => feature
    if ("from" in when) {
      const from = Date.parse(when.from), to = Date.parse(when.to)
      return (at: number) => at >= from && at < to ? feature : null
    }
    const samples = when.samples.map((s) => ({ t: Date.parse(s.at), p: s.coordinates }))
    return (at: number): AnswerFeature | null => {
      let lo = 0, hi = samples.length - 1
      if (at < samples[lo].t || at > samples[hi].t) return null
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1
        if (samples[mid].t <= at) lo = mid
        else hi = mid
      }
      const a = samples[lo], b = samples[hi]
      const share = (at - a.t) / (b.t - a.t)
      const lon = wrap(a.p[0] + wrap(b.p[0] - a.p[0]) * share)
      const lat = a.p[1] + (b.p[1] - a.p[1]) * share
      return { ...feature, geometry: { type: "Point", coordinates: [lon, lat] } }
    }
  })
  return (at: number) => compiled.map((f) => f(at)).filter((f) => f !== null)
}

export function geometryReadout(properties: Record<string, unknown>) {
  const title = String(properties.name || properties.label || properties._geometry_title || "Geometry")
  const lines = Object.entries(properties).flatMap(([key, value]) => {
    if (key.startsWith("_") || key === "name" || key === "color" || (key === "label" && value === title)) return []
    return [`${key.replaceAll("_", " ")} · ${String(value)}`]
  })
  return { title, lines }
}

export function geometryFitBounds([west, south, east, north]: GeometryDetails["bbox"]): [[number, number], [number, number]] {
  return [[west, south], [east < west ? east + 360 : east, north]]
}
