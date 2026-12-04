/* Which forecast overlays are on: the reader's choices kept per layer of the list (Wind,
   Temperature, Waves...; a layer's sub options share them), falling back to each overlay's own
   default. Only what differs from the default goes into the page's link. Pure, for Node's tests;
   the registry and the drawing are in lib/forecast/overlays.ts. */
import type { LayerId } from "./layers.ts"

// What the state needs to know about an overlay (the registry's entries have more).
export type OverlayRule = {
  id: string
  // The layers it goes over: a list, a test, or every layer when left out.
  layers?: readonly LayerId[] | ((layer: LayerId) => boolean)
  // Whether it starts on over a layer: true, false, a list of layers, or a test. Off when left out.
  defaultOn?: boolean | readonly LayerId[] | ((layer: LayerId) => boolean)
}

// The reader's choices: per layer, overlay id to on or off. Ids an overlay not (yet) registered
// left behind are kept, so a link opened before its overlay loads still turns it on.
export type OverlayChoices = Partial<Record<LayerId, Record<string, boolean>>>

const OVERLAY_ID = /^[a-z][a-z0-9_]{0,31}$/

export function validOverlayId(id: string) {
  return OVERLAY_ID.test(id)
}

export function appliesTo(o: OverlayRule, layer: LayerId) {
  if (!o.layers) return true
  return typeof o.layers === "function" ? o.layers(layer) : o.layers.includes(layer)
}

export function defaultOn(o: OverlayRule, layer: LayerId) {
  const d = o.defaultOn
  if (d === undefined) return false
  if (typeof d === "boolean") return d
  return typeof d === "function" ? d(layer) : d.includes(layer)
}

// On over this layer: the reader's choice, else the overlay's default. Never over a layer it
// doesn't apply to.
export function overlayOn(choices: OverlayChoices, o: OverlayRule, layer: LayerId) {
  if (!appliesTo(o, layer)) return false
  const c = choices[layer]?.[o.id]
  return c === undefined ? defaultOn(o, layer) : c
}

// The choices with one switched. A choice equal to the default is dropped, so the link and the
// remembered state stay short and a changed default reaches readers who never touched it.
export function withChoice(choices: OverlayChoices, o: OverlayRule, layer: LayerId, on: boolean): OverlayChoices {
  const mine = { ...(choices[layer] ?? {}) }
  if (on === defaultOn(o, layer)) delete mine[o.id]
  else mine[o.id] = on
  const next = { ...choices }
  if (Object.keys(mine).length) next[layer] = mine
  else delete next[layer]
  return next
}

// The link's part for a layer: "+isobars-streamlines", what differs from the defaults, by id.
export function overlayLinkPart(choices: OverlayChoices, layer: LayerId) {
  const mine = choices[layer] ?? {}
  return Object.keys(mine)
    .filter(validOverlayId)
    .sort()
    .map((id) => `${mine[id] ? "+" : "-"}${id}`)
    .join("")
}

// "+isobars-streamlines" back to {isobars: true, streamlines: false}; null when malformed.
export function parseOverlayLinkPart(part: string): Record<string, boolean> | null {
  if (!part) return {}
  const out: Record<string, boolean> = {}
  const re = /([+-])([a-z][a-z0-9_]{0,31})/g
  let m: RegExpExecArray | null
  let seen = 0
  while ((m = re.exec(part))) {
    out[m[2]] = m[1] === "+"
    seen += m[0].length
  }
  return seen === part.length ? out : null
}

// A layer's choices replaced by a link's (the rest of the layers keep theirs).
export function withLinkChoices(choices: OverlayChoices, layer: LayerId, fromLink: Record<string, boolean>): OverlayChoices {
  const next = { ...choices }
  if (Object.keys(fromLink).length) next[layer] = { ...fromLink }
  else delete next[layer]
  return next
}
