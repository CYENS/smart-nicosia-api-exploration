/* Motion over the forecast's colour field: GPU particles in hand written WebGL2 on a MapLibre
   custom layer, with no new page dependency. One class draws both the wind's streamlines (white
   lines leaving short fading trails) and the waves' ticks (short dashes drifting along the way the
   waves travel); lib/forecast/motion/ registers them as overlays of the Weather workspace.

   - State: per particle its position, the position a frame before, its age, its life and the
     speed it last saw, in two buffers updated in turn by transform feedback (no float render
     target needed). Positions are in the forecast box's own Web Mercator square (0 to 1 across the
     box), so they stay put on the map through pans and zooms and keep float precision to well
     under a pixel at zoom 14.
   - Advection: u and v read bilinearly from the frames either side of the clock's moment and
     mixed by how far along it is (the index glides, so crossing a frame or a day never jumps).
     The step is in screen pixels, a + b * speed a second, so motion reads the same at every zoom
     (motion says which way and how fast; the colour says how much). Waves move at a speed from
     their period instead (deep water phase speed, 1.56 * T m/s), over the sea only.
   - Respawn: past its life (randomised), at random now and then, outside the view or where the
     model has nothing, at a random point of the visible part of the box: the density stays the
     same on screen.
   - Trails: each frame's segment is drawn into a trail texture at CSS resolution that is faded
     and reprojected first, so a pan or a zoom carries the trails with the map rather than wiping
     them (a homography between the two frames' cameras on the map's plane).
   - Cost: the count goes by screen area (lib/forecast/motion/count.ts) under a frame rate
     governor; the update is one pass of points, the trails two full screen passes at CSS
     resolution; nothing runs while paused (no data, zoom 14 and over, a hidden tab).

   GL state: everything happens inside MapLibre's frame (prerender for the update and the trails,
   render for the composite and the ticks), and every binding this layer makes is put back to
   none before it returns (MapLibre marks its own cached state dirty around custom layers). */
import type { CustomLayerInterface, CustomRenderMethodInput, Map as MlMap } from "maplibre-gl"

import type { Domain } from "@/lib/forecast/catalog"
import { governor, motionOpacity, observe, particleCount, particleTarget, restart, type CountRule, type Governor } from "@/lib/forecast/motion/count"
import { positionAt, type FramePosition } from "@/lib/forecast/time"

// One variable's frames, as the overlay context gives them (lib/forecast/overlays.ts).
export type FlowField = {
  key: string // variable, model and run
  domain: Domain
  times: number[]
  offset: number
  scale: number // value = offset + scale * byte
  frame: (i: number) => Uint8ClampedArray | null
}

export type FlowSource = {
  key: string
  vector: FlowField // u and v (east and north, toward), coverage in blue
  speed: FlowField | null // a scalar that sets the speed instead of the vector's length (the waves' period)
  position: () => FramePosition | null // the vector's frames either side of the clock's moment
}

export type FlowLook = {
  mode: "trails" | "ticks"
  count: CountRule
  speed: [number, number, number] // CSS px a second: min(a + b * s, cap)
  life: [number, number] // seconds
  drop: number // chance a second of an early respawn
  fade: [number, number] // seconds to fade in and out over a life
  trail: number // seconds for a trail to fade to a tenth (trails)
  tick: [number, number] // length and width, CSS px (ticks)
  alpha: [number, number] // from slow to fast
  alphaSpeed: [number, number] // the speeds alpha goes between
  sea: boolean // only over the sea (the land mask)
}

export type ParticleStats = {
  id: string
  active: boolean
  count: number
  target: number
  cap: number
  frozen: boolean
  medianMs: number | null
  frames: number
  index: number | null // the frame index the flow reads (a + w), eased
  trail: [number, number] | null
}

// What this module holds on the GPU right now, for a browser check that leaving the workspace
// frees everything.
export const liveGl = { textures: 0, buffers: 0, programs: 0, vaos: 0, framebuffers: 0, feedbacks: 0 }

const STRIDE = 7 * 4 // pos.xy prev.xy, age life speed

const UPDATE_VS = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;
layout(location = 0) in vec4 a_state;
layout(location = 1) in vec3 a_meta;
out vec4 o_state;
out vec3 o_meta;
uniform sampler2DArray u_vec;
uniform sampler2DArray u_spd;
uniform sampler2D u_land;
uniform vec3 u_time;       // frame a, frame b, mix
uniform vec2 u_unscale;    // the vector's offset, scale
uniform vec2 u_spdUnscale; // the speed scalar's offset, scale
uniform float u_hasSpd;
uniform vec4 u_merc;       // the box in Web Mercator: west x, north y, east x, south y
uniform vec4 u_bbox;       // the cell centres: west, south, east, north
uniform vec2 u_size;       // nx, ny
uniform float u_north;     // 1: the first row is the north edge
uniform vec2 u_fine;       // the land mask's lattice
uniform float u_hasLand;
uniform float u_sea;
uniform vec4 u_spawn;      // where particles are born (the box's visible part)
uniform vec4 u_keep;       // where they may live (a little wider)
uniform float u_dt;
uniform vec2 u_pxToBox;    // box units a CSS pixel
uniform vec3 u_speed;      // px a second: min(a + b * s, cap)
uniform vec2 u_life;
uniform float u_drop;
uniform uint u_frame;
const float PI = 3.141592653589793;

