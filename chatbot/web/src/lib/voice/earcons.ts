/* Quiet synthesised cues, so the talk has no dead air and needs no looking: listening (two notes
   up), heard (one soft tick), nothing heard (one low note), a problem (two notes down), the end
   (a falling pair). Made on the spot from sine tones; no sound files. */
import type { Earcon } from "@/lib/voice/machine"
import { audioContext } from "@/lib/voice/audio"

const NOTES: Record<Earcon, [number, number][]> = {
  listen: [[660, 0], [880, 0.09]],
  heard: [[740, 0]],
  nothing: [[392, 0]],
  error: [[440, 0], [330, 0.12]],
  end: [[784, 0], [523, 0.1]],
}

export function playEarcon(sound: Earcon, volume = 0.07) {
  const ctx = audioContext()
  if (ctx.state !== "running") return
  const t0 = ctx.currentTime + 0.01
  for (const [freq, at] of NOTES[sound]) {
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = "sine"
    osc.frequency.value = freq
    gain.gain.setValueAtTime(0, t0 + at)
    gain.gain.linearRampToValueAtTime(volume, t0 + at + 0.012)
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.16)
    osc.connect(gain).connect(ctx.destination)
    osc.start(t0 + at)
    osc.stop(t0 + at + 0.18)
  }
}
