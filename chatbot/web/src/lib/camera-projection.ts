/* Rough road-plane projection for camera counting lines when hovering, pinning, or aiming in the
   Inspector. Smart Nicosia reports camera coordinates and normalized image tripwires
   (x1, y1 -> x2, y2), without compass heading, pitch, height or lens zoom, so heading is
   estimated automatically from nearby OSM streets and can be adjusted interactively per camera. */
import maplibregl, { type GeoJSONSource, type Map as MlMap } from "maplibre-gl"
import { create } from "zustand"

import type { CountingLine } from "@/lib/entities"
import { BASE_SOURCE } from "@/lib/map/basemap"
import { getMap, onFeatureHover, onStyleReady, setSelection, themedPaint } from "@/lib/map/engine"

/* eslint-disable @typescript-eslint/no-explicit-any */

export const LINE_PALETTE = ["#586CF5", "#91FCDC", "#F3AF56", "#EB5181", "#FFFF54", "#C3FD73"]

export const MIN_FOCAL_MM = 4.9
export const MAX_FOCAL_MM = 8.0
export const DEFAULT_FOCAL_MM = 6.2
export const MIN_PITCH_DEG = 6
export const MAX_PITCH_DEG = 65
export const DEFAULT_PITCH_DEG = 26
export const MIN_HEIGHT_M = 2.5
export const MAX_HEIGHT_M = 14
export const DEFAULT_HEIGHT_M = 5.5

// Legacy/derived FOV exports kept in sync for callers
export const MIN_FOV_DEG = 41
export const MAX_FOV_DEG = 92
export const DEFAULT_FOV_DEG = 72

export type CameraAim = {
  yawDeg: number
  focalMm: number
  fovDeg: number
  pitchDeg: number
  heightM: number
}

export type ProjectionOptics = {
  focalMm?: number
  fovDeg?: number
  pitchDeg?: number
  heightM?: number
}

type Optics = {
  focalMm: number
  fovDeg: number
  pitchDeg: number
  heightM: number
}

const SEG_SAMPLES = 16

export function fovForFocalMm(focalMm: number, aspect = 16 / 9): number {
  const fovTele = aspect >= 1.55 ? 52 : 41
  const fovWide = aspect >= 1.55 ? 92 : 73
  const f = Math.max(MIN_FOCAL_MM, Math.min(MAX_FOCAL_MM, focalMm))
  const invT = (1 / f - 1 / MAX_FOCAL_MM) / (1 / MIN_FOCAL_MM - 1 / MAX_FOCAL_MM)
  const tanTele = Math.tan((fovTele * Math.PI) / 360)
  const tanWide = Math.tan((fovWide * Math.PI) / 360)
  const tanHalf = tanTele + invT * (tanWide - tanTele)
  return (2 * Math.atan(tanHalf) * 180) / Math.PI
}

export function focalMmForFov(fovDeg: number, aspect = 16 / 9): number {
  const fovTele = aspect >= 1.55 ? 52 : 41
  const fovWide = aspect >= 1.55 ? 92 : 73
  const clamped = Math.max(fovTele, Math.min(fovWide, fovDeg))
  const tanTele = Math.tan((fovTele * Math.PI) / 360)
  const tanWide = Math.tan((fovWide * Math.PI) / 360)
  const tanHalf = Math.tan((clamped * Math.PI) / 360)
  const invT = (tanHalf - tanTele) / Math.max(1e-9, tanWide - tanTele)
  const invF = 1 / MAX_FOCAL_MM + invT * (1 / MIN_FOCAL_MM - 1 / MAX_FOCAL_MM)
  const f = Math.max(MIN_FOCAL_MM, Math.min(MAX_FOCAL_MM, 1 / invF))
  return Math.round(f * 10) / 10
}

export function barrelCoeffForFocalMm(focalMm: number): number {
  const wideT = Math.max(0, Math.min(1, (MAX_FOCAL_MM - focalMm) / (MAX_FOCAL_MM - MIN_FOCAL_MM)))
  return 0.02 + 0.16 * wideT
}

/** Map pole-mounted camera tilt and height onto Street View car-height (~2.5 m) pitch. */
export function streetViewPitchDeg(pitchDeg: number, heightM: number): number {
  const rad = (Math.max(4, Math.min(80, pitchDeg)) * Math.PI) / 180
  const focusDistM = heightM / Math.max(0.08, Math.tan(rad))
  const svPitch = (-Math.atan2(2.5, Math.max(2.0, focusDistM)) * 180) / Math.PI
  const clamped = Math.max(-45, Math.min(5, svPitch))
  return Math.round(clamped * 2) / 2
}

function resolveOptics(aspect: number, opts?: ProjectionOptics): Optics {
  const focalMm = typeof opts?.focalMm === "number" && Number.isFinite(opts.focalMm)
    ? Math.max(MIN_FOCAL_MM, Math.min(MAX_FOCAL_MM, Math.round(opts.focalMm * 10) / 10))
    : (typeof opts?.fovDeg === "number" && Number.isFinite(opts.fovDeg)
        ? focalMmForFov(opts.fovDeg, aspect)
        : DEFAULT_FOCAL_MM)
  const fovDeg = typeof opts?.fovDeg === "number" && Number.isFinite(opts.fovDeg) && opts?.focalMm === undefined
    ? opts.fovDeg
    : fovForFocalMm(focalMm, aspect)
  const pitchDeg = typeof opts?.pitchDeg === "number" && Number.isFinite(opts.pitchDeg)
    ? Math.max(MIN_PITCH_DEG, Math.min(MAX_PITCH_DEG, opts.pitchDeg))
    : DEFAULT_PITCH_DEG
  const heightM = typeof opts?.heightM === "number" && Number.isFinite(opts.heightM)
    ? Math.max(MIN_HEIGHT_M, Math.min(MAX_HEIGHT_M, opts.heightM))
    : DEFAULT_HEIGHT_M
  return { focalMm, fovDeg, pitchDeg, heightM }
}

