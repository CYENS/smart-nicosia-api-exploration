"""The one audio format the page sends: a WAV of 16-bit mono PCM at 16 kHz. Read strictly, so a
clip's length is known exactly before anything is spent on it."""

from __future__ import annotations

import struct

from chatbot.voice.provider import IN_RATE, Clip, VoiceError


def read_wav(data: bytes) -> Clip:
    """The PCM inside a WAV, or VoiceError("bad_audio") naming what is wrong."""
    def bad(why: str) -> VoiceError:
        return VoiceError("bad_audio", f"The recording could not be read ({why}).", 422)

    if len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        raise bad("not a WAV file")
    pos, fmt, pcm = 12, None, None
    while pos + 8 <= len(data):
        cid, size = data[pos:pos + 4], struct.unpack_from("<I", data, pos + 4)[0]
        body = data[pos + 8:pos + 8 + size]
        if cid == b"fmt ":
            if len(body) < 16:
                raise bad("a short format block")
            fmt = struct.unpack_from("<HHIIHH", body)
        elif cid == b"data":
            pcm = body
            break
        pos += 8 + size + (size & 1)
    if fmt is None or pcm is None:
        raise bad("no audio in it")
    tag, channels, rate, _, _, bits = fmt
    if tag != 1 or bits != 16 or channels != 1 or rate != IN_RATE:
        raise bad(f"expected 16 kHz mono 16-bit PCM, got {rate} Hz, {channels} channels, {bits} bits")
    if len(pcm) % 2:
        pcm = pcm[:-1]
    return Clip(pcm, rate)


def wav_bytes(pcm: bytes, rate: int = IN_RATE) -> bytes:
    """16-bit mono PCM as a WAV (for tests and fixtures)."""
    header = struct.pack("<4sI4s4sIHHIIHH4sI", b"RIFF", 36 + len(pcm), b"WAVE", b"fmt ", 16, 1, 1,
                         rate, rate * 2, 2, 16, b"data", len(pcm))
    return header + pcm
