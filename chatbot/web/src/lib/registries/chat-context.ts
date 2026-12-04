/* What a feature tells the chat with each question, beside what lib/chat.ts sends itself: a
   feature registers a key and a function that gives its part (or undefined when it has nothing to
   say, so the key is left out). The server reads only the keys it knows (chatbot/agent.py
   format_context), each through its own checks. The Weather workspace says which field, model and
   overlays are on show while it is open, so "and tomorrow?" changes the same view. */

type Provider = () => unknown

const providers = new Map<string, Provider>()

export function registerChatContext(key: string, provide: Provider) {
  providers.set(key, provide)
}

export function chatContextParts(): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, provide] of providers) {
    try {
      const v = provide()
      if (v !== undefined && v !== null) out[key] = v
    } catch {
      /* a feature's part never stops a question */
    }
  }
  return out
}
