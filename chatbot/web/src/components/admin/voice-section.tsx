/* Talking, on /admin: whether people can talk to the twin, the voice answers start in, the
   speaking and listening models, and what talking may spend (per day for the whole server, per hour
   for each person), with what it has spent today at ElevenLabs' list prices. Switches and menus
   apply at once; the limits are saved together. Composed from shadcn Card, Field, Switch, Select,
   Input, Progress and Alert; the data goes through lib/voice/admin.ts (chatbot/voice/config.py). */
import { MicIcon, TriangleAlertIcon } from "lucide-react"
import { useEffect, useId, useState, type FormEvent } from "react"
import { toast } from "sonner"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldSeparator } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Progress } from "@/components/ui/progress"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { number } from "@/lib/collectors"
import { PRICES, changeVoiceAdmin, loadVoiceAdmin, useVoiceAdmin, type VoiceAdminReport, type VoiceConfig } from "@/lib/voice/admin"

const dollars = (x: number) => (x < 0.01 && x > 0 ? "under a cent" : `$${x.toFixed(2)}`)

async function apply(patch: Partial<VoiceConfig>, done: string) {
  const problem = await changeVoiceAdmin(patch)
  if (problem) toast.error(problem)
  else toast.success(done)
}

export function VoiceSection({ unlocked }: { unlocked: boolean }) {
  const { report, error } = useVoiceAdmin()
  useEffect(() => { void loadVoiceAdmin() }, [unlocked]) // unlocking shows the controls as usable

  return (
    <section aria-labelledby="voice-title" className="flex flex-col gap-2">
      <h2 id="voice-title" className="flex items-center gap-2 font-medium"><MicIcon className="size-4 text-sodium" aria-hidden="true" />Talking</h2>
      <p className="max-w-2xl text-sm text-muted-foreground">
        The spoken conversation: whether it is on, how it listens, its voice, and what it may spend. Changes apply at
        once, from the next conversation. What people say goes to ElevenLabs to be heard and the answers come back as
        speech; this server keeps no audio.
      </p>
      {!report ? (
        error ? (
          <Alert variant="destructive"><TriangleAlertIcon /><AlertTitle>The voice settings couldn't be read</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>
        ) : <p className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner />Reading the voice settings</p>
      ) : <VoiceCards r={report} />}
    </section>
  )
}