uint hash(uint x) {
  x ^= x >> 16u; x *= 0x7feb352du;
  x ^= x >> 15u; x *= 0x846ca68bu;
  x ^= x >> 16u;
  return x;
}
float rnd(inout uint s) { s = hash(s); return float(s >> 8u) / 16777216.0; }

vec2 lonLat(vec2 p) {
  float mx = mix(u_merc.x, u_merc.z, p.x);
  float my = mix(u_merc.y, u_merc.w, p.y);
  return vec2(mx * 360.0 - 180.0, degrees(atan(sinh(PI * (1.0 - 2.0 * my)))));
}

vec2 gridUV(vec2 ll) {
  float gx = (ll.x - u_bbox.x) / (u_bbox.z - u_bbox.x) * (u_size.x - 1.0);
  float gyN = (u_bbox.w - ll.y) / (u_bbox.w - u_bbox.y) * (u_size.y - 1.0);
  float gy = u_north > 0.5 ? gyN : (u_size.y - 1.0 - gyN);
  return (vec2(gx, gy) + 0.5) / u_size;
}

vec2 fineUV(vec2 ll) {
  vec2 b = vec2((ll.x - u_bbox.x) / (u_bbox.z - u_bbox.x), (u_bbox.w - ll.y) / (u_bbox.w - u_bbox.y));
  return (b * (u_fine - 1.0) + 0.5) / u_fine;
}

void main() {
  vec2 pos = a_state.xy;
  float age = a_meta.x, life = a_meta.y;
  uint seed = hash(uint(gl_VertexID) ^ hash(u_frame + 0x9e3779b9u));
  vec2 ll = lonLat(pos);
  vec2 uv = gridUV(ll);
  vec4 sa = texture(u_vec, vec3(uv, u_time.x));
  vec4 sb = texture(u_vec, vec3(uv, u_time.y));
  vec2 v = mix(u_unscale.x + u_unscale.y * 255.0 * sa.rg, u_unscale.x + u_unscale.y * 255.0 * sb.rg, u_time.z);
  float cover = mix(sa.b, sb.b, u_time.z);
  float len = length(v);
  float s = len;
  if (u_hasSpd > 0.5) {
    float ta = texture(u_spd, vec3(uv, u_time.x)).r, tb = texture(u_spd, vec3(uv, u_time.y)).r;
    s = 1.56 * (u_spdUnscale.x + u_spdUnscale.y * 255.0 * mix(ta, tb, u_time.z));
  }
  float land = u_hasLand > 0.5 ? texture(u_land, fineUV(ll)).r : 0.0;
  bool ok = life > 0.0 && cover > 0.5 && (u_sea < 0.5 || land < 0.5);
  vec2 dir = len > 1e-4 ? v / len : vec2(0.0);
  float px = min(u_speed.x + u_speed.y * s, u_speed.z);
  // East is +x in the box, north is -y.
  vec2 next = pos + vec2(dir.x, -dir.y) * px * u_dt * u_pxToBox;
  age += u_dt;
  bool outside = any(lessThan(next, u_keep.xy)) || any(greaterThan(next, u_keep.zw));
  bool dropped = rnd(seed) < u_drop * u_dt;
  if (!ok || age >= life || outside || dropped) {
    vec2 at = mix(u_spawn.xy, u_spawn.zw, vec2(rnd(seed), rnd(seed)));
    float l = mix(u_life.x, u_life.y, rnd(seed));
    // The very first time, spread the ages so the particles don't all live and die together.
    o_state = vec4(at, at);
    o_meta = vec3(life > 0.0 ? 0.0 : rnd(seed) * l, l, 0.0);
    return;
  }
  o_state = vec4(next, pos);
  o_meta = vec3(age, life, s);
}`

const UPDATE_FS = `#version 300 es
precision highp float;
out vec4 c;
void main() { c = vec4(0.0); }`

const ALPHA = `
uniform vec2 u_alpha;
uniform vec2 u_alphaSpeed;
uniform vec2 u_fade;
float alphaOf(vec3 m, bool moved) {
  float a = mix(u_alpha.x, u_alpha.y, smoothstep(u_alphaSpeed.x, u_alphaSpeed.y, m.z));
  a *= smoothstep(0.0, u_fade.x, m.x) * (1.0 - smoothstep(m.y - u_fade.y, m.y, m.x));
  return moved ? a : 0.0;
}`

const LINES_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec4 i_state;
layout(location = 1) in vec3 i_meta;
uniform mat4 u_matrix;
${ALPHA}
out float v_alpha;
void main() {
  vec2 p = gl_VertexID == 0 ? i_state.zw : i_state.xy;
  gl_Position = u_matrix * vec4(p, 0.0, 1.0);
  v_alpha = alphaOf(i_meta, i_state.xy != i_state.zw);
}`