export function lineColor(line: CountingLine, idx: number) {
  return line.color || LINE_PALETTE[idx % LINE_PALETTE.length]
}

const SRC = "cam-proj::src"
const LAYERS = [
  "cam-proj::cone-fill",
  "cam-proj::cone-edge",
  "cam-proj::lines-other",
  "cam-proj::line-glow",
  "cam-proj::line-active",
  "cam-proj::arrows",
  "cam-proj::dots",
  "cam-proj::label",
] as const

const NIGHT = "#0e1828"
const AIM_KEY = "twin.camera.aim"

const GREEK_MAP: Record<string, string> = {
  α: "a", β: "v", γ: "g", δ: "d", ε: "e", ζ: "z", η: "i", θ: "th",
  ι: "i", κ: "k", λ: "l", μ: "m", ν: "n", ξ: "x", ο: "o", π: "p",
  ρ: "r", σ: "s", ς: "s", τ: "t", υ: "y", φ: "f", χ: "ch", ψ: "ps", ω: "o",
}

const PREFIX_EXPANSIONS: Record<string, string[]> = {
  st: ["stasikratous"],
  km: ["kyriakou", "matsi"],
  mk: ["makariou"],
}

const STOP_WORDS = new Set([
  "ave", "avenue", "leoforos", "street", "odos", "st", "km", "mk",
  "in", "out", "cam", "pros", "from", "to", "next", "start", "end",
  "square", "platia", "entrance", "entry", "center", "centre",
])

const SPELLING_VARIANTS: [RegExp, string][] = [
  [/ph/g, "f"],
  [/ou/g, "u"],
  [/ai/g, "e"],
  [/ei/g, "i"],
  [/oi/g, "i"],
  [/yy/g, "i"],
  [/y/g, "i"],
  [/\b([a-z]+)s\b/g, "$1"],
]

export function cardinalLabel(deg: number): string {
  const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"]
  return dirs[Math.round((((deg % 360) + 360) % 360) / 45) % 8]
}

function readAimMap(): Record<string, Record<string, unknown>> {
  try {
    const raw = JSON.parse(localStorage.getItem(AIM_KEY) || "{}")
    return raw && typeof raw === "object" ? (raw as Record<string, Record<string, unknown>>) : {}
  } catch {
    return {}
  }
}

function sanitizeAim(raw: Partial<CameraAim>, aspect = 16 / 9): CameraAim | null {
  if (typeof raw.yawDeg !== "number" || !Number.isFinite(raw.yawDeg)) return null
  const yawDeg = Math.round(((raw.yawDeg % 360) + 360) % 360)
  const focalMm = typeof raw.focalMm === "number" && Number.isFinite(raw.focalMm)
    ? Math.max(MIN_FOCAL_MM, Math.min(MAX_FOCAL_MM, Math.round(raw.focalMm * 10) / 10))
    : (typeof raw.fovDeg === "number" && Number.isFinite(raw.fovDeg)
        ? focalMmForFov(raw.fovDeg, aspect)
        : DEFAULT_FOCAL_MM)
  const fovDeg = Math.round(fovForFocalMm(focalMm, aspect))
  const pitchDeg = typeof raw.pitchDeg === "number" && Number.isFinite(raw.pitchDeg)
    ? Math.max(MIN_PITCH_DEG, Math.min(MAX_PITCH_DEG, Math.round(raw.pitchDeg)))
    : DEFAULT_PITCH_DEG
  const heightM = typeof raw.heightM === "number" && Number.isFinite(raw.heightM)
    ? Math.max(MIN_HEIGHT_M, Math.min(MAX_HEIGHT_M, Math.round(raw.heightM * 2) / 2))
    : DEFAULT_HEIGHT_M
  return { yawDeg, focalMm, fovDeg, pitchDeg, heightM }
}

export function getSavedAim(cameraId: string, aspect = 16 / 9): CameraAim | null {
  const entry = readAimMap()[cameraId]
  if (!entry || typeof entry !== "object") return null
  return sanitizeAim(entry as Partial<CameraAim>, aspect)
}

export function saveCameraAim(cameraId: string, aim: CameraAim | null, aspect = 16 / 9) {
  try {
    const map = readAimMap()
    const clean = aim ? sanitizeAim(aim, aspect) : null
    if (clean) {
      map[cameraId] = clean
    } else {
      delete map[cameraId]
    }
    localStorage.setItem(AIM_KEY, JSON.stringify(map))
  } catch {
    /* private mode: aim stays for this visit */
  }
}

function normalizeText(raw: string): string {
  const nfd = raw.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
  let out = ""
  for (const ch of nfd) out += GREEK_MAP[ch] ?? ch
  return out.replace(/[^a-z0-9]+/g, " ").trim()
}

