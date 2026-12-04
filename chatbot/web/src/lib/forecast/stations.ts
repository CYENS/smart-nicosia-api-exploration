/* The measured stations over the forecast, as an overlay (lib/forecast/overlays.ts): every
   weather station of the Department of Meteorology as a small mark with its measured wind as an
   arrow (pointing where the air goes, as the streamlines do) and its temperature, and over the
   wind layer the wind's speed in the reader's unit. They are measurements, so they show at the
   live moment and at past moments the twin's memory holds; in the future they dim to where they
   stand and the switch's hint says why. The readings are the server's own, read by the same
   reader the spot forecast uses (GET /api/environment/stations?island=1&at=).

   Each mark is a button: a click, or Enter, opens its station in the inspector. Tab reaches one
   of them (the last one used), the arrow keys move to the nearest mark that way, Home and End go
   to the westernmost and the easternmost, and Esc gives the keyboard back to the map. Where marks
   crowd at a low zoom, the ones with a reading win and the rest wait for a closer view. */
import maplibregl from "maplibre-gl"
import { create } from "zustand"

import { useClock } from "@/lib/clock"
import { getJson } from "@/lib/environment/store"
import { registerForecastOverlay, setOverlayHint, type OverlayContext } from "@/lib/forecast/overlays"
import {
  QUIET_DOT, QUIET_DOT_PX, crowdGap, declutter, markLabel, markLook, markOf, markText, nextMark, readingOrder, whenOf,
  type Direction, type Look, type Station, type StationMark, type When,
} from "@/lib/forecast/station-rules"
import { UNIT_LABEL } from "@/lib/forecast/units"
import { inspectId, useInspector } from "@/lib/inspector"
import { registerActiveSources } from "@/lib/sources"

type Body = { future?: boolean; stations: (Station & { kind: string })[] }

