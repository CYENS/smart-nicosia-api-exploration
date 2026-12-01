/* Map layers for Living Sky (flights over Cyprus: type icons coloured by altitude, short trails,
   the open flight's whole trail and route, gliding between polls unless motion is reduced or
   the clock shows a past moment) and CyNAP ITS sites (13 PWD CCTV cameras and 39 loop detectors). */
import type { GeoJSONSource, Map as MlMap } from "maplibre-gl"

import { useClock } from "@/lib/clock"
import { toast } from "sonner"

import { inspect, useInspector } from "@/lib/inspector"
import {
  firstLabelLayer, getMap, onStyleReady, registerLayerRenderer, setSelection, themedPaint,
  type LayerData,
} from "@/lib/map/engine"
import { setTrackMarks } from "@/lib/registries/track-marks"
import { ALT_MAX, ALT_STEPS, SELECTED_COLOR, altitudeColor, altitudeColorExpression } from "@/lib/sky/altitude"
import { addMissingIcon } from "@/lib/sky/icons"
import { registerClickHandler } from "@/lib/registries/map-clicks"
import { registerActiveSources } from "@/lib/sources"
import {
  fetchAircraft, fetchISS, fetchITS, findFlight, matchesAirports, setAircraftState, setIssState, setItsState, setLiveAircraft,
  useSkyLayers, type AircraftBody, type AircraftItem, type AirportFilter, type ITSBody,
} from "@/lib/sky/store"

const AC_SRC = "sky::aircraft"
const TRAIL_SRC = "sky::ac-trails"
const SEL_SRC = "sky::ac-selected"
const ITS_SRC = "sky::its"
const AC_POLL_MS = 12_000 // the server reads Flightradar24 at most this often, whatever we ask
const TRAIL_EVERY_MS = 500
const ISS_POLL_MS = 5 * 60_000
const FRAME_MS = 100
const EASE_S = 0.8
const MAX_AHEAD_S = 25

const ISS_MARK_COLOR = "#38bdf8"
const NIGHT = "#0e1828"
const FONT_BOLD = ["Noto Sans Bold"]
const FONT_REGULAR = ["Noto Sans Regular"]

const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches

// -- Aircraft: type icons by altitude, trails, gliding between polls ------------------------------

const FAMILY_EXPR = ["match", ["get", "family"], ["narrow", "wide", "regional", "bizjet", "heli", "light"], ["get", "family"], "narrow"]
const SCALE_EXPR = ["match", ["get", "family"], "wide", 1.18, "regional", 0.92, "bizjet", 0.82, "heli", 0.86, "light", 0.74, 1]
const SELECTED_EXPR = ["==", ["get", "selected"], true]
const NAME_EXPR = ["coalesce", ["get", "name"], ["get", "label"], ["get", "callsign"], ""]

const ICON_IMAGE = [
  "concat", "sky-ac-", FAMILY_EXPR, "-",
  ["case",
    SELECTED_EXPR, "s",
    ["==", ["get", "on_ground"], true], "g",
    ["to-string", ["min", ALT_STEPS - 1, ["max", 0, ["round", ["*", ["/", ["to-number", ["get", "altitude_ft"], 0], ALT_MAX], ALT_STEPS - 1]]]]],
  ],
]

type AcTrack = { item: AircraftItem; pos: [number, number]; heading: number }
const acTracks = new Map<string, AcTrack>()
const answerAircraft = new Map<string, string | null>() // ref -> at | null
let acMoment: string | null = null
// A flight looked up anywhere by its code: read with the layer while its card is open.
let followCode: string | null = null
let acTimer: number | undefined
let acCtrl: AbortController | null = null
let lastFrame = 0
let lastFollow = 0
let lastTrails = 0

function selectedId(): string | null {
  const { open, entity, target } = useInspector.getState()
  if (!open) return null
  if (entity && (entity.kind as string) === "aircraft") return entity.id
  if (!entity && target?.id?.toLowerCase().startsWith("ac-")) return target.id
  return null
}

function acDemand() {
  const { aircraft } = useSkyLayers.getState()
  return aircraft.on || answerAircraft.size > 0 || selectedId() !== null
}

