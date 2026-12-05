/* Snow falling over the ground where it snows: soft round flakes on a canvas of their own laid
   over the map's (beside the rain's), so they move without making the map draw again.

   Unlike the rain, which lives in the camera's own space, every flake belongs to a place. It is
   born over a point of the snowing ground (the server's mask, lib/snow/mask.ts), falls from
   above to that ground (the real ground raised when the 3D terrain is on, the flat map's
   otherwise) while the wind at that place carries it and it tumbles and wanders, then melts away
   and is born again elsewhere. Flakes are born where the eye looks: a point of the screen over
   the snow's box is picked and followed down to the ground, and kept as often as it snows there
   (none below the snow line, a few in a trace of snow, all of them in a heavy fall), so the
   flakes on screen stay as thick wherever the camera is. Near the eye a flake is large and soft;
   far off it is a fine pale shimmer, and every flake carries a faint shade so it reads on a pale
   map. Seen from the island's height the motion is quickened, as the rain's is, or it would
   look still: what is kept is the snow's slant and its feel.

   When the camera stands in the snowfall (low over the snowing ground), part of the flakes are
   born around the eye instead and fall past it. With reduced motion the flakes are one still
   frame, drawn again when the map moves. A slow machine draws fewer (the controller measures the
   frames, as the rain's does). */
import { apply, invert, multiply, type Mat4 } from "@/lib/weather/mat4"
import { program, type Camera } from "@/lib/weather/ground"
import { flakeShare, sampleMask, type SnowMask } from "@/lib/snow/mask"

export const MAX_FLAKES = 22000
const LIFE_S = 7 // every flake lives this long (staggered, so they are reborn in order)
const STRIDE = 13 // floats a flake: pos (4), life (4), move (4), alpha (1)
const DENSITY = 0.3 // flakes a square CSS pixel of snowing view at most
const REF: [number, number] = [32.8636, 34.9364] // Mount Olympos: flakes are kept as metres from here
const STILL_T = 3.5 // the moment a still frame shows, mid-life

const VERT = `
attribute vec4 a_pos;   // landing point: x, y metres from REF, the height it lands at (map metres), its size (m)
attribute vec4 a_life;  // birth (s), life (s), how far it falls (m), near the eye (1) or not (0)
attribute vec4 a_move;  // drift east and north (m/s), wander (m), its phase
attribute float a_alpha;
uniform mat4 u_mvp;
uniform mat4 u_view;
uniform vec2 u_ref;     // REF in the map's local metres
uniform float u_k;      // metres at REF to the map's local metres
uniform float u_time, u_px, u_unit, u_min, u_max, u_alpha; // u_unit: view units a metre
varying float v_alpha;
varying float v_size;

void main() {
  float age = u_time - a_life.x;
  float tau = age / a_life.y;
  if (tau < 0.0 || tau > 1.0 || a_alpha <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
  float rest = (1.0 - tau) * a_life.y; // seconds until it lands
  vec2 xy = a_pos.xy - a_move.xy * rest;
  float w = a_move.w * 6.2832 + age * (1.6 + fract(a_move.w * 7.0) * 1.8);
  xy += a_move.z * vec2(sin(w), cos(w * 0.77 + 1.3)); // tumbling, wandering
  float z = a_pos.z + a_life.z * (1.0 - tau) + a_move.z * 0.4 * sin(w * 1.3);
  vec4 p = vec4(u_ref + xy * u_k, z, 1.0);
  vec4 clip = u_mvp * p;
  float depth = -(u_view * p).z;
  float size = clamp(a_pos.w * u_unit * u_px / max(depth, 0.05), u_min, u_max);
  float fade = smoothstep(0.0, 0.14, tau) * (1.0 - smoothstep(0.86, 1.0, tau));
  v_alpha = u_alpha * a_alpha * fade;
  v_size = size;
  gl_PointSize = size + 2.0; // room for the shade around it
  // No depth test here, so no near or far plane either: a flake a metre from the eye is kept
  // (the map's own near plane sits tens of metres out).
  gl_Position = depth <= 0.05 || clip.w <= 0.0 ? vec4(2.0, 2.0, 2.0, 1.0) : vec4(clip.xy, 0.0, clip.w);
}
`