function canonicalToken(tok: string): string {
  let s = tok
  for (const [re, sub] of SPELLING_VARIANTS) s = s.replace(re, sub)
  return s
}

function roadTokens(raw: string): string[] {
  return normalizeText(raw)
    .split(/\s+/)
    .filter((t) => t.length >= 4 && !/^\d+$/.test(t) && !STOP_WORDS.has(t))
    .map(canonicalToken)
}

function lineRoadTokens(lineName: string, cameraName?: string): { specific: string[]; fallback: string[] } {
  const specific = roadTokens(lineName)
  const rawWords = normalizeText(lineName).split(/\s+/)
  const expanded = rawWords.flatMap((w) => PREFIX_EXPANSIONS[w] ?? []).map(canonicalToken)
  const camToks = cameraName ? roadTokens(cameraName) : []
  const fallback = [...new Set([...expanded, ...camToks])]
  return { specific, fallback }
}

function tokensMatch(a: string[], b: string[]): boolean {
  if (!a.length || !b.length) return false
  return a.some((lt) =>
    b.some((rt) => lt === rt || (lt.length >= 5 && rt.includes(lt)) || (rt.length >= 5 && lt.includes(rt))),
  )
}

function toMeters(lon: number, lat: number, oLon: number, oLat: number): [number, number] {
  const kx = 111_320 * Math.cos((oLat * Math.PI) / 180)
  return [(lon - oLon) * kx, (lat - oLat) * 111_132]
}

function toLonLat(e: number, n: number, oLon: number, oLat: number): [number, number] {
  const kx = 111_320 * Math.cos((oLat * Math.PI) / 180)
  return [oLon + e / kx, oLat + n / 111_132]
}

type RoadSeg = {
  ax: number
  ay: number
  bx: number
  by: number
  tx: number
  ty: number
  tokens: string[]
  cls: string
}

type BuildingPoly = {
  minX: number
  minY: number
  maxX: number
  maxY: number
  ring: [number, number][]
}

const ROAD_CLASSES = new Set([
  "motorway", "trunk", "primary", "secondary", "tertiary", "minor", "pedestrian", "service", "path",
])
const DRIVABLE_CLASSES = new Set([
  "motorway", "trunk", "primary", "secondary", "tertiary", "minor",
])

function distPointToSeg(px: number, py: number, ax: number, ay: number, bx: number, by: number): [number, number, number] {
  const vx = bx - ax
  const vy = by - ay
  const l2 = vx * vx + vy * vy
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / l2)) : 0
  const cx = ax + t * vx
  const cy = ay + t * vy
  return [Math.hypot(px - cx, py - cy), cx, cy]
}

function queryNearbyRoads(map: MlMap, center: [number, number], radiusM = 50): RoadSeg[] {
  const [oLon, oLat] = center
  let feats: any[]
  try {
    const names = map.querySourceFeatures(BASE_SOURCE, { sourceLayer: "transportation_name" })
    const roads = map.querySourceFeatures(BASE_SOURCE, { sourceLayer: "transportation" })
    feats = [...names, ...roads]
  } catch {
    feats = []
  }

  const segs: RoadSeg[] = []
  for (const f of feats) {
    const props = (f.properties ?? {}) as Record<string, any>
    const cls = String(props.class ?? "")
    if (cls && !ROAD_CLASSES.has(cls)) continue
    const geom = f.geometry
    if (!geom) continue
    const lines: [number, number][][] =
      geom.type === "LineString" ? [geom.coordinates]
        : geom.type === "MultiLineString" ? geom.coordinates
          : []
    const rawName = String(props.name || props["name:latin"] || props["name:en"] || "")
    const tokens = rawName ? roadTokens(rawName) : []
    for (const coords of lines) {
      for (let i = 1; i < coords.length; i++) {
        const [ax, ay] = toMeters(coords[i - 1][0], coords[i - 1][1], oLon, oLat)
        const [bx, by] = toMeters(coords[i][0], coords[i][1], oLon, oLat)
        const dx = bx - ax
        const dy = by - ay
        const len = Math.hypot(dx, dy)
        if (len < 1) continue
        const [d] = distPointToSeg(0, 0, ax, ay, bx, by)
        if (d > radiusM) continue
        segs.push({ ax, ay, bx, by, tx: dx / len, ty: dy / len, tokens, cls })
      }
    }
  }
  return segs
}

function queryNearbyBuildings(map: MlMap, center: [number, number], radiusM = 55): BuildingPoly[] {
  const [oLon, oLat] = center
  let feats: any[]
  try {
    feats = map.querySourceFeatures(BASE_SOURCE, { sourceLayer: "building" })
  } catch {
    feats = []
  }
  const out: BuildingPoly[] = []
  for (const f of feats) {
    const geom = f.geometry
    if (!geom) continue
    const rings: [number, number][][] =
      geom.type === "Polygon" ? (geom.coordinates[0] ? [geom.coordinates[0]] : [])
        : geom.type === "MultiPolygon" ? geom.coordinates.map((p: [number, number][][]) => p[0]).filter(Boolean)
          : []
    for (const rawRing of rings) {
      if (rawRing.length < 3) continue
      const ring: [number, number][] = []
      let minX = Infinity
      let minY = Infinity
      let maxX = -Infinity
      let maxY = -Infinity
      for (const [lon, lat] of rawRing) {
        const [x, y] = toMeters(lon, lat, oLon, oLat)
        ring.push([x, y])
        if (x < minX) minX = x
        if (y < minY) minY = y
        if (x > maxX) maxX = x
        if (y > maxY) maxY = y
      }
      if (maxX < -radiusM || minX > radiusM || maxY < -radiusM || minY > radiusM) continue
      out.push({ minX, minY, maxX, maxY, ring })
    }
  }
  return out
}

