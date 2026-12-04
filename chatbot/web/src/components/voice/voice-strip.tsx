/* Where a spoken conversation stands, so nobody wonders what the twin is doing: listening (with
   the live level of their voice), getting what they said, working (the current tool's label),
   speaking (the sentence being said, as a caption, so it works with the sound off), and every
   problem in plain words with what to do. Sodium is the live microphone and the speaking voice. */
import { CircleAlertIcon, MicOffIcon, RotateCcwIcon, SquareIcon, XIcon } from "lucide-react"

import { LevelBars } from "@/components/voice/level-bars"
import { WallsMark } from "@/components/walls-mark"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { cn } from "@/lib/utils"
import { dismissProblem, endConversation, micLevel, startConversation, stopSpeaking, useVoice, voiceOutputLevel } from "@/lib/voice/conversation"
import type { Phase, ProblemKind } from "@/lib/voice/machine"

const TITLES: Record<Exclude<Phase, "off">, string> = {
  starting: "Starting the microphone",
  listening: "Listening",
  hearing: "Hearing you",
  transcribing: "Getting what you said",
  thinking: "Thinking",
  speaking: "Speaking",
  reconnecting: "Reconnecting",
}

const PROBLEM_TITLES: Partial<Record<ProblemKind, string>> = {
  insecure: "Not a secure page",
  unsupported: "This browser can't record",
  mic_denied: "Microphone blocked",
  no_mic: "No microphone found",
  mic_failed: "Couldn't start listening",
  unavailable: "Talking isn't set up here",
  limit: "Limit reached",
  listen_failed: "Lost the speech service",
  idle: "Stopped listening",
}

// Problems worth another try straight away.
const RETRY: ReadonlySet<ProblemKind> = new Set(["mic_denied", "no_mic", "mic_failed", "listen_failed", "idle"])

export function VoiceStrip({ className }: { className?: string }) {
  const phase = useVoice((s) => s.phase)
  const problem = useVoice((s) => s.problem)
  const caption = useVoice((s) => s.caption)
  const asked = useVoice((s) => s.asked)
  const tool = useVoice((s) => s.tool)
  const heard = useVoice((s) => s.heard)

  if (phase === "off") {
    if (!problem) return null
    // Why the talk could not start or had to end, and what to do about it. Stopping after a quiet
    // minute is news, not a fault.
    return (
      <div role={problem.kind === "idle" ? "status" : "alert"} className={cn("flex items-start gap-3 rounded-xl border border-line bg-console px-3 py-2.5", className)}>
        <MicOffIcon className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="text-[14px] font-semibold">{PROBLEM_TITLES[problem.kind] ?? "Talking stopped"}</p>
          <p className="text-[13px] text-muted-foreground">{problem.text}</p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {RETRY.has(problem.kind) && (
            <Button size="sm" variant="secondary" className="max-md:h-11" onClick={() => startConversation()}>
              <RotateCcwIcon data-icon="inline-start" />
              {problem.kind === "idle" ? "Talk again" : "Try again"}
            </Button>
          )}
          <Button size="icon-sm" variant="ghost" aria-label="Dismiss" className="max-md:size-11" onClick={() => dismissProblem()}>
            <XIcon />
          </Button>
        </div>
      </div>
    )
  }

  const working = phase === "transcribing" || phase === "thinking" || phase === "starting" || phase === "reconnecting"
  const title = phase === "thinking" ? (tool ?? TITLES.thinking) : TITLES[phase]
  const detail = phase === "speaking" ? caption
    : phase === "reconnecting" ? "Connection paused. Trying to reconnect."
    : phase === "transcribing" ? (heard ? `“${heard}”` : asked ? `“${asked}”` : null)
    : phase === "thinking" ? (asked ? `“${asked}”` : null)
    : phase === "hearing" ? (heard ? `“${heard}”` : "Pause when you're done.")
    : phase === "starting" ? "If the browser asks, allow the microphone."
    : null
  const listeningLevel = phase === "listening" || phase === "hearing"

  const line = problem && phase === "listening" ? (
    <p className="flex items-start gap-1.5 text-[13px] text-muted-foreground">
      <CircleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
      <span>{problem.text}</span>
    </p>
  ) : detail ? (
    <p
      lang={/[\u0370-\u03ff]/.test(detail) ? "el" : undefined}
      className={cn(phase === "speaking" ? "line-clamp-3 text-[15px] leading-snug text-foreground" : "line-clamp-2 text-[13px] text-muted-foreground")}
    >
      {detail}
    </p>
  ) : phase === "listening" ? (
    <p className="text-[13px] text-muted-foreground">
      Ask about Nicosia<span className="max-md:hidden">, or hold <Kbd>Space</Kbd> to talk in a noisy room</span>.
    </p>
  ) : null

  // The state and its controls on one line; what is being said, heard or done on the next,
  // across the whole width, so a caption reads as a line of subtitles.
  return (
    <section aria-label="Spoken conversation" className={cn("flex flex-col gap-1.5 rounded-xl border border-sodium/35 bg-console px-3 py-2.5", className)}>
      <div className="flex min-h-8 items-center gap-2.5">
        <span className="flex size-6 shrink-0 items-center justify-center text-sodium">
          {working
            ? <WallsMark working className="size-5" />
            : <LevelBars level={phase === "speaking" ? voiceOutputLevel : micLevel} active={listeningLevel || phase === "speaking"} />}
        </span>
        <p role="status" aria-live="polite" className="min-w-0 flex-1 truncate text-[14px] font-semibold">{title}</p>
        {phase === "speaking" && (
          <Button size="sm" variant="secondary" className="max-md:h-11" onClick={() => stopSpeaking()} aria-keyshortcuts="Escape">
            <SquareIcon data-icon="inline-start" className="fill-current" />
            Stop
            <Kbd className="max-md:hidden">Esc</Kbd>
          </Button>
        )}
        <Button size="icon-sm" variant="ghost" aria-label="End the conversation" className="max-md:size-11" onClick={() => endConversation()}>
          <XIcon />
        </Button>
      </div>
      {line && <div className="pl-[34px] max-md:pl-0">{line}</div>}
    </section>
  )
}