function ingestAircraft(body: AircraftBody) {
  const seen = new Set<string>()
  for (const a of body.aircraft) {
    seen.add(a.id)
    const prev = acTracks.get(a.id)
    if (!prev || body.recorded) {
      acTracks.set(a.id, { item: a, pos: [a.lon, a.lat], heading: a.track_deg ?? 0 })
    } else {
      // Snap on large jumps (or reduced motion); otherwise glide smoothly.
      const jump = Math.hypot(a.lon - prev.pos[0], a.lat - prev.pos[1]) > 0.25 || reducedMotion()
      if (jump) prev.pos = [a.lon, a.lat]
      prev.item = a
      if (a.track_deg != null) prev.heading = a.track_deg
    }
  }
  for (const id of [...acTracks.keys()]) if (!seen.has(id)) acTracks.delete(id)

  const airborne = body.aircraft.filter((x) => !x.on_ground).length
  const onGround = body.aircraft.length - airborne
  setAircraftState({
    status: body.status,
    error: body.error,
    known: body.known,
    count: body.aircraft.length,
    airborne,
    onGround,
    coverageNote: body.coverage_note ?? null,
    fetchedAt: body.fetched_at,
    past: acMoment !== null,
    feed: body.feed ?? null,
    feedLabel: body.feed_label ?? null,
    fallbackReason: body.fallback_reason ?? null,
    far: body.far ?? 0,
    airports: body.airports ?? [],
  })
  setLiveAircraft(body.aircraft)
}

function stepAircraft(t: AcTrack, nowMs: number, dt: number) {
  const a = t.item
  if (acMoment !== null || reducedMotion() || a.on_ground || !a.speed_kmh || a.track_deg == null) {
    t.pos = [a.lon, a.lat]
    t.heading = a.track_deg ?? t.heading
    return
  }
  const ahead = Math.max(0, Math.min(MAX_AHEAD_S, (nowMs - a.reported * 1000) / 1000))
  const v = a.speed_kmh / 3.6
  const rad = (a.track_deg * Math.PI) / 180
  const mLat = 110_574
  const mLon = 111_320 * Math.cos((a.lat * Math.PI) / 180)
  const targetLon = a.lon + (Math.sin(rad) * v * ahead) / mLon
  const targetLat = a.lat + (Math.cos(rad) * v * ahead) / mLat
  const k = Math.min(1, dt / EASE_S)
  t.pos = [t.pos[0] + (targetLon - t.pos[0]) * k, t.pos[1] + (targetLat - t.pos[1]) * k]
  t.heading = a.track_deg
}

function subLine(a: AircraftItem) {
  if (a.on_ground) return "On the ground"
  const parts: string[] = []
  if (a.altitude_ft != null) parts.push(`${a.altitude_ft.toLocaleString("en-GB")} ft`)
  if (a.speed_kmh != null) parts.push(`${Math.round(a.speed_kmh)} km/h`)
  return parts.join(" · ")
}

/** Whether a plane is shown under the airport filter (the open one always is). */
function shown(a: AircraftItem, sel: string | undefined) {
  const f = useSkyLayers.getState().aircraft.airportFilter
  return !f || matchesAirports(a, f) || a.id.toLowerCase() === sel
}

function acFeatures(): GeoJSON.FeatureCollection {
  const sel = selectedId()?.toLowerCase()
  const features: GeoJSON.Feature[] = []
  for (const t of acTracks.values()) {
    const a = t.item
    if (!shown(a, sel)) continue
    features.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: t.pos },
      properties: {
        id: a.id,
        callsign: a.callsign,
        name: a.flight_number || a.callsign,
        sub: subLine(a),
        heading: Math.round(t.heading),
        on_ground: a.on_ground,
        altitude_ft: a.altitude_ft ?? null,
        family: a.family ?? "narrow",
        selected: a.id.toLowerCase() === sel,
      },
    })
  }
  return { type: "FeatureCollection", features }
}

type TrailPt = [number, number, number | null | undefined]

function segments(points: TrailPt[], onGround: boolean, props: Record<string, unknown> = {}): GeoJSON.Feature[] {
  const out: GeoJSON.Feature[] = []
  for (let i = 1; i < points.length; i++) {
    const [x0, y0, a0] = points[i - 1]
    const [x1, y1, a1] = points[i]
    if (x0 === x1 && y0 === y1) continue
    const alt = a0 != null && a1 != null ? (a0 + a1) / 2 : (a1 ?? a0)
    out.push({
      type: "Feature",
      geometry: { type: "LineString", coordinates: [[x0, y0], [x1, y1]] },
      properties: { color: altitudeColor(alt, onGround && !alt), ...props },
    })
  }
  return out
}

