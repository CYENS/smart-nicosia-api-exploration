/* The forecast's colour field: one MapLibre custom layer in hand written WebGL2 (no new page
   dependency), drawn under the base map's labels.

   - Geometry: the domain's box as a 32 x 32 mesh in Web Mercator (0 to 1), projected with
     MapLibre's own `projectTile` (args.shaderData), so it is ready for the globe and MapLibre 6.
   - Mercator to grid: the model's grid is regular in latitude, so the fragment shader turns the
     Mercator y back into a latitude before it looks the grid up.
   - Sampling: a cubic B-spline from four bilinear taps (GPU Gems 2, chapter 20): smooth, never
     overshooting, so the grid never shows as creased diamonds.
   - Time: the two frames either side of the clock's moment, mixed by how far along it is (u and
     v mixed for a vector, never speed and direction). The controller glides the mix while the
     clock plays and jumps under reduced motion.
   - Colour: a 256 x 1 premultiplied ramp texture (lib/forecast/ramps.ts), linear or banded.
   - Masks: the sea only layers fade out over the land mask (or the model's own coverage), and
     temperature can be corrected for the height of the ground when the server sends the
     terrain and the model's own ground heights.
   - Cost: the field is drawn into a half resolution framebuffer in `prerender`, only when the
     camera, the moment or the field changed, and composited with one tap a pixel in `render`.

   Uploads happen inside the frame (prerender), where MapLibre resets its cached GL state
   afterwards, so the map's own state is never disturbed. */
import maplibregl, { type CustomLayerInterface, type CustomRenderMethodInput, type Map as MlMap } from "maplibre-gl"

import type { Domain } from "@/lib/forecast/catalog"
import type { FrameSet } from "@/lib/forecast/frames"
import type { FramePosition } from "@/lib/forecast/time"

export const FIELD_LAYER = "forecast-field"
const MESH = 32
const SCALE = 0.5 // of the drawing buffer, for the field's own pass

export type FieldSpec = {
  key: string // what is drawn (a frame set, or a derived total)
  domain: Domain
  kind: "scalar" | "vector" | "scalar+direction"
  offset: number
  scale: number // value = offset + scale * byte
  ramp: Uint8Array // 256 x 1 RGBA, premultiplied
  rampKey: string
  banded: boolean
  range: [number, number]
  log: boolean
  sea: boolean
  lapse: boolean
}

// A derived field (rain added up): one frame of values, as floats.
export type FloatFrame = { key: string; nx: number; ny: number; data: Float32Array; version: number }

type Tex = { tex: WebGLTexture; depth: number; uploaded: Uint8Array; version: number; float: boolean }

type Statics = {
  land: ImageBitmap | null; terrain: ImageBitmap | null; heights: ImageBitmap | null
  terrainScale: number; heightsScale: number
  fine: [number, number] | null // the land and terrain lattice over the domain's box (pixels on its points)
}

const VERT = (prelude: string, define: string) => `#version 300 es
${prelude}
${define}
in vec2 a_pos;
out vec2 v_merc;
void main() {
  v_merc = a_pos;
  gl_Position = projectTile(a_pos);
}`

