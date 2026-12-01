import { PaperclipIcon, XIcon } from "lucide-react"
import { useRef } from "react"

import { InputGroupButton } from "@/components/ui/input-group"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { CHAT_IMAGE_ACCEPT, imagePreviewUrl, type ChatImage } from "@/lib/chat-images"
import { cn } from "@/lib/utils"

export function AttachImagesButton({ onPick, disabled }: { onPick: (files: File[]) => void; disabled: boolean }) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        type="file"
        hidden
        multiple
        ref={input}
        accept={CHAT_IMAGE_ACCEPT}
        aria-label="Image files"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ""
          if (files.length) onPick(files)
        }}
      />
      <Tooltip>
        <TooltipTrigger render={
          <InputGroupButton size="icon-sm" aria-label="Attach images" disabled={disabled} onClick={() => input.current?.click()} />
        }>
          <PaperclipIcon />
        </TooltipTrigger>
        <TooltipContent>Attach images</TooltipContent>
      </Tooltip>
    </>
  )
}

export function ImagePreviews({ images, onRemove }: { images: readonly ChatImage[]; onRemove?: (id: string) => void }) {
  return (
    <ul aria-label="Attached images" className={cn("flex flex-wrap gap-2", !onRemove && "justify-end")}>
      {images.map((image) => (
        <li key={image.id} className="relative max-w-full overflow-hidden rounded-lg border border-line bg-night/70">
          <img
            src={imagePreviewUrl(image)}
            alt={image.name}
            className={onRemove ? "size-14 object-cover" : "max-h-40 max-w-full object-contain"}
          />
          {onRemove && (
            <InputGroupButton
              size="icon-xs"
              aria-label={"Remove " + image.name}
              className="absolute top-0.5 right-0.5 size-5 bg-night/85 text-foreground hover:bg-night"
              onClick={() => onRemove(image.id)}
            >
              <XIcon />
            </InputGroupButton>
          )}
        </li>
      ))}
    </ul>
  )
}
