/* Thunder, planned: what kind it is, when it arrives after its flash, which real recording plays
   it and how (`clipFor`), and how each layer of the synthesised stand-in sounds over time. Pure,
   so tests/weather-lightning.test.ts can run it; lib/weather/sound.ts plays it.

   Thunder is as natural as it can be made and still peaceful. It comes after its flash at the
   speed of sound, about three seconds a kilometre. Far off only its low notes reach you, a long
   bassy rumble; nearer it rolls, booms or cracks, and a crack tears for half a second before it
   rolls away. Never startling: no layer starts in less than 30 ms, the sharpest stays below
   3 kHz, and the nearest is still quiet beside a real one. */

export type ThunderKind = "rumble" | "roll" | "boom" | "crack"

// One layer: noise through filters, its loudness over time.
export type Layer = {
  noise: "brown" | "pink" // brown for the deep bass, pink for the rumble's voice and a crack's texture
  at: number // seconds after the thunder arrives
  seconds: number
  curve: Float32Array // loudness, 0 to 1, from start to end
  level: number // how loud at its loudest, before the volume: up to 1 for the bass, 2 for the voice
  lowpass: [number, number] // Hz at its start and its end (the rumble deepens as it rolls away)
  highpass: number // Hz
  bass: number // dB of low shelf boost, for the bassy kinds
}

export type Thunder = { kind: ThunderKind; delay: number; seconds: number; layers: Layer[] }

type Rand = () => number

const SPEED_OF_SOUND = 343 // metres a second
const STEPS = 256
export const MIN_RISE = 0.03 // seconds: the fastest any layer swells, so nothing clicks or startles
export const MAX_TONE = 3000 // Hz: the sharpest a crack opens up to
// Each kind evened out by ear's measure (lib/weather/sound.ts): the bassy ones carry more energy
// for the same curve, so they are taken down to sit with the others.
const KIND_LEVEL: Record<ThunderKind, number> = { rumble: 1, roll: 0.85, boom: 0.75, crack: 1 }

const VOICE = 2 // the rumble's voice beside its bass

// When the thunder arrives after its flash, in seconds: the time sound takes to come `distance`
// metres, at least a breath (a strike next door) and at most 8 s (so it still belongs to its flash).
export const MAX_DELAY = 8
export function thunderDelay(distance: number) {
  return Math.min(MAX_DELAY, Math.max(0.25, distance / SPEED_OF_SOUND))
}

// The kind, by how near (1 overhead, 0 from 8 km off) and chance: far off nearly always a rumble;
// near, mostly cracks and booms.
export function thunderKind(rand: Rand, near: number): ThunderKind {
  const r = rand()
  if (near > 0.75) return r < 0.5 ? "crack" : r < 0.85 ? "boom" : "roll"
  if (near > 0.4) return r < 0.15 ? "crack" : r < 0.45 ? "boom" : r < 0.9 ? "roll" : "rumble"
  return r < 0.65 ? "rumble" : "roll"
}

// Thunder from a strike `distance` metres off (null: a flash inside the cloud, some way off), of
// `strength` (a bolt 1, a flash in the cloud less); `kind` to hear one kind in particular.
export function thunderOf(rand: Rand, distance: number | null, strength: number, kind?: ThunderKind): Thunder {
  const d = distance ?? 3000 + rand() * 7000
  const near = Math.max(0, 1 - d / 8000)
  kind ??= thunderKind(rand, near)
  const loud = Math.max(0, Math.min(1, strength)) * (0.35 + 0.65 * near) * KIND_LEVEL[kind]
  const between = (a: number, b: number) => a + rand() * (b - a)
  const layers: Layer[] = []
  // The body, in two layers on one curve: the deep bass (brown noise) that headphones and good
  // speakers carry, and the rumble's voice (pink noise from about 120 Hz up) that a laptop's
  // small speakers can play, without which the thunder would be all but silent on them.
  const body = (seconds: number, rise: number, rolls: number, lowpass: [number, number], bass: number, voice: [number, number], at = 0, level = loud) => {
    const curve = rolling(rand, seconds, rise, rolls)
    layers.push({ noise: "brown", at, seconds, curve, level, lowpass, highpass: 25, bass })
    layers.push({ noise: "pink", at, seconds, curve, level: level * VOICE, lowpass: voice, highpass: 120, bass: 0 })
  }
  switch (kind) {
    case "rumble": // far off: deep, slow to swell, long
      body(between(7, 11), between(0.7, 1.3), 2 + Math.floor(rand() * 3), [between(150, 200), between(60, 75)], 4, [between(380, 480), between(150, 180)])
      break
    case "roll": // a few rolls, with more body
      body(between(5, 9), between(0.3, 0.6), 3 + Math.floor(rand() * 3), [between(320, 480), between(90, 120)], 2, [between(650, 850), between(180, 230)])
      break
    case "boom": // close and bassy: a full low thump, then a short roll
      body(between(4, 7), between(0.1, 0.18), 1 + Math.floor(rand() * 2), [between(220, 300), between(55, 70)], 7, [between(450, 600), between(140, 170)])
      break
    case "crack": { // close and sharper: a tearing crackle that turns into a roll
      const tear = between(0.4, 0.8)
      layers.push({
        noise: "pink", at: 0, seconds: tear + 0.3, curve: crackle(rand, tear + 0.3, tear), level: loud * between(0.45, 0.6),
        lowpass: [between(2200, MAX_TONE), between(900, 1300)], highpass: between(350, 500), bass: 0,
      })
      body(between(5, 8), between(0.08, 0.15), 2 + Math.floor(rand() * 3), [between(500, 700), between(100, 130)], 3, [between(850, 1100), between(200, 260)], between(0.05, 0.15))
      break
    }
  }
  return { kind, delay: thunderDelay(d), seconds: Math.max(...layers.map((l) => l.at + l.seconds)), layers }
}