function VoiceCards({ r }: { r: VoiceAdminReport }) {
  const locked = !r.admin.unlocked
  const c = r.config
  const saving = useVoiceAdmin((s) => s.saving)
  const ids = { on: useId(), mode: useId(), voice: useId(), speak: useId(), listen: useId() }
  const modeLabel = (id: string) => (id === "realtime" ? "Live" : id === "livekit" ? "LiveKit (WebRTC)" : "On this device")
  const mode = r.listening_modes.find((m) => m.id === c.listening)
  const voiceName = r.voices.find((v) => v.id === c.voice_id)?.name ?? c.voice_id
  return (
    <div className="grid gap-3 lg:grid-cols-[3fr_2fr]">
      <Card>
        <CardContent className="flex flex-col gap-4">
          {r.unavailable && (
            <Alert><TriangleAlertIcon /><AlertTitle>Talking isn't set up on this server</AlertTitle><AlertDescription>{r.unavailable}</AlertDescription></Alert>
          )}
          <FieldGroup className="gap-4">
            <Field orientation="horizontal" data-disabled={locked || undefined}>
              <FieldContent>
                <FieldLabel htmlFor={ids.on}>Talking on this server</FieldLabel>
                <FieldDescription>{c.enabled ? "People can talk to the twin and hear its answers." : "Off: the microphone says an admin has switched it off. Typing works as usual."}</FieldDescription>
              </FieldContent>
              <Switch id={ids.on} checked={c.enabled} disabled={locked || saving}
                onCheckedChange={(on) => void apply({ enabled: on }, on ? "Talking is on" : "Talking is off")} />
            </Field>
            <FieldSeparator />
            <Field data-disabled={locked || undefined}>
              <FieldLabel id={ids.mode}>Listening</FieldLabel>
              <Select value={c.listening} disabled={locked || saving}
                onValueChange={(v) => { if (v && v !== c.listening) void apply({ listening: v as VoiceConfig["listening"] }, `Listening: ${modeLabel(String(v)).toLowerCase()}`) }}>
                <SelectTrigger aria-labelledby={ids.mode} className="w-full max-w-md"><SelectValue>{modeLabel(c.listening)}</SelectValue></SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {r.listening_modes.map((m) => (
                      <SelectItem key={m.id} value={m.id} disabled={m.id === "livekit" && r.livekit_available === false}>
                        {modeLabel(m.id)}{m.id === "livekit" && r.livekit_available === false ? " (not configured)" : ""}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldDescription>{mode?.label}</FieldDescription>
              {r.livekit_available === false && r.livekit_reason && (
                <FieldDescription>{r.livekit_reason}</FieldDescription>
              )}
            </Field>
            <Field data-disabled={locked || undefined}>
              <FieldLabel id={ids.voice}>Voice</FieldLabel>
              <Select value={c.voice_id} disabled={locked || saving || !r.voices.length}
                onValueChange={(v) => { if (v && v !== c.voice_id) void apply({ voice_id: String(v) }, `Answers start in ${r.voices.find((x) => x.id === v)?.name ?? v}'s voice`) }}>
                <SelectTrigger aria-labelledby={ids.voice} className="w-full max-w-md"><SelectValue>{voiceName}</SelectValue></SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {r.voices.map((v) => (
                      <SelectItem key={v.id} value={v.id}>{v.name}{v.description ? <span className="text-muted-foreground"> · {v.description}</span> : null}</SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
              <FieldDescription>{r.voices_error || "The voice answers start in. People can choose another in their own settings."}</FieldDescription>
            </Field>
            <ModelSelect id={ids.speak} label="Speaking model" value={c.speaking_model} options={r.speaking_models} locked={locked || saving}
              onChange={(v) => void apply({ speaking_model: v }, "Speaking model changed")} />
            {c.listening === "clips" ? (
              <ModelSelect id={ids.listen} label="Listening model" value={c.listening_model} options={r.listening_models} locked={locked || saving}
                onChange={(v) => void apply({ listening_model: v }, "Listening model changed")} />
            ) : c.listening === "livekit" ? (
              <p className="text-sm text-muted-foreground">LiveKit (WebRTC) runs Scribe v3 Live with server-side Krisp background voice cancellation in the agent worker.</p>
            ) : (
              <p className="text-sm text-muted-foreground">Live listening uses Scribe v3 Live.</p>
            )}
          </FieldGroup>
        </CardContent>
      </Card>
      <div className="flex flex-col gap-3">
        <Today r={r} />
        <Limits r={r} locked={locked} />
      </div>
    </div>
  )
}

function ModelSelect({ id, label, value, options, locked, onChange }: {
  id: string; label: string; value: string; options: { id: string; label: string }[]; locked: boolean; onChange: (v: string) => void
}) {
  return (
    <Field data-disabled={locked || undefined}>
      <FieldLabel id={id}>{label}</FieldLabel>
      <Select value={value} disabled={locked} onValueChange={(v) => { if (v && v !== value) onChange(String(v)) }}>
        <SelectTrigger aria-labelledby={id} className="w-full max-w-md"><SelectValue>{options.find((o) => o.id === value)?.label ?? value}</SelectValue></SelectTrigger>
        <SelectContent>
          <SelectGroup>{options.map((o) => <SelectItem key={o.id} value={o.id}>{o.label}</SelectItem>)}</SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  )
}

// What talking has spent today, against the daily caps, at list prices.
function Today({ r }: { r: VoiceAdminReport }) {
  const t = r.today
  const said = (t.chars_today / 1000) * (PRICES.speaking[r.config.speaking_model] ?? 0.04)
  const heard = (t.seconds_today / 3600) * (r.config.listening === "clips" ? PRICES.listeningPerHour : PRICES.liveListeningPerHour)
  return (
    <Card>
      <CardHeader>
        <CardDescription>Spent on talking today</CardDescription>
        <CardTitle className="font-readout">About {dollars(said + heard)}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm text-muted-foreground">
        <Meter label="Characters said" used={t.chars_today} cap={t.chars_per_day} show={(n) => number(n)} cost={dollars(said)} />
        <Meter label="Minutes heard" used={t.seconds_today} cap={t.seconds_per_day} show={(n) => number(Math.round(n / 60))} cost={dollars(heard)} />
        <p>At ElevenLabs' list prices (December 2026). Claude's part is in the "chat turn" lines of the server log.</p>
      </CardContent>
    </Card>
  )
}

function Meter({ label, used, cap, show, cost }: { label: string; used: number; cap: number; show: (n: number) => string; cost: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <p className="flex justify-between gap-2"><span>{label}</span><span className="font-readout text-foreground">{show(used)}{cap ? ` of ${show(cap)}` : ""} · {cost}</span></p>
      {cap > 0 && <Progress value={Math.min(100, Math.round((used / cap) * 100))} aria-label={`${label}: ${show(used)} of ${show(cap)} today`} />}
    </div>
  )
}

const LIMIT_FIELDS: { key: keyof VoiceConfig; label: string; hint: string; scale?: number }[] = [
  { key: "chars_per_day", label: "Characters said a day", hint: "The whole server. At the cap, answers come as text until midnight." },
  { key: "seconds_per_day", label: "Minutes heard a day", hint: "The whole server. At the cap, people type until midnight.", scale: 60 },
  { key: "clips_per_hour", label: "Questions heard an hour", hint: "Each person." },
  { key: "chars_per_hour", label: "Characters said an hour", hint: "Each person." },
]

function Limits({ r, locked }: { r: VoiceAdminReport; locked: boolean }) {
  const saving = useVoiceAdmin((s) => s.saving)
  const shown = (key: keyof VoiceConfig, scale = 1) => String(Math.round(Number(r.config[key]) / scale))
  const [draft, setDraft] = useState(() => Object.fromEntries(LIMIT_FIELDS.map((f) => [f.key, shown(f.key, f.scale)])))
  const [problem, setProblem] = useState<string | null>(null)
  const changedKeys = LIMIT_FIELDS.filter((f) => draft[f.key] !== shown(f.key, f.scale))

  async function save(e: FormEvent) {
    e.preventDefault()
    if (locked || saving || !changedKeys.length) return
    const patch: Record<string, number> = {}
    for (const f of changedKeys) {
      const n = Number(draft[f.key])
      if (!Number.isInteger(n) || n < 0) { setProblem(`${f.label} is a whole number, 0 for no cap.`); return }
      patch[f.key] = n * (f.scale ?? 1)
    }
    const failed = await changeVoiceAdmin(patch)
    setProblem(failed)
    if (!failed) toast.success("Limits saved")
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Limits</CardTitle>
        <CardDescription>0 means no cap. The per-clip length (30 s) and per-piece text (600 characters) stay fixed.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={save} className="flex flex-col gap-3">
          {LIMIT_FIELDS.map((f) => (
            <Field key={f.key} data-disabled={locked || undefined}>
              <FieldLabel htmlFor={`voice-${f.key}`}>{f.label}</FieldLabel>
              <Input id={`voice-${f.key}`} inputMode="numeric" value={draft[f.key]} disabled={locked}
                onChange={(e) => { setDraft((d) => ({ ...d, [f.key]: e.target.value.replace(/[^\d]/g, "") })); setProblem(null) }} />
              <FieldDescription>{f.hint}</FieldDescription>
            </Field>
          ))}
          {problem && <p role="alert" className="text-sm text-signal">{problem}</p>}
          <Button type="submit" disabled={locked} aria-disabled={saving || !changedKeys.length || undefined} className="self-start">
            {saving && <Spinner data-icon="inline-start" />}
            Save limits
          </Button>
        </form>
      </CardContent>
    </Card>
  )
}
