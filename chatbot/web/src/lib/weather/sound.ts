/* The weather's sound, kept peaceful: soft rain while it rains, breathing slowly rather than
   hissing, and in a thunderstorm thunder after each flash (lib/weather/lightning.ts), later and
   softer the farther off it struck (sound takes about three seconds a kilometre) and from the side
   of the view it struck on. Far off a deep rumble; nearer a roll, a bassy boom or a softened crack
   (lib/weather/thunder.ts plans each). All of it made on the spot with the Web Audio API from
   filtered noise, so there is nothing to download.

   A browser lets a page make sound only once someone has clicked or pressed a key on it, so it
   starts then. It is silent while the page is hidden, with "Weather on the map" off, and with
   "Weather sounds" off in the weather settings, which also set its volume (lib/weather/map.ts). */
import { thunderOf, type Thunder, type ThunderKind } from "@/lib/weather/thunder"

// Measured at the default volume (60%), rendered offline through playThunder (loudest 0.3 s),
// also through a 200 Hz highpass for a laptop's small speakers: a storm's rain about -31 dBFS,
// a drizzle about -39; on a laptop a far rumble about -24, a roll or a boom about -20, a near
// crack about -16, every peak about -4 or quieter. So thunder stands clear of the rain on any
// speaker, without startling.
const LEVEL = 0.55 // the whole at full volume, before the compressor
const THUNDER = 1.7 // thunder over the rain
const NOISE_S = 8 // seconds of noise, looped

export class WeatherSound {
  private ctx: AudioContext | null = null
  private master: GainNode | null = null
  private rainGain: GainNode | null = null
  private rainTone: BiquadFilterNode | null = null
  private pink: AudioBuffer | null = null
  private brown: AudioBuffer | null = null
  private wanted = false // the setting, with the weather on the map
  private volume = 0.6
  private rain = 0
  private storm = 0
  private unlocked = false
  private sleepTimer = 0
  private last = { level: -1, rain: -1 }

  constructor() {
    // The first click or key press anywhere lets the page make sound (and a context made before it
    // would only warn): until then nothing is made.
    const unlock = () => {
      this.unlocked = true
      this.update()
      if (this.ctx?.state === "running") for (const e of GESTURES) window.removeEventListener(e, unlock, true)
    }
    for (const e of GESTURES) window.addEventListener(e, unlock, { capture: true, passive: true })
    document.addEventListener("visibilitychange", () => this.update())
  }

  // What there is to hear: whether sound is wanted, how hard it rains and storms (0 to 1), and the
  // volume (0 to 1).
  set(wanted: boolean, rain: number, storm: number, volume: number) {
    this.wanted = wanted
    this.rain = rain
    this.storm = storm
    this.volume = volume
    this.update()
  }

  // Whether anything is to be heard now.
  get audible() {
    return this.wanted && !document.hidden && (this.rain > 0.01 || this.storm > 0.05)
  }

  // For checking by hand (window.__weather.audio()): whether it can play, and what plays.
  status() {
    return { audible: this.audible, unlocked: this.unlocked, state: this.ctx?.state ?? "none", rain: this.rain, storm: this.storm, volume: this.volume, thunders: this.thunders }
  }
  private thunders: string[] = [] // the kinds of the last thunders, for checking by hand

  // Thunder from a flash: `distance` in metres from the place looked at (null: in the cloud,
  // somewhere off), its strength (0 to 1) and its side (-1 left, 1 right). It arrives as long
  // after the flash as sound takes to come that far (lib/weather/thunder.ts plans it).
  thunder(distance: number | null, strength: number, pan: number, kind?: ThunderKind) {
    const ctx = this.ctx
    if (!this.audible || !ctx || ctx.state !== "running" || !this.master) return
    if (!this.brown || !this.pink) return
    const plan = thunderOf(Math.random, distance, strength, kind)
    playThunder(ctx, plan, { brown: this.brown, pink: this.pink }, this.master, ctx.currentTime + plan.delay, pan)
    this.thunders.push(plan.kind)
    if (this.thunders.length > 20) this.thunders.shift()
  }

  private update() {
    if (!this.audible) { this.sleep(); return }
    if (!this.unlocked || !this.init()) return
    const ctx = this.ctx!
    window.clearTimeout(this.sleepTimer)
    this.sleepTimer = 0
    if (ctx.state === "suspended") void ctx.resume()
    const t = ctx.currentTime
    const level = this.volume * LEVEL
    if (Math.abs(level - this.last.level) > 0.005) {
      this.master!.gain.cancelScheduledValues(t)
      this.master!.gain.setTargetAtTime(level, t, 0.4)
      this.last.level = level
    }
    // Rain: from a few soft drops in a drizzle to a full, even downpour, never sharp.
    if (Math.abs(this.rain - this.last.rain) > 0.01) {
      const r = this.rain > 0.01 ? 0.2 + 0.45 * this.rain : 0
      this.rainGain!.gain.cancelScheduledValues(t)
      this.rainGain!.gain.setTargetAtTime(r, t, 1.2)
      this.rainTone!.frequency.setTargetAtTime(700 + 1300 * this.rain, t, 1.2)
      this.last.rain = this.rain
    }
  }

