# Talking with the twin

Tap the microphone beside the question field (in the conversation or the ask bar) and talk. The
twin listens, notices when you have finished, and answers aloud in a natural voice while the map,
the charts and the inspector move as they do for a typed question. Then it listens again, until
you end it. It feels like asking a guide who knows the city: short spoken answers, with the
detail on screen.

- **Hands-free.** One tap starts a conversation; another (or the close button on the strip, or
  Esc twice) ends it. A quiet minute stops listening, and 20 minutes ends the talk whatever is
  going on (it lets the sentence being said finish).
- **Talk over it.** Two words of yours stop the twin's voice at once, and what you say is the
  next question. Its own voice through the speakers doesn't count, and neither does a cough.
- **Pauses.** Stop to think mid-sentence and it waits for the rest. If you go on before the answer
  is complete, the two parts are asked as one question.
- **Push to talk.** In a noisy room, hold Space (outside a field) while you speak. With no
  conversation on, a short hold (0.3 s) starts one; a tap does nothing, and where talking isn't
  set up Space is left alone.
- **Esc** stops the voice (the answer still comes as text); Esc again ends the conversation.
- **Always on screen.** A strip shows what is happening: listening, with your words as you say
  them; the tool the twin is using ("Counting traffic"); and the sentence it is saying, as a
  caption, so it works with the sound off. Quiet tones mark listening and the end of your turn.
- **Languages.** Speak English or Greek (or Turkish, Russian and others): it answers in the
  language you spoke.
- **Listen to any answer.** The speaker button under an answer reads it aloud. The settings can
  read every typed answer aloud too.
- **Your settings** (Settings, Voice): the voice, speed, the language to listen for (Auto,
  English or Greek), whether talking over the twin stops it, the tones, and reading typed answers
  aloud. Kept on your device.

## What leaves the device, and what it costs

