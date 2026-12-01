/* The names on screen right now, for the speech service to listen for (key terms): what the map
   shows near its centre and what the inspector has open. The server adds Nicosia's best-known
   names (chatbot/voice/hints.py). */
import { inspectingRef } from "@/lib/inspector"
import { mapContext } from "@/lib/map/engine"

export function screenNames(): string[] {
  const names = new Set<string>()
  const inspected = inspectingRef()?.name
  if (inspected) names.add(inspected)
  for (const item of mapContext().visible_markers?.items ?? []) {
    const name = (item as { name?: string }).name
    if (name) names.add(name.replace(/\s*\(.*?\)\s*/g, " ").trim())
  }
  return [...names].filter((n) => n.length >= 3).slice(0, 20)
}
