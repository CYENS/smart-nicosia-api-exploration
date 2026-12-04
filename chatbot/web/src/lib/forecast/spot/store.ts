/* What the reader chose for the spot table, remembered on this device: the model, the step,
   whether the table follows the clock, and which row groups are open. The wind's unit and the
   colour blind friendly ramps are the Weather workspace's (lib/forecast/store.ts): one choice for
   the map and the table. Also, not remembered: the spot open wide, and the row the keyboard or
   the pointer was last on (which layer "Show on the map" opens). */
import { create } from "zustand"

import type { GroupId, RowKind } from "@/lib/forecast/spot/table"

const KEY = "twin.spot.choices"

type Choices = {
  model: string
  step: 1 | 3
  follow: boolean
  open: Partial<Record<GroupId, boolean>> // groups opened or closed by hand; the rest default
}

type SpotState = Choices & {
  wide: string | null // the spot (fc-...) open wide, if any
  lastRow: RowKind | null
}

function read(): Choices {
  const base: Choices = { model: "ecmwf_ifs", step: 3, follow: false, open: {} }
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}")
    return { model: saved.model ?? base.model, step: saved.step === 1 ? 1 : 3, follow: !!saved.follow, open: { ...(saved.open ?? {}) } }
  } catch {
    return base
  }
}

export const useSpotChoices = create<SpotState>(() => ({ ...read(), wide: null, lastRow: null }))

function save(patch: Partial<Choices>) {
  useSpotChoices.setState(patch)
  const { model, step, follow, open } = useSpotChoices.getState()
  try {
    localStorage.setItem(KEY, JSON.stringify({ model, step, follow, open }))
  } catch { /* private mode */ }
}

export const setModel = (model: string) => save({ model })
export const setStep = (step: 1 | 3) => save({ step })
export const setFollow = (follow: boolean) => save({ follow })
export const setGroupOpen = (group: GroupId, open: boolean) =>
  save({ open: { ...useSpotChoices.getState().open, [group]: open } })
export const setWide = (wide: string | null) => useSpotChoices.setState({ wide })
export const setLastRow = (lastRow: RowKind | null) => {
  if (useSpotChoices.getState().lastRow !== lastRow) useSpotChoices.setState({ lastRow })
}
