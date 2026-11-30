/* Lightning over the map in a thunderstorm (`lightningFor` in lib/weather/look.ts). Now and then
   the cloud lights up from inside: a wide soft glow that lifts the light of the whole city. Some
   flashes come down to the ground as a forked bolt (lib/weather/bolt.ts), drawn in 3D from the
   cloud base with the map's own camera, so in a tilted view it stands up out of the streets and,
   seen from above, its crawlers spread across the sky. Where it strikes, the ground lights up.
   Strikes land in the part of the map the panels leave clear.

   It is a canvas of its own over the map and the rain, screened onto them so its light only ever
   adds, and shown only while a flash lasts: between flashes it costs nothing. No more than three
   flashes in any one second (bolt.ts). Nothing is seen with reduced motion, with "Lightning
   flashes" off in the weather settings, or while the page is hidden (lib/weather/map.ts); with
   the sound on, the flashes still come unseen, for their thunder (lib/weather/sound.ts). */
import { boltOf, brightness, flashOf, nextAfter, RISE_MS, type Bolt, type Flash, type Point } from "@/lib/weather/bolt"
import type { Camera } from "@/lib/weather/ground"
import type { Lightning } from "@/lib/weather/look"
import { apply, invert, multiply } from "@/lib/weather/mat4"

type Strike = {
  flash: Flash
  start: number
  bolt: Bolt | null // null: a flash inside the cloud
  at: [number, number] // where the bolt strikes, mercator units, so it stays put as the map moves
  glowAt: [number, number] // where a flash inside the cloud lights it, as a share of the canvas
  size: number // the glow's radius, as a share of the canvas's longer side
}

type Px = [number, number]

// For window.__weather.strike() outside a storm.
const ANY: Lightning = { every: 8, strikes: 1, glow: 0.4, bolt: 1 }
const TINT = "205, 214, 255" // lightning's light: white, a little blue (never red)
// A bolt's channel: a wide faint glow, a narrower brighter one, and the white-hot core. Widths in
// CSS pixels, the first for any channel and the second added for the main one.
const PASSES: [number, number, string, number][] = [
  [7, 9, "130, 150, 255", 0.16],
  [2, 3, "190, 205, 255", 0.5],
  [0.7, 1.1, "255, 255, 255", 1],
]
const NEAR = 0.01 // parts of a bolt nearer the camera than this share of its distance to the map's centre are cut

// The part of the map no panel covers, as shares of its width and height.
export type Area = { x0: number; x1: number; y0: number; y1: number }
const WHOLE: Area = { x0: 0, x1: 1, y0: 0, y1: 1 }

// A flash as the thunder hears it: how far off it struck from the place looked at, in metres
// (null: inside the cloud, somewhere off), how strong, and where, from -1 (left) to 1 (right).
export type Heard = { distance: number | null; strength: number; pan: number }

export class LightningOverlay {
  canvas = document.createElement("canvas")
  private ctx: CanvasRenderingContext2D | null = null
  private lightning: Lightning | null = null
  private camera: Camera | null = null
  private strike: Strike | null = null
  private timer = 0
  private raf = 0
  private held = false // a flash kept at its brightest, for checking it by hand or a screenshot
  private show = true // the flashes are drawn; when not, they still come, unseen, for the thunder
  onStrike: (h: Heard) => void = () => {} // set by lib/weather/map.ts: the thunder
  area: () => Area | null = () => null // set by lib/weather/map.ts: where the panels leave the map clear

  constructor() {
    this.canvas.className = "weather-lightning"
    this.canvas.setAttribute("aria-hidden", "true")
    Object.assign(this.canvas.style, {
      position: "absolute", inset: "0", width: "100%", height: "100%", pointerEvents: "none", display: "none", mixBlendMode: "screen",
    })
    document.addEventListener("visibilitychange", () => { if (document.hidden && !this.held) this.end() })
  }