const LINES_FS = `#version 300 es
precision highp float;
uniform vec3 u_ink;
in float v_alpha;
out vec4 c;
void main() { c = vec4(u_ink * v_alpha, v_alpha); }`

const TICKS_VS = `#version 300 es
precision highp float;
layout(location = 0) in vec4 i_state;
layout(location = 1) in vec3 i_meta;
uniform mat4 u_matrix;
uniform vec2 u_viewport;   // device pixels
uniform vec2 u_tick;       // length, width (device pixels)
${ALPHA}
out float v_alpha;
out float v_across;
out float v_along;
void main() {
  vec4 a = u_matrix * vec4(i_state.zw, 0.0, 1.0);
  vec4 b = u_matrix * vec4(i_state.xy, 0.0, 1.0);
  vec2 h = 0.5 * u_viewport;
  vec2 d = b.xy / b.w * h - a.xy / a.w * h;
  float l = length(d);
  vec2 dir = l > 1e-6 ? d / l : vec2(0.0, 1.0);
  vec2 n = vec2(-dir.y, dir.x);
  int k = gl_VertexID;
  float along = (k == 1 || k == 3) ? 0.5 : -0.5;
  float across = k >= 2 ? 0.5 : -0.5;
  float wide = u_tick.y + 1.5;
  vec2 c = b.xy / b.w * h + dir * along * u_tick.x + n * across * wide;
  gl_Position = vec4(c / h * b.w, b.z, b.w);
  v_across = across * wide;
  v_along = along + 0.5;
  v_alpha = alphaOf(i_meta, l > 1e-6);
}`

const TICKS_FS = `#version 300 es
precision highp float;
uniform vec3 u_ink;
uniform vec2 u_tick;
uniform float u_opacity;
in float v_alpha;
in float v_across;
in float v_along;
out vec4 c;
void main() {
  float cover = clamp(u_tick.y * 0.5 + 0.5 - abs(v_across), 0.0, 1.0);
  float a = v_alpha * cover * mix(0.45, 1.0, v_along) * u_opacity;
  c = vec4(u_ink * a, a);
}`

const TRI_VS = `#version 300 es
layout(location = 0) in vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }`

// The last frame's trails, faded and carried to where the map is now.
const FADE_FS = `#version 300 es
precision highp float;
uniform sampler2D u_prev;
uniform mat3 u_h;      // this frame's clip space to the last frame's, on the map's plane
uniform vec2 u_size;
uniform float u_keep;
out vec4 c;
void main() {
  vec2 ndc = gl_FragCoord.xy / u_size * 2.0 - 1.0;
  vec3 q = u_h * vec3(ndc, 1.0);
  if (q.z <= 0.0) { c = vec4(0.0); return; }
  vec2 uv = q.xy / q.z * 0.5 + 0.5;
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) { c = vec4(0.0); return; }
  // Less half a step of the 8 bit texture each frame, so faint trails always reach nothing.
  c = max(texture(u_prev, uv) * u_keep - vec4(0.5 / 255.0), vec4(0.0));
}`