function pointInRing(px: number, py: number, ring: [number, number][]): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]
    const [xj, yj] = ring[j]
    const intersect = (yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi
    if (intersect) inside = !inside
  }
  return inside
}

function inAnyBuilding(px: number, py: number, buildings: BuildingPoly[]): boolean {
  for (const b of buildings) {
    if (px < b.minX || px > b.maxX || py < b.minY || py > b.maxY) continue
    if (pointInRing(px, py, b.ring)) return true
  }
  return false
}

function isVehicleLine(line: CountingLine): boolean {
  return line.types.some((t) => t === "car" || t === "bus" || t === "motorcycle" || t === "truck")
}

function clampFrame(v: number) {
  return Math.max(0.015, Math.min(0.985, v))
}

function projectFramePoint(
  x: number,
  y: number,
  yawRad: number,
  aspect: number,
  optics: Optics,
): [number, number] {
  const nx = clampFrame(x)
  const ny = clampFrame(y)
  const safeAspect = Math.max(0.8, aspect)

  // Isotropic normalized sensor coordinates centered on optical axis
  const un = (nx - 0.5) * 2
  const vn = ((0.5 - ny) * 2) / safeAspect
  const rn2 = un * un + vn * vn

  // Wide-angle radial barrel distortion unwarping, normalized so horizontal edges match datasheet FOV
  const k = barrelCoeffForFocalMm(optics.focalMm)
  const radial = 1 + k * rn2 + 0.35 * k * k * rn2 * rn2
  const edgeRadial = 1 + k + 0.35 * k * k
  const tanHBase = Math.tan((optics.fovDeg * Math.PI) / 360) / edgeRadial

  const rx = un * tanHBase * radial
  const ry = vn * tanHBase * radial
  const rz = 1

  const pitchRad = (optics.pitchDeg * Math.PI) / 180
  const cosP = Math.cos(pitchRad)
  const sinP = Math.sin(pitchRad)
  const R = rx
  const F = rz * cosP + ry * sinP
  const U = -rz * sinP + ry * cosP

  const heightM = optics.heightM
  const maxDistM = Math.max(34, heightM * 9)
  const horiz = Math.hypot(F, R) || 1
  const scale = Math.min(maxDistM / horiz, heightM / Math.max(0.08 * horiz, -U))
  const fGround = F * scale
  const rGround = R * scale

  const sinY = Math.sin(yawRad)
  const cosY = Math.cos(yawRad)
  return [fGround * sinY + rGround * cosY, fGround * cosY - rGround * sinY]
}

function straddlesSeg(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  seg: RoadSeg,
): boolean {
  const s1 = (x1 - seg.ax) * seg.ty - (y1 - seg.ay) * seg.tx
  const s2 = (x2 - seg.ax) * seg.ty - (y2 - seg.ay) * seg.tx
  return (s1 > 0 && s2 < 0) || (s1 < 0 && s2 > 0)
}