Speech goes to [ElevenLabs](https://elevenlabs.io): Scribe hears, a Flash voice speaks. The twin's
server keeps no audio. An admin chooses how it listens, on `/admin` (Talking, Listening):

| | Live (the default) | On this device | LiveKit (WebRTC) |
| --- | --- | --- | --- |
| What is sent | the microphone, streamed from the browser to Scribe v3 Live while a conversation is on | only each question, found in the browser by Silero, then sent through the server to batch Scribe | full-duplex WebRTC audio to LiveKit, cleaned with Krisp BVC, then heard by Scribe v3 Live and spoken by Flash in the agent worker |
| Pauses | waited out (turn prediction) | a 0.7 s pause ends a question (the parts are joined) | multilingual turn detector + Silero VAD |
| Noisy rooms & speakers | word-overlap echo filter (70%) | stricter VAD threshold while speaking | WebRTC hardware AEC + Krisp BVC + adaptive false-interruption resume |
| Disconnections | WebSocket drop ends the talk | per-clip HTTP retry | automatic ICE/WebRTC reconnection |
| Your words on screen as you speak | yes | no | yes |
| Billed | every second streamed while a conversation is open, quiet included | each question's seconds | every second active in the room |
| First use | instant | loads a 17 MB listening model | instant (lazy-loads `livekit-client` only when chosen) |

List prices (US dollars, read 1 December 2026, [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing),
[ElevenLabs](https://elevenlabs.io/pricing/api)): Claude Sonnet 5.5 $2 a million input tokens,
$10 output, cache reads $0.10, cache writes $2.50; ElevenLabs Flash $0.04 per 1,000 characters
said; Scribe batch $0.20 an hour heard, Scribe v3 Live $0.22 an hour, name hints $0.05 an hour more.

A typical spoken exchange, measured (English, live listening, warm cache):

| Part | Measured | Cost |
| --- | --- | --- |
| Claude (Sonnet 5.5) | 282k cache-read tokens, 1.6k written, 422 out | $0.036 (70%) |
| Speech out | 344 characters (67 credits) | $0.014 (26%) |
| Speech in | 30 s streamed, with name hints | $0.002 (4%) |
| **Total** | | **about $0.05** |

The first question after the server starts (or after 5 quiet minutes on the whole server) pays
once for writing the prompt cache: about 70k tokens, $0.17. Each spoken exchange's `chat turn`
line in the server log carries all three parts: Claude's tokens, `heard_s`, `said_chars` and
`credits`.

**What it may spend.** Per request: a clip at most 30 s, a piece of an answer at most 600
characters. Per person per hour: 120 questions heard and 15,000 characters said. For the whole
server per day: 100,000 characters said and 2 hours heard (about $4.40 at list prices). At a cap
the conversation carries on as text and says why. Admins change these on `/admin`; the
environment gives the defaults (below).

## How it is built

Claude stays the brain: speech to text, the normal agent turn with its tools, text to speech, so
every number still comes from a tool.

**Server** ([chatbot/voice/](../chatbot/voice/), [chatbot/routes/voice.py](../chatbot/routes/voice.py)):

- `provider.py` is the seam: hear one clip, say a piece of text as streamed PCM, list voices.
  `elevenlabs.py` is the adapter (plain HTTP through `httpx2`; a second provider is one more
  module), `fake.py` a deterministic stand-in for tests and checks.
- `service.py` holds the provider, the limits (`limits.py`, per request and per person), the
  daily cap and the per-exchange ledger (`usage.py`), the admin's settings (`config.py`, kept in
  `voice_settings.json` beside the twin's memory, so in Docker it is on the `data/memory` volume and a deploy keeps it) and the names to listen for (`hints.py`).
- `livekit_agent.py` & `text.py` (optional `livekit` mode): a LiveKit Agents worker (`uv run
  chatbot-livekit dev` locally, or auto-started by `deploy/entrypoint.sh` in Docker when
  `LIVEKIT_URL`, `LIVEKIT_API_KEY`, and `LIVEKIT_API_SECRET` are set). It uses Krisp BVC,
  ElevenLabs Scribe v3 Live STT, Silero VAD + LiveKit TurnDetector, adaptive interruption
  handling with `resume_false_interruption=True`, and ElevenLabs Flash TTS, while wrapping `/api/chat`
  as a custom `LLM` so Claude keeps all tools, memory, and prompt caching. Right before each turn,
  it pulls fresh map/inspector/clock context from the browser via LiveKit RPC (`nicosia.getContext`)
  and streams all structured chat/map/chart events back over the `"nicosia.events"` data channel.
- Routes: `GET /api/voice` (what talking can do here, which listener the page uses, and whether
  LiveKit is configured), `POST /api/voice/listen` (a single-use token for live listening, so the
  key stays here), `POST /api/voice/livekit/token` (short-lived LiveKit room token + agent dispatch),
  `POST /api/voice/livekit/usage`, `POST /api/voice/transcribe` (one clip), `POST /api/voice/speak`
  (streamed PCM), `POST /api/voice/listened` (seconds streamed, for the day's count), and
  `GET`/`PUT /api/admin/voice` (the admin settings, changed with `CHATBOT_ADMIN_PASSWORD`). All
  behind the same guard as the rest of `/api`.
- The turn: `format_context` adds one validated `spoken:` line ("yes, your answer is read aloud,
  so at most three short sentences; they spoke Greek", plus `interrupted_after` when a spoken
  answer was cut short), and the system prompt ends with a stable "Spoken conversations" section:
  a few words before the first tool call, a short answer, two numbers at most, pointing at what this
  turn drew, no screen tips, names resolved with the tools, the language spoken, `<next>` never read
  and `<choices>` said aloud.

**Page** ([chatbot/web/src/lib/voice/](../chatbot/web/src/lib/voice/), [components/voice/](../chatbot/web/src/components/voice/)):

- `machine.ts` is the conversation as a pure state machine (tested): hands-free turns, talking
  over the twin, joining, push to talk, every failure. `conversation.ts` runs it, with its effects,
  or delegates to the lazily-loaded WebRTC `LiveKitSession` (`livekit.ts` & `livekit-helpers.ts`)
  when `caps.listener === "livekit"`.
- `listener.ts` is the listening seam: `realtime.ts` (Scribe v3 Live from the browser, an audio
  worklet at 16 kHz, our own early commit when Scribe is sure the turn is over, echo by words),
  `clips.ts` (Silero and batch Scribe) and `scripted.ts` (no microphone; checks say what was heard
  with `window.__hear`). `turns.ts` holds the echo and end-of-turn rules (tested).
- `sentences.ts` cuts the streaming answer into sentences (decimals, times, abbreviations and the
  Greek question mark don't split) and cleans them for a voice (tested). `speaker.ts` fetches
  each sentence's audio one ahead and plays it gaplessly on one AudioContext. `reader.ts` is
  Listen and read-aloud. `earcons.ts` the tones.
- The chat store only gains a `spoken` flag on `send` and on the turn.

## Speed

Measured with the real services (live listening, the fixture clips played into a stand-in
microphone, 1 December 2026), from the end of the speech:

| | Turn ended | Words to Claude | First text | First audio |
| --- | --- | --- | --- | --- |
| English, "How busy is the centre right now?" | 1.09 s | +0.23 s | +1.11 s | 2.79 s |
| English, "Is there parking near Onasagorou Street?" | 1.02 s | +0.23 s | +0.91 s | 2.52 s |
| Greek, "Πόσο κόσμο έχει το κέντρο τώρα;" | 1.40 s | +0.23 s | +2.86 s | 4.61 s |

Where it goes: the end of the turn (Scribe's turn prediction, or our commit once it is 75% sure or
the words stop on a question mark), then Claude to its first words, then about 0.3 s for the
sentence and the voice's first sound (Flash answers in about 0.2 s once its connection is warm).
Claude's opening words ("Let me check the cameras.") stream as text before the tools, so they are
said at once; when it goes to a tool first, a holding phrase ("One moment, I'm checking.") fills
the gap.

**Lower effort for spoken turns: tried, and left off.** `CHATBOT_SPOKEN_EFFORT=low` answers spoken
turns at effort `low` through a per-message effort message (beta
`mid-conversation-output-config-2026-07-01`, Sonnet 5.5 with adaptive thinking), which keeps the
prompt cache where a top-level change would invalidate it. On 1 December 2026 the chat check
(PR #57) asked 14 everyday questions as spoken turns, at medium twice and at low once, at the same
time against two backends:

| | Medium, run 1 | Medium, run 2 | Low |
| --- | --- | --- | --- |
| Passed the check's rules (ids aside) | 13 of 14 | 13 of 14 | 12 of 14 |
| First words, median | 0.7 s | 0.7 s | 0.6 s |
| Whole answer, median | 5.5 s | 5.2 s | 5.5 s |
| Output tokens, median | 352 | 381 | 322 |
| Cost of the 14 | $0.52 | $0.58 | $0.57 |

The two medium runs differ by 0.1 s on the first words, so low's gain is within the noise; it saves
about a tenth of the output and nothing in cost, and it lost a chart (the busiest time for parking
answered without one). So it stays off. The switch remains for trying again on a later model.

## Configuration

`.env` (see `.env.example`):

```dotenv
ELEVENLABS_API_KEY=            # talking needs it; unset, the microphone says it isn't set up
# CHATBOT_VOICE=elevenlabs     # or fake (no key, no cost: tests and checks) or off
# CHATBOT_VOICE_LISTENING=realtime   # realtime, clips (on this device), or livekit (WebRTC); admins change it on /admin
# ELEVENLABS_VOICE_ID=Xb7hH8MSUJpSbSDYk0k2   # the default voice ("Alice", premade)
# ELEVENLABS_TTS_MODEL=eleven_flash_v2_5
# ELEVENLABS_STT_MODEL=scribe_v3
# LIVEKIT_URL=                 # wss://your-project.livekit.cloud (needed for livekit mode)
# LIVEKIT_API_KEY=
# LIVEKIT_API_SECRET=
# LIVEKIT_KRISP_ENABLED=true   # defaults to true for LiveKit Cloud URLs
# LIVEKIT_AGENT_NAME=nicosia-twin
# CHATBOT_VOICE_CHARS_PER_DAY=100000   # whole server; 0: no cap
# CHATBOT_VOICE_SECONDS_PER_DAY=7200
# CHATBOT_VOICE_CLIPS_PER_HOUR=120     # per person
# CHATBOT_VOICE_CHARS_PER_HOUR=15000
# CHATBOT_VOICE_MAX_CLIP_S=30
# CHATBOT_VOICE_MAX_TEXT=600
# CHATBOT_VOICE_MAX_CONCURRENT=6
# CHATBOT_SPOKEN_EFFORT=       # low: spoken turns at low effort; tried and left off (see Speed)
```

The microphone needs a secure page: `https`, or `localhost`.

## Checking it without a microphone or a key

- `uv run pytest tests/test_voice.py` and `npm test` (the machine, sentences, turns) run offline.
- `CHATBOT_VOICE=fake` (`lane-b-api-fake-voice` in `.claude/launch.json`) needs no key: the page
  uses the scripted listener, so a check says what was heard:
  `await window.__hear("How busy is", { pauseMs: 900, then: "Ledras Street?" })`. The voice is a
  hum shaped like the words; the captions are real.
- For the real listeners, `uv run python tools/voice_check/fake_mic.py fake-mic.js` writes a
  browser init script that replaces the microphone with the speech fixtures in
  `tests/fixtures/voice/` (made with macOS `say`): `window.__say("how_busy_el")`.
- To spare Claude credit, answer `/api/chat` with a canned stream in Playwright (`page.route`),
  as the checks behind `docs/screenshots/voice/` did.

## Known limits

- Spoken answers still run to four or five sentences at times, where the prompt asks for three.
- Greek turns end later than English ones: Scribe's turn prediction is rarely sure for Greek, so
  our commit waits for the question mark and 0.7 s of quiet.
- Echo is recognised by the words of the answer being said. A partial counts as echo when 70% of
  its words are the twin's, which is fragile for two or three words: one misheard word of three
  makes it the person, and three words interrupt. It can't be tuned without real speakers; on
  laptop speakers without echo cancellation, turn "Interrupt by talking" off. After the voice
  stops, the twin's words are kept for 1.5 s only where its echo was heard during that answer.
- Push to talk isn't push-to-talk only: once Space is let go the talk goes on hands-free, which in
  a noisy room is what Space was for. A follow-up: a talk started with Space listens only while
  Space is held.
- Today's spend is kept in memory, so a restart resets the daily cap, and live listening's seconds
  are the ones the page reports. The monthly usage limit on the ElevenLabs key is the backstop.
- Eleven v4 Turbo (more natural, over ElevenLabs' WebSocket transport) is a follow-up if the voice
  should sound better; samples of it beside Flash were made for the owner.
- The 17 MB Silero model and ONNX runtime ship with the page for "On this device", loaded only
  when it is chosen.
- Live listening bills quiet seconds too; the idle stop and the 20-minute session cap bound it, and
  the server counts the seconds the page reports.
- ElevenLabs' Speech Engine could run the whole audio loop for us, but it needs our server on a
  public WebSocket, would take the turn away from the page (so map context and `ui` commands would
  need a new channel), and bills by the minute. Not used; a future option.