  // Over the map's canvas and the rain's, before the map's markers, so those stay on top.
  attach(after: Element) {
    if (!this.canvas.isConnected) after.after(this.canvas)
  }

  // The lightning there is (null: none), and whether its flashes are seen (`show`) or only heard.
  // The first flash comes a few seconds after a storm does.
  set(l: Lightning | null, show = true) {
    const was = this.lightning
    this.lightning = l
    this.show = show
    if (!l) {
      window.clearTimeout(this.timer)
      this.timer = 0
      this.end()
      return
    }
    if (!show && !this.held) this.end()
    if (!was && !this.timer && !this.strike) this.schedule(1200 + Math.random() * 2500)
  }

  // The map moved: a held flash is drawn again where it is now (a passing one follows by itself).
  setCamera(c: Camera) {
    this.camera = c
    if (this.held) this.draw(performance.now())
  }

  // A flash now, with a bolt (window.__weather.strike()); `hold` keeps it at its brightest until
  // the next strike() or the storm ends.
  strikeNow(hold = false) {
    this.fire(true, hold)
  }

  private schedule(ms: number) {
    window.clearTimeout(this.timer)
    this.timer = window.setTimeout(() => {
      this.timer = 0
      this.fire(false, false)
    }, ms)
  }

  private fire(bolt: boolean, hold: boolean) {
    const l = this.lightning ?? (bolt ? ANY : null)
    if (!l) return
    const seen = this.show || hold
    if ((document.hidden && !hold) || !this.camera || (seen && !this.init())) {
      if (this.lightning) this.schedule(this.lightning.every * 1000)
      return
    }
    const flash = flashOf(Math.random)
    this.end()
    const area = this.clearArea()
    const strike = this.place(this.camera, area, flash, bolt || Math.random() < l.strikes)
    if (!hold) this.onStrike(heard(strike, this.camera)) // a held one is for looking at, silent
    if (seen) {
      this.strike = strike
      this.held = hold
      this.canvas.style.display = "block"
      if (hold) {
        window.clearTimeout(this.timer)
        this.timer = 0
        this.draw(performance.now())
        return
      }
      this.loop()
    }
    if (this.lightning) this.schedule(nextAfter(flash, this.lightning.every, Math.random))
  }

  private init() {
    this.ctx ??= this.canvas.getContext("2d")
    return !!this.ctx
  }

  // The map that no panel covers, a little inside its edges (all of it if the panels leave too little).
  private clearArea(): Area {
    const a = this.area()
    if (!a || a.x1 - a.x0 < 0.2 || a.y1 - a.y0 < 0.2) return WHOLE
    const mx = (a.x1 - a.x0) * 0.08, my = (a.y1 - a.y0) * 0.08
    return { x0: a.x0 + mx, x1: a.x1 - mx, y0: a.y0 + my, y1: a.y1 - my }
  }

  // Where it strikes: a bolt on the ground somewhere in the clear part of the view; a flash inside
  // the cloud anywhere over it, a little past its edges too.
  private place(cam: Camera, area: Area, flash: Flash, withBolt: boolean): Strike {
    const start = performance.now()
    const size = 0.45 + Math.random() * 0.4
    const glowAt: Px = [area.x0 - 0.1 + Math.random() * (area.x1 - area.x0 + 0.2), area.y0 - 0.1 + Math.random() * (area.y1 - area.y0 + 0.2)]
    if (withBolt) {
      const at = groundInView(cam, area)
      if (at) return { flash, start, bolt: boltOf(Math.random, 1000 + Math.random() * 600), at, glowAt, size }
    }
    return { flash, start, bolt: null, at: [0, 0], glowAt, size }
  }

  private loop() {
    this.raf = requestAnimationFrame((now) => {
      const s = this.strike
      if (!s) return
      if (now - s.start > s.flash.length) { this.end(); return }
      this.draw(now)
      this.loop()
    })
  }

  private end() {
    cancelAnimationFrame(this.raf)
    this.raf = 0
    this.strike = null
    this.held = false
    this.canvas.style.display = "none"
  }

