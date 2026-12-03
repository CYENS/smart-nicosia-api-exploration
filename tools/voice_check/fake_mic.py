"""Writes a browser init script that stands in for the microphone, for checking the spoken
conversation without one (docs/voice-conversation.md).

The script replaces getUserMedia's audio with a stream the page can be made to "hear":
window.__say("how_busy_en") plays a speech fixture into it (tests/fixtures/voice/*.wav, made with
macOS `say`), window.__cough() a short burst of noise. Run with the fake speech provider
(CHATBOT_VOICE=fake) so no speech key is needed; the questions still go to Claude.

    uv run python tools/voice_check/fake_mic.py /path/to/fake-mic.js

then, in Playwright: await page.addInitScript({ path: "/path/to/fake-mic.js" }).
"""

from __future__ import annotations

import base64
import json
import sys
from pathlib import Path

FIXTURES = Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "voice"

SCRIPT = """(() => {
  const FIX = %s;
  const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer;
  let ctx = null, dest = null;
  const ensure = () => {
    if (!ctx) { ctx = new AudioContext(); dest = ctx.createMediaStreamDestination(); }
    if (ctx.state !== "running") ctx.resume().catch(() => {});
    return ctx;
  };
  const play = async (buffer, gain) => {
    const c = ensure(); await c.resume();
    const src = c.createBufferSource(); src.buffer = buffer;
    const g = c.createGain(); g.gain.value = gain; src.connect(g).connect(dest);
    window.__saying = true; src.start();
    return new Promise((r) => { src.onended = () => { window.__saying = false; r(buffer.duration); }; });
  };
  window.__say = async (name, gain = 1) => play(await ensure().decodeAudioData(bytes(FIX[name])), gain);
  // A clip's 16 kHz 16-bit PCM, for feeding a stream by hand (the realtime listening spike).
  window.__fixturePcm = (name) => {
    const b = new Uint8Array(bytes(FIX[name])); const v = new DataView(b.buffer);
    for (let p = 12; p + 8 <= b.length; p += 8 + v.getUint32(p + 4, true)) {
      if (String.fromCharCode(...b.subarray(p, p + 4)) === "data") return b.slice(p + 8, p + 8 + v.getUint32(p + 4, true));
    }
    return null;
  };
  window.__cough = async (seconds = 0.15, gain = 0.6) => {
    const c = ensure(); const n = Math.round(c.sampleRate * seconds);
    const b = c.createBuffer(1, n, c.sampleRate); const d = b.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-4 * i / n);
    return play(b, gain);
  };
  const md = navigator.mediaDevices;
  if (md) {
    const real = md.getUserMedia ? md.getUserMedia.bind(md) : null;
    md.getUserMedia = async (c) => {
      if (c && c.audio) { ensure(); return new MediaStream(dest.stream.getAudioTracks().map((t) => t.clone())); }
      return real ? real(c) : Promise.reject(new DOMException("No device", "NotFoundError"));
    };
  }
})();
"""


def main() -> None:
    out = Path(sys.argv[1] if len(sys.argv) > 1 else "fake-mic.js")
    clips = {p.stem: base64.b64encode(p.read_bytes()).decode() for p in sorted(FIXTURES.glob("*.wav"))}
    out.write_text(SCRIPT % json.dumps(clips), encoding="utf-8")
    print(f"{out}: {', '.join(clips)}")


if __name__ == "__main__":
    main()