  // Quiet: fade out, then let the machine rest.
  private sleep() {
    const ctx = this.ctx
    if (!ctx || ctx.state !== "running" || this.sleepTimer) return
    this.master!.gain.cancelScheduledValues(ctx.currentTime)
    this.master!.gain.setTargetAtTime(0, ctx.currentTime, 0.25)
    this.last.level = -1
    this.sleepTimer = window.setTimeout(() => {
      this.sleepTimer = 0
      if (!this.audible) void ctx.suspend()
    }, 1500)
  }

  private init() {
    if (this.ctx) return true
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!Ctx) return false
    const ctx = new Ctx()
    this.ctx = ctx
    this.pink = noise(ctx, "pink")
    this.brown = noise(ctx, "brown")
    // Everything through a gentle compressor, so a near roll of thunder never jumps out.
    const comp = ctx.createDynamicsCompressor()
    comp.threshold.value = -20
    comp.ratio.value = 3
    comp.attack.value = 0.05
    comp.release.value = 0.5
    comp.connect(ctx.destination)
    this.master = ctx.createGain()
    this.master.gain.value = 0
    this.master.connect(comp)
    // Rain: pink noise, the low rumble and the high hiss taken off, breathing slowly.
    const src = ctx.createBufferSource()
    src.buffer = this.pink
    src.loop = true
    const hp = ctx.createBiquadFilter()
    hp.type = "highpass"
    hp.frequency.value = 220
    this.rainTone = ctx.createBiquadFilter()
    this.rainTone.type = "lowpass"
    this.rainTone.frequency.value = 900
    this.rainTone.Q.value = 0.3
    this.rainGain = ctx.createGain()
    this.rainGain.gain.value = 0
    const breath = ctx.createOscillator()
    breath.frequency.value = 0.07
    const depth = ctx.createGain()
    depth.gain.value = 0.04
    breath.connect(depth).connect(this.rainGain.gain)
    src.connect(hp).connect(this.rainTone).connect(this.rainGain).connect(this.master)
    src.start()
    breath.start()
    return true
  }
}

const GESTURES = ["pointerdown", "keydown", "touchend"] as const

// One thunder, from `t0` on: each layer's noise through a highpass, a lowpass that deepens as it
// rolls away and a low shelf for the bassy kinds, shaped by its curve, panned to its side. The
// same for the page and for measuring it offline.
export function playThunder(
  ctx: BaseAudioContext, plan: Thunder, noise: { brown: AudioBuffer; pink: AudioBuffer }, out: AudioNode, t0: number, pan: number,
) {
  const p = ctx.createStereoPanner()
  p.pan.value = pan
  p.connect(out)
  let left = plan.layers.length
  for (const l of plan.layers) {
    const start = t0 + l.at
    const src = ctx.createBufferSource()
    src.buffer = noise[l.noise]
    src.loop = true
    const hp = ctx.createBiquadFilter()
    hp.type = "highpass"
    hp.frequency.value = l.highpass
    const lp = ctx.createBiquadFilter()
    lp.type = "lowpass"
    lp.Q.value = 0.5
    lp.frequency.setValueAtTime(l.lowpass[0], start)
    lp.frequency.exponentialRampToValueAtTime(l.lowpass[1], start + l.seconds)
    const shelf = ctx.createBiquadFilter()
    shelf.type = "lowshelf"
    shelf.frequency.value = 110
    shelf.gain.value = l.bass
    const g = ctx.createGain()
    g.gain.value = 0
    g.gain.setValueCurveAtTime(l.curve.map((v) => v * l.level * THUNDER), start, l.seconds)
    src.connect(hp).connect(lp).connect(shelf).connect(g).connect(p)
    src.start(start, Math.random() * NOISE_S)
    src.stop(start + l.seconds + 0.1)
    src.onended = () => {
      for (const n of [src, hp, lp, shelf, g]) n.disconnect()
      if (--left === 0) p.disconnect()
    }
  }
}

// Seconds of stereo noise, each side its own so the sound has width: pink for rain, brown (deeper
// still) for thunder. Made a little longer than the loop, and the extra faded into its start, so
// the loop has no seam.
export function noise(ctx: BaseAudioContext, kind: "pink" | "brown") {
  const n = ctx.sampleRate * NOISE_S
  const f = Math.round(ctx.sampleRate * 0.5)
  const buf = ctx.createBuffer(2, n, ctx.sampleRate)
  const raw = new Float32Array(n + f)
  for (let ch = 0; ch < 2; ch++) {
    const d = raw
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, last = 0
    for (let i = 0; i < n + f; i++) {
      const w = Math.random() * 2 - 1
      if (kind === "brown") {
        last = (last + 0.02 * w) / 1.02
        d[i] = last * 3.5
      } else {
        // Paul Kellet's pink noise.
        b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852
        b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898
        d[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11
        b6 = w * 0.115926
      }
    }
    const out = buf.getChannelData(ch)
    out.set(raw.subarray(0, n))
    for (let i = 0; i < f; i++) {
      const k = i / f
      out[i] = raw[i] * k + raw[n + i] * (1 - k)
    }
  }
  return buf
}