/** The short live trail behind every plane, ending where it glides now. */
function trailFeatures(): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = []
  const sel = selectedId()?.toLowerCase()
  for (const t of acTracks.values()) {
    const a = t.item
    if (a.id.toLowerCase() === sel || !shown(a, sel)) continue // the open one is drawn whole on its own source
    const pts: TrailPt[] = (a.trail ?? []).map((p) => [p[0], p[1], p[2]])
    pts.push([t.pos[0], t.pos[1], a.altitude_ft])
    features.push(...segments(pts, a.on_ground))
  }
  return { type: "FeatureCollection", features }
}

type FlightInfo = {
  reported?: number
  trail?: [number, number, number | null][]
  destination?: { lat?: number | null; lon?: number | null; iata?: string | null } | null
}

/** The open flight: its whole trail (from the details when Flightradar24 had them), and a
    dashed line on to its destination. */
function selectedFeatures(): GeoJSON.FeatureCollection {
  const id = selectedId()
  const entity = useInspector.getState().entity
  const info = (entity && entity.id === id ? (entity as unknown as { aircraft?: FlightInfo }).aircraft : null) ?? null
  const track = id ? acTracks.get(id) ?? [...acTracks.values()].find((t) => t.item.id.toLowerCase() === id.toLowerCase()) : undefined
  if (!id || (!info && !track)) return { type: "FeatureCollection", features: [] }
  const pts: TrailPt[] = (info?.trail ?? track?.item.trail ?? []).map((p) => [p[0], p[1], p[2]])
  let here: [number, number] | null = null
  if (track) {
    // Live points read since the trail was read, then where the plane glides now.
    const since = info?.reported ?? Infinity
    for (const p of track.item.trail ?? []) if (p[3] != null && p[3] > since) pts.push([p[0], p[1], p[2]])
    here = track.pos
    pts.push([here[0], here[1], track.item.altitude_ft])
  } else if (pts.length) {
    here = [pts[pts.length - 1][0], pts[pts.length - 1][1]]
  }
  const onGround = !!track?.item.on_ground
  const features = segments(pts, onGround, { kind: "trail" })
  const dest = info?.destination
  if (here && dest?.lat != null && dest?.lon != null && !onGround) {
    features.push({
      type: "Feature",
      geometry: { type: "LineString", coordinates: [here, [dest.lon, dest.lat]] },
      properties: { kind: "route" },
    })
    features.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: [dest.lon, dest.lat] },
      properties: { kind: "destination", label: dest.iata ?? "" },
    })
  }
  return { type: "FeatureCollection", features }
}

const AC_LAYERS = ["sky::ac-sel-trail", "sky::ac-sel-route", "sky::ac-sel-dest", "sky::ac-trail", "sky::ac-dot", "sky::ac-icon", "sky::ac-label"]
const bound = new Set<string>()
function bindCursor(map: MlMap, id: string) {
  if (bound.has(id)) return
  bound.add(id)
  map.on("mouseenter", id, () => { map.getCanvas().style.cursor = "pointer" })
  map.on("mouseleave", id, () => { map.getCanvas().style.cursor = "" })
}

function addTrailLayers(map: MlMap, before: string | undefined) {
  map.addLayer({
    id: "sky::ac-trail", type: "line", source: TRAIL_SRC, minzoom: 5,
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": ["get", "color"],
      "line-width": ["interpolate", ["linear"], ["zoom"], 5, 1, 9, 1.8, 13, 2.6],
      "line-opacity": 0.7,
    },
  }, before)
  map.addLayer({
    id: "sky::ac-sel-trail", type: "line", source: SEL_SRC,
    filter: ["==", ["get", "kind"], "trail"],
    layout: { "line-cap": "round", "line-join": "round" },
    paint: {
      "line-color": ["get", "color"],
      "line-width": ["interpolate", ["linear"], ["zoom"], 5, 2, 9, 3.2, 13, 4.2],
      "line-opacity": 0.95,
    },
  }, before)
  map.addLayer({
    id: "sky::ac-sel-route", type: "line", source: SEL_SRC,
    filter: ["==", ["get", "kind"], "route"],
    paint: {
      "line-color": SELECTED_COLOR,
      "line-width": 1.6,
      "line-opacity": 0.85,
      "line-dasharray": [2, 2.5],
    },
  }, before)
  map.addLayer({
    id: "sky::ac-sel-dest", type: "circle", source: SEL_SRC,
    filter: ["==", ["get", "kind"], "destination"],
    paint: {
      "circle-radius": 5,
      "circle-color": NIGHT,
      "circle-stroke-color": SELECTED_COLOR,
      "circle-stroke-width": 2,
    },
  }, before)
}