const ID = "stations"
const REFRESH_MS = 5 * 60e3
const KEYS: Record<string, Direction> = { ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up", ArrowDown: "down" }

const ARROW = `<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M8 1.5 12.5 13 8 10.4 3.5 13Z" fill="currentColor"/></svg>`

type Item = { mark: StationMark; el: HTMLButtonElement; marker: maplibregl.Marker; visible: boolean; look: Look }

// The button's own classes for each look: the disc and its figures, or a hit area round a dot.
// Either way it is at least 24 px across (min-h-6 min-w-6, station-rules.ts HIT_PX).
const FULL = ["p-0.5", "pr-1.5"]
const QUIET = ["justify-center", "p-0"]

// Whether the marks are on the map, for its credits (the Department's licence asks to be named).
const useShowing = create<{ on: boolean }>(() => ({ on: false }))
registerActiveSources(() => (useShowing.getState().on ? ["met_stations"] : []), (fn) => { useShowing.subscribe(fn) })

function attachStations(ctx: OverlayContext): () => void {
  const map = ctx.map
  const items = new Map<string, Item>()
  let when: When = "live"
  let activeId: string | null = null
  let disposed = false
  let ac: AbortController | null = null
  let askedFor: string | null = null
  let timer: number | undefined
  let again: number | undefined

  const momentKey = () => {
    const c = useClock.getState()
    const w = whenOf(c.at, c.now)
    // Live: now (a new read every few minutes); past: the ten minutes of the moment; future: one.
    return w === "live" ? "live" : w === "future" ? "future" : String(Math.floor((c.at ?? c.now) / 600e3))
  }

  async function load(force = false) {
    const key = momentKey()
    if (!force && key === askedFor) return
    askedFor = key
    ac?.abort()
    const mine = (ac = new AbortController())
    const c = useClock.getState()
    const w = whenOf(c.at, c.now)
    const at = w === "live" ? "" : `&at=${Math.round(c.at ?? c.now)}`
    try {
      const body = await getJson<Body>(`/api/environment/stations?island=1${at}`, mine.signal)
      if (disposed || mine.signal.aborted) return
      when = body.future ? "future" : w === "future" ? "past" : w
      render(body.stations.filter((s) => s.kind === "weather_station").map(markOf))
    } catch (e) {
      if (disposed || mine.signal.aborted) return
      askedFor = null
      setOverlayHint(ID, `The stations couldn't be read: ${(e as Error).message}. They are asked again in a minute.`)
      window.clearTimeout(again)
      again = window.setTimeout(() => void load(true), 60e3)
    }
  }

  // The look of a mark: a quiet dot where nothing is measured, the disc when it has the keyboard.
  function looks(it: Item) {
    const quiet = it.look === "quiet" && document.activeElement !== it.el
    it.el.classList.remove(...(quiet ? FULL : QUIET))
    it.el.classList.add(...(quiet ? QUIET : FULL))
    it.el.querySelector<HTMLElement>("[data-disc]")!.style.display = quiet ? "none" : ""
    it.el.querySelector<HTMLElement>("[data-dot]")!.style.display = quiet ? "" : "none"
  }

  function figures(it: Item) {
    const { el, mark: m } = it
    const sh = ctx.shown()
    const t = markText(m, sh.speedUnit, sh.layer === "wind")
    const future = when === "future"
    it.look = markLook(m, when)
    const arrow = el.querySelector<HTMLElement>("[data-arrow]")!
    arrow.style.display = !future && m.toward !== null ? "" : "none"
    arrow.style.transform = `rotate(${(m.toward ?? 0) - map.getBearing()}deg)`
    const figs = el.querySelector<HTMLElement>("[data-figs]")!
    const wind = figs.querySelector<HTMLElement>("[data-wind]")!
    const temp = figs.querySelector<HTMLElement>("[data-temp]")!
    // Over the wind layer the wind in its unit, muted, then the temperature: two figures that
    // never read as one number.
    wind.style.display = !future && t.wind ? "" : "none"
    wind.firstChild!.textContent = t.wind ?? ""
    wind.lastChild!.textContent = sh.speedUnit === "bft" ? " Bft" : ` ${UNIT_LABEL[sh.speedUnit]}`
    temp.textContent = future ? "" : t.temp ?? ""
    temp.style.display = temp.textContent ? "" : "none"
    figs.style.display = !future && (t.wind || t.temp) ? "" : "none"
    if (it.look === "quiet") figs.style.display = "none"
    el.dataset.when = when
    el.dataset.look = it.look
    looks(it)
    el.setAttribute("aria-label", markLabel(m, sh.speedUnit, when))
    el.title = markLabel(m, sh.speedUnit, when).replace(/\. Open the station$/, "")
  }

  function make(m: StationMark): Item {
    const el = document.createElement("button")
    el.type = "button"
    el.className = [
      "wx-station group flex min-h-6 min-w-6 items-center gap-1 rounded-full p-0.5 pr-1.5 outline-none select-none",
      "cursor-pointer",
      "focus-visible:ring-2 focus-visible:ring-sodium focus-visible:ring-offset-1 focus-visible:ring-offset-night",
    ].join(" ")
    el.innerHTML = `<span data-dot class="block rounded-full" style="width:${QUIET_DOT_PX}px;height:${QUIET_DOT_PX}px;background:${QUIET_DOT.fill};box-shadow:0 0 0 1px ${QUIET_DOT.ring}"></span><span data-disc class="flex size-5 items-center justify-center rounded-full border border-[#8fb8e8] bg-night/85 text-[#cfe2f8] shadow-sm group-hover:border-sodium group-hover:text-sodium"><span data-arrow class="flex">${ARROW}</span></span><span data-figs class="flex items-baseline gap-1.5 rounded bg-night/85 px-1 font-readout text-[12px] leading-[16px] font-semibold tabular-nums text-foreground shadow-sm"><span data-wind class="text-[#cfe2f8]"><span></span><span class="text-[10px] font-medium text-muted-foreground"></span></span><span data-temp></span></span>`
    el.tabIndex = -1
    // The map must not take the press as a click on the map (the probe) or a drag.
    for (const type of ["mousedown", "pointerdown", "touchstart", "dblclick", "click", "wheel"] as const) {
      el.addEventListener(type, (e) => { if (type !== "wheel") e.stopPropagation() }, { passive: type === "touchstart" || type === "wheel" })
    }
    el.addEventListener("click", () => { activeId = m.id; roving(); inspectId(m.id) })
    el.addEventListener("focus", () => { activeId = m.id; roving(); const it = items.get(m.id); if (it) looks(it) })
    el.addEventListener("blur", () => { const it = items.get(m.id); if (it) looks(it) })
    el.addEventListener("keydown", (e) => keydown(e, m.id))
    const marker = new maplibregl.Marker({ element: el, anchor: "left", offset: [-12, 0] }).setLngLat([m.lon, m.lat]).addTo(map)
    return { mark: m, el, marker, visible: true, look: "full" }
  }

  function render(marks: StationMark[]) {
    const seen = new Set<string>()
    for (const m of marks) {
      seen.add(m.id)
      let it = items.get(m.id)
      if (!it) { it = make(m); items.set(m.id, it) }
      it.mark = m
      it.marker.setLngLat([m.lon, m.lat])
      figures(it)
    }
    for (const [id, it] of items) if (!seen.has(id)) { it.marker.remove(); items.delete(id) }
    place()
    const none = when !== "future" && marks.length > 0 && marks.every((m) => m.temp === null && m.wind === null)
    setOverlayHint(ID, when === "future"
      ? "Not measured yet: the clock is in the future, so the stations only show where they stand."
      : none ? (when === "past" ? "The twin holds no measurements for this moment." : "No readings have come in yet.") : null)
  }

  // Which marks show at this zoom; the one Tab reaches.
  function place() {
    const placed = [...items.values()].map((it) => {
      const p = map.project([it.mark.lon, it.mark.lat])
      return { id: it.mark.id, x: p.x, y: p.y, priority: (it.mark.temp !== null || it.mark.wind !== null ? 2 : 0) + (it.mark.id === activeId ? 4 : 0) }
    })
    const keep = declutter(placed, crowdGap([...items.values()].map((it) => it.look)))
    for (const it of items.values()) {
      it.visible = keep.has(it.mark.id)
      it.el.style.display = it.visible ? "" : "none"
      const arrow = it.el.querySelector<HTMLElement>("[data-arrow]")
      if (arrow && it.mark.toward !== null) arrow.style.transform = `rotate(${it.mark.toward - map.getBearing()}deg)`
    }
    roving()
  }

  // The marks the keyboard reaches: those showing, inside the map the panels leave visible.
  function shownItems() {
    const c = map.getCanvas()
    const pad = map.getPadding()
    const w = c.clientWidth, h = c.clientHeight
    return [...items.values()].filter((it) => {
      if (!it.visible) return false
      const p = map.project([it.mark.lon, it.mark.lat])
      return p.x >= (pad.left ?? 0) && p.x <= w - (pad.right ?? 0) && p.y >= (pad.top ?? 0) && p.y <= h - (pad.bottom ?? 0)
    })
  }

  function roving() {
    const vis = shownItems()
    if (!vis.some((it) => it.mark.id === activeId)) activeId = readingOrder(vis.map((it) => it.mark))[0]?.id ?? null
    for (const it of items.values()) it.el.tabIndex = it.visible && it.mark.id === activeId ? 0 : -1
    if (!vis.length) { const first = [...items.values()].find((it) => it.visible); if (first) first.el.tabIndex = 0 }
  }

  function keydown(e: KeyboardEvent, from: string) {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const vis = shownItems()
    let to: string | null
    if (KEYS[e.key]) {
      to = nextMark(vis.map((it) => { const p = map.project([it.mark.lon, it.mark.lat]); return { id: it.mark.id, x: p.x, y: p.y } }), from, KEYS[e.key])
    } else if (e.key === "Home" || e.key === "End") {
      const order = readingOrder(vis.map((it) => it.mark))
      to = (e.key === "Home" ? order[0] : order[order.length - 1])?.id ?? null
    } else if (e.key === "Escape") {
      if (useInspector.getState().open) return // Esc closes the station first; the keyboard stays here
      e.preventDefault()
      map.getCanvas().focus()
      return
    } else return
    e.preventDefault()
    e.stopPropagation()
    if (!to) return
    activeId = to
    roving()
    items.get(to)?.el.focus()
  }

  useShowing.setState({ on: true })
  const onMove = () => place()
  const onRotate = () => { for (const it of items.values()) figures(it) }
  map.on("moveend", onMove)
  map.on("rotate", onRotate)
  void load(true)
  const every = window.setInterval(() => { if (momentKey() === "live") void load(true) }, REFRESH_MS)
  const stop = ctx.onChange((what) => {
    if (what === "moment") {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => void load(), 250)
    } else if (what === "units" || what === "field") {
      for (const it of items.values()) figures(it)
    }
  })

  return () => {
    disposed = true
    ac?.abort()
    window.clearTimeout(timer)
    window.clearInterval(every)
    window.clearTimeout(again)
    stop()
    map.off("moveend", onMove)
    map.off("rotate", onRotate)
    const hadFocus = [...items.values()].some((it) => it.el === document.activeElement)
    for (const it of items.values()) it.marker.remove()
    items.clear()
    if (hadFocus) map.getCanvas().focus()
    setOverlayHint(ID, null)
    useShowing.setState({ on: false })
  }
}

registerForecastOverlay({
  id: ID,
  label: "Stations",
  hint: "Wind and temperature measured by the Department of Meteorology, now and in the past",
  order: 40,
  attach: attachStations,
})