const FRAG = `#version 300 es
precision highp float;
precision highp sampler2DArray;
uniform sampler2DArray u_field;
uniform sampler2D u_ramp;
uniform sampler2D u_land;
uniform sampler2D u_terrain;
uniform sampler2D u_heights;
uniform vec4 u_bbox;      // west, south, east, north of the cell centres
uniform vec2 u_size;      // nx, ny
uniform float u_north;    // 1: the first row is the north edge
uniform vec3 u_time;      // frame a, frame b, mix
uniform vec2 u_k;         // each frame's factor (a rain total over a 3 hour step, as an hour's)
uniform vec2 u_unscale;   // offset, scale
uniform float u_bytes;    // 255 for byte textures, 1 for floats
uniform int u_kind;       // 0 scalar, 1 vector, 2 scalar and direction
uniform vec3 u_range;     // ramp start, end, log (1) or linear (0)
uniform float u_sea;      // sea only
uniform float u_hasLand;
uniform float u_lapse;    // degrees a metre (0.0065), 0 for no correction
uniform vec2 u_hScale;    // metres a byte: terrain, the model's ground
uniform vec2 u_fine;      // the land and terrain textures' lattice (nx, ny)
in vec2 v_merc;
out vec4 fragColor;
const float PI = 3.141592653589793;

vec4 bspline(vec2 uv, float layer) {
  vec2 p = uv * u_size - 0.5;
  vec2 f = fract(p), i = floor(p);
  vec2 f2 = f * f, f3 = f2 * f;
  vec2 w0 = (1.0 - 3.0 * f + 3.0 * f2 - f3) / 6.0;
  vec2 w1 = (4.0 - 6.0 * f2 + 3.0 * f3) / 6.0;
  vec2 w3 = f3 / 6.0;
  vec2 w2 = 1.0 - w0 - w1 - w3;
  vec2 s0 = w0 + w1, s1 = w2 + w3;
  // Texel k's centre is at (k + 0.5) / size: the taps between texels i-1 and i, and i+1 and i+2.
  vec2 o0 = (i - 0.5 + w1 / s0) / u_size, o1 = (i + 1.5 + w3 / s1) / u_size;
  return s0.y * (s0.x * texture(u_field, vec3(o0, layer)) + s1.x * texture(u_field, vec3(o1.x, o0.y, layer)))
       + s1.y * (s0.x * texture(u_field, vec3(o0.x, o1.y, layer)) + s1.x * texture(u_field, vec3(o1, layer)));
}

void main() {
  float lon = v_merc.x * 360.0 - 180.0;
  float lat = degrees(atan(sinh(PI * (1.0 - 2.0 * v_merc.y))));
  // Grid coordinates in cells, from the first row of the strip.
  float gx = (lon - u_bbox.x) / (u_bbox.z - u_bbox.x) * (u_size.x - 1.0);
  float gyN = (u_bbox.w - lat) / (u_bbox.w - u_bbox.y) * (u_size.y - 1.0);
  float gy = u_north > 0.5 ? gyN : (u_size.y - 1.0 - gyN);
  // Fade out over the outer cell of the domain, rather than stopping at a hard edge.
  float inside = min(min(gx, u_size.x - 1.0 - gx), min(gy, u_size.y - 1.0 - gy));
  float edge = smoothstep(-0.5, 1.0, inside);
  if (edge <= 0.0) discard;
  vec2 uv = (vec2(gx, gy) + 0.5) / u_size;
  vec4 sa = bspline(uv, u_time.x), sb = bspline(uv, u_time.y);
  float value;
  float cover;
  if (u_kind == 1) {
    vec2 wa = (u_unscale.x + u_unscale.y * sa.rg * u_bytes) * u_k.x;
    vec2 wb = (u_unscale.x + u_unscale.y * sb.rg * u_bytes) * u_k.y;
    value = length(mix(wa, wb, u_time.z));
    cover = mix(sa.b, sb.b, u_time.z);
  } else {
    float va = (u_unscale.x + u_unscale.y * sa.r * u_bytes) * u_k.x;
    float vb = (u_unscale.x + u_unscale.y * sb.r * u_bytes) * u_k.y;
    value = mix(va, vb, u_time.z);
    cover = u_kind == 2 ? mix(sa.b, sb.b, u_time.z) : mix(sa.g, sb.g, u_time.z);
  }
  // The static textures' own coordinates: their pixels sit on a finer lattice over the same
  // box, row 0 the north edge.
  vec2 box01 = vec2((lon - u_bbox.x) / (u_bbox.z - u_bbox.x), (u_bbox.w - lat) / (u_bbox.w - u_bbox.y));
  vec2 box = (box01 * (u_fine - 1.0) + 0.5) / u_fine;
  float land = u_hasLand > 0.5 ? texture(u_land, box).r : 0.0;
  if (u_lapse > 0.0) {
    float ground = texture(u_terrain, box).r * 255.0 * u_hScale.x;
    float model = texture(u_heights, uv).r * 255.0 * u_hScale.y;
    value += u_lapse * (model - ground) * step(0.5, land);
  }
  float t = u_range.z > 0.5
    ? (log(max(value, u_range.x * 0.5)) - log(u_range.x)) / (log(u_range.y) - log(u_range.x))
    : (value - u_range.x) / (u_range.y - u_range.x);
  t = clamp(t, 0.5 / 256.0, 1.0 - 0.5 / 256.0);
  vec4 c = texture(u_ramp, vec2(t, 0.5));
  float a = edge * smoothstep(0.25, 0.75, cover);
  if (u_sea > 0.5 && u_hasLand > 0.5) a *= 1.0 - smoothstep(0.35, 0.65, land);
  fragColor = c * a;
}`

