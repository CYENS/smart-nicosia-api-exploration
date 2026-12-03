import { ChevronDownIcon, Maximize2Icon, MessageSquareTextIcon, Minimize2Icon, PanelLeftCloseIcon, RotateCcwIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"

import { Composer } from "@/components/chat/composer"
import { PickHint } from "@/components/chat/pick-hint"
import { TurnView } from "@/components/chat/turn"
import { Welcome } from "@/components/chat/welcome"
import { VoiceStrip } from "@/components/voice/voice-strip"
import { WallsMark } from "@/components/walls-mark"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  MessageScroller, MessageScrollerButton, MessageScrollerContent, MessageScrollerItem,
  MessageScrollerProvider, MessageScrollerViewport,
} from "@/components/ui/message-scroller"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { newChat, setStageOpen, useChat } from "@/lib/chat"
import { useGeometry } from "@/lib/geometry"
import { setChatSheet, useLayout, type ChatSheet } from "@/lib/layout"
import { openSources } from "@/lib/sources"
import { cn } from "@/lib/utils"

function useCredentialsMissing() {
  const [missing, setMissing] = useState(false)
  useEffect(() => {
    fetch("/api/health").then((r) => r.json()).then((h) => setMissing(!h.has_credentials)).catch(() => {})
  }, [])
  return missing
}

function snapHeights(vh: number): Record<ChatSheet, number> {
  return {
    peek: Math.min(168, Math.round(vh * 0.24)),
    half: Math.round(vh * 0.56),
    full: vh,
  }
}

// The conversation, and the hint it raises over the map while the user picks their spot.
export function ChatPanel() {
  return (
    <>
      <Conversation />
      <PickHint />
    </>
  )
}

