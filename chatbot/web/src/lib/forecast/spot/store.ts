/* What the reader chose for the spot table, remembered on this device: the model, the step,
   whether the table follows the clock, which row groups are open, whether the models are
   compared, the kite and sea breeze rows at each spot where the reader turned them on or off
   (the beaches tagged for them have them unless turned off), and the rider's weight. The wind's unit and the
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
  compare: boolean
  sport: Record<string, boolean> // spot id (fc-...) -> the sport rows on or off, as the reader set them
  riderKg: number
}

type SpotState = Choices & {
  wide: string | null // the spot (fc-...) open wide, if any
  lastRow: RowKind | null
}

function read(): Choices {
  const base: Choices = { model: "ecmwf_ifs", step: 3, follow: false, open: {}, compare: false, sport: {}, riderKg: 75 }
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}")
    const kg = Number(saved.riderKg)
    return {
      model: saved.model ?? base.model, step: saved.step === 1 ? 1 : 3, follow: !!saved.follow, open: { ...(saved.open ?? {}) },
      compare: !!saved.compare, sport: typeof saved.sport === "object" && saved.sport ? { ...saved.sport } : {},
      riderKg: Number.isFinite(kg) && kg >= 30 && kg <= 150 ? kg : base.riderKg,
    }
  } catch {
    return base
  }
}

export const useSpotChoices = create<SpotState>(() => ({ ...read(), wide: null, lastRow: null }))

function save(patch: Partial<Choices>) {
  useSpotChoices.setState(patch)
  const { model, step, follow, open, compare, sport, riderKg } = useSpotChoices.getState()
  try {
    localStorage.setItem(KEY, JSON.stringify({ model, step, follow, open, compare, sport, riderKg }))
  } catch { /* private mode */ }
}

export const setModel = (model: string) => save({ model })
export const setStep = (step: 1 | 3) => save({ step })
export const setFollow = (follow: boolean) => save({ follow })
export const setGroupOpen = (group: GroupId, open: boolean) =>
  save({ open: { ...useSpotChoices.getState().open, [group]: open } })
export const setCompare = (compare: boolean) => save({ compare })
export const setRiderKg = (riderKg: number) => save({ riderKg })
export const setSportRows = (spotId: string, on: boolean) =>
  save({ sport: { ...useSpotChoices.getState().sport, [spotId.toLowerCase()]: on } })
// Whether a spot shows its sport rows: as the reader set them there, else on at a tagged beach.
export function sportRowsOn(sport: Record<string, boolean>, spotId: string, tagged: boolean) {
  return sport[spotId.toLowerCase()] ?? tagged
}
export const setWide = (wide: string | null) => useSpotChoices.setState({ wide })
export const setLastRow = (lastRow: RowKind | null) => {
  if (useSpotChoices.getState().lastRow !== lastRow) useSpotChoices.setState({ lastRow })
}