function estimateCameraYaw(
  lines: CountingLine[],
  roads: RoadSeg[],
  buildings: BuildingPoly[],
  aspect: number,
  optics: Optics,
  cameraName?: string,
): number {
  if (!roads.length && !buildings.length) return 0
  const geo = lines
    .filter((l) => typeof l.x1 === "number" && typeof l.y1 === "number" && typeof l.x2 === "number" && typeof l.y2 === "number")
    .map((l) => ({ line: l, tok: lineRoadTokens(l.name, cameraName), vehicle: isVehicleLine(l) }))
  if (!geo.length) return 0
  const anyVehicle = geo.some((g) => g.vehicle)

  let bestYaw = 0
  let bestScore = -Infinity

  for (let deg = 0; deg < 360; deg += 5) {
    const yaw = (deg * Math.PI) / 180
    const sx = Math.sin(yaw)
    const sy = Math.cos(yaw)
    let score = 0

    if (inAnyBuilding(sx * 10, sy * 10, buildings)) score -= 2.2

    // Align camera corridor with nearby drivable roads (skipping footpaths for vehicle feeds).
    let armAlign = 0
    for (const seg of roads) {
      if (anyVehicle && seg.cls === "path") continue
      const [dCam] = distPointToSeg(0, 0, seg.ax, seg.ay, seg.bx, seg.by)
      if (dCam <= 18) {
        const w = !seg.cls || DRIVABLE_CLASSES.has(seg.cls) ? 1.0 : 0.45
        const dot = Math.abs(sx * seg.tx + sy * seg.ty) * w
        if (dot > armAlign) armAlign = dot
      }
    }
    score += 0.8 * armAlign

    for (const { line, tok, vehicle } of geo) {
      const [x1, y1] = projectFramePoint(line.x1!, line.y1!, yaw, aspect, optics)
      const [x2, y2] = projectFramePoint(line.x2!, line.y2!, yaw, aspect, optics)
      const [mx, my] = projectFramePoint((line.x1! + line.x2!) / 2, (line.y1! + line.y2!) / 2, yaw, aspect, optics)

      if (inAnyBuilding(mx, my, buildings)) score -= 3.5
      if (inAnyBuilding(x1, y1, buildings)) score -= 1.5
      if (inAnyBuilding(x2, y2, buildings)) score -= 1.5

      const ldx = x2 - x1
      const ldy = y2 - y1
      const lLen = Math.hypot(ldx, ldy) || 1
      const lx = ldx / lLen
      const ly = ldy / lLen

      let lineBest = 0
      for (const seg of roads) {
        if (vehicle && seg.cls === "path") continue
        const [d] = distPointToSeg(mx, my, seg.ax, seg.ay, seg.bx, seg.by)
        if (d > 14) continue
        const perp = Math.abs(lx * seg.ty - ly * seg.tx)
        // Require projected tripwires to cut across lanes; penalize parallel alignments.
        const crossWeight = perp >= 0.45 ? Math.pow(perp, 1.5) : -0.8 * (0.45 - perp)
        const straddle = straddlesSeg(x1, y1, x2, y2, seg) ? 0.6 : 0
        const specificHit = tok.specific.length > 0 && d <= 12 && tokensMatch(tok.specific, seg.tokens)
        const fallbackHit = !specificHit && tok.fallback.length > 0 && d <= 12 && tokensMatch(tok.fallback, seg.tokens)

        let s: number
        if (specificHit) {
          s = 4.5 * (1 - d / 14) * crossWeight + (crossWeight > 0 ? straddle : 0)
        } else if (fallbackHit) {
          s = 3.0 * (1 - d / 14) * crossWeight + (crossWeight > 0 ? straddle : 0)
        } else if (d <= 9) {
          const classW = vehicle
            ? (!seg.cls || DRIVABLE_CLASSES.has(seg.cls) ? 1.6 : seg.cls === "pedestrian" ? 0.7 : 0.5)
            : (seg.cls === "pedestrian" || seg.cls === "path" || DRIVABLE_CLASSES.has(seg.cls) ? 1.5 : 0.7)
          s = classW * (1 - d / 11) * crossWeight + (crossWeight > 0 ? straddle * 0.5 : 0)
        } else {
          continue
        }
        if (s > lineBest) lineBest = s
      }
      score += lineBest
    }

    if (score > bestScore) {
      bestScore = score
      bestYaw = yaw
    }
  }
  return bestYaw
}

export function estimateCameraBearing(
  center: [number, number],
  lines: CountingLine[],
  cameraName?: string,
  optsOrFov?: ProjectionOptics | number,
): number {
  const map = getMap()
  if (!map) return 0
  const ref = lines.find((l) => l.w && l.h)
  const aspect = ref?.w && ref?.h ? ref.w / ref.h : 16 / 9
  const optics = resolveOptics(
    aspect,
    typeof optsOrFov === "number" ? { fovDeg: optsOrFov } : optsOrFov,
  )
  const roads = queryNearbyRoads(map, center)
  const buildings = queryNearbyBuildings(map, center)
  const yawRad = estimateCameraYaw(lines, roads, buildings, aspect, optics, cameraName)
  const deg = Math.round((yawRad * 180) / Math.PI / 5) * 5
  return ((deg % 360) + 360) % 360
}

