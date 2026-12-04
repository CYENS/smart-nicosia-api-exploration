/* What the reader chose for the spot table, remembered on this device: the model, the step, the
   wind unit, whether the table follows the clock, and which row groups are open. */
import { create } from "zustand"

import type { GroupId } from "@/lib/forecast/spot/table"
import type { WindUnit } from "@/lib/forecast/spot/units"

const KEY = "twin.spot.choices"

type Choices = {
  model: string
  step: 1 | 3
  unit: WindUnit
  follow: boolean
  open: Partial<Record<GroupId, boolean>> // groups opened or closed by hand; the rest default
}

function read(): Choices {
  const base: Choices = { model: "ecmwf_ifs", step: 3, unit: "ms", follow: false, open: {} }
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}")
    return { ...base, ...saved, open: { ...(saved.open ?? {}) } }
  } catch {
    return base
  }
}

export const useSpotChoices = create<Choices>(() => read())

function save(patch: Partial<Choices>) {
  useSpotChoices.setState(patch)
  try {
    localStorage.setItem(KEY, JSON.stringify(useSpotChoices.getState()))
  } catch { /* private mode */ }
}

export const setModel = (model: string) => save({ model })
export const setStep = (step: 1 | 3) => save({ step })
export const setUnit = (unit: WindUnit) => save({ unit })
export const setFollow = (follow: boolean) => save({ follow })
export const setGroupOpen = (group: GroupId, open: boolean) =>
  save({ open: { ...useSpotChoices.getState().open, [group]: open } })