function addAircraftLayers(map: MlMap, prefix = "sky::ac", src = AC_SRC, collect?: string[]) {
  if (!collect && map.getLayer("sky::ac-icon")) return
  const before = firstLabelLayer()
  const dotId = `${prefix}-dot`
  const iconId = `${prefix}-icon`
  const labelId = `${prefix}-label`
  map.addLayer({
    id: dotId, type: "circle", source: src, maxzoom: 6,
    paint: {
      "circle-color": ["case", SELECTED_EXPR, SELECTED_COLOR, altitudeColorExpression()],
      "circle-radius": ["case", SELECTED_EXPR, 4.5, 3.2],
      "circle-stroke-color": NIGHT,
      "circle-stroke-width": 1,
    } as never,
  }, before)
  map.addLayer({
    id: iconId, type: "symbol", source: src, minzoom: 5.5,
    layout: {
      "icon-image": ICON_IMAGE,
      "icon-rotate": ["coalesce", ["get", "heading"], 0],
      "icon-rotation-alignment": "map",
      "icon-allow-overlap": true,
      "icon-ignore-placement": true,
      "symbol-sort-key": ["case", SELECTED_EXPR, 2, ["==", ["get", "on_ground"], true], 0, 1],
      "icon-size": [
        "interpolate", ["linear"], ["zoom"],
        5.5, ["*", 0.72, SCALE_EXPR],
        8, ["*", 0.95, SCALE_EXPR],
        11, ["*", 1.1, SCALE_EXPR],
        14, ["*", 1.25, SCALE_EXPR],
      ],
    } as never,
  }, before)
  map.addLayer({
    id: labelId, type: "symbol", source: src, minzoom: 7.5,
    layout: {
      "text-field": [
        "step", ["zoom"],
        NAME_EXPR,
        9.5, ["format", NAME_EXPR, {}, "\n", {}, ["coalesce", ["get", "sub"], ""], { "font-scale": 0.85 }],
      ],
      "text-font": FONT_BOLD,
      "text-size": 11,
      "text-line-height": 1.15,
      "text-offset": [0, 1.4],
      "text-anchor": "top",
      "text-optional": true,
      "symbol-sort-key": ["case", SELECTED_EXPR, 0, 1],
    } as never,
    paint: {
      ...themedPaint(labelId, {
        "text-color": {
          night: ["case", SELECTED_EXPR, SELECTED_COLOR, "#e4ebf4"],
          day: ["case", SELECTED_EXPR, "#b45309", "#0f172a"],
        },
        "text-halo-color": { night: NIGHT, day: "#ffffff" },
      }),
      "text-halo-width": 1.4,
    },
  }, before)
  for (const id of [dotId, iconId, labelId]) {
    collect?.push(id)
    bindCursor(map, id)
  }
}

function removeAircraftLayers(map: MlMap) {
  for (const id of [...AC_LAYERS].reverse()) if (map.getLayer(id)) map.removeLayer(id)
  for (const s of [AC_SRC, TRAIL_SRC, SEL_SRC]) if (map.getSource(s)) map.removeSource(s)
}

function pushAircraft(map: MlMap, trails = true) {
  ;(map.getSource(AC_SRC) as GeoJSONSource | undefined)?.setData(acFeatures())
  if (trails) {
    ;(map.getSource(TRAIL_SRC) as GeoJSONSource | undefined)?.setData(trailFeatures())
    ;(map.getSource(SEL_SRC) as GeoJSONSource | undefined)?.setData(selectedFeatures())
  }
}

