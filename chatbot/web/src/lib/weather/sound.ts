/* The weather's sound, kept peaceful: soft rain while it rains, breathing slowly rather than
   hissing, and in a thunderstorm thunder after each flash (lib/weather/lightning.ts), later and
   softer the farther off it struck (sound takes about three seconds a kilometre) and from the side
   of the view it struck on. Far off a deep rumble; nearer a roll, a bassy boom or a crack
   (lib/weather/thunder.ts plans each). The thunder is real: recordings fetched the first time a
   storm is heard (about 1.2 MB, then kept by the browser), each played a little slower or quicker
   and the farther the more muffled. Until they have come, or if they can't, a stand-in made from
   filtered noise plays instead. The rain is made from filtered noise.

   A browser lets a page make sound only once someone has clicked or pressed a key on it, so it
   starts then. It is silent while the page is hidden, with "Weather on the map" off, and with
   "Weather sounds" off in the weather settings, which also set its volume (lib/weather/map.ts). */
import { CLIPS, clipFor, thunderOf, type ClipPlay, type Thunder, type ThunderKind } from "@/lib/weather/thunder"

const CLIP_URL = (file: string) => `${import.meta.env.BASE_URL}sounds/thunder/${file}`

// Measured at the default volume (60%), rendered offline through playClip and playThunder
// (loudest 0.3 s), also through a 200 Hz highpass for a laptop's small speakers: a storm's rain
// about -31 dBFS, a drizzle about -39; on a laptop the recordings of a far rumble about -23, a
// roll -19 to -22, a boom -20 to -23, a near crack -16 to -18, every peak about -4 or quieter,
// and the stand-in about the same. So thunder stands clear of the rain on any speaker, without
// startling.
const LEVEL = 0.55 // the whole at full volume, before the compressor
const THUNDER = 1.7 // thunder over the rain
const RECORDED = 4 // the recordings over the rain (they come evened out at -16 dBFS)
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
  private clips: (AudioBuffer | null)[] = CLIPS.map(() => null) // the recordings, as they come
  private fetching = false
  private lastClip = -1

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
    this.fetchClips()
    const plan = thunderOf(Math.random, distance, strength, kind)
    const t0 = ctx.currentTime + plan.delay
    const play = clipFor(Math.random, plan, distance, strength, this.lastClip)
    const clip = this.clips[play.clip]
    if (clip) {
      playClip(ctx, clip, play, this.master, t0, pan)
      this.lastClip = play.clip
    } else {
      playThunder(ctx, plan, { brown: this.brown, pink: this.pink }, this.master, t0, pan)
    }
    this.thunders.push(clip ? CLIPS[play.clip].file : `${plan.kind} (made)`)
    if (this.thunders.length > 20) this.thunders.shift()
  }

  // The recordings, fetched once, the first time a storm is heard; one that can't be had leaves
  // the stand-in to play for it.
  private fetchClips() {
    const ctx = this.ctx
    if (this.fetching || !ctx) return
    this.fetching = true
    CLIPS.forEach((c, i) => {
      fetch(CLIP_URL(c.file))
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`${r.status}`))))
        .then((b) => ctx.decodeAudioData(b))
        .then((buf) => { this.clips[i] = buf })
        .catch((e) => console.warn(`thunder ${c.file}: ${e}`))
    })
  }

  private update() {
    if (!this.audible) { this.sleep(); return }
    if (!this.unlocked || !this.init()) return
    const ctx = this.ctx!
    window.clearTimeout(this.sleepTimer)
    this.sleepTimer = 0
    if (ctx.state === "suspended") void ctx.resume()
    if (this.storm > 0.05) this.fetchClips()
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

// A recording of thunder from `t0` on: at its speed, through the air's lowpass, at its level,
// panned to its side. It starts with a 15 ms swell so nothing clicks. The same for the page and
// for measuring it offline.
export function playClip(ctx: BaseAudioContext, clip: AudioBuffer, play: ClipPlay, out: AudioNode, t0: number, pan: number) {
  const src = ctx.createBufferSource()
  src.buffer = clip
  src.playbackRate.value = play.rate
  const lp = ctx.createBiquadFilter()
  lp.type = "lowpass"
  lp.Q.value = 0.5
  lp.frequency.value = play.lowpass
  const g = ctx.createGain()
  const level = play.level * RECORDED
  g.gain.setValueAtTime(0, t0)
  g.gain.linearRampToValueAtTime(level, t0 + 0.015)
  const p = ctx.createStereoPanner()
  p.pan.value = pan
  src.connect(lp).connect(g).connect(p).connect(out)
  src.start(t0)
  src.onended = () => { for (const n of [src, lp, g, p]) n.disconnect() }
}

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
