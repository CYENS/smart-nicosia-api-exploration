/* The open topic's card, at the bottom left of the open map (a bottom sheet on a phone): the
   summary in plain words, the legend, where it comes from, a question to ask about it and one way
   to go deeper. Esc or the close button lets the topic go and gives the keyboard back to the
   chips. */
import { ArrowRightIcon, MessageSquareTextIcon, XIcon } from "lucide-react"
import { createElement, useEffect, useRef } from "react"

import { focusChips } from "@/components/shell/topic-chips"
import { FromSources } from "@/components/sources/from-sources"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { send, useChat } from "@/lib/chat"
import { isFutureAt, useClock } from "@/lib/clock"
import { useGeometry } from "@/lib/geometry"
import { GAP, PHONE_GAP, ROW_H, setChatOpen, useLayout } from "@/lib/layout"
import { selectTopic, useTopics } from "@/lib/registries/topics"
import { cn } from "@/lib/utils"

export function TopicCard() {
  const topic = useTopics((s) => s.list.find((t) => t.id === s.active) ?? null)
  const sections = useTopics((s) => s.sections)
  const busy = useChat((s) => s.busy)
  const at = useClock((s) => s.at)
  const now = useClock((s) => s.now)
  const future = isFutureAt(at, now)
  const past = at !== null && !future
  const g = useGeometry()
  const box = useRef<HTMLElement>(null)
  const shown = !!topic && g.cardShown
  // Its height, so the map's credits and its camera keep clear of it on a phone.
  useEffect(() => {
    if (!topic) { useLayout.setState({ cardH: 0 }); return }
    const el = box.current
    // Keep the measurement when another sheet temporarily covers the topic.
    if (!el) return
    const ro = new ResizeObserver(() => useLayout.setState({ cardH: Math.round(el.offsetHeight) }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [topic, shown])
  if (!topic || !shown) return null

  const close = () => { selectTopic(null); focusChips() }
  const deeper = topic.deeper?.() ?? null
  const question = topic.ask?.()
  // "Parking now", "Parking then", or "Parking forecast".
  const title = topic.title ?? `${topic.label} ${future ? "forecast" : past ? "then" : "now"}`
  // On a desktop the card stops below the topic chips and scrolls inside (the Outside card holds
  // many sections, and without a limit its top ran off the window).
  const style = g.desktop
    ? { left: g.left, bottom: g.cardBottom, width: g.sideW, maxHeight: `calc(100% - ${g.cardBottom + ROW_H + 2 * GAP}px)` }
    : { left: PHONE_GAP, right: PHONE_GAP, bottom: PHONE_GAP, maxHeight: "50%" }

  return (
    <section
      ref={box}
      aria-labelledby="topic-card-title"
      className={cn(
        "panel-float absolute z-20 flex flex-col overflow-hidden rounded-xl motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-2",
        future && "border-forecast/40",
      )}
      style={style}
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); close() } }}
    >
      <header className="flex h-12 shrink-0 items-center gap-2.5 border-b border-line pr-2 pl-4">
        <topic.icon className={cn("size-4 shrink-0", future ? "text-forecast" : "text-sodium")} aria-hidden="true" />
        <h2 id="topic-card-title" className="min-w-0 flex-1 truncate text-[14px] font-semibold">{title}</h2>
        <Tooltip>
          <TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label={`Close ${title.toLowerCase()}`} onClick={close} />}>
            <XIcon />
          </TooltipTrigger>
          <TooltipContent>Close <span className="text-background/70">Esc</span></TooltipContent>
        </Tooltip>
      </header>
      <div className="flex min-h-0 flex-col gap-3.5 overflow-y-auto px-4 pt-3.5 pb-3">
        <topic.Summary />
        {topic.Legend && <topic.Legend />}
        {sections.filter((s) => s.topic === topic.id).map((s) => <div key={s.id}>{createElement(s.Section)}</div>)}
        <FromSources ids={topic.sources} />
      </div>
      {(question || deeper) && (
        <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-line px-3 py-2.5">
          {question && (
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => {
                void send(question)
                setChatOpen(true)
              }}
            >
              <MessageSquareTextIcon data-icon="inline-start" />
              Ask about it
            </Button>
          )}
          {deeper && (
            <Button variant="ghost" size="sm" className="ml-auto" onClick={deeper.run}>
              {deeper.label}
              <ArrowRightIcon data-icon="inline-end" />
            </Button>
          )}
        </footer>
      )}
    </section>
  )
}
