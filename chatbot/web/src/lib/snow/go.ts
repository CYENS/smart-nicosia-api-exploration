/* "Go there": the camera flies to Troodos with the ground raised, a few hundred metres above the
   slopes and looking at the snowiest of the places (the summit, the square), so the flakes fall
   between the eye and the mountain. It is a view (lib/view.ts), so the 3D ground, the way back
   to the map and the keys come with it. */
import { goThereTarget, sampleMask, type SnowAnswer } from "@/lib/snow/mask"
import { enterView, type ViewSpec } from "@/lib/view"

const SQUARE = { id: "troodos_square", name: "Troodos square", lat: 34.92391, lon: 32.88173, elevation_m: 1697 }
const BACK_DEG = 140 // the eye stands this way from what it looks at (south-east, the morning side)
const BACK_M = 3400
const UP_M = 450
const CENTRE_STREETS_M = 150 // Nicosia's centre, which the view card measures against

function destination(lon: number, lat: number, bearing: number, m: number): [number, number] {
  const r = (bearing * Math.PI) / 180
  const dLat = (m * Math.cos(r)) / 111_320
  const dLon = (m * Math.sin(r)) / (111_320 * Math.cos((lat * Math.PI) / 180))
  return [lon + dLon, lat + dLat]
}

export function snowView(a: SnowAnswer | null): ViewSpec {
  const p = goThereTarget(a) ?? SQUARE
  const ground = p.elevation_m ?? SQUARE.elevation_m
  const [lon, lat] = destination(p.lon, p.lat, BACK_DEG, BACK_M)
  const below = a?.mask ? sampleMask(a.mask, lon, lat)?.ground : null
  const eyeGround = below ?? ground - 120
  return {
    id: `snow-${p.id}`, name: "above Troodos", lat, lon, ground_m: eyeGround, eye_m: eyeGround + UP_M, height_m: UP_M,
    above_centre_m: eyeGround + UP_M - CENTRE_STREETS_M, bearing: (BACK_DEG + 180) % 360, pitch: 80, landmarks: [],
    toward: { name: p.name, lat: p.lat, lon: p.lon, ground_m: ground, in_sight: true },
  }
}

export function goToSnow(a: SnowAnswer | null) {
  enterView(snowView(a))
}
