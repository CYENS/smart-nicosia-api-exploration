# Voice fixtures

`elevenlabs_*.json` follow the shapes in ElevenLabs' API reference (read 1 December 2026), not
captured responses: there was no key when they were written. Replace them with captured ones
(audio never, just the JSON) once a key is in `.env`.

The `.wav` clips were made with macOS `say`, converted to 16 kHz mono 16-bit PCM:

    say -v Samantha -o q.aiff "How busy is the centre right now?"
    afconvert -f WAVE -d LEI16@16000 -c 1 q.aiff how_busy_en.wav
