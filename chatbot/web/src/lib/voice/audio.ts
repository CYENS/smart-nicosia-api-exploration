/* The page's one AudioContext for talking: the twin's voice, the earcons and the microphone's
   endpointing share it. Browsers only let sound start after a gesture, so the mic button's tap
   unlocks it. The voice goes through a gain and an analyser, so stop is instant and the speaking
   state can show a level. */

let ctx: AudioContext | null = null
let voiceOut: GainNode | null = null
let analyser: AnalyserNode | null = null
let samples: Float32Array<ArrayBuffer> | null = null

export function audioSupported() {
  return typeof window !== "undefined" && typeof window.AudioContext === "function"
}

export function audioContext(): AudioContext {
  if (!ctx) {
    ctx = new AudioContext({ latencyHint: "interactive" })
    analyser = ctx.createAnalyser()
    analyser.fftSize = 1024
    voiceOut = ctx.createGain()
    voiceOut.connect(analyser)
    analyser.connect(ctx.destination)
    samples = new Float32Array(analyser.fftSize)
  }
  return ctx
}

// Call inside the tap: a context made or resumed outside a gesture stays silent.
export function unlockAudio() {
  const c = audioContext()
  if (c.state === "suspended") void c.resume().catch(() => {})
  return c
}

// Where the twin's voice goes.
export function voiceOutput(): GainNode {
  audioContext()
  return voiceOut!
}

// How loud the twin's voice is right now, 0 to 1.
export function outputLevel() {
  if (!analyser || !samples) return 0
  analyser.getFloatTimeDomainData(samples)
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  return Math.min(1, Math.sqrt(sum / samples.length) * 4)
}

// A frame of the microphone as a level, 0 to 1 (speech sits around 0.2 to 0.7).
export function frameLevel(frame: Float32Array) {
  let sum = 0
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i]
  return Math.min(1, Math.sqrt(sum / Math.max(1, frame.length)) * 6)
}