async function pollAircraft() {
  window.clearTimeout(acTimer)
  if (!acDemand()) return
  const map = getMap()
  if (!document.hidden && map) {
    acCtrl?.abort()
    const mine = (acCtrl = new AbortController())
    if (useSkyLayers.getState().aircraft.status === "idle") {
      setAircraftState({ status: "loading", past: acMoment !== null })
    }
    try {
      const body = await fetchAircraft(acMoment, mine.signal, followCode)
      ingestAircraft(body)
      pushAircraft(map)
    } catch (e) {
      if ((e as Error).name !== "AbortError") {
        setAircraftState({
          status: acTracks.size ? "stale" : "unavailable",
          error: (e as Error).message,
          past: acMoment !== null,
        })
      }
    }
  }
  if (acMoment === null) acTimer = window.setTimeout(pollAircraft, AC_POLL_MS)
}

function syncAircraft() {
  const map = getMap()
  if (!map) return
  onStyleReady(() => {
    if (acDemand()) {
      if (!map.getSource(AC_SRC)) {
        const before = firstLabelLayer()
        map.addSource(TRAIL_SRC, { type: "geojson", data: trailFeatures() })
        map.addSource(SEL_SRC, { type: "geojson", data: selectedFeatures() })
        map.addSource(AC_SRC, { type: "geojson", data: acFeatures() })
        addTrailLayers(map, before)
        addAircraftLayers(map)
      }
      void pollAircraft()
    } else {
      removeAircraftLayers(map)
      window.clearTimeout(acTimer)
      acCtrl?.abort()
      acTracks.clear()
      setLiveAircraft([])
      setAircraftState({ status: "idle", count: 0, airborne: 0, onGround: 0, error: null })
    }
  })
}

/** Look a flight up anywhere by callsign or flight number, then open it and keep it on the map
    while its card is open. Says so when it can't be found. */
export async function findAndOpenFlight(code: string) {
  try {
    const body = await findFlight(code)
    const a = body.aircraft[0]
    if (!a) {
      toast(body.status === "off"
        ? "Flightradar24 is switched off, so flights can only be found over Cyprus"
        : body.status === "unavailable"
          ? `Flightradar24 isn't answering just now${body.note ? ` (${body.note})` : ""}`
          : `No live flight ${body.code} right now. It may not have taken off yet, or has landed`)
      return
    }
    followCode = body.code
    setAircraftState({ on: true })
    syncAircraft()
    inspect({ id: a.id, at: [a.lon, a.lat] }, { fly: true, focus: true })
    window.setTimeout(() => void pollAircraft(), 300)
  } catch (e) {
    toast(`Couldn't look ${code} up: ${(e as Error).message}`)
  }
}

export function setAircraftOn(on: boolean) {
  setAircraftState({ on })
  syncAircraft()
}

/** Show only the flights to, from, or to and from some airports, framing them wherever they
    are; every flight again with null. */
export function showAirportFlights(filter: AirportFilter | null) {
  setAircraftState({ airportFilter: filter, on: true })
  syncAircraft()
  const map = getMap()
  if (!map) return
  if (map.getSource(AC_SRC)) pushAircraft(map)
  if (!filter) return
  const frame = () => {
    const pts = [...acTracks.values()].filter((t) => matchesAirports(t.item, filter)).map((t) => t.pos)
    if (!pts.length) return false
    const lons = pts.map((p) => p[0])
    const lats = pts.map((p) => p[1])
    map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], {
      padding: 80, maxZoom: 9, duration: reducedMotion() ? 0 : 1200,
    })
    return true
  }
  // The flights may still be on their way from the server the first time.
  if (!frame()) window.setTimeout(frame, 2500)
}

function frameAircraft(ts: number) {
  requestAnimationFrame(frameAircraft)
  const map = getMap()
  if (!map || !acTracks.size || ts - lastFrame < FRAME_MS) return
  if (reducedMotion() || acMoment !== null) return
  const dt = lastFrame ? Math.min(1, (ts - lastFrame) / 1000) : 0
  lastFrame = ts
  const nowMs = Date.now()
  for (const t of acTracks.values()) stepAircraft(t, nowMs, dt)
  const trails = ts - lastTrails >= TRAIL_EVERY_MS
  if (trails) lastTrails = ts
  pushAircraft(map, trails)
  if (ts - lastFollow >= 250) {
    lastFollow = ts
    const { open, entity } = useInspector.getState()
    if (open && (entity?.kind as string) === "aircraft") {
      const tr = acTracks.get(entity!.id)
      if (tr) setSelection({ center: tr.pos, geometry: entity!.geometry })
    }
  }
}

