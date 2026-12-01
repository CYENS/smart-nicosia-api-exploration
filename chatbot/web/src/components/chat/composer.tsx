import { ArrowUpIcon, SearchIcon, SquareIcon, XIcon } from "lucide-react"
import { useEffect, useRef } from "react"

import { AttachImagesButton, ImagePreviews } from "@/components/chat/attachments"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group"
import { Kbd } from "@/components/ui/kbd"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { MicButton } from "@/components/voice/mic-button"
import { attachImages, clearComposerDraft, MAX_CHAT_SUBJECTS, removeImage, removeSubject, send, stop, subjectKey, useChat, useComposer } from "@/lib/chat"
import { kindMeta, type ChatSubject } from "@/lib/entities"
import { openSearch, useLayout } from "@/lib/layout"
import { cn } from "@/lib/utils"

export const MOD_KEY = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl"

// The thing a question is about, as a chip: in the composer (with a way to take it off) and in
// the question it was sent with.
function SubjectChip({ subject, onRemove }: { subject: ChatSubject; onRemove?: () => void }) {
  const Icon = kindMeta(subject.kind).icon
  const name = subject.name ?? subject.id
  const detail = subject.kind === "spot" && "at" in subject
    ? `${subject.at[1].toFixed(5)}, ${subject.at[0].toFixed(5)}` : subject.id
  return (
    <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-sodium/40 bg-sodium/[0.08] py-0.5 pr-1.5 pl-2 text-[12.5px] leading-tight">
      <Icon className="size-3.5 shrink-0 text-sodium" aria-hidden="true" />
      <span className="truncate" lang={/[Ͱ-Ͽ]/.test(name ?? "") ? "el" : undefined}>{name}</span>
      {detail && detail !== name && <span className="max-w-32 truncate font-condensed text-muted-foreground">{detail}</span>}
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${name}`}
          className="ml-0.5 flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <XIcon className="size-3.5" />
        </button>
      )}
    </span>
  )
}

export function SubjectChips({ subjects, onRemove }: { subjects: readonly ChatSubject[]; onRemove?: (key: string) => void }) {
  return (
    <ul aria-label="Attached map items" className={cn("flex max-w-full flex-wrap gap-1.5", onRemove ? "max-h-28 overflow-y-auto" : "justify-end")}>
      {subjects.map((subject) => {
        const key = subjectKey(subject)
        return <li key={key} className="max-w-full"><SubjectChip subject={subject} onRemove={onRemove && (() => onRemove(key))} /></li>
      })}
    </ul>
  )
}

export function Composer() {
  const busy = useChat((s) => s.busy)
  const subjects = useComposer((s) => s.subjects)
  const focusAt = useComposer((s) => s.focusAt)
  const text = useComposer((s) => s.text)
  const images = useComposer((s) => s.images)
  const reading = useComposer((s) => s.readingImages)
  const imageError = useComposer((s) => s.imageError)
  const ref = useRef<HTMLTextAreaElement>(null)

  // "/" anywhere outside a field jumps to the composer.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (e.key === "/" && !e.ctrlKey && !e.metaKey && !t.closest("input, textarea, [contenteditable]")) {
        e.preventDefault()
        useLayout.setState({ chatOpen: true })
        ref.current?.focus()
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  // "Ask about this" puts a chip here and the keyboard after it.
  useEffect(() => {
    if (focusAt) ref.current?.focus()
  }, [focusAt])

  const submit = () => {
    if (busy || reading || (!text.trim() && !images.length)) return
    void send(text, { subjects, images })
    clearComposerDraft()
  }

  return (
    <form
      onSubmit={(e) => { e.preventDefault(); submit() }}
      onDragOver={(e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault() }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return
        e.preventDefault()
        void attachImages(Array.from(e.dataTransfer.files))
      }}
    >
      <InputGroup className="rounded-xl bg-night/70 dark:bg-night/70">
        {(subjects.length > 0 || images.length > 0 || reading || imageError) && (
          <InputGroupAddon align="block-start" className="min-w-0 flex-col items-start gap-1.5 pt-2.5 pb-0">
            {subjects.length > 0 && <SubjectChips subjects={subjects} onRemove={(key) => { removeSubject(key); ref.current?.focus() }} />}
            {subjects.length >= MAX_CHAT_SUBJECTS && <span role="status" className="text-xs">Up to {MAX_CHAT_SUBJECTS} map items per message</span>}
            {images.length > 0 && <ImagePreviews images={images} onRemove={(id) => { removeImage(id); ref.current?.focus() }} />}
            {reading && <span role="status" className="text-xs">Reading images</span>}
            {imageError && <p role="alert" className="text-xs text-signal">{imageError}</p>}
          </InputGroupAddon>
        )}
        <InputGroupTextarea
          ref={ref}
          value={text}
          onChange={(e) => useComposer.setState({ text: e.target.value })}
          onPaste={(e) => {
            if (!e.clipboardData.files.length) return
            e.preventDefault()
            void attachImages(Array.from(e.clipboardData.files))
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() }
            const last = subjects.at(-1)
            if (e.key === "Backspace" && !e.nativeEvent.isComposing && !text && last) removeSubject(subjectKey(last))
          }}
          rows={1}
          placeholder={subjects.length ? "Ask about the attached map items" : "Ask about Nicosia"}
          aria-label="Message"
          className="max-h-40 min-h-12 px-3.5 pt-3 text-[15px]"
        />
        <InputGroupAddon align="block-end" className="justify-between pb-2">
          <div className="flex items-center gap-1">
            <AttachImagesButton onPick={(files) => void attachImages(files)} disabled={busy || reading} />
            <InputGroupButton
              variant="ghost"
              size="xs"
              className="text-muted-foreground"
              onClick={() => openSearch()}
            >
              <SearchIcon />
              Search
              <Kbd className="max-md:hidden">{MOD_KEY} K</Kbd>
            </InputGroupButton>
          </div>
          <div className="flex items-center gap-1">
          <MicButton />
          {busy ? (
            // While it answers, Send becomes Stop; the keyboard stays in the field to ask again.
            <Tooltip>
              <TooltipTrigger
                render={
                  <InputGroupButton
                    variant="default"
                    size="icon-sm"
                    className="rounded-lg"
                    aria-label="Stop answering"
                    onClick={() => { stop(); ref.current?.focus() }}
                  />
                }
              >
                <SquareIcon className="fill-current" />
              </TooltipTrigger>
              <TooltipContent>Stop answering</TooltipContent>
            </Tooltip>
          ) : (
            <InputGroupButton
              type="submit"
              variant="default"
              size="icon-sm"
              className="rounded-lg"
              disabled={reading || (!text.trim() && !images.length)}
              aria-label="Send"
            >
              <ArrowUpIcon />
            </InputGroupButton>
          )}
          </div>
        </InputGroupAddon>
      </InputGroup>
    </form>
  )
}
