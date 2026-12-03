const FORMATS = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const
export const CHAT_IMAGE_ACCEPT = FORMATS.join(",")
export const MAX_IMAGES = 4
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024
export const MAX_MESSAGE_IMAGE_BYTES = 5 * 1024 * 1024

type MediaType = typeof FORMATS[number]
export type ChatImage = { id: string; name: string; mediaType: MediaType; data: string; size: number }
type ImageFile = { file: File; mediaType: MediaType }

export function selectImageFiles(files: File[], existing: readonly ChatImage[]) {
  const selected: ImageFile[] = []
  let bytes = existing.reduce((sum, image) => sum + image.size, 0)
  let error = ""
  for (const file of files) {
    const mediaType = FORMATS.find((type) => file.type === type)
    if (!mediaType) {
      error ||= "Attach a JPEG, PNG, WebP or GIF image."
    } else if (!file.size || file.size > MAX_IMAGE_BYTES) {
      error ||= "Each image must be a nonempty file up to 4 MiB."
    } else if (existing.length + selected.length >= MAX_IMAGES) {
      error ||= "You can attach up to 4 images per message."
    } else if (bytes + file.size > MAX_MESSAGE_IMAGE_BYTES) {
      error ||= "Images can total up to 5 MiB per message."
    } else {
      selected.push({ file, mediaType })
      bytes += file.size
    }
  }
  return { selected, error }
}

export function readImageFile({ file, mediaType }: ImageFile, id: string): Promise<ChatImage> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const data = typeof reader.result === "string" ? reader.result.split(",", 2)[1] : ""
      if (data) resolve({ id, name: file.name || "Pasted image", mediaType, data, size: file.size })
      else reject(new Error("Empty image"))
    }
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

export function imagePreviewUrl(image: ChatImage) {
  return "data:" + image.mediaType + ";base64," + image.data
}
