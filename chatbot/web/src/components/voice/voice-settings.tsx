/* The settings window's Voice section (each person's own, kept on this device): the voice answers
   are said in, with a short sample; how fast; the language to listen for; whether talking over
   the twin stops it; and the quiet tones. What leaves the device is said plainly, by how the
   server listens. An admin's settings for the whole server are on /admin. */
import { PlayIcon } from "lucide-react"
import { useEffect, useId } from "react"

import { Row, Rows } from "@/components/settings/sections"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { loadCapabilities, previewVoice, usePreview, useVoice } from "@/lib/voice/conversation"
import { setVoiceSettings, useVoiceSettings, type ListenLanguage } from "@/lib/voice/settings"

export function VoiceSettings() {
  const caps = useVoice((s) => s.caps)
  const settings = useVoiceSettings()
  const previewing = usePreview((s) => s.playing)
  const ids = { voice: useId(), speed: useId(), lang: useId() }
  useEffect(() => { void loadCapabilities() }, [])

  if (caps && !caps.available) {
    return <p className="text-[14px] text-muted-foreground">{caps.reason}</p>
  }
  const voices = caps?.voices ?? []
  const chosen = settings.voice ?? caps?.default_voice ?? ""
  const name = voices.find((v) => v.id === chosen)?.name ?? (caps ? "The server's voice" : "Reading the voices")
  const live = caps?.listener === "realtime" || caps?.listener === "scripted"
  const livekit = caps?.listener === "livekit"

  return (
    <div className="flex flex-col gap-4">
      <p className="text-[13px] text-muted-foreground">
        {livekit
          ? "While a conversation is on, audio streams over WebRTC through the twin's LiveKit agent with background noise cancellation, and answers come back as speech. Nothing is kept here."
          : live
          ? "While a conversation is on, the microphone streams to ElevenLabs to be heard, and the answers come back as speech. Nothing is kept here."
          : "Each question you ask out loud goes to ElevenLabs to be heard, and the answers come back as speech. Nothing is kept here."}
      </p>
      <Rows>
        {[
          <Row key="voice" label="Voice" labelId={ids.voice} description="The voice answers are said in">
            <div className="flex items-center gap-2">
              <Select value={chosen} disabled={!voices.length} onValueChange={(v) => { if (v) setVoiceSettings({ voice: String(v) === caps?.default_voice ? null : String(v) }) }}>
                <SelectTrigger aria-labelledby={ids.voice} className="w-56"><SelectValue>{name}</SelectValue></SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {voices.map((v) => (
                      <SelectItem key={v.id} value={v.id}>{v.name.split(" - ")[0]}{v.id === caps?.default_voice ? " (default)" : ""}</SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <Button variant="outline" size="sm" onClick={() => previewVoice()} aria-disabled={previewing || !caps?.available || undefined}>
                {previewing ? <Spinner data-icon="inline-start" /> : <PlayIcon data-icon="inline-start" />}
                Try it
              </Button>
            </div>
          </Row>,
          <Row key="speed" label="Speed" labelId={ids.speed} description="How fast answers are said">
            <div className="flex items-center gap-3 @md/field-group:min-w-56">
              <Slider aria-labelledby={ids.speed} min={0.8} max={1.2} step={0.05} largeStep={0.1}
                format={{ style: "percent", maximumFractionDigits: 0 }} value={[settings.speed]}
                onValueChange={(v) => { const n = Array.isArray(v) ? v[0] : v; if (typeof n === "number") setVoiceSettings({ speed: n }) }} />
              <span aria-hidden="true" className="w-10 shrink-0 text-right font-readout text-[13px] text-muted-foreground tabular-nums">{Math.round(settings.speed * 100)}%</span>
            </div>
          </Row>,
          <Row key="lang" label="Listen for" labelId={ids.lang} description={settings.language === "auto" ? "Any language: it tells which one you speak and answers in it" : "Only this language: choose it if you are misheard"}>
            <ToggleGroup aria-labelledby={ids.lang} variant="outline" size="sm" spacing={0} value={[settings.language]}
              onValueChange={(v) => { if (v[0] && v[0] !== settings.language) setVoiceSettings({ language: v[0] as ListenLanguage }) }}>
              <ToggleGroupItem value="auto">Auto</ToggleGroupItem>
              <ToggleGroupItem value="en">English</ToggleGroupItem>
              <ToggleGroupItem value="el" lang="el">Ελληνικά</ToggleGroupItem>
            </ToggleGroup>
          </Row>,
          <Row key="interrupt" label="Interrupt by talking" id="voice-interrupt" description={settings.interrupt ? "Talking over the twin stops it" : "Only holding Space or pressing Esc stops it"}>
            <Switch id="voice-interrupt" checked={settings.interrupt} onCheckedChange={(on) => setVoiceSettings({ interrupt: on })} />
          </Row>,
          <Row key="sounds" label="Sounds" id="voice-sounds" description="Quiet tones when it starts listening, hears you and stops">
            <Switch id="voice-sounds" checked={settings.sounds} onCheckedChange={(on) => setVoiceSettings({ sounds: on })} />
          </Row>,
          <Row key="read" label="Read typed answers aloud" id="voice-read" description={settings.readAloud ? "Answers to typed questions are read aloud as they come" : "Only answers in a spoken conversation are read; Listen under an answer reads that one"}>
            <Switch id="voice-read" checked={settings.readAloud} onCheckedChange={(on) => setVoiceSettings({ readAloud: on })} />
          </Row>,
        ]}
      </Rows>
    </div>
  )
}