const FRAG = `
precision mediump float;
varying float v_alpha;
varying float v_size;
uniform vec3 u_color;
uniform vec3 u_shade;
uniform float u_shadeA;
void main() {
  float r = length(gl_PointCoord * 2.0 - 1.0) * (v_size + 2.0) / max(v_size, 1.0); // in the flake's radii
  // Near and large it is out of focus: a soft blur. Far and fine, a crisp pale point.
  float big = smoothstep(6.0, 22.0, v_size);
  float core = (1.0 - smoothstep(mix(0.5, 0.05, big), 1.05, r)) * mix(1.0, 0.8, big);
  float ring = (1.0 - smoothstep(1.0, 1.0 + 2.0 / max(v_size, 1.0), r)) - core;
  float a = v_alpha * core;
  // The shade grows with the flake: a fine far flake is a pale point, a near one a soft disc
  // with a faint rim that keeps it on a pale map.
  float s = v_alpha * u_shadeA * smoothstep(2.0, 5.0, v_size) * (1.0 - big) * max(ring, 0.0);
  gl_FragColor = vec4(u_color * a + u_shade * s, a + s);
}
`

const UNIFORMS = ["u_mvp", "u_view", "u_ref", "u_k", "u_time", "u_px", "u_unit", "u_min", "u_max", "u_alpha", "u_color", "u_shade", "u_shadeA"] as const

// What the flakes look like under the moment's light.
export type SnowLook = {
  color: [number, number, number]
  shade: [number, number, number] // the faint rim that lets a flake read on a pale map
  shadeA: number
  alpha: number
}

export const DAY_LOOK: SnowLook = { color: [1, 1, 1], shade: [0.27, 0.33, 0.42], shadeA: 0.5, alpha: 0.92 }
export const NIGHT_LOOK: SnowLook = { color: [0.9, 0.93, 0.98], shade: [0.05, 0.07, 0.11], shadeA: 0.35, alpha: 0.78 }

type Snowfall = { mask: SnowMask; look: SnowLook; terrain: number } // terrain: the 3D ground's exaggeration, 0 flat

// -- the map's mercator ----------------------------------------------------------------------------

const C = 2 * Math.PI * 6371008.8
const mercX = (lon: number) => (lon + 180) / 360
const mercY = (lat: number) => (1 - Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) / 2
const lonOf = (mx: number) => mx * 360 - 180
const latOf = (my: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) * 180) / Math.PI
const metreUnits = (lat: number) => 1 / (C * Math.cos((lat * Math.PI) / 180))
const REF_M = [mercX(REF[0]), mercY(REF[1])]
const REF_S = metreUnits(REF[1])

type Frame = {
  cam: Camera
  inv: Mat4
  eye: [number, number, number] // the camera, local metres
  rot: number[] // view to local directions (3x3, columns)
  pxScale: number // pixels a metre at a metre's distance
  rect: [number, number, number, number] | null // the snow's box on screen (ndc), where flakes are born
  tries: number // points of the box tried for each flake: more where little of it snows
  plane: number // the height flakes are followed down to (local metres)
  active: number // how many flakes may be alive
  near: number // the share born around the eye
  eyeGround: number
  now: number // the flakes' clock, s
}

export class SnowOverlay {
  canvas = document.createElement("canvas")
  private gl: WebGLRenderingContext | null = null
  private prog: WebGLProgram | null = null
  private buf: WebGLBuffer | null = null
  private loc: Partial<Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>> = {}
  private data = new Float32Array(MAX_FLAKES * STRIDE)
  private snow: Snowfall | null = null
  private camera: Camera | null = null
  private raf = 0
  private still = false
  private start = performance.now()
  private cursor = 0
  private filled = false
  private lastFill = { lon: 0, lat: 0, dist: 0, pitch: 0, bearing: 0, at: 0, mask: null as SnowMask | null }
  private dirty: [number, number][] = []
  private plane = { mask: null as SnowMask | null, ground: 0, share: 0 }
  quality = 1 // the share of flakes a slow machine draws
  frames: number[] = [] // the last frame intervals, ms, for the quality fallback
  private last = 0
  bearing = 0
  pitch = 0