// -- CyNAP ITS infrastructure (13 PWD CCTV + 39 loop detectors) ---------------------------------

let itsData: ITSBody | null = null
let itsCtrl: AbortController | null = null

function itsDemand() {
  const open = useInspector.getState().entity?.kind as string | undefined
  return useSkyLayers.getState().its.on || open === "its_cctv" || open === "its_detector"
}

const ITS_LAYERS = ["sky::its-circle", "sky::its-label"]

function addItsLayers(map: MlMap, data: ITSBody) {
  const fc: GeoJSON.FeatureCollection = { type: "FeatureCollection", features: data.features }
  const existing = map.getSource(ITS_SRC) as GeoJSONSource | undefined
  if (existing) {
    existing.setData(fc)
    return
  }
  const before = firstLabelLayer()
  map.addSource(ITS_SRC, { type: "geojson", data: fc })
  map.addLayer({
    id: "sky::its-circle",
    type: "circle",
    source: ITS_SRC,
    paint: {
      "circle-color": ["get", "color"],
      "circle-radius": [
        "interpolate", ["linear"], ["zoom"],
        10, ["case", ["==", ["get", "entity_kind"], "its_cctv"], 4.2, 3],
        13, ["case", ["==", ["get", "entity_kind"], "its_cctv"], 6.2, 4.6],
        16, ["case", ["==", ["get", "entity_kind"], "its_cctv"], 8, 6.2],
      ],
      "circle-stroke-width": ["case", ["==", ["get", "entity_kind"], "its_cctv"], 2, 1.4],
      ...themedPaint("sky::its-circle", {
        "circle-stroke-color": { night: NIGHT, day: "#ffffff" },
      }),
    },
  }, before)
  map.addLayer({
    id: "sky::its-label",
    type: "symbol",
    source: ITS_SRC,
    minzoom: 15,
    layout: {
      "text-field": ["get", "label"],
      "text-font": FONT_REGULAR,
      "text-size": 10.5,
      "text-offset": [0, 1.15],
      "text-anchor": "top",
      "text-optional": true,
    },
    paint: {
      ...themedPaint("sky::its-label", {
        "text-color": { night: "#cbd5e1", day: "#334155" },
        "text-halo-color": { night: NIGHT, day: "#ffffff" },
      }),
      "text-halo-width": 1.2,
    },
  }, before)
  for (const id of ITS_LAYERS) bindCursor(map, id)
}

function removeItsLayers(map: MlMap) {
  for (const id of [...ITS_LAYERS].reverse()) if (map.getLayer(id)) map.removeLayer(id)
  if (map.getSource(ITS_SRC)) map.removeSource(ITS_SRC)
}

async function loadItsData() {
  const map = getMap()
  if (!map || !itsDemand()) return
  if (itsData) {
    addItsLayers(map, itsData)
    setItsState({
      status: itsData.meta.stale ? "stale" : "live",
      error: null,
      counts: itsData.meta.counts,
      swarco: itsData.meta.swarco,
    })
    return
  }
  itsCtrl?.abort()
  const mine = (itsCtrl = new AbortController())
  setItsState({ status: "loading", error: null })
  try {
    const body = await fetchITS(mine.signal)
    itsData = body
    setItsState({
      status: body.meta.stale ? "stale" : "live",
      error: null,
      counts: body.meta.counts,
      swarco: body.meta.swarco,
    })
    if (itsDemand()) addItsLayers(map, body)
  } catch (e) {
    if ((e as Error).name !== "AbortError") {
      setItsState({ status: "unavailable", error: (e as Error).message })
    }
  }
}

function syncIts() {
  const map = getMap()
  if (!map) return
  onStyleReady(() => {
    if (itsDemand()) {
      void loadItsData()
    } else {
      itsCtrl?.abort()
      removeItsLayers(map)
    }
  })
}

export function setItsOn(on: boolean) {
  setItsState({ on })
  syncIts()
}

// -- ISS passes & City Clock marks ----------------------------------------------------------------

let issTimer: number | undefined
let issCtrl: AbortController | null = null
let issMoment: string | null = null