function buildFeatures(
  center: [number, number],
  lines: CountingLine[],
  activeIdx: number | null,
  yaw: number,
  aspect: number,
  optics: Optics,
): GeoJSON.FeatureCollection {
  const [oLon, oLat] = center
  const features: GeoJSON.Feature[] = []

  // FOV wedge polygon scaled dynamically by height and pitch
  const pitchRad = (optics.pitchDeg * Math.PI) / 180
  const coneRadiusM = Math.max(16, Math.min(60, (optics.heightM / Math.max(0.12, Math.tan(pitchRad))) * 2.2))
  const coneRing: [number, number][] = [center]
  const hFovRad = (optics.fovDeg * Math.PI) / 180
  const halfFov = hFovRad / 2
  for (let i = 0; i <= 10; i++) {
    const a = yaw - halfFov + (i / 10) * hFovRad
    coneRing.push(toLonLat(coneRadiusM * Math.sin(a), coneRadiusM * Math.cos(a), oLon, oLat))
  }
  coneRing.push(center)
  features.push({
    type: "Feature",
    geometry: { type: "Polygon", coordinates: [coneRing] },
    properties: { kind: "cone" },
  })

  lines.forEach((line, idx) => {
    if (
      typeof line.x1 !== "number" || typeof line.y1 !== "number" ||
      typeof line.x2 !== "number" || typeof line.y2 !== "number"
    ) return

    const metersPts: [number, number][] = []
    for (let s = 0; s <= SEG_SAMPLES; s++) {
      const t = s / SEG_SAMPLES
      metersPts.push(
        projectFramePoint(
          line.x1 + (line.x2 - line.x1) * t,
          line.y1 + (line.y2 - line.y1) * t,
          yaw,
          aspect,
          optics,
        ),
      )
    }
    const lonLatPts = metersPts.map(([mx, my]) => toLonLat(mx, my, oLon, oLat))
    const color = lineColor(line, idx)
    const showAll = activeIdx === null
    const isActive = showAll || idx === activeIdx

    features.push({
      type: "Feature",
      geometry: { type: "LineString", coordinates: lonLatPts },
      properties: { kind: "line", active: isActive, color },
    })

    if (!isActive) return

    // Arc-length midpoint and local tangent along the sampled ground curve
    const cumDist: number[] = [0]
    for (let s = 1; s < metersPts.length; s++) {
      const d = Math.hypot(metersPts[s][0] - metersPts[s - 1][0], metersPts[s][1] - metersPts[s - 1][1])
      cumDist.push(cumDist[s - 1] + d)
    }
    const totalArcLen = cumDist[cumDist.length - 1]
    const targetLen = totalArcLen / 2
    let midIdx = 1
    while (midIdx < cumDist.length - 1 && cumDist[midIdx] < targetLen) midIdx++
    const prevD = cumDist[midIdx - 1]
    const segD = Math.max(1e-6, cumDist[midIdx] - prevD)
    const frac = Math.max(0, Math.min(1, (targetLen - prevD) / segD))
    const aPt = metersPts[midIdx - 1]
    const bPt = metersPts[midIdx]
    const mx = aPt[0] + (bPt[0] - aPt[0]) * frac
    const my = aPt[1] + (bPt[1] - aPt[1]) * frac
    const dx = bPt[0] - aPt[0]
    const dy = bPt[1] - aPt[1]
    const len = Math.hypot(dx, dy) || 1
    const nx = dy / len
    const ny = -dx / len

    features.push(
      { type: "Feature", geometry: { type: "Point", coordinates: lonLatPts[0] }, properties: { kind: "dot", color } },
      { type: "Feature", geometry: { type: "Point", coordinates: lonLatPts[lonLatPts.length - 1] }, properties: { kind: "dot", color } },
      {
        type: "Feature",
        geometry: { type: "Point", coordinates: toLonLat(mx, my, oLon, oLat) },
        properties: { kind: "label", color, text: showAll ? `Est. #${idx + 1}` : `Est. ${line.name}` },
      },
    )

    const arrowLen = Math.max(2.2, Math.min(4.8, totalArcLen * 0.25))
    const headLen = arrowLen * 0.37
    const addArrow = (sign: number) => {
      const ux = nx * sign
      const uy = ny * sign
      const px = -uy
      const py = ux
      const tx = mx + ux * arrowLen
      const ty = my + uy * arrowLen
      features.push(
        {
          type: "Feature",
          geometry: { type: "LineString", coordinates: [toLonLat(mx, my, oLon, oLat), toLonLat(tx, ty, oLon, oLat)] },
          properties: { kind: "arrow", color },
        },
        {
          type: "Feature",
          geometry: {
            type: "LineString",
            coordinates: [
              toLonLat(tx - ux * headLen + px * headLen * 0.65, ty - uy * headLen + py * headLen * 0.65, oLon, oLat),
              toLonLat(tx, ty, oLon, oLat),
              toLonLat(tx - ux * headLen - px * headLen * 0.65, ty - uy * headLen - py * headLen * 0.65, oLon, oLat),
            ],
          },
          properties: { kind: "arrow", color },
        },
      )
    }
    if (line.direction === 0 || line.direction === 1) addArrow(1)
    if (line.direction === 0 || line.direction === 2) addArrow(-1)
  })

  return { type: "FeatureCollection", features }
}

function ensureLayers(map: MlMap) {
  if (map.getSource(SRC)) return
  const before = map.getLayer("sel::halo") ? "sel::halo" : undefined
  map.addSource(SRC, { type: "geojson", data: { type: "FeatureCollection", features: [] } as any })
  map.addLayer({
    id: "cam-proj::cone-fill",
    type: "fill",
    source: SRC,
    filter: ["==", ["get", "kind"], "cone"],
    paint: {
      ...themedPaint("cam-proj::cone-fill", { "fill-color": { night: "#ffae45", day: "#d97706" } }),
      "fill-opacity": 0.08,
    },
  }, before)
  map.addLayer({
    id: "cam-proj::cone-edge",
    type: "line",
    source: SRC,
    filter: ["==", ["get", "kind"], "cone"],
    paint: {
      ...themedPaint("cam-proj::cone-edge", { "line-color": { night: "#ffae45", day: "#d97706" } }),
      "line-width": 1.3,
      "line-opacity": 0.35,
      "line-dasharray": [3, 3],
    },
  }, before)
  map.addLayer({
    id: "cam-proj::lines-other",
    type: "line",
    source: SRC,
    filter: ["all", ["==", ["get", "kind"], "line"], ["!", ["get", "active"]]],
    layout: { "line-cap": "round" },
    paint: {
      "line-color": ["get", "color"],
      "line-width": 2.2,
      "line-opacity": 0.36,
      "line-dasharray": [2, 2],
    },
  }, before)
  map.addLayer({
    id: "cam-proj::line-glow",
    type: "line",
    source: SRC,
    filter: ["all", ["==", ["get", "kind"], "line"], ["get", "active"]],
    layout: { "line-cap": "round" },
    paint: {
      "line-color": ["get", "color"],
      "line-width": 10,
      "line-opacity": 0.25,
    },
  }, before)
  map.addLayer({
    id: "cam-proj::line-active",
    type: "line",
    source: SRC,
    filter: ["all", ["==", ["get", "kind"], "line"], ["get", "active"]],
    layout: { "line-cap": "round" },
    paint: {
      "line-color": ["get", "color"],
      "line-width": 3.6,
      "line-dasharray": [3, 1.4],
    },
  }, before)
  map.addLayer({
    id: "cam-proj::arrows",
    type: "line",
    source: SRC,
    filter: ["==", ["get", "kind"], "arrow"],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": ["get", "color"],
      "line-width": 2.2,
    },
  }, before)
  map.addLayer({
    id: "cam-proj::dots",
    type: "circle",
    source: SRC,
    filter: ["==", ["get", "kind"], "dot"],
    paint: {
      "circle-color": ["get", "color"],
      "circle-radius": 4,
      ...themedPaint("cam-proj::dots", { "circle-stroke-color": { night: NIGHT, day: "#ffffff" } }),
      "circle-stroke-width": 1.6,
    },
  }, before)
  map.addLayer({
    id: "cam-proj::label",
    type: "symbol",
    source: SRC,
    filter: ["==", ["get", "kind"], "label"],
    layout: {
      "text-field": ["get", "text"],
      "text-font": ["Noto Sans Bold"],
      "text-size": 11.5,
      "text-offset": [0, -1.1],
      "text-anchor": "bottom",
      "text-allow-overlap": true,
    },
    paint: {
      ...themedPaint("cam-proj::label", {
        "text-color": { night: "#f8fafc", day: "#0f172a" },
        "text-halo-color": { night: NIGHT, day: "#ffffff" },
      }),
      "text-halo-width": 1.6,
    },
  }, before)
}

