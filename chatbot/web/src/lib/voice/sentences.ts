/* An answer cut into sentences as it streams, so each can be said as soon as it is whole, and each
   cleaned for a voice. A sentence ends at . ! ? … (and the Greek question mark, ; after Greek)
   followed by a space, or at a line break. Decimals (3.5), times (18.30), abbreviations (e.g.,
   St., π.χ.), initials and list numbers never end one. A piece too short to say well waits for
   the next, and a sentence that runs on is cut at a comma. */

const ABBREVIATIONS = new Set([
  "e.g", "i.e", "etc", "vs", "approx", "ca", "cf", "st", "ave", "av", "rd", "blvd", "sq", "dr", "mr", "mrs", "ms",
  "prof", "no", "nos", "nr", "mt", "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec",
  "mon", "tue", "wed", "thu", "fri", "sat", "sun", "a.m", "p.m", "min", "max", "km", "fig", "inc", "ltd", "co", "dept",
  // Greek
  "π.χ", "κ.λπ", "κλπ", "κ.ά", "κ.α", "οδ", "λεωφ", "αγ", "δρ", "κ", "κα", "τηλ", "χλμ", "λ", "μ.μ", "π.μ", "αρ", "βλ",
])

const GREEK = /[Ͱ-Ͽἀ-῿]/
const CLOSERS = "\"'”’»)]"
const MIN_CHARS = 14 // "Yes." is fine; "St." alone is not a sentence
const MAX_CHARS = 260 // beyond this, cut at a comma

// The word just before index `i` (letters, digits and inner dots), lowercased.
function wordBefore(text: string, i: number) {
  let j = i
  while (j > 0 && /[\p{L}\p{N}.]/u.test(text[j - 1])) j--
  return text.slice(j, i).toLowerCase()
}

function atLineStart(text: string, i: number) {
  let j = i
  while (j > 0 && /[\p{N}]/u.test(text[j - 1])) j--
  return j === 0 || text[j - 1] === "\n"
}

/* Where the first sentence in `text` ends (the index just past it and its trailing space), -1
   when none ends yet, or null when it can't tell until more text comes. */
export function sentenceEnd(text: string, from = 0): number | null {
  for (let i = from; i < text.length; i++) {
    const c = text[i]
    if (c === "\n") {
      if (text.slice(0, i).trim()) return i + 1
      continue
    }
    const greekQuestion = (c === ";" || c === ";") && GREEK.test(text.slice(Math.max(0, i - 40), i))
    if (!".!?…".includes(c) && c !== ";" && !greekQuestion) continue
    let k = i + 1
    while (k < text.length && ".!?…".includes(text[k])) k++ // "?!", "..."
    while (k < text.length && CLOSERS.includes(text[k])) k++
    // At the end of what has come so far: a question, an exclamation, or a full stop after a
    // plain word ("cameras.") ends the sentence now, so the opening words are said at once.
    // A full stop after a number, an initial or an abbreviation waits for the next character.
    if (k >= text.length) return k === i + 1 && clearEnd(text, i) ? k : null
    if (!/\s/.test(text[k])) continue // 3.5, e.g.x, a URL
    if (c === ".") {
      const word = wordBefore(text, i)
      if (ABBREVIATIONS.has(word.replace(/\.$/, ""))) continue
      if (/^\p{L}$/u.test(word)) continue // an initial: "A. Georgiou"
      if (/^\p{N}+$/u.test(word) && atLineStart(text, i - word.length)) continue // "1. First"
      // What follows decides a lowercase continuation ("approx. two").
      let n = k
      while (n < text.length && /\s/.test(text[n]) && text[n] !== "\n") n++
      if (n >= text.length) return null
      if (/\p{Ll}/u.test(text[n])) continue
    }
    while (k < text.length && /[^\S\n]/.test(text[k])) k++
    return k
  }
  return -1
}

function clearEnd(text: string, i: number) {
  const c = text[i]
  if (c !== ".") return c !== "…"
  const word = wordBefore(text, i)
  return /^\p{L}{2,}$/u.test(word) && !ABBREVIATIONS.has(word)
}

export class SentenceCutter {
  private buf = ""
  private carry = ""

  // Text as it arrives; the sentences it completed.
  push(chunk: string): string[] {
    this.buf += chunk
    const out: string[] = []
    for (;;) {
      let end = sentenceEnd(this.buf)
      if ((end === -1 || end === null) && this.buf.length > MAX_CHARS) end = commaCut(this.buf)
      if (end === null || end === -1) break
      // A closer cut from the sentence before it ("town.|" Next) is not said.
      const piece = this.buf.slice(0, end).trim().replace(/^["'”’»)\]]+\s*/, "")
      this.buf = this.buf.slice(end)
      if (!piece) continue
      // Joined on a line break, so speakable() still sees where each piece started.
      const sentence = this.carry ? `${this.carry}\n${piece}` : piece
      if (sentence.length < MIN_CHARS) this.carry = sentence
      else { this.carry = ""; out.push(sentence) }
    }
    return out
  }

  // The answer is over: whatever is left.
  flush(): string[] {
    const rest = [this.carry, this.buf.trim()].filter(Boolean).join("\n")
    this.carry = ""
    this.buf = ""
    return rest ? [rest] : []
  }
}

function commaCut(text: string) {
  const cut = Math.max(text.lastIndexOf(", ", MAX_CHARS), text.lastIndexOf("; ", MAX_CHARS))
  return cut > 80 ? cut + 2 : MAX_CHARS
}

/* A sentence as a voice should get it: no markdown, links, emoji or symbols it would read out.
   The words are the model's; numbers and units are left to the speech service. */
export function speakable(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1") // [text](url), images
    .replace(/https?:\/\/\S+/g, "")
    .replace(/`+([^`]*)`+/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,!?;:]|$)/g, "$1$2")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+•]|\d+[.)])\s+/gm, "")
    .replace(/\s*\|\s*/g, ", ")
    .replace(/\s+[–—]\s+/g, ", ")
    .replace(/[–—]/g, " to ")
    .replace(/\s*(→|->|⇒)\s*/g, " to ")
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, "")
    .replace(/[*_#>~^]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

// Whether there is anything left to say (not just punctuation).
export function sayable(text: string) {
  return /[\p{L}\p{N}]/u.test(text)
}

// The language to say a sentence in: Greek letters say Greek; otherwise the language heard,
// unless that was Greek and the sentence has none (then the speech service tells for itself).
export function sentenceLanguage(text: string, heard: string | null): string | undefined {
  if (GREEK.test(text)) return "el"
  return heard && heard !== "el" ? heard : undefined
}
