/* The microphone button beside the question field (the composer and the ask bar). One tap starts
   a spoken conversation, hands-free from then on; another ends it. Sodium while it is on. */
import { AudioLinesIcon, MicIcon } from "lucide-react"

import { InputGroupButton } from "@/components/ui/input-group"
import { Kbd } from "@/components/ui/kbd"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import { toggleConversation, useVoice } from "@/lib/voice/conversation"

export function MicButton({ className }: { className?: string }) {
  const phase = useVoice((s) => s.phase)
  const on = phase !== "off"
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <InputGroupButton
            variant={on ? "default" : "ghost"}
            size="icon-sm"
            aria-label="Talk"
            aria-pressed={on}
            data-voice={phase}
            onClick={() => toggleConversation()}
            className={cn(
              "rounded-lg max-md:size-10",
              on ? "bg-sodium text-night hover:bg-sodium/85 aria-pressed:bg-sodium" : "text-muted-foreground",
              className,
            )}
          />
        }
      >
        {phase === "speaking" ? <AudioLinesIcon /> : <MicIcon />}
      </TooltipTrigger>
      <TooltipContent>
        {on ? <>End the conversation <Kbd>Esc</Kbd> <Kbd>Esc</Kbd></> : <>Talk to the twin, or hold <Kbd>Space</Kbd></>}
      </TooltipContent>
    </Tooltip>
  )
}