export async function refreshIss(at: string | null = issMoment) {
  window.clearTimeout(issTimer)
  issCtrl?.abort()
  const mine = (issCtrl = new AbortController())
  if (useSkyLayers.getState().iss.status === "idle") setIssState({ status: "loading" })
  try {
    const body = await fetchISS(at, mine.signal)
    setIssState({
      status: body.status,
      error: body.error,
      tleEpoch: body.tle_epoch,
      position: body.position,
      nextPass: body.next_pass,
      upcoming: body.upcoming,
      recent: body.recent,
    })
    const all = [...body.recent, ...body.upcoming]
    const marks = all.map((p) => ({
      t: p.peak_ms,
      color: ISS_MARK_COLOR,
      id: `iss-${p.peak_ms}`,
      label: `ISS pass (${p.max_elevation_deg}° max, ${p.start_dir} to ${p.end_dir})`,
    }))
    setTrackMarks("iss", marks)
  } catch (e) {
    if ((e as Error).name !== "AbortError") {
      setIssState({ status: "unavailable", error: (e as Error).message })
    }
  }
  if (at === null && !document.hidden) {
    issTimer = window.setTimeout(() => void refreshIss(null), ISS_POLL_MS)
  }
}

// -- Answer layers & map clicks & data sources ----------------------------------------------------

registerLayerRenderer({
  id: "sky-aircraft",
  claims: (d: LayerData) => d.meta?.sky?.kind === "aircraft",
  add: (ref, src, data, ids) => {
    answerAircraft.set(ref, data.meta?.sky?.at ?? null)
    addAircraftLayers(getMap(), `${ref}::sky-ac`, src, ids)
  },
  remove: (ref) => {
    answerAircraft.delete(ref)
  },
})

registerClickHandler({
  id: "sky",
  priority: 14,
  layers: (l) => l.startsWith("sky::") || l.includes("::sky-ac"),
  resolve: (f, at) => {
    const id = f.properties?.id
    if (!id) return null
    const center = f.geometry.type === "Point" ? (f.geometry.coordinates as [number, number]) : at
    return { id: String(id), at: center }
  },
})

registerActiveSources(
  () => {
    const s = useSkyLayers.getState()
    const ids: string[] = []
    if (s.aircraft.on) {
      ids.push(s.aircraft.feed ?? "flightradar24")
      if (s.aircraft.past) ids.push("twin_memory")
    }
    if (s.its.on) ids.push("cynap_its", "swarco_traffic")
    return ids
  },
  (fn) => useSkyLayers.subscribe(fn),
)

// -- Lifecycle ------------------------------------------------------------------------------------

let started = false
export function startSkyMap() {
  if (started) return
  started = true
  requestAnimationFrame(frameAircraft)

  const waitMap = () => {
    const map = getMap()
    if (!map) {
      window.setTimeout(waitMap, 200)
      return
    }
    map.on("styleimagemissing", (e: { id: string }) => { addMissingIcon(map, e.id) })
  }
  waitMap()

  void refreshIss(null)

  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return
    if (acDemand() && acMoment === null) void pollAircraft()
    if (issMoment === null) void refreshIss(null)
  })

  let clockTimer: number | undefined
  useClock.subscribe((st, prev) => {
    if (st.at === prev.at) return
    window.clearTimeout(clockTimer)
    clockTimer = window.setTimeout(() => {
      const next = st.at === null ? null : String(st.at)
      acMoment = next
      issMoment = next
      if (acDemand()) void pollAircraft()
      void refreshIss(next)
    }, st.playing ? 500 : 150)
  })

  let lastKind: string | undefined
  let lastSel: string | null = null
  let lastEntity: unknown = null
  useInspector.subscribe((st) => {
    const k = st.open ? (st.entity?.kind as string | undefined) : undefined
    const sel = selectedId()
    if (followCode && sel === null && lastSel !== null) followCode = null
    if (sel !== lastSel || st.entity !== lastEntity) {
      lastSel = sel
      lastEntity = st.entity
      const map = getMap()
      if (map && map.getSource(AC_SRC)) pushAircraft(map)
      if (sel && !map?.getSource(AC_SRC)) syncAircraft()
    }
    if (k === lastKind) return
    const prev = lastKind
    lastKind = k
    if (k === "aircraft" || prev === "aircraft") syncAircraft()
    if (k === "its_cctv" || k === "its_detector" || prev === "its_cctv" || prev === "its_detector") syncIts()
  })
}