  private draw(now: number) {
    const ctx = this.ctx, s = this.strike, cam = this.camera
    const l = this.lightning ?? ANY
    if (!ctx || !s || !cam) return
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
    const W = Math.round(this.canvas.clientWidth * dpr), H = Math.round(this.canvas.clientHeight * dpr)
    if (!W || !H) return
    if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H }
    ctx.globalCompositeOperation = "source-over"
    ctx.clearRect(0, 0, W, H)
    const t = this.held ? RISE_MS : now - s.start
    const b = brightness(s.flash, t)
    if (b < 0.004) return
    ctx.globalCompositeOperation = "lighter"

    // The bolt in pixels: its channels, where it strikes, and where its light in the cloud is.
    const project = projector(cam, W, H)
    let glow: Px = [s.glowAt[0] * W, s.glowAt[1] * H]
    let channels: { lines: Px[][]; weight: number; first: boolean }[] = []
    let ground: { at: Px; r: number } | null = null
    if (s.bolt) {
      const [ox, oy, m] = cam.origin
      const gx = (s.at[0] - ox) / m, gy = -(s.at[1] - oy) / m
      const world = (p: Point): Point => [gx + p[0], gy + p[1], cam.ground + p[2]]
      channels = s.bolt.channels.map((c) => ({ lines: project.line(c.points.map(world)), weight: c.weight, first: c.first }))
      const at = project.point(world([0, 0, 0]))
      const east = project.point(world([200, 0, 0]))
      // The lit ground: some 200 m across the strike, however far off, but never a speck or a sheet.
      const across = at && east ? Math.hypot(east[0] - at[0], east[1] - at[1]) : 40 * dpr
      if (at) ground = { at, r: Math.min(180 * dpr, Math.max(12 * dpr, across)) }
      glow = project.point(world(s.bolt.top)) ?? channels[0]?.lines[0]?.[0] ?? ground?.at ?? glow
    }

    // The cloud lights up: the whole sky a little, and a wide soft glow around the flash.
    const a = l.glow * b
    ctx.fillStyle = `rgba(${TINT}, ${a * 0.22})`
    ctx.fillRect(0, 0, W, H)
    const R = Math.max(W, H) * s.size
    const g = ctx.createRadialGradient(glow[0], glow[1], 0, glow[0], glow[1], R)
    g.addColorStop(0, `rgba(${TINT}, ${a})`)
    g.addColorStop(0.35, `rgba(${TINT}, ${a * 0.45})`)
    g.addColorStop(1, `rgba(${TINT}, 0)`)
    ctx.fillStyle = g
    ctx.fillRect(0, 0, W, H)

    // Where it strikes, the ground lights up.
    if (ground) {
      const r = ground.r * 1.6
      const gg = ctx.createRadialGradient(ground.at[0], ground.at[1], 0, ground.at[0], ground.at[1], r)
      gg.addColorStop(0, `rgba(255, 255, 255, ${0.75 * b * l.bolt})`)
      gg.addColorStop(0.3, `rgba(${TINT}, ${0.35 * b * l.bolt})`)
      gg.addColorStop(1, `rgba(${TINT}, 0)`)
      ctx.fillStyle = gg
      ctx.fillRect(ground.at[0] - r, ground.at[1] - r, r * 2, r * 2)
    }

    // The bolt: each channel's glow, then its core. Branches show in the first stroke only.
    ctx.lineJoin = "round"
    ctx.lineCap = "round"
    const first = brightness(s.flash, t, 0)
    for (const c of channels) {
      const ca = l.bolt * (c.first ? first : b) * (0.45 + 0.55 * c.weight)
      if (ca < 0.01 || !c.lines.length) continue
      for (const [w0, w1, colour, alpha] of PASSES) {
        ctx.strokeStyle = `rgba(${colour}, ${alpha * ca})`
        ctx.lineWidth = (w0 + w1 * c.weight) * dpr
        ctx.beginPath()
        for (const line of c.lines) {
          ctx.moveTo(line[0][0], line[0][1])
          for (let i = 1; i < line.length; i++) ctx.lineTo(line[i][0], line[i][1])
        }
        ctx.stroke()
      }
    }
  }
}