function Conversation() {
  const open = useLayout((s) => s.chatOpen)
  const chatSheet = useLayout((s) => s.chatSheet)
  const turns = useChat((s) => s.turns)
  const busy = useChat((s) => s.busy)
  const noKey = useCredentialsMissing()
  const { desktop, vh, chatW, rail, inspecting, belowClock, wsSide } = useGeometry()

  const [dragH, setDragH] = useState<number | null>(null)
  const dragRef = useRef<{
    pointerId: number
    startY: number
    startH: number
    lastY: number
    lastT: number
    vy: number
    moved: boolean
    fromHandle: boolean
  } | null>(null)

  if (!desktop && (inspecting || wsSide)) return null // a phone shows one sheet: the inspector or a workspace has it

  if (!open) {
    return (
      <Button
        variant="secondary"
        className="panel-float absolute z-10 h-10 gap-2 rounded-xl px-3.5"
        style={{ left: desktop ? rail + 12 : 8, top: belowClock }}
        onClick={() => { if (!desktop) setStageOpen(false); useLayout.setState({ chatOpen: true }) }}
      >
        {busy ? <WallsMark working className="size-4 text-sodium" /> : <MessageSquareTextIcon data-icon="inline-start" />}
        Conversation
      </Button>
    )
  }

  const snaps = snapHeights(vh)
  const mobileH = dragH ?? snaps[chatSheet]
  const isFull = !desktop && (dragH !== null ? dragH >= vh - 12 : chatSheet === "full")
  const isExpanded = !desktop && mobileH > vh * 0.72
  const isPeek = !desktop && dragH === null && chatSheet === "peek"

  const onDragStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (desktop || e.button > 0) return
    const target = e.target as HTMLElement
    const fromHandle = Boolean(target.closest("[data-sheet-handle]"))
    if (!fromHandle && target.closest("button, a, input, textarea")) return
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      startH: snaps[chatSheet],
      lastY: e.clientY,
      lastT: performance.now(),
      vy: 0,
      moved: false,
      fromHandle,
    }
    setDragH(snaps[chatSheet])
  }

  const onDragMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current
    if (!d || e.pointerId !== d.pointerId) return
    const dy = d.startY - e.clientY
    if (Math.abs(dy) >= 6) d.moved = true
    const now = performance.now()
    const dt = Math.max(1, now - d.lastT)
    d.vy = (d.lastY - e.clientY) / dt // positive when dragging upward
    d.lastY = e.clientY
    d.lastT = now
    const clamped = Math.max(Math.round(vh * 0.1), Math.min(vh, d.startH + dy))
    setDragH(clamped)
  }

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>, cancelled = false) => {
    const d = dragRef.current
    if (!d || e.pointerId !== d.pointerId) return
    dragRef.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    if (cancelled) {
      setDragH(null)
      return
    }
    if (!d.moved) {
      setDragH(null)
      if (d.fromHandle) {
        setChatSheet(chatSheet === "half" ? "full" : "half")
      }
      return
    }
    const finalH = dragH ?? d.startH
    const frac = finalH / Math.max(1, vh)
    const vy = d.vy
    setDragH(null)

    if (vy > 0.4) {
      setChatSheet(chatSheet === "peek" && frac < 0.65 ? "half" : "full")
    } else if (vy < -0.4) {
      if (chatSheet === "full" && frac > 0.35) setChatSheet("half")
      else if (frac > 0.16) setChatSheet("peek")
      else useLayout.setState({ chatOpen: false, chatSheet: "half" })
    } else if (frac >= 0.76) {
      setChatSheet("full")
    } else if (frac >= 0.34) {
      setChatSheet("half")
    } else if (frac >= 0.14) {
      setChatSheet("peek")
    } else {
      useLayout.setState({ chatOpen: false, chatSheet: "half" })
    }
  }

  const toggleFull = () => setChatSheet(chatSheet === "full" ? "half" : "full")

  return (
    <>
      {isExpanded && (
        <div
          aria-hidden="true"
          className="fixed inset-0 z-30 bg-night/55 backdrop-blur-[1px]"
          onClick={() => setChatSheet("half")}
        />
      )}
      <aside
        aria-label="Conversation"
        className={cn(
          "panel-float flex flex-col overflow-hidden md:absolute md:inset-x-auto md:top-[64px] md:bottom-3 md:z-10 md:h-auto md:rounded-xl",
          !desktop && "fixed inset-x-0 bottom-0",
          !desktop && (isExpanded ? "z-40" : "z-20"),
          !desktop && (isFull ? "rounded-none border-x-0 border-b-0" : "rounded-t-2xl border-b-0"),
          !desktop && dragH === null && "motion-safe:transition-[height,border-radius] motion-safe:duration-200 motion-safe:ease-out",
        )}
        style={
          desktop
            ? { width: chatW, left: rail + 12 }
            : {
                height: mobileH,
                paddingTop: isFull ? "env(safe-area-inset-top, 0px)" : undefined,
              }
        }
      >
        <div
          onPointerDown={onDragStart}
          onPointerMove={onDragMove}
          onPointerUp={(e) => finishDrag(e, false)}
          onPointerCancel={(e) => finishDrag(e, true)}
          className={cn(
            "flex shrink-0 flex-col border-b border-line",
            !desktop && "touch-none select-none cursor-grab active:cursor-grabbing",
          )}
        >
          {!desktop && (
            <div className="flex justify-center pt-2 pb-1">
              <button
                type="button"
                data-sheet-handle
                aria-label={chatSheet === "full" ? "Restore conversation to half screen" : "Expand conversation to full screen"}
                className="flex h-4 w-16 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
              >
                <span className="h-1.5 w-10 rounded-full bg-muted-foreground/45" aria-hidden="true" />
              </button>
            </div>
          )}

          <div className={cn("flex items-center justify-between gap-2 pr-2 pl-4", desktop ? "h-12" : "h-10 pb-1")}>
            <h2 className="text-[14px] font-semibold">Conversation</h2>
            <div className="flex items-center gap-1">
              <Button variant="ghost" size="sm" onClick={newChat} disabled={busy || !turns.length}>
                <RotateCcwIcon data-icon="inline-start" />
                New chat
              </Button>
              {!desktop && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={chatSheet === "full" ? "Restore half screen" : "Expand to full screen"}
                  aria-pressed={chatSheet === "full"}
                  onClick={toggleFull}
                >
                  {chatSheet === "full" ? <Minimize2Icon /> : <Maximize2Icon />}
                </Button>
              )}
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label="Hide the conversation"
                      onClick={() => useLayout.setState({ chatOpen: false, chatSheet: "half" })}
                    />
                  }
                >
                  {desktop ? <PanelLeftCloseIcon /> : <ChevronDownIcon />}
                </TooltipTrigger>
                <TooltipContent>Hide the conversation</TooltipContent>
              </Tooltip>
            </div>
          </div>
        </div>

        {!isPeek && noKey && (
          <Alert variant="destructive" className="mx-3 mt-3 w-auto">
            <AlertTitle>No Anthropic API key</AlertTitle>
            <AlertDescription>
              Copy <code>.env.example</code> to <code>.env</code>, set <code>ANTHROPIC_API_KEY</code> and restart the
              chatbot. The map and the layers work without it.
            </AlertDescription>
          </Alert>
        )}

        {!isPeek && (
          turns.length === 0 ? (
            // Read from the top: the scroller below follows the end, which suits a conversation only.
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
              <Welcome />
            </div>
          ) : (
            <MessageScrollerProvider autoScroll>
              <MessageScroller className="min-h-0 flex-1">
                <MessageScrollerViewport>
                  <MessageScrollerContent className="gap-8 px-4 py-4">
                    {turns.map((t, i) => (
                      <MessageScrollerItem key={t.id} messageId={t.id} scrollAnchor>
                        <TurnView turn={t} latest={i === turns.length - 1} />
                      </MessageScrollerItem>
                    ))}
                  </MessageScrollerContent>
                </MessageScrollerViewport>
                <MessageScrollerButton />
              </MessageScroller>
            </MessageScrollerProvider>
          )
        )}

        <div
          className={cn("flex shrink-0 flex-col gap-2 border-t border-line", isPeek ? "border-t-0 px-2.5 py-2" : "p-3")}
          style={!desktop ? { paddingBottom: "calc(0.65rem + env(safe-area-inset-bottom, 0px))" } : undefined}
        >
          <VoiceStrip />
          <Composer />
          {!isPeek && (
            <p className="px-1 text-[12px] text-muted-foreground">
              Answers can be wrong, so check what matters.{" "}
              <button
                type="button"
                className="rounded-sm underline decoration-line underline-offset-3 outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
                onClick={(e) => openSources(null, e.currentTarget)}
              >
                Data sources
              </button>
            </p>
          )}
        </div>
      </aside>
    </>
  )
}