const COMPOSITE_VERT = `#version 300 es
in vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }`

const COMPOSITE_FRAG = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform vec2 u_screen;
uniform float u_opacity;
out vec4 fragColor;
void main() { fragColor = texture(u_tex, gl_FragCoord.xy / u_screen) * u_opacity; }`

const FIELD_UNIFORMS = [
  "u_field", "u_ramp", "u_land", "u_terrain", "u_heights", "u_bbox", "u_size", "u_north", "u_time", "u_k", "u_unscale",
  "u_bytes", "u_kind", "u_range", "u_sea", "u_hasLand", "u_lapse", "u_hScale", "u_fine",
  "u_projection_matrix", "u_projection_fallback_matrix", "u_projection_tile_mercator_coords",
  "u_projection_clipping_plane", "u_projection_transition",
] as const

type Program = { prog: WebGLProgram; loc: Record<string, WebGLUniformLocation | null>; aPos: number }

function compile(gl: WebGL2RenderingContext, vs: string, fs: string): WebGLProgram {
  const make = (type: number, src: string) => {
    const s = gl.createShader(type)!
    gl.shaderSource(s, src)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(`forecast shader: ${gl.getShaderInfoLog(s)}`)
    return s
  }
  const p = gl.createProgram()!
  gl.attachShader(p, make(gl.VERTEX_SHADER, vs))
  gl.attachShader(p, make(gl.FRAGMENT_SHADER, fs))
  gl.linkProgram(p)
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(`forecast program: ${gl.getProgramInfoLog(p)}`)
  return p
}

function sameMatrix(a: ArrayLike<number> | null, b: ArrayLike<number>) {
  if (!a || a.length !== b.length) return false
  for (let i = 0; i < b.length; i++) if (a[i] !== b[i]) return false
  return true
}

export class FieldLayer implements CustomLayerInterface {
  id = FIELD_LAYER
  type = "custom" as const
  renderingMode = "2d" as const

  private map: MlMap | null = null
  private gl: WebGL2RenderingContext | null = null
  private programs = new Map<string, Program>()
  private composite: Program | null = null
  private mesh: WebGLBuffer | null = null
  private meshCount = 0
  private meshKey = ""
  private tri: WebGLBuffer | null = null
  private fbo: WebGLFramebuffer | null = null
  private fboTex: WebGLTexture | null = null
  private fboSize = [0, 0]
  private rampTex: WebGLTexture | null = null
  private rampKey = ""
  private rampBanded = false
  private textures = new Map<string, Tex>()
  private statics: Statics = { land: null, terrain: null, heights: null, terrainScale: 8, heightsScale: 8, fine: null }
  private staticTex: { land: WebGLTexture | null; terrain: WebGLTexture | null; heights: WebGLTexture | null } = { land: null, terrain: null, heights: null }
  private staticDirty = true
  private blank: WebGLTexture | null = null

  private spec: FieldSpec | null = null
  private source: FrameSet | null = null
  private floatFrame: FloatFrame | null = null
  private pos: FramePosition | null = null
  private k: [number, number] = [1, 1]
  private opacity = 0
  private dirty = true
  private drawnKey = "" // what the framebuffer holds
  private lastMatrix: Float32Array | null = null
  failed: string | null = null
  // The last time the field's own work took (ms, the CPU side of prerender), for the governor.
  lastCost = 0

  onAdd(map: MlMap, gl: WebGLRenderingContext | WebGL2RenderingContext) {
    this.map = map
    if (!(typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext)) {
      this.failed = "webgl1"
      return
    }
    this.gl = gl
    try {
      const prog = compile(gl, COMPOSITE_VERT, COMPOSITE_FRAG)
      this.composite = {
        prog, aPos: gl.getAttribLocation(prog, "a_pos"),
        loc: { u_tex: gl.getUniformLocation(prog, "u_tex"), u_screen: gl.getUniformLocation(prog, "u_screen"), u_opacity: gl.getUniformLocation(prog, "u_opacity") },
      }
    } catch (e) {
      console.error(e)
      this.failed = (e as Error).message
      return
    }
    this.tri = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, this.tri)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    this.blank = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, this.blank)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]))
  }

  onRemove(_map: MlMap, glAny: WebGLRenderingContext | WebGL2RenderingContext) {
    const gl = glAny as WebGL2RenderingContext
    for (const p of this.programs.values()) gl.deleteProgram(p.prog)
    if (this.composite) gl.deleteProgram(this.composite.prog)
    for (const t of this.textures.values()) gl.deleteTexture(t.tex)
    for (const t of [this.fboTex, this.rampTex, this.blank, this.staticTex.land, this.staticTex.terrain, this.staticTex.heights]) if (t) gl.deleteTexture(t)
    if (this.fbo) gl.deleteFramebuffer(this.fbo)
    if (this.mesh) gl.deleteBuffer(this.mesh)
    if (this.tri) gl.deleteBuffer(this.tri)
    this.programs.clear()
    this.textures.clear()
    this.composite = null
    this.fbo = this.fboTex = this.rampTex = this.blank = null
    this.staticTex = { land: null, terrain: null, heights: null }
    this.staticDirty = true
    this.mesh = this.tri = null
    this.meshKey = ""
    this.rampKey = ""
    this.drawnKey = ""
    this.map = null
    this.gl = null
  }

  // -- what to draw (from lib/forecast/map.ts) ----------------------------------------------------

  setSpec(spec: FieldSpec | null, source: FrameSet | null, floatFrame: FloatFrame | null = null) {
    this.spec = spec
    this.source = source
    this.floatFrame = floatFrame
    this.dirty = true
    this.map?.triggerRepaint()
  }

  setTime(pos: FramePosition | null, k: [number, number] = [1, 1]) {
    const p = this.pos
    if (p && pos && p.a === pos.a && p.b === pos.b && Math.abs(p.w - pos.w) < 1e-4 && k[0] === this.k[0] && k[1] === this.k[1]) return
    this.pos = pos
    this.k = k
    this.dirty = true
    this.map?.triggerRepaint()
  }

  setOpacity(opacity: number) {
    if (Math.abs(opacity - this.opacity) < 1e-3) return
    this.opacity = opacity
    this.map?.triggerRepaint()
  }

  setStatics(s: Partial<Statics>) {
    this.statics = { ...this.statics, ...s }
    this.staticDirty = true
    this.dirty = true
    this.map?.triggerRepaint()
  }

  hasStatics() {
    return { land: !!this.statics.land, lapse: !!this.statics.terrain && !!this.statics.heights }
  }

  // A frame set was freed: drop its texture.
  free(key: string) {
    const t = this.textures.get(key)
    if (t && this.gl) this.gl.deleteTexture(t.tex)
    this.textures.delete(key)
  }

  // The frames and mix on show (for browser checks).
  time() {
    return this.pos
  }

  // Whether the moment's two frames are on the GPU (the panel says "loading" until they are).
  ready() {
    const spec = this.spec, pos = this.pos
    if (!spec) return false
    if (this.floatFrame) return true
    if (!pos) return false
    const t = this.textures.get(spec.key)
    const s = this.source
    if (!s) return false
    return (!!t && t.uploaded[pos.a] === 1 && t.uploaded[pos.b] === 1) || (!!s.frames[pos.a] && !!s.frames[pos.b])
  }

  // -- drawing ------------------------------------------------------------------------------------------

  private program(gl: WebGL2RenderingContext, shaderData: CustomRenderMethodInput["shaderData"]): Program | null {
    const name = shaderData.variantName
    const have = this.programs.get(name)
    if (have) return have
    try {
      const prog = compile(gl, VERT(shaderData.vertexShaderPrelude, shaderData.define), FRAG)
      const loc: Record<string, WebGLUniformLocation | null> = {}
      for (const u of FIELD_UNIFORMS) loc[u] = gl.getUniformLocation(prog, u)
      const p = { prog, loc, aPos: gl.getAttribLocation(prog, "a_pos") }
      this.programs.set(name, p)
      return p
    } catch (e) {
      console.error(e)
      this.failed = (e as Error).message
      return null
    }
  }

  private ensureMesh(gl: WebGL2RenderingContext, d: Domain) {
    const key = d.bbox.join()
    if (this.mesh && key === this.meshKey) return
    // The box, half a cell beyond the cell centres (where the edge fade ends), in Mercator.
    const hx = (d.bbox[2] - d.bbox[0]) / Math.max(1, d.nx - 1) / 2
    const hy = (d.bbox[3] - d.bbox[1]) / Math.max(1, d.ny - 1) / 2
    const w = d.bbox[0] - hx, e = d.bbox[2] + hx, s = d.bbox[1] - hy, n = d.bbox[3] + hy
    const pts: number[] = []
    const at = (i: number, j: number) => {
      const lon = w + ((e - w) * i) / MESH
      const lat = s + ((n - s) * j) / MESH
      const m = maplibregl.MercatorCoordinate.fromLngLat([lon, lat])
      return [m.x, m.y]
    }
    for (let j = 0; j < MESH; j++) {
      for (let i = 0; i < MESH; i++) {
        const a = at(i, j), b = at(i + 1, j), c = at(i, j + 1), dd = at(i + 1, j + 1)
        pts.push(...a, ...b, ...c, ...c, ...b, ...dd)
      }
    }
    if (!this.mesh) this.mesh = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, this.mesh)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(pts), gl.STATIC_DRAW)
    this.meshCount = pts.length / 2
    this.meshKey = key
  }

  private ensureRamp(gl: WebGL2RenderingContext, spec: FieldSpec) {
    if (this.rampTex && this.rampKey === spec.rampKey && this.rampBanded === spec.banded) return
    if (!this.rampTex) this.rampTex = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, this.rampTex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, spec.ramp.length / 4, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, spec.ramp)
    const f = spec.banded ? gl.NEAREST : gl.LINEAR
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    this.rampKey = spec.rampKey
    this.rampBanded = spec.banded
  }

  private ensureStatics(gl: WebGL2RenderingContext) {
    if (!this.staticDirty) return
    this.staticDirty = false
    for (const k of ["land", "terrain", "heights"] as const) {
      const bmp = this.statics[k]
      if (this.staticTex[k]) { gl.deleteTexture(this.staticTex[k]); this.staticTex[k] = null }
      if (!bmp) continue
      const t = gl.createTexture()!
      gl.bindTexture(gl.TEXTURE_2D, t)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, bmp)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      this.staticTex[k] = t
    }
  }

  // The frames of the set on the GPU: a texture array, one layer a valid time, filled as they come.
  private ensureFrames(gl: WebGL2RenderingContext, spec: FieldSpec): Tex | null {
    if (this.floatFrame) return this.ensureFloat(gl, this.floatFrame)
    const s = this.source
    if (!s) return null
    const { nx, ny } = spec.domain
    let t = this.textures.get(spec.key)
    if (!t) {
      const max = gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) as number
      const depth = Math.max(1, Math.min(max, s.frames.length))
      const tex = gl.createTexture()!
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex)
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, nx, ny, depth)
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      t = { tex, depth, uploaded: new Uint8Array(depth), version: -1, float: false }
      this.textures.set(spec.key, t)
    }
    if (t.version !== s.version) {
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, t.tex)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
      for (let i = 0; i < t.depth; i++) {
        const f = s.frames[i]
        if (!f || t.uploaded[i]) continue
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, nx, ny, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(f.buffer, f.byteOffset, f.length))
        t.uploaded[i] = 1
      }
      t.version = s.version
      this.dirty = true
    }
    return t
  }

  private ensureFloat(gl: WebGL2RenderingContext, f: FloatFrame): Tex {
    let t = this.textures.get(f.key)
    if (!t) {
      const tex = gl.createTexture()!
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex)
      gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA16F, f.nx, f.ny, 1)
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
      t = { tex, depth: 1, uploaded: new Uint8Array(1), version: -1, float: true }
      this.textures.set(f.key, t)
    }
    if (t.version !== f.version) {
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, t.tex)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false)
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4)
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0, f.nx, f.ny, 1, gl.RGBA, gl.FLOAT, f.data)
      t.uploaded[0] = 1
      t.version = f.version
      this.dirty = true
    }
    return t
  }

  private ensureFbo(gl: WebGL2RenderingContext) {
    const w = Math.max(1, Math.round(gl.drawingBufferWidth * SCALE))
    const h = Math.max(1, Math.round(gl.drawingBufferHeight * SCALE))
    if (this.fbo && this.fboSize[0] === w && this.fboSize[1] === h) return false
    if (!this.fboTex) this.fboTex = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, this.fboTex)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    if (!this.fbo) this.fbo = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.fboTex, 0)
    this.fboSize = [w, h]
    this.drawnKey = ""
    return true
  }

  prerender(glAny: WebGLRenderingContext | WebGL2RenderingContext, args: CustomRenderMethodInput) {
    const gl = this.gl
    const spec = this.spec
    if (!gl || glAny !== gl || this.failed || !spec || this.opacity <= 0) return
    const t0 = performance.now()
    const prog = this.program(gl, args.shaderData)
    if (!prog) return
    this.ensureMesh(gl, spec.domain)
    this.ensureRamp(gl, spec)
    this.ensureStatics(gl)
    const tex = this.ensureFrames(gl, spec)
    const resized = this.ensureFbo(gl)
    const matrix = args.defaultProjectionData.mainMatrix as unknown as Float32Array
    const moved = !sameMatrix(this.lastMatrix, matrix)
    if (!this.dirty && !moved && !resized) return
    const pos = this.pos
    const ok = !!tex && (tex.float || (!!pos && tex.uploaded[pos.a] === 1 && tex.uploaded[pos.b] === 1))
    // The moment's frames aren't in yet: keep what the framebuffer holds if it is this field
    // (and the camera hasn't moved), else show nothing until they come.
    if (!ok && this.drawnKey === spec.key && !moved && !resized) return
    this.lastMatrix = new Float32Array(matrix)
    this.dirty = false

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo)
    gl.viewport(0, 0, this.fboSize[0], this.fboSize[1])
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.STENCIL_TEST)
    gl.disable(gl.BLEND)
    gl.disable(gl.CULL_FACE)
    gl.colorMask(true, true, true, true)
    gl.clearColor(0, 0, 0, 0)
    gl.clear(gl.COLOR_BUFFER_BIT)
    if (!ok || !tex || (!pos && !tex.float)) { this.drawnKey = ""; return }
    const at = pos ?? { a: 0, b: 0, w: 0 }

    gl.useProgram(prog.prog)
    const L = prog.loc
    const pd = args.defaultProjectionData
    gl.uniformMatrix4fv(L.u_projection_matrix, false, pd.mainMatrix as unknown as Float32Array)
    gl.uniformMatrix4fv(L.u_projection_fallback_matrix, false, pd.fallbackMatrix as unknown as Float32Array)
    gl.uniform4f(L.u_projection_tile_mercator_coords, ...(pd.tileMercatorCoords as [number, number, number, number]))
    gl.uniform4f(L.u_projection_clipping_plane, ...(pd.clippingPlane as [number, number, number, number]))
    gl.uniform1f(L.u_projection_transition, pd.projectionTransition)

    const d = spec.domain
    gl.uniform4f(L.u_bbox, d.bbox[0], d.bbox[1], d.bbox[2], d.bbox[3])
    gl.uniform2f(L.u_size, d.nx, d.ny)
    gl.uniform1f(L.u_north, d.northFirst ? 1 : 0)
    gl.uniform3f(L.u_time, tex.float ? 0 : at.a, tex.float ? 0 : at.b, tex.float ? 0 : at.w)
    gl.uniform2f(L.u_k, tex.float ? 1 : this.k[0], tex.float ? 1 : this.k[1])
    gl.uniform2f(L.u_unscale, tex.float ? 0 : spec.offset, tex.float ? 1 : spec.scale)
    gl.uniform1f(L.u_bytes, tex.float ? 1 : 255)
    gl.uniform1i(L.u_kind, tex.float ? 0 : spec.kind === "vector" ? 1 : spec.kind === "scalar+direction" ? 2 : 0)
    gl.uniform3f(L.u_range, spec.range[0], spec.range[1], spec.log ? 1 : 0)
    gl.uniform1f(L.u_sea, spec.sea ? 1 : 0)
    const land = this.staticTex.land
    gl.uniform1f(L.u_hasLand, land ? 1 : 0)
    const lapse = spec.lapse && !!this.staticTex.terrain && !!this.staticTex.heights
    gl.uniform1f(L.u_lapse, lapse ? 0.0065 : 0)
    gl.uniform2f(L.u_hScale, this.statics.terrainScale, this.statics.heightsScale)
    const fine = this.statics.fine ?? [this.statics.land?.width ?? d.nx, this.statics.land?.height ?? d.ny]
    gl.uniform2f(L.u_fine, fine[0], fine[1])

    const bind = (unit: number, target: number, t: WebGLTexture | null, name: string) => {
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(target, t)
      gl.uniform1i(L[name], unit)
    }
    bind(0, gl.TEXTURE_2D_ARRAY, tex.tex, "u_field")
    bind(1, gl.TEXTURE_2D, this.rampTex, "u_ramp")
    bind(2, gl.TEXTURE_2D, land ?? this.blank, "u_land")
    bind(3, gl.TEXTURE_2D, this.staticTex.terrain ?? this.blank, "u_terrain")
    bind(4, gl.TEXTURE_2D, this.staticTex.heights ?? this.blank, "u_heights")

    gl.bindBuffer(gl.ARRAY_BUFFER, this.mesh)
    gl.enableVertexAttribArray(prog.aPos)
    gl.vertexAttribPointer(prog.aPos, 2, gl.FLOAT, false, 0, 0)
    gl.drawArrays(gl.TRIANGLES, 0, this.meshCount)
    gl.disableVertexAttribArray(prog.aPos)
    this.drawnKey = spec.key
    this.lastCost = performance.now() - t0
  }

  render(glAny: WebGLRenderingContext | WebGL2RenderingContext) {
    const gl = this.gl
    const c = this.composite
    if (!gl || glAny !== gl || !c || !this.fboTex || !this.drawnKey || this.opacity <= 0) return
    gl.useProgram(c.prog)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.fboTex)
    gl.uniform1i(c.loc.u_tex, 0)
    gl.uniform2f(c.loc.u_screen, gl.drawingBufferWidth, gl.drawingBufferHeight)
    gl.uniform1f(c.loc.u_opacity, this.opacity)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.tri)
    gl.enableVertexAttribArray(c.aPos)
    gl.vertexAttribPointer(c.aPos, 2, gl.FLOAT, false, 0, 0)
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.STENCIL_TEST)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.disableVertexAttribArray(c.aPos)
  }
}