const COMPOSITE_FS = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform vec2 u_screen;
uniform float u_opacity;
out vec4 c;
void main() { c = texture(u_tex, gl_FragCoord.xy / u_screen) * u_opacity; }`

type Program = { prog: WebGLProgram; loc: Record<string, WebGLUniformLocation | null> }
type ArrayTex = { key: string; tex: WebGLTexture; depth: number; uploaded: Uint8Array; all: boolean }
type Target = { tex: WebGLTexture; fbo: WebGLFramebuffer }

function compile(gl: WebGL2RenderingContext, vs: string, fs: string, varyings?: string[]): WebGLProgram {
  const make = (type: number, src: string) => {
    const s = gl.createShader(type)!
    gl.shaderSource(s, src)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(s)
      gl.deleteShader(s)
      throw new Error(`forecast particles shader: ${log}`)
    }
    return s
  }
  const v = make(gl.VERTEX_SHADER, vs), f = make(gl.FRAGMENT_SHADER, fs)
  const p = gl.createProgram()!
  gl.attachShader(p, v)
  gl.attachShader(p, f)
  if (varyings) gl.transformFeedbackVaryings(p, varyings, gl.INTERLEAVED_ATTRIBS)
  gl.linkProgram(p)
  gl.deleteShader(v)
  gl.deleteShader(f)
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`forecast particles program: ${gl.getProgramInfoLog(p)}`)
  liveGl.programs++
  return p
}

function program(gl: WebGL2RenderingContext, vs: string, fs: string, varyings?: string[]): Program {
  const prog = compile(gl, vs, fs, varyings)
  const loc: Record<string, WebGLUniformLocation | null> = {}
  const n = gl.getProgramParameter(prog, gl.ACTIVE_UNIFORMS) as number
  for (let i = 0; i < n; i++) {
    const u = gl.getActiveUniform(prog, i)
    if (u) loc[u.name] = gl.getUniformLocation(prog, u.name)
  }
  return { prog, loc }
}

// Web Mercator x and y (0 to 1) of a longitude and latitude.
export function mercX(lon: number) {
  return (lon + 180) / 360
}
export function mercY(lat: number) {
  const s = Math.sin((lat * Math.PI) / 180)
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)
}

type Box = { x0: number; y0: number; x1: number; y1: number } // west x, north y, east x, south y

function boxOf(d: Domain): Box {
  return { x0: mercX(d.bbox[0]), y0: mercY(d.bbox[3]), x1: mercX(d.bbox[2]), y1: mercY(d.bbox[1]) }
}

// The 3 x 3 of a 4 x 4 (column major) that takes a point of the map's plane to clip space,
// row major.
function plane(m: ArrayLike<number>) {
  return [m[0], m[4], m[12], m[1], m[5], m[13], m[3], m[7], m[15]]
}

function inv3(a: number[]) {
  const [a0, a1, a2, a3, a4, a5, a6, a7, a8] = a
  const c0 = a4 * a8 - a5 * a7, c1 = a5 * a6 - a3 * a8, c2 = a3 * a7 - a4 * a6
  const det = a0 * c0 + a1 * c1 + a2 * c2
  if (!det) return null
  const k = 1 / det
  return [
    c0 * k, (a2 * a7 - a1 * a8) * k, (a1 * a5 - a2 * a4) * k,
    c1 * k, (a0 * a8 - a2 * a6) * k, (a2 * a3 - a0 * a5) * k,
    c2 * k, (a1 * a6 - a0 * a7) * k, (a0 * a4 - a1 * a3) * k,
  ]
}

function mul3(a: number[], b: number[]) {
  const o = new Array<number>(9)
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]
  return o
}

// This frame's clip space to the last frame's, through the map's plane, as a column major mat3.
export function reprojection(prev: ArrayLike<number>, next: ArrayLike<number>): Float32Array | null {
  const inv = inv3(plane(next))
  if (!inv) return null
  const h = mul3(plane(prev), inv)
  return new Float32Array([h[0], h[3], h[6], h[1], h[4], h[7], h[2], h[5], h[8]])
}

export class ParticleLayer implements CustomLayerInterface {
  id: string
  type = "custom" as const
  renderingMode = "2d" as const
  readonly look: FlowLook

  private map: MlMap | null = null
  private gl: WebGL2RenderingContext | null = null
  private progs: { update: Program; draw: Program; fade: Program | null; composite: Program | null } | null = null
  private bufs: WebGLBuffer[] = []
  private vaoUpdate: WebGLVertexArrayObject[] = []
  private vaoDraw: WebGLVertexArrayObject[] = []
  private vaoTri: WebGLVertexArrayObject | null = null
  private tri: WebGLBuffer | null = null
  private tf: WebGLTransformFeedback | null = null
  private cur = 0
  private vec: ArrayTex | null = null
  private spd: ArrayTex | null = null
  private blank2d: WebGLTexture | null = null
  private blankArray: WebGLTexture | null = null
  private land: WebGLTexture | null = null
  private landBmp: ImageBitmap | null = null
  private landFine: [number, number] = [1, 1]
  private landDirty = false
  private trails: Target[] = []
  private trailSize: [number, number] = [0, 0]
  private trailCur = 0
  private maxTexture = 0
  private lastMatrix: Float64Array | null = null
  private matrix32 = new Float32Array(16)

  private source: FlowSource | null = null
  private on = true
  private ink: [number, number, number] = [0.93, 0.95, 0.98]
  private shownIndex: number | null = null
  private last = 0
  private frameNo = 0
  private gov: Governor
  private active = false
  private count = 0
  private target = 0
  private zoomOpacity = 1
  private onVisible = () => { if (!document.hidden) this.map?.triggerRepaint() }
  failed: string | null = null

  constructor(id: string, look: FlowLook) {
    this.id = id
    this.look = look
    this.gov = governor(look.count.max)
  }

  onAdd(map: MlMap, gl: WebGLRenderingContext | WebGL2RenderingContext) {
    this.map = map
    if (!(typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext)) {
      this.failed = "webgl1"
      return
    }
    this.gl = gl
    document.addEventListener("visibilitychange", this.onVisible)
  }

  onRemove(_map: MlMap, glAny: WebGLRenderingContext | WebGL2RenderingContext) {
    document.removeEventListener("visibilitychange", this.onVisible)
    const gl = glAny as WebGL2RenderingContext
    if (this.gl === gl) this.release(gl)
    this.map = null
    this.gl = null
  }

  private release(gl: WebGL2RenderingContext) {
    const delTex = (t: WebGLTexture | null) => { if (t) { gl.deleteTexture(t); liveGl.textures-- } }
    if (this.progs) {
      for (const p of [this.progs.update, this.progs.draw, this.progs.fade, this.progs.composite]) if (p) { gl.deleteProgram(p.prog); liveGl.programs-- }
    }
    for (const b of [...this.bufs, this.tri]) if (b) { gl.deleteBuffer(b); liveGl.buffers-- }
    for (const v of [...this.vaoUpdate, ...this.vaoDraw, this.vaoTri]) if (v) { gl.deleteVertexArray(v); liveGl.vaos-- }
    if (this.tf) { gl.deleteTransformFeedback(this.tf); liveGl.feedbacks-- }
    delTex(this.vec?.tex ?? null)
    delTex(this.spd?.tex ?? null)
    delTex(this.blank2d)
    delTex(this.blankArray)
    delTex(this.land)
    for (const t of this.trails) { delTex(t.tex); gl.deleteFramebuffer(t.fbo); liveGl.framebuffers-- }
    this.progs = null
    this.bufs = []
    this.vaoUpdate = []
    this.vaoDraw = []
    this.vaoTri = this.tri = this.tf = null
    this.vec = this.spd = null
    this.blank2d = this.blankArray = this.land = null
    this.landDirty = !!this.landBmp
    this.trails = []
    this.trailSize = [0, 0]
    this.lastMatrix = null
    this.active = false
  }

  // -- what to draw (from lib/forecast/motion/) ---------------------------------------------------------

  setSource(src: FlowSource | null) {
    const same = !!src && !!this.source && src.key === this.source.key
    this.source = src
    if (!same) {
      this.shownIndex = null
      this.lastMatrix = null // the trails start afresh
    }
    this.poke()
  }

  // Frames arrived, the moment moved, or something else worth a frame.
  poke() {
    this.map?.triggerRepaint()
  }

  setOn(on: boolean) {
    this.on = on
    if (!on) this.lastMatrix = null
    this.poke()
  }

  setInk(rgb: [number, number, number]) {
    this.ink = rgb
    this.poke()
  }

  setLand(bmp: ImageBitmap | null, fine: [number, number] | null) {
    this.landBmp = bmp
    this.landFine = fine ?? (bmp ? [bmp.width, bmp.height] : [1, 1])
    this.landDirty = true
    this.poke()
  }

  stats(): ParticleStats {
    return {
      id: this.id, active: this.active, count: this.active ? this.count : 0, target: this.target, cap: this.gov.cap,
      frozen: this.gov.frozen, medianMs: this.gov.median, frames: this.frameNo, index: this.shownIndex,
      trail: this.look.mode === "trails" && this.trailSize[0] ? [...this.trailSize] : null,
    }
  }

  // -- GL resources -------------------------------------------------------------------------------------

  private ensure(gl: WebGL2RenderingContext) {
    if (this.progs) return true
    try {
      const trails = this.look.mode === "trails"
      this.progs = {
        update: program(gl, UPDATE_VS, UPDATE_FS, ["o_state", "o_meta"]),
        draw: trails ? program(gl, LINES_VS, LINES_FS) : program(gl, TICKS_VS, TICKS_FS),
        fade: trails ? program(gl, TRI_VS, FADE_FS) : null,
        composite: trails ? program(gl, TRI_VS, COMPOSITE_FS) : null,
      }
    } catch (e) {
      console.error(e)
      this.failed = (e as Error).message
      return false
    }
    const bytes = this.look.count.max * STRIDE
    for (let i = 0; i < 2; i++) {
      const b = gl.createBuffer()!
      liveGl.buffers++
      gl.bindBuffer(gl.ARRAY_BUFFER, b)
      gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.DYNAMIC_COPY) // zeros: every particle is born on the first update
      this.bufs.push(b)
    }
    const vao = (buf: WebGLBuffer, divisor: number) => {
      const v = gl.createVertexArray()!
      liveGl.vaos++
      gl.bindVertexArray(v)
      gl.bindBuffer(gl.ARRAY_BUFFER, buf)
      gl.enableVertexAttribArray(0)
      gl.vertexAttribPointer(0, 4, gl.FLOAT, false, STRIDE, 0)
      gl.vertexAttribDivisor(0, divisor)
      gl.enableVertexAttribArray(1)
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, STRIDE, 16)
      gl.vertexAttribDivisor(1, divisor)
      return v
    }
    this.vaoUpdate = this.bufs.map((b) => vao(b, 0))
    this.vaoDraw = this.bufs.map((b) => vao(b, 1))
    this.tri = gl.createBuffer()
    liveGl.buffers++
    this.vaoTri = gl.createVertexArray()
    liveGl.vaos++
    gl.bindVertexArray(this.vaoTri)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.tri)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    gl.bindVertexArray(null)
    gl.bindBuffer(gl.ARRAY_BUFFER, null)
    this.tf = gl.createTransformFeedback()
    liveGl.feedbacks++
    const zero = new Uint8Array(4)
    this.blank2d = gl.createTexture()
    liveGl.textures++
    gl.bindTexture(gl.TEXTURE_2D, this.blank2d)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, zero)
    this.blankArray = gl.createTexture()
    liveGl.textures++
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.blankArray)
    gl.texImage3D(gl.TEXTURE_2D_ARRAY, 0, gl.RGBA8, 1, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, zero)
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null)
    gl.bindTexture(gl.TEXTURE_2D, null)
    return true
  }

  // A variable's frames on the GPU: a texture array, one layer a valid time, filled as they come.
  private ensureArray(gl: WebGL2RenderingContext, have: ArrayTex | null, f: FlowField): ArrayTex {
    let t = have
    if (!t || t.key !== f.key) {
      if (t) { gl.deleteTexture(t.tex); liveGl.textures-- }
      const max = gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) as number
      const depth = Math.max(1, Math.min(max, f.times.length))
      const tex = gl.createTexture()!
      liveGl.textures++
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex)
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, f.domain.nx, f.domain.ny, depth)
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      t = { key: f.key, tex, depth, uploaded: new Uint8Array(depth), all: false }
    }
    if (!t.all) {
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, t.tex)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
      let all = true
      const { nx, ny } = f.domain
      for (let i = 0; i < t.depth; i++) {
        if (t.uploaded[i]) continue
        const fr = f.frame(i)
        if (!fr) { all = false; continue }
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, nx, ny, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(fr.buffer, fr.byteOffset, nx * ny * 4))
        t.uploaded[i] = 1
      }
      t.all = all
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, null)
    }
    return t
  }

  private ensureLand(gl: WebGL2RenderingContext) {
    if (!this.landDirty) return
    this.landDirty = false
    if (this.land) { gl.deleteTexture(this.land); liveGl.textures--; this.land = null }
    const bmp = this.landBmp
    if (!bmp) return
    const t = gl.createTexture()!
    liveGl.textures++
    gl.bindTexture(gl.TEXTURE_2D, t)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bmp)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.bindTexture(gl.TEXTURE_2D, null)
    this.land = t
  }

  // Two trail textures at CSS resolution (one read, one written, in turn).
  private ensureTrails(gl: WebGL2RenderingContext, w: number, h: number) {
    if (this.trails.length && this.trailSize[0] === w && this.trailSize[1] === h) return false
    for (const t of this.trails) { gl.deleteTexture(t.tex); liveGl.textures--; gl.deleteFramebuffer(t.fbo); liveGl.framebuffers-- }
    this.trails = []
    for (let i = 0; i < 2; i++) {
      const tex = gl.createTexture()!
      liveGl.textures++
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      const fbo = gl.createFramebuffer()!
      liveGl.framebuffers++
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0)
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      this.trails.push({ tex, fbo })
    }
    gl.bindTexture(gl.TEXTURE_2D, null)
    this.trailSize = [w, h]
    this.lastMatrix = null
    return true
  }

  // -- the frame ----------------------------------------------------------------------------------------

  private pause() {
    this.active = false
    this.lastMatrix = null
  }

  // The frames to read and the mix: the clock's position, eased so a step of the clock (or the
  // field's own glide) never makes the flow jump. Null until both frames are on the GPU.
  private position(src: FlowSource, gapMs: number): FramePosition | null {
    const p = src.position()
    const vec = this.vec
    if (!p || !vec) { this.shownIndex = null; return null }
    const n = src.vector.times.length
    const target = p.a + (p.b - p.a) * p.w
    let i = this.shownIndex
    if (i === null || Math.abs(target - i) > 3 || !(gapMs > 0) || gapMs > 250) i = target
    else i += (target - i) * (1 - Math.exp(-gapMs / 140))
    const has = (q: FramePosition) => {
      const ok = (t: ArrayTex | null) => !!t && t.uploaded[q.a] === 1 && t.uploaded[q.b] === 1
      return ok(vec) && (!src.speed || ok(this.spd))
    }
    let pos = positionAt(i, n)
    if (!has(pos)) {
      i = target
      pos = positionAt(i, n)
      if (!has(pos)) return null
    }
    this.shownIndex = i
    return pos
  }

  prerender(glAny: WebGLRenderingContext | WebGL2RenderingContext, args: CustomRenderMethodInput) {
    const gl = this.gl
    const map = this.map
    const now = performance.now()
    const gap = this.last ? now - this.last : 0
    this.last = now
    if (!gl || !map || glAny !== gl || this.failed) return
    const src = this.source
    this.zoomOpacity = motionOpacity(map.getZoom())
    if (!src || !this.on || this.zoomOpacity <= 0 || document.hidden) { this.pause(); return }
    if (!this.ensure(gl)) { this.pause(); return }
    this.ensureLand(gl)
    this.vec = this.ensureArray(gl, this.vec, src.vector)
    if (src.speed) this.spd = this.ensureArray(gl, this.spd, src.speed)
    else if (this.spd) { gl.deleteTexture(this.spd.tex); liveGl.textures--; this.spd = null }
    const pos = this.position(src, gap)
    if (!pos) { this.pause(); return }

    // Time: a frame's real length, short of a pause (a hidden tab, a stall), when it starts again.
    let dt = gap / 1000
    if (!this.active || !(gap > 0) || gap > 250) { dt = 1 / 60; restart(this.gov) } else observe(this.gov, gap, this.count)
    dt = Math.min(dt, 0.05)

    // Where the box is on screen, and how many particles that much of the screen gets.
    const d = src.vector.domain
    const box = boxOf(d)
    const view = this.view(map, box)
    if (!view) { this.pause(); return }
    this.target = particleTarget(view.area, view.screenW, view.screenH, this.look.count)
    this.count = Math.min(this.look.count.max, particleCount(this.gov, this.target))
    if (!this.count) { this.pause(); return }

    // The box's square to clip space: the map's matrix after the box's own placing, in doubles.
    const m = args.defaultProjectionData.mainMatrix as unknown as ArrayLike<number>
    const sx = box.x1 - box.x0, sy = box.y1 - box.y0
    const C = new Float64Array(16)
    for (let r = 0; r < 4; r++) {
      C[r] = m[r] * sx
      C[4 + r] = m[4 + r] * sy
      C[8 + r] = m[8 + r]
      C[12 + r] = m[r] * box.x0 + m[4 + r] * box.y0 + m[12 + r]
    }
    this.matrix32.set(C)

    this.update(gl, src, pos, box, view, dt, map.getZoom())
    if (this.look.mode === "trails") this.drawTrails(gl, map, C, dt)
    this.frameNo++
    this.active = true
  }

  private view(map: MlMap, box: Box) {
    const b = map.getBounds()
    const toBox = (lon: number, lat: number) => [(mercX(lon) - box.x0) / (box.x1 - box.x0), (mercY(lat) - box.y0) / (box.y1 - box.y0)]
    const [ax, ay] = toBox(b.getWest(), Math.min(85, b.getNorth()))
    const [bx, by] = toBox(b.getEast(), Math.max(-85, b.getSouth()))
    const spawn = [Math.max(0, ax), Math.max(0, ay), Math.min(1, bx), Math.min(1, by)]
    if (!(spawn[2] > spawn[0]) || !(spawn[3] > spawn[1])) return null
    const mx = (bx - ax) * 0.05, my = (by - ay) * 0.05
    const keep = [Math.max(0, spawn[0] - mx), Math.max(0, spawn[1] - my), Math.min(1, spawn[2] + mx), Math.min(1, spawn[3] + my)]
    const world = 512 * 2 ** map.getZoom()
    const area = (spawn[2] - spawn[0]) * (box.x1 - box.x0) * world * (spawn[3] - spawn[1]) * (box.y1 - box.y0) * world
    const canvas = map.getCanvas()
    return { spawn, keep, area, screenW: canvas.clientWidth || 1, screenH: canvas.clientHeight || 1 }
  }

  private update(gl: WebGL2RenderingContext, src: FlowSource, pos: FramePosition, box: Box, view: NonNullable<ReturnType<ParticleLayer["view"]>>, dt: number, zoom: number) {
    const P = this.progs!.update
    const L = P.loc
    const look = this.look
    const d = src.vector.domain
    gl.useProgram(P.prog)
    gl.uniform3f(L.u_time, pos.a, pos.b, pos.w)
    gl.uniform2f(L.u_unscale, src.vector.offset, src.vector.scale)
    gl.uniform2f(L.u_spdUnscale, src.speed?.offset ?? 0, src.speed?.scale ?? 0)
    gl.uniform1f(L.u_hasSpd, src.speed && this.spd ? 1 : 0)
    gl.uniform4f(L.u_merc, box.x0, box.y0, box.x1, box.y1)
    gl.uniform4f(L.u_bbox, d.bbox[0], d.bbox[1], d.bbox[2], d.bbox[3])
    gl.uniform2f(L.u_size, d.nx, d.ny)
    gl.uniform1f(L.u_north, d.northFirst ? 1 : 0)
    gl.uniform2f(L.u_fine, this.landFine[0], this.landFine[1])
    gl.uniform1f(L.u_hasLand, this.land ? 1 : 0)
    gl.uniform1f(L.u_sea, look.sea ? 1 : 0)
    gl.uniform4f(L.u_spawn, view.spawn[0], view.spawn[1], view.spawn[2], view.spawn[3])
    gl.uniform4f(L.u_keep, view.keep[0], view.keep[1], view.keep[2], view.keep[3])
    gl.uniform1f(L.u_dt, dt)
    const px = 1 / (512 * 2 ** zoom)
    gl.uniform2f(L.u_pxToBox, px / (box.x1 - box.x0), px / (box.y1 - box.y0))
    gl.uniform3f(L.u_speed, look.speed[0], look.speed[1], look.speed[2])
    gl.uniform2f(L.u_life, look.life[0], look.life[1])
    gl.uniform1f(L.u_drop, look.drop)
    gl.uniform1ui(L.u_frame, this.frameNo >>> 0)
    const bind = (unit: number, target: number, t: WebGLTexture | null, name: string) => {
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(target, t)
      gl.uniform1i(L[name], unit)
    }
    bind(0, gl.TEXTURE_2D_ARRAY, this.vec!.tex, "u_vec")
    bind(1, gl.TEXTURE_2D_ARRAY, this.spd?.tex ?? this.blankArray, "u_spd")
    bind(2, gl.TEXTURE_2D, this.land ?? this.blank2d, "u_land")

    const out = 1 - this.cur
    gl.bindBuffer(gl.ARRAY_BUFFER, null)
    gl.bindVertexArray(this.vaoUpdate[this.cur])
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, this.tf)
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, this.bufs[out])
    gl.enable(gl.RASTERIZER_DISCARD)
    gl.beginTransformFeedback(gl.POINTS)
    gl.drawArrays(gl.POINTS, 0, this.count)
    gl.endTransformFeedback()
    gl.disable(gl.RASTERIZER_DISCARD)
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null)
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null)
    gl.bindVertexArray(null)
    for (const unit of [2, 1, 0]) {
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(unit === 2 ? gl.TEXTURE_2D : gl.TEXTURE_2D_ARRAY, null)
    }
    this.cur = out
  }

  private setAlpha(L: Record<string, WebGLUniformLocation | null>) {
    const look = this.look
    const gl = this.gl!
    gl.uniform2f(L.u_alpha, look.alpha[0], look.alpha[1])
    gl.uniform2f(L.u_alphaSpeed, look.alphaSpeed[0], look.alphaSpeed[1])
    gl.uniform2f(L.u_fade, look.fade[0], look.fade[1])
    gl.uniform3f(L.u_ink, this.ink[0], this.ink[1], this.ink[2])
  }

  private drawTrails(gl: WebGL2RenderingContext, map: MlMap, C: Float64Array, dt: number) {
    const canvas = map.getCanvas()
    const max = (this.maxTexture ||= gl.getParameter(gl.MAX_TEXTURE_SIZE) as number)
    const w =Math.max(1, Math.min(max, gl.drawingBufferWidth, canvas.clientWidth || gl.drawingBufferWidth))
    const h = Math.max(1, Math.min(max, gl.drawingBufferHeight, canvas.clientHeight || gl.drawingBufferHeight))
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.STENCIL_TEST)
    gl.disable(gl.SCISSOR_TEST)
    gl.disable(gl.CULL_FACE)
    gl.disable(gl.BLEND)
    gl.colorMask(true, true, true, true)
    this.ensureTrails(gl, w, h)
    const P = this.progs!
    const prev = this.trails[this.trailCur], next = this.trails[1 - this.trailCur]
    gl.bindFramebuffer(gl.FRAMEBUFFER, next.fbo)
    gl.viewport(0, 0, w, h)
    const H = this.lastMatrix ? reprojection(this.lastMatrix, C) : null
    if (H && P.fade) {
      gl.useProgram(P.fade.prog)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, prev.tex)
      gl.uniform1i(P.fade.loc.u_prev, 0)
      gl.uniformMatrix3fv(P.fade.loc.u_h, false, H)
      gl.uniform2f(P.fade.loc.u_size, w, h)
      gl.uniform1f(P.fade.loc.u_keep, Math.pow(0.1, dt / this.look.trail))
      gl.bindVertexArray(this.vaoTri)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.bindTexture(gl.TEXTURE_2D, null)
    } else {
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
    }
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.useProgram(P.draw.prog)
    gl.uniformMatrix4fv(P.draw.loc.u_matrix, false, this.matrix32)
    this.setAlpha(P.draw.loc)
    gl.bindVertexArray(this.vaoDraw[this.cur])
    gl.drawArraysInstanced(gl.LINES, 0, 2, this.count)
    gl.bindVertexArray(null)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    this.trailCur = 1 - this.trailCur
    this.lastMatrix = C
  }

  render(glAny: WebGLRenderingContext | WebGL2RenderingContext) {
    const gl = this.gl
    const P = this.progs
    if (!gl || glAny !== gl || !P || !this.active) return
    const opacity = this.zoomOpacity
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.STENCIL_TEST)
    gl.disable(gl.CULL_FACE)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    if (this.look.mode === "trails" && P.composite && this.trails.length) {
      gl.useProgram(P.composite.prog)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindTexture(gl.TEXTURE_2D, this.trails[this.trailCur].tex)
      gl.uniform1i(P.composite.loc.u_tex, 0)
      gl.uniform2f(P.composite.loc.u_screen, gl.drawingBufferWidth, gl.drawingBufferHeight)
      gl.uniform1f(P.composite.loc.u_opacity, opacity)
      gl.bindVertexArray(this.vaoTri)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.bindTexture(gl.TEXTURE_2D, null)
    } else if (this.look.mode === "ticks") {
      const dpr = gl.drawingBufferWidth / Math.max(1, this.map?.getCanvas().clientWidth || gl.drawingBufferWidth)
      gl.useProgram(P.draw.prog)
      gl.uniformMatrix4fv(P.draw.loc.u_matrix, false, this.matrix32)
      gl.uniform2f(P.draw.loc.u_viewport, gl.drawingBufferWidth, gl.drawingBufferHeight)
      gl.uniform2f(P.draw.loc.u_tick, this.look.tick[0] * dpr, this.look.tick[1] * dpr)
      gl.uniform1f(P.draw.loc.u_opacity, opacity)
      this.setAlpha(P.draw.loc)
      gl.bindVertexArray(this.vaoDraw[this.cur])
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.count)
    }
    gl.bindVertexArray(null)
    // Keep moving: the next frame.
    this.map?.triggerRepaint()
  }
}