type ProjectionRequest = {
  cameraId?: string
  aliases?: string[]
  center: [number, number]
  lines: CountingLine[]
  activeIdx: number | null
  cameraName?: string
  yawDeg?: number
  optics: ProjectionOptics
}

type CameraLineIndexEntry = {
  id: string
  name: string
  aliases: string[]
  center: [number, number]
  lines: CountingLine[]
}

let inspectorSlot: ProjectionRequest | null = null
let hoverSlot: ProjectionRequest | null = null
let hoverClearTimer: number | undefined
let pendingHoverKey: string | null = null
let lastHoverKey: string | null = null

let indexByAlias: Map<string, CameraLineIndexEntry> | null = null
let indexLoadPromise: Promise<Map<string, CameraLineIndexEntry> | null> | null = null
const autoYawCache = new Map<string, number>()

export function invalidateCameraLinesCache() {
  indexByAlias = null
  indexLoadPromise = null
  autoYawCache.clear()
}

function loadCameraLinesIndex(): Promise<Map<string, CameraLineIndexEntry> | null> {
  if (indexByAlias) return Promise.resolve(indexByAlias)
  if (indexLoadPromise) return indexLoadPromise
  indexLoadPromise = fetch("/api/cameras/lines")
    .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
    .then((body: { cameras?: CameraLineIndexEntry[] }) => {
      const lookup = new Map<string, CameraLineIndexEntry>()
      for (const cam of body.cameras ?? []) {
        if (!cam?.id || !Array.isArray(cam.center) || cam.center.length < 2 || !Array.isArray(cam.lines)) continue
        for (const alias of [cam.id, cam.name, ...(cam.aliases ?? [])]) {
          if (alias) lookup.set(alias.toLowerCase(), cam)
        }
      }
      indexByAlias = lookup
      return lookup
    })
    .catch(() => null)
    .finally(() => { indexLoadPromise = null })
  return indexLoadPromise
}

function slotMatchesInspector(hover: ProjectionRequest, insp: ProjectionRequest): boolean {
  const inspId = insp.cameraId?.toLowerCase()
  if (!inspId) return false
  if (hover.cameraId?.toLowerCase() === inspId) return true
  return Boolean(hover.aliases?.some((a) => a.toLowerCase() === inspId))
}

function drawSlot(map: MlMap, slot: ProjectionRequest) {
  ensureLayers(map)
  const ref = slot.lines.find((l) => l.w && l.h)
  const aspect = ref?.w && ref?.h ? ref.w / ref.h : 16 / 9
  const optics = resolveOptics(aspect, slot.optics)
  const yaw = slot.yawDeg !== undefined
    ? (slot.yawDeg * Math.PI) / 180
    : estimateCameraYaw(
        slot.lines,
        queryNearbyRoads(map, slot.center),
        queryNearbyBuildings(map, slot.center),
        aspect,
        optics,
        slot.cameraName,
      )
  const src = map.getSource(SRC) as GeoJSONSource | undefined
  src?.setData(buildFeatures(slot.center, slot.lines, slot.activeIdx, yaw, aspect, optics) as any)
}

function removeProjectionLayers(map: MlMap) {
  for (const id of [...LAYERS].reverse()) {
    if (map.getLayer(id)) map.removeLayer(id)
  }
  if (map.getSource(SRC)) map.removeSource(SRC)
}

function renderActiveProjection() {
  const map = getMap()
  if (!map) return
  onStyleReady(() => {
    const activeSlot = hoverSlot && (!inspectorSlot || !slotMatchesInspector(hoverSlot, inspectorSlot))
      ? hoverSlot
      : inspectorSlot
    if (activeSlot) drawSlot(map, activeSlot)
    else removeProjectionLayers(map)
  })
}