  constructor() {
    this.canvas.className = "weather-snow"
    this.canvas.setAttribute("aria-hidden", "true")
    Object.assign(this.canvas.style, { position: "absolute", inset: "0", width: "100%", height: "100%", pointerEvents: "none", display: "none" })
    // A lost context (a GPU reset, the laptop waking) takes the program with it: build it again.
    this.canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); this.stop(); this.gl = null; this.prog = null; this.buf = null })
    this.canvas.addEventListener("webglcontextrestored", () => { this.filled = false; this.set(this.snow, !this.still) })
  }

  // Over the map's canvas, under the rain's and the lightning's, and under the markers.
  attach(mapCanvas: HTMLCanvasElement) {
    if (this.canvas.isConnected) return
    mapCanvas.after(this.canvas)
  }

  private init() {
    if (this.gl) return true
    const gl = this.canvas.getContext("webgl", { premultipliedAlpha: true, alpha: true, antialias: false })
    if (!gl || gl.isContextLost()) return false
    try {
      this.prog = program(gl, VERT, FRAG)
    } catch (e) {
      console.error(e)
      return false
    }
    this.gl = gl
    for (const u of UNIFORMS) this.loc[u] = gl.getUniformLocation(this.prog, u)
    this.buf = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf)
    gl.bufferData(gl.ARRAY_BUFFER, this.data, gl.DYNAMIC_DRAW)
    const attr = (name: string, size: number, offset: number) => {
      const l = gl.getAttribLocation(this.prog!, name)
      gl.enableVertexAttribArray(l)
      gl.vertexAttribPointer(l, size, gl.FLOAT, false, STRIDE * 4, offset * 4)
    }
    attr("a_pos", 4, 0)
    attr("a_life", 4, 4)
    attr("a_move", 4, 8)
    attr("a_alpha", 1, 12)
    this.filled = false
    return true
  }

  // Where snow falls and how it looks (null: none), and whether it may move. A new mask lets
  // the flakes move over to it as each is reborn; none lets them finish their fall.
  set(snow: Snowfall | null, moving: boolean) {
    const had = this.snow
    this.snow = snow
    const wasStill = this.still
    this.still = !moving
    if (!snow && !had) { this.hide(); return }
    if (!this.init()) { this.hide(); return }
    this.canvas.style.display = "block"
    if (!snow) {
      if (this.still) this.hide()
      else this.ensureLoop()
      return
    }
    if (!had || wasStill !== this.still || snow.terrain !== had.terrain) this.filled = false
    if (this.still) { this.stop(); this.drawNow() } else this.ensureLoop()
  }

  get showing() {
    return this.canvas.style.display !== "none"
  }

  private hide() {
    this.stop()
    this.canvas.style.display = "none"
    this.filled = false
  }

  // The map moved: the flakes' camera with it (a still frame is drawn again).
  setCamera(c: Camera, bearing: number, pitch: number) {
    this.camera = c
    this.bearing = bearing
    this.pitch = pitch
    if (this.snow && this.still) this.drawNow()
  }

  private ensureLoop() {
    if (this.raf) return
    this.frames = []
    this.last = 0
    this.loop()
  }

  private loop = () => {
    this.raf = requestAnimationFrame((t) => {
      if (this.last && !document.hidden) {
        this.frames.push(t - this.last)
        if (this.frames.length > 120) this.frames.shift()
      }
      this.last = t
      const alive = this.step(t)
      if (!alive) { this.hide(); return }
      if (this.raf) this.loop()
    })
  }

  private stop() {
    cancelAnimationFrame(this.raf)
    this.raf = 0
    this.last = 0
  }

  private drawNow() {
    this.step(performance.now())
  }

  // -- a frame -------------------------------------------------------------------------------------

  private frameOf(cam: Camera, w: number, h: number): Frame | null {
    const inv = invert(cam.view)
    if (!inv) return null
    const e = apply(inv, 0, 0, 0, 1)
    const eye: [number, number, number] = [e[0] / e[3], e[1] / e[3], e[2] / e[3]]
    const rot = [inv[0], inv[1], inv[2], inv[4], inv[5], inv[6], inv[8], inv[9], inv[10]]
    const pxScale = (cam.proj[5] * h) / 2
    const snow = this.snow
    let rect: Frame["rect"] = null
    let plane = 0
    let eyeGround = 0
    let near = 0
    let active = 0
    let tries = 4
    if (snow) {
      plane = this.groundPlane(snow) * (snow.terrain || 0)
      const share = this.plane.share
      rect = this.screenRect(cam, snow.mask, plane)
      if (rect && share > 0) {
        // As many as the snowing part of the view needs (a pale veil from afar), at least a few.
        const area = ((rect[2] - rect[0]) * (rect[3] - rect[1]) * w * h) / 4 / (window.devicePixelRatio || 1) ** 2
        active = Math.min(MAX_FLAKES, Math.max(60, area * share * DENSITY)) * this.quality
        tries = Math.min(60, Math.max(4, Math.ceil(3 / Math.max(share, 0.02))))
      }
      // The eye in the snowfall: low over snowing ground.
      const ll = this.lonLat(cam, eye[0], eye[1])
      const s = sampleMask(snow.mask, ll[0], ll[1])
      if (s) {
        eyeGround = s.ground * (snow.terrain || 0)
        const high = eye[2] - eyeGround
        if (flakeShare(s) > 0 && high < 900) {
          near = 0.35 * (1 - Math.max(0, (high - 300) / 600))
          active = Math.max(active, MAX_FLAKES * 0.35 * this.quality)
        }
      }
    }
    return { cam, inv, eye, rot, pxScale, rect, tries, plane, active, near, eyeGround, now: 0 }
  }

  // The median height of the snowing ground, which flakes are followed down to when the 3D
  // ground is raised, and the share of the mask's box that keeps flakes.
  private groundPlane(snow: Snowfall) {
    if (this.plane.mask === snow.mask) return this.plane.ground
    const g: number[] = []
    const m = snow.mask
    let kept = 0
    for (let i = 0; i < m.nx * m.ny; i++) {
      const s = { rate: m.rate_cm_h_x100[i] / 100, above: m.above_m[i], ground: m.ground_m[i], u: 0, v: 0 }
      const k = flakeShare(s)
      kept += k
      if (k > 0) g.push(m.ground_m[i])
    }
    g.sort((a, b) => a - b)
    this.plane = { mask: m, ground: g.length ? g[Math.floor(g.length / 2)] : 0, share: kept / Math.max(1, m.nx * m.ny) }
    return this.plane.ground
  }

  // The snow's box as the camera sees it, in normalised screen coordinates, or null off screen.
  private screenRect(cam: Camera, m: SnowMask, plane: number): Frame["rect"] {
    const [w, s, e, n] = m.bbox
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
    let behind = false
    for (const [lon, lat] of [[w, s], [e, s], [w, n], [e, n], [(w + e) / 2, s], [(w + e) / 2, n], [w, (s + n) / 2], [e, (s + n) / 2]]) {
      for (const z of [plane, plane + 400]) {
        const l = this.local(cam, lon, lat)
        const v = apply(cam.view, l[0], l[1], z, 1)
        const c = apply(cam.proj, v[0], v[1], v[2], v[3])
        if (c[3] <= 1e-6) { behind = true; continue }
        const x = c[0] / c[3], y = c[1] / c[3]
        x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y)
      }
    }
    if (behind) return [-1.05, -1.05, 1.05, 1.05] // the box reaches behind the eye: the whole view
    const r: [number, number, number, number] = [Math.max(x0, -1.05), Math.max(y0, -1.05), Math.min(x1, 1.05), Math.min(y1, 1.05)]
    return r[0] < r[2] && r[1] < r[3] ? r : null
  }

  private local(cam: Camera, lon: number, lat: number): [number, number] {
    const [ox, oy, s] = cam.origin
    return [(mercX(lon) - ox) / s, -(mercY(lat) - oy) / s]
  }

  private lonLat(cam: Camera, x: number, y: number): [number, number] {
    const [ox, oy, s] = cam.origin
    return [lonOf(ox + x * s), latOf(oy - y * s)]
  }

  // A point of the screen followed down to the ground plane, or null if the ray goes up.
  private hit(f: Frame, nx: number, ny: number): [number, number, number] | null {
    const P = f.cam.proj
    const dx = (nx + P[8]) / P[0], dy = (ny + P[9]) / P[5]
    const r = f.rot
    const d = [r[0] * dx + r[3] * dy - r[6], r[1] * dx + r[4] * dy - r[7], r[2] * dx + r[5] * dy - r[8]]
    if (d[2] > -1e-4) return null
    const t = (f.plane - f.eye[2]) / d[2]
    if (t <= 0) return null
    return [f.eye[0] + d[0] * t, f.eye[1] + d[1] * t, t * Math.hypot(d[0], d[1], d[2])]
  }

  // -- birth -----------------------------------------------------------------------------------------

  private born(i: number, f: Frame, t0: number) {
    const o = i * STRIDE
    const d = this.data
    d[o + 12] = 0 // dead unless placed
    d[o + 4] = t0
    d[o + 5] = LIFE_S
    const snow = this.snow
    if (!snow || !f.rect) return
    // Only as many as the view needs: the rest wait this life out.
    if (Math.random() * MAX_FLAKES >= f.active) return
    if (f.near > 0 && Math.random() < f.near / Math.max(f.active / MAX_FLAKES, f.near)) {
      if (this.bornNear(o, f, snow)) return
    }
    const [x0, y0, x1, y1] = f.rect
    for (let tries = 0; tries < f.tries; tries++) {
      const p = this.hit(f, x0 + Math.random() * (x1 - x0), y0 + Math.random() * (y1 - y0))
      if (!p) continue
      const ll = this.lonLat(f.cam, p[0], p[1])
      const s = sampleMask(snow.mask, ll[0], ll[1])
      if (!s || Math.random() >= flakeShare(s)) continue
      const u = p[2] / f.pxScale // metres a pixel at its distance
      const sigma = Math.max(1, u * 14) // quickened so a far fall still moves
      const fall = (0.8 + Math.random() * 0.4) * sigma
      let vx = s.u * 0.45 * sigma, vy = s.v * 0.45 * sigma
      const cap = (36 * u) / LIFE_S // no more than about 36 px of drift a life
      const sp = Math.hypot(vx, vy)
      if (sp > cap) { vx *= cap / sp; vy *= cap / sp }
      // Born over snow too, or it falls straight down.
      const back = this.lonLat(f.cam, p[0] - vx * LIFE_S, p[1] - vy * LIFE_S)
      if (flakeShare(sampleMask(snow.mask, back[0], back[1])) <= 0) { vx = 0; vy = 0 }
      this.write(o, ll, s.ground * snow.terrain, Math.max(0.008 + Math.random() * 0.01, u * (1.05 + Math.random() * 0.75)),
        t0, fall * LIFE_S, 0, vx, vy, Math.max(0.1, u * (1.2 + Math.random() * 2.2)), 0.55 + Math.random() * 0.45)
      return
    }
  }

  // Around the eye, between it and the ground: large, soft, falling past.
  private bornNear(o: number, f: Frame, snow: Snowfall) {
    const high = Math.max(2, f.eye[2] - f.eyeGround)
    const reach = Math.min(160, Math.max(7, high * 2.5))
    const P = f.cam.proj
    const nx = (Math.random() * 2 - 1) * 1.15, ny = (Math.random() * 2 - 1) * 1.15
    const dx = (nx + P[8]) / P[0], dy = (ny + P[9]) / P[5]
    const r = f.rot
    const dir = [r[0] * dx + r[3] * dy - r[6], r[1] * dx + r[4] * dy - r[7], r[2] * dx + r[5] * dy - r[8]]
    const len = Math.hypot(dir[0], dir[1], dir[2])
    // A few within arm's reach (large and soft), most further off.
    const pick = Math.random()
    const dist = pick < 0.05 ? 0.8 * 5 ** (pick / 0.05) : 4 + (reach - 4) * ((pick - 0.05) / 0.95) ** 1.3
    const p = [f.eye[0] + (dir[0] / len) * dist, f.eye[1] + (dir[1] / len) * dist, f.eye[2] + (dir[2] / len) * dist]
    const ll = this.lonLat(f.cam, p[0], p[1])
    const s = sampleMask(snow.mask, ll[0], ll[1])
    if (!s || flakeShare(s) <= 0) return false
    const ground = s.ground * snow.terrain
    // It passes the point a moment after it is born (once it has faded in), so it is seen there,
    // falling at a flake's own speed and carried gently by the wind.
    const t0 = this.data[o + 4]
    const pass = Math.min(0.85, Math.max(0, (f.now - t0) / LIFE_S) + 0.22)
    const rest = (1 - pass) * LIFE_S
    const vx = s.u * 0.3, vy = s.v * 0.3
    let fall = (0.7 + Math.random() * 0.4) * LIFE_S
    if (p[2] - fall * (1 - pass) < ground) fall = Math.max(0.5, (p[2] - ground) / (1 - pass))
    const land = this.lonLat(f.cam, p[0] + vx * rest, p[1] + vy * rest)
    this.write(o, land, p[2] - fall * (1 - pass), 0.012 + Math.random() * 0.02, t0, fall, 1,
      vx, vy, 0.12 + Math.random() * 0.3, 0.5 + Math.random() * 0.4)
    return true
  }

  private write(o: number, ll: [number, number], landZ: number, size: number, t0: number, fall: number, nearEye: number,
    vx: number, vy: number, wander: number, alpha: number) {
    const d = this.data
    d[o] = (mercX(ll[0]) - REF_M[0]) / REF_S
    d[o + 1] = -(mercY(ll[1]) - REF_M[1]) / REF_S
    d[o + 2] = landZ
    d[o + 3] = size
    d[o + 4] = t0
    d[o + 5] = LIFE_S
    d[o + 6] = fall
    d[o + 7] = nearEye
    d[o + 8] = vx
    d[o + 9] = vy
    d[o + 10] = wander
    d[o + 11] = Math.random()
    d[o + 12] = alpha
  }

  // Every flake again for this camera, at staggered points of their lives (the first frame, a
  // still frame, or after the camera jumped).
  private fill(f: Frame, now: number) {
    // Oldest first, so the ring is reborn in order from its start.
    for (let i = 0; i < MAX_FLAKES; i++) this.born(i, f, now - LIFE_S * (1 - (i + Math.random() * 0.999) / MAX_FLAKES))
    this.cursor = 0
    this.dirty = [[0, MAX_FLAKES]]
    this.filled = true
    const c = this.cameraKey()
    this.lastFill = { ...c, at: now, mask: this.snow?.mask ?? null }
  }

  private cameraKey() {
    const cam = this.camera!
    const [ox, oy] = cam.origin
    return { lon: lonOf(ox), lat: latOf(oy), dist: cam.dist, pitch: this.pitch, bearing: this.bearing }
  }

  // Whether the camera has moved far enough that the flakes belong to another view.
  private jumped(now: number) {
    const c = this.cameraKey()
    const l = this.lastFill
    if (now - l.at < 0.3) return false
    const metres = Math.hypot((c.lat - l.lat) * 111200, (c.lon - l.lon) * 111200 * Math.cos((c.lat * Math.PI) / 180))
    const turn = Math.abs(((c.bearing - l.bearing + 540) % 360) - 180)
    return metres > 0.3 * Math.max(l.dist, 1) || c.dist / Math.max(l.dist, 1) > 1.5 || c.dist / Math.max(l.dist, 1) < 0.67 ||
      Math.abs(c.pitch - l.pitch) > 15 || turn > 30
  }

  // One frame: flakes whose life ended are born again for this view, then all are drawn.
  // Returns whether any snow is left to draw.
  private step(t: number): boolean {
    const gl = this.gl, cam = this.camera
    if (!gl || !this.prog || !this.buf) return false
    if (!cam) return !!this.snow
    const dpr = Math.min(window.devicePixelRatio || 1, this.quality < 1 ? 1 : 1.5)
    const w = Math.round(this.canvas.clientWidth * dpr), h = Math.round(this.canvas.clientHeight * dpr)
    if (!w || !h) return !!this.snow
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h }
    const f = this.frameOf(cam, w, h)
    if (!f) return !!this.snow
    const now = this.still ? STILL_T + LIFE_S : (t - this.start) / 1000
    f.now = now
    if (this.snow && (!this.filled || this.jumped(now))) this.fill(f, now)
    else if (!this.still) {
      // Reborn in order: the ring's flakes are staggered by birth.
      let n = 0
      const first = this.cursor
      while (n < MAX_FLAKES && this.data[this.cursor * STRIDE + 4] + LIFE_S <= now) {
        this.born(this.cursor, f, now)
        this.cursor = (this.cursor + 1) % MAX_FLAKES
        n++
      }
      if (n) {
        if (first + n <= MAX_FLAKES) this.dirty.push([first, first + n])
        else this.dirty.push([first, MAX_FLAKES], [0, first + n - MAX_FLAKES])
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf)
    for (const [a, b] of this.dirty) gl.bufferSubData(gl.ARRAY_BUFFER, a * STRIDE * 4, this.data.subarray(a * STRIDE, b * STRIDE))
    this.dirty = []
    gl.viewport(0, 0, w, h)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    const look = this.snow?.look ?? DAY_LOOK
    const [ox, oy, s] = cam.origin
    const mvp = multiply(cam.proj, cam.view)
    gl.useProgram(this.prog)
    const L = this.loc
    gl.uniformMatrix4fv(L.u_mvp!, false, new Float32Array(mvp))
    gl.uniformMatrix4fv(L.u_view!, false, new Float32Array(cam.view))
    gl.uniform2f(L.u_ref!, (REF_M[0] - ox) / s, -(REF_M[1] - oy) / s)
    gl.uniform1f(L.u_k!, REF_S / s)
    gl.uniform1f(L.u_time!, now)
    gl.uniform1f(L.u_px!, f.pxScale)
    gl.uniform1f(L.u_unit!, Math.hypot(cam.view[0], cam.view[1], cam.view[2]))
    gl.uniform1f(L.u_min!, 1.4 * dpr)
    gl.uniform1f(L.u_max!, 34 * dpr)
    gl.uniform1f(L.u_alpha!, look.alpha * (this.still ? 0.9 : 1))
    gl.uniform3f(L.u_color!, ...look.color)
    gl.uniform3f(L.u_shade!, ...look.shade)
    gl.uniform1f(L.u_shadeA!, look.shadeA)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.drawArrays(gl.POINTS, 0, MAX_FLAKES)
    if (this.snow) return true
    // No snow any more: the flakes already falling finish their fall.
    return now - this.lastFill.at < LIFE_S && this.anyAlive(now)
  }

  private anyAlive(now: number) {
    for (let i = 0; i < MAX_FLAKES; i++) {
      const o = i * STRIDE
      if (this.data[o + 12] > 0 && this.data[o + 4] + LIFE_S > now) return true
    }
    return false
  }

  // For a browser check: how many flakes are alive now, and how many near the eye.
  census() {
    const now = (performance.now() - this.start) / 1000
    let alive = 0, near = 0
    for (let i = 0; i < MAX_FLAKES; i++) {
      const o = i * STRIDE
      if (this.data[o + 12] > 0 && (this.still || (this.data[o + 4] <= now && this.data[o + 4] + LIFE_S > now))) {
        alive++
        if (this.data[o + 7] > 0) near++
      }
    }
    return { alive, near, showing: this.showing, still: this.still, quality: this.quality }
  }
}