// From local metres around the map's centre to the canvas's pixels, with the map's own camera.
// A line is cut where it passes behind the camera (a bolt's top can be above it, zoomed in).
function projector(cam: Camera, W: number, H: number) {
  const pv = multiply(cam.proj, cam.view)
  const near = cam.dist * NEAR
  const clip = (p: Point) => apply(pv, p[0], p[1], p[2], 1)
  const px = (c: number[]): Px => [(c[0] / c[3] * 0.5 + 0.5) * W, (0.5 - c[1] / c[3] * 0.5) * H]
  return {
    point(p: Point): Px | null {
      const c = clip(p)
      return c[3] > near ? px(c) : null
    },
    line(pts: Point[]): Px[][] {
      const out: Px[][] = []
      let cur: Px[] = []
      let prev: number[] | null = null
      for (const p of pts) {
        const c = clip(p)
        if (prev) {
          const inA = prev[3] > near, inB = c[3] > near
          if (inA && !cur.length) cur.push(px(prev))
          if (inA && inB) cur.push(px(c))
          else if (inA !== inB) {
            const k = (near - prev[3]) / (c[3] - prev[3])
            const m = prev.map((v, i) => v + (c[i] - v) * k)
            if (inA) { cur.push(px(m)); out.push(cur); cur = [] }
            else cur = [px(m), px(c)]
          }
        }
        prev = c
      }
      if (cur.length > 1) out.push(cur)
      return out
    },
  }
}

// How the thunder hears a strike: a bolt's distance from the place looked at (the map's centre,
// on the ground) and which side of the view it struck; a flash in the cloud, somewhere off.
function heard(s: Strike, cam: Camera): Heard {
  const clampPan = (v: number) => Math.max(-0.7, Math.min(0.7, v))
  if (!s.bolt) return { distance: null, strength: 0.55, pan: clampPan((s.glowAt[0] * 2 - 1) * 0.7) }
  const [ox, oy, m] = cam.origin
  const gx = (s.at[0] - ox) / m, gy = -(s.at[1] - oy) / m
  const c = apply(multiply(cam.proj, cam.view), gx, gy, cam.ground, 1)
  return { distance: Math.hypot(gx, gy), strength: 1, pan: c[3] > 0 ? clampPan((c[0] / c[3]) * 0.7) : 0 }
}

// A point on the ground somewhere in the clear part of the view, in mercator units: where the
// eye's ray through a random spot of it meets the ground, not too far off towards the horizon.
function groundInView(cam: Camera, area: Area): [number, number] | null {
  const inv = invert(multiply(cam.proj, cam.view))
  if (!inv) return null
  const [ox, oy, m] = cam.origin
  for (let i = 0; i < 8; i++) {
    // From shares of the canvas (y down) to clip space (y up).
    const x = (area.x0 + Math.random() * (area.x1 - area.x0)) * 2 - 1
    const y = 1 - (area.y0 + Math.random() * (area.y1 - area.y0)) * 2
    const a = apply(inv, x, y, -1, 1), b = apply(inv, x, y, 1, 1)
    const n = [a[0] / a[3], a[1] / a[3], a[2] / a[3]], f = [b[0] / b[3], b[1] / b[3], b[2] / b[3]]
    if (f[2] >= n[2]) continue // the ray goes up into the sky
    const k = (cam.ground - n[2]) / (f[2] - n[2])
    if (k <= 0) continue
    const gx = n[0] + (f[0] - n[0]) * k, gy = n[1] + (f[1] - n[1]) * k
    const camH = n[2] - cam.ground
    if (Math.hypot(gx, gy) > Math.max(camH, 300) * 8) continue
    return [ox + gx * m, oy - gy * m]
  }
  return null
}
