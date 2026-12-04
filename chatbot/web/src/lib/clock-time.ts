/* Pure time helpers for the city clock (shared with Node unit tests without Vite aliases). */

export function ago(t: number, now: number) {
  const min = Math.round((now - t) / 60e3)
  if (min < 60) return `${min} min ago`
  const h = Math.round(min / 60)
  if (h < 36) return `${h} h ago`
  const d = Math.round(h / 24)
  return d === 7 ? "a week ago" : `${d} days ago`
}

export function isFutureAt(at: number | null, now: number) {
  return at !== null && at > now + 60e3
}

export function relativeMoment(t: number, now: number) {
  if (t > now + 60e3) {
    const min = Math.round((t - now) / 60e3)
    if (min < 60) return `in ${min} min`
    const h = Math.round(min / 60)
    if (h < 36) return `in ${h} h`
    const d = Math.round(h / 24)
    return d === 1 ? "in 1 day" : `in ${d} days`
  }
  return ago(t, now)
}