export function showCameraProjection(
  center: [number, number],
  lines: CountingLine[],
  activeIdx: number | null,
  opts?: { cameraId?: string; cameraName?: string; yawDeg?: number; focalMm?: number; fovDeg?: number; pitchDeg?: number; heightM?: number },
) {
  inspectorSlot = {
    cameraId: opts?.cameraId,
    center,
    lines,
    activeIdx,
    cameraName: opts?.cameraName,
    yawDeg: opts?.yawDeg,
    optics: {
      focalMm: opts?.focalMm,
      fovDeg: opts?.fovDeg,
      pitchDeg: opts?.pitchDeg,
      heightM: opts?.heightM,
    },
  }
  renderActiveProjection()
}

export function clearCameraProjection() {
  inspectorSlot = null
  renderActiveProjection()
}

function applyHoverEntry(cam: CameraLineIndexEntry, cameraKey: string, fallbackCenter?: [number, number]) {
  const center = fallbackCenter ?? cam.center
  const ref = cam.lines.find((l) => l.w && l.h)
  const aspect = ref?.w && ref?.h ? ref.w / ref.h : 16 / 9
  const saved = getSavedAim(cam.id, aspect) ?? getSavedAim(cameraKey, aspect)
  const optics: Optics = saved
    ? { focalMm: saved.focalMm, fovDeg: saved.fovDeg, pitchDeg: saved.pitchDeg, heightM: saved.heightM }
    : resolveOptics(aspect)

  let yawDeg: number
  if (saved) {
    yawDeg = saved.yawDeg
  } else {
    const cacheKey = `${cam.id}|${center[0].toFixed(5)},${center[1].toFixed(5)}|${optics.focalMm}|${optics.pitchDeg}|${optics.heightM}`
    const cached = autoYawCache.get(cacheKey)
    if (cached !== undefined) {
      yawDeg = cached
    } else {
      yawDeg = estimateCameraBearing(center, cam.lines, cam.name, optics)
      autoYawCache.set(cacheKey, yawDeg)
    }
  }

  hoverSlot = {
    cameraId: cam.id,
    aliases: cam.aliases,
    center,
    lines: cam.lines,
    activeIdx: null,
    cameraName: cam.name,
    yawDeg,
    optics,
  }
  renderActiveProjection()
}

export function hoverCameraOnMap(cameraKey: string, fallbackCenter?: [number, number]) {
  window.clearTimeout(hoverClearTimer)
  const normKey = cameraKey.trim().toLowerCase()
  if (!normKey) return
  if (normKey === lastHoverKey && hoverSlot) return
  pendingHoverKey = normKey
  lastHoverKey = normKey

  const hit = indexByAlias?.get(normKey)
  if (hit) {
    applyHoverEntry(hit, cameraKey, fallbackCenter)
    return
  }
  void loadCameraLinesIndex().then((lookup) => {
    if (!lookup || pendingHoverKey !== normKey) return
    const loaded = lookup.get(normKey)
    if (loaded) applyHoverEntry(loaded, cameraKey, fallbackCenter)
  })
}

export function clearHoverCameraOnMap() {
  window.clearTimeout(hoverClearTimer)
  hoverClearTimer = window.setTimeout(() => {
    pendingHoverKey = null
    lastHoverKey = null
    if (!hoverSlot) return
    hoverSlot = null
    renderActiveProjection()
  }, 40)
}

onFeatureHover((hit) => {
  if (!hit) {
    clearHoverCameraOnMap()
    return
  }
  if (hit.layerId.startsWith("sys:camera::") || hit.state === "camera" || hit.kind === "camera") {
    hoverCameraOnMap(hit.id, hit.center)
  } else {
    clearHoverCameraOnMap()
  }
})

export const useCameraDraft = create<{ draft: { id: string; center: [number, number] } | null }>(() => ({
  draft: null,
}))

export function setCameraDraft(draft: { id: string; center: [number, number] } | null) {
  useCameraDraft.setState({ draft })
}

let dragPin: maplibregl.Marker | null = null

export function startCameraDragPin(
  center: [number, number],
  onDrag: (next: [number, number]) => void,
) {
  stopCameraDragPin()
  const map = getMap()
  if (!map) return

  const el = document.createElement("div")
  el.setAttribute("aria-label", "Drag camera position")
  el.className = "flex size-7 cursor-grab items-center justify-center rounded-full border-2 border-[#0e1828] bg-[#ffae45] shadow-lg ring-2 ring-[#ffae45]/50 active:cursor-grabbing"
  const dot = document.createElement("span")
  dot.className = "size-2 rounded-full bg-[#0e1828]"
  el.appendChild(dot)
  el.addEventListener("click", (e) => e.stopPropagation())

  const pin = new maplibregl.Marker({ element: el, draggable: true, anchor: "center" })
    .setLngLat(center)
    .addTo(map)

  const emit = () => {
    const ll = pin.getLngLat()
    const next: [number, number] = [ll.lng, ll.lat]
    setSelection({ center: next })
    onDrag(next)
  }
  pin.on("drag", emit)
  pin.on("dragend", emit)
  setSelection({ center })
  dragPin = pin
}

export function moveCameraDragPin(center: [number, number]) {
  dragPin?.setLngLat(center)
  setSelection({ center })
}

export function stopCameraDragPin() {
  dragPin?.remove()
  dragPin = null
}