// -- recordings --------------------------------------------------------------------------------

// Real thunder, cut from three recordings into whole thunders, each evened out to the same
// loudness (its loudest 0.4 s at -16 dBFS) and kept in public/sounds/thunder (credits in its
// README). The synthesised thunder above plays only until they have loaded, or if they can't.
export const CLIPS: { file: string; kind: ThunderKind }[] = [
  ...[1, 2, 3].map((i) => ({ file: `rumble-${i}.mp3`, kind: "rumble" as const })),
  ...[1, 2, 3, 4].map((i) => ({ file: `roll-${i}.mp3`, kind: "roll" as const })),
  ...[1, 2, 3, 4].map((i) => ({ file: `boom-${i}.mp3`, kind: "boom" as const })),
  ...[1, 2, 3].map((i) => ({ file: `crack-${i}.mp3`, kind: "crack" as const })),
]

// How a recording is played for one strike.
export type ClipPlay = {
  clip: number // which of CLIPS
  rate: number // its speed, and so its pitch: a little slower is deeper and bigger
  lowpass: number // Hz: the air takes the highs off thunder from far away
  level: number // 0 to 1, before the volume
}

// Each kind of recording evened out against the others by measure (lib/weather/sound.ts).
const CLIP_LEVEL: Record<ThunderKind, number> = { rumble: 1, roll: 0.8, boom: 0.75, crack: 1 }

// A recording for a thunder: one of its kind at random, never the one heard just before (`last`)
// when there is another, a little slower or quicker each time so no two sound the same, the
// farther the more muffled and the quieter.
export function clipFor(rand: Rand, t: Thunder, distance: number | null, strength: number, last = -1): ClipPlay {
  const d = distance ?? 3000 + rand() * 7000
  const near = Math.max(0, 1 - d / 8000)
  const ofKind = CLIPS.map((c, i) => (c.kind === t.kind ? i : -1)).filter((i) => i >= 0)
  const pool = ofKind.length > 1 ? ofKind.filter((i) => i !== last) : ofKind
  const clip = pool[Math.floor(rand() * pool.length) % pool.length]
  return {
    clip,
    rate: (t.kind === "rumble" ? 0.86 : 0.9) + rand() * 0.16,
    lowpass: Math.min(MAX_LOWPASS, 600 + 7000 * near ** 1.5),
    level: Math.max(0, Math.min(1, strength)) * (0.35 + 0.65 * near) * CLIP_LEVEL[t.kind],
  }
}
export const MAX_LOWPASS = 8000

// A swell, then more rolls, each fainter and later, dying away to silence at the end.
function rolling(rand: Rand, seconds: number, rise: number, more: number): Float32Array {
  type Bump = { at: number; peak: number; rise: number; decay: number }
  const bumps: Bump[] = [{ at: 0, peak: 1, rise: Math.max(MIN_RISE, rise), decay: 0.8 + rand() * 0.7 }]
  let at = bumps[0].rise
  for (let i = 0; i < more; i++) {
    at += 0.4 + rand() * 1.1
    if (at > seconds * 0.7) break
    bumps.push({ at, peak: (0.35 + rand() * 0.45) * 0.85 ** i, rise: 0.25 + rand() * 0.4, decay: 0.6 + rand() * 0.9 })
  }
  return shape(seconds, bumps)
}

// A crack's tearing: a first sharp-ish burst (still 30 ms or more to rise), then a quick run of
// smaller ones over `tear` seconds, each shorter and fainter.
function crackle(rand: Rand, seconds: number, tear: number): Float32Array {
  const bumps = [{ at: 0, peak: 1, rise: MIN_RISE + rand() * 0.03, decay: 0.08 + rand() * 0.07 }]
  const n = 4 + Math.floor(rand() * 6)
  for (let i = 1; i <= n; i++) {
    bumps.push({ at: (i / (n + 1)) * tear + (rand() - 0.5) * 0.04, peak: (0.3 + rand() * 0.5) * (1 - (0.6 * i) / n), rise: MIN_RISE + rand() * 0.02, decay: 0.03 + rand() * 0.07 })
  }
  return shape(seconds, bumps)
}

// Bumps to a curve: each rises along a half cosine and dies away; they add up to at most 1, and
// the last moments fade to nothing so the sound never stops short.
function shape(seconds: number, bumps: { at: number; peak: number; rise: number; decay: number }[]): Float32Array {
  const curve = new Float32Array(STEPS)
  const tail = Math.round(STEPS * 0.15)
  for (let i = 0; i < STEPS; i++) {
    const t = (i / (STEPS - 1)) * seconds
    let v = 0
    for (const b of bumps) {
      const dt = t - b.at
      if (dt < 0) continue
      v += b.peak * (dt < b.rise ? 0.5 - 0.5 * Math.cos((Math.PI * dt) / b.rise) : Math.exp(-(dt - b.rise) / b.decay))
    }
    const out = i >= STEPS - tail ? (STEPS - 1 - i) / (tail - 1) : 1
    curve[i] = Math.min(1, v) * out
  }
  return curve
}
