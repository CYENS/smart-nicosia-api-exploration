/* Listen, under an answer: reads it aloud in the chosen voice; Stop while it does. Beside Copy and
   Retry, in the same quiet icon-button style. */
import { SquareIcon, Volume2Icon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type { Turn } from "@/lib/chat"
import { readTurn, stopReading, useReader } from "@/lib/voice/reader"

export function ListenButton({ turn }: { turn: Turn }) {
  const reading = useReader((s) => s.turnId === turn.id)
  const error = useReader((s) => (s.turnId === null ? s.error : null))
  const label = reading ? "Stop reading aloud" : "Listen to the answer"
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={label}
              aria-pressed={reading}
              className={reading ? "text-sodium hover:text-sodium" : "text-muted-foreground hover:text-foreground"}
              onClick={() => (reading ? stopReading() : readTurn(turn))}
            />
          }
        >
          {reading ? <SquareIcon className="fill-current" /> : <Volume2Icon />}
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      <span className="sr-only" aria-live="polite">{error ?? ""}</span>
    </>
  )
}
