/* Altitude and speed through a flight: two small graphs on one time axis (never one graph with
   two scales), a crosshair that follows the pointer or the arrow keys, and a readout above. */
import { useId, useMemo, useState, type KeyboardEvent, type PointerEvent } from "react"

import { ALT_STOPS, altitudeColor } from "@/lib/sky/altitude"
import { cn } from "@/lib/utils"

export type ProfilePoint = [number, number, number | null] // epoch s, altitude ft, ground speed kt

const W = 300
const H = 52
const fmt = (n: number) => n.toLocaleString("en-GB")
const hm = (ts: number) =>
  new Date(ts * 1000).toLocaleTimeString("en-GB", { timeZone: "Asia/Nicosia", hour: "2-digit", minute: "2-digit" })

function path(points: ProfilePoint[], t0: number, t1: number, value: (p: ProfilePoint) => number | null, max: number) {
  let d = ""
  let pen = false
  for (const p of points) {
    const v = value(p)
    if (v == null) { pen = false; continue }
    const x = ((p[0] - t0) / Math.max(1, t1 - t0)) * W
    const y = H - 2 - (v / Math.max(1, max)) * (H - 4)
    d += `${pen ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`
    pen = true
  }
  return d
}

export function FlightProfile({ points }: { points: ProfilePoint[] }) {
  const gid = useId()
  const [at, setAt] = useState<number | null>(null)
  const data = useMemo(() => {
    const pts = points.filter((p) => p[0] && p[1] != null)
    if (pts.length < 2) return null
    const t0 = pts[0][0]
    const t1 = pts[pts.length - 1][0]
    const altMax = Math.max(10000, ...pts.map((p) => p[1]))
    const kmh = (p: ProfilePoint) => (p[2] == null ? null : p[2] * 1.852)
    const spdMax = Math.max(300, ...pts.map((p) => kmh(p) ?? 0))
    return { pts, t0, t1, altMax, spdMax, kmh }
  }, [points])
  if (!data) return null
  const { pts, t0, t1, altMax, spdMax, kmh } = data
  const i = at ?? pts.length - 1
  const cur = pts[i]
  const curSpeed = kmh(cur) ?? [...pts.slice(0, i + 1)].reverse().map(kmh).find((v) => v != null) ?? null
  const x = ((cur[0] - t0) / Math.max(1, t1 - t0)) * 100

  const pick = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    const t = t0 + ((e.clientX - r.left) / r.width) * (t1 - t0)
    let best = 0
    for (let k = 1; k < pts.length; k++) if (Math.abs(pts[k][0] - t) < Math.abs(pts[best][0] - t)) best = k
    setAt(best)
  }
  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 10 : 1
    const move: Record<string, number> = { ArrowLeft: i - step, ArrowRight: i + step, Home: 0, End: pts.length - 1 }
    if (!(e.key in move)) return
    e.preventDefault()
    setAt(Math.max(0, Math.min(pts.length - 1, move[e.key])))
  }

  // The altitude line wears the map's altitude scale, from the ground up.
  const stops = ALT_STOPS.filter(([a]) => a <= altMax).map(([a, c]) => [1 - a / altMax, c] as const)

  return (
    <figure className="flex flex-col gap-1.5">
      <p className="flex flex-wrap items-baseline gap-x-2 font-readout text-[13px] tabular-nums" aria-live="polite">
        <span className="text-muted-foreground">{hm(cur[0])}</span>
        <span>{fmt(Math.round(cur[1]))} ft</span>
        {curSpeed != null && <span>{fmt(Math.round(curSpeed))} km/h</span>}
        {at === null && <span className="text-[12px] text-muted-foreground">now</span>}
      </p>
      <div
        role="group"
        tabIndex={0}
        aria-label={`Altitude and ground speed from ${hm(t0)} to ${hm(t1)}. Use the left and right arrow keys to read them.`}
        className="relative flex touch-none flex-col gap-1 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/60"
        onPointerMove={pick}
        onPointerDown={pick}
        onPointerLeave={() => setAt(null)}
        onKeyDown={keys}
        onBlur={() => setAt(null)}
      >
        <div>
          <div className="flex justify-between text-[11.5px] text-muted-foreground">
            <span>Altitude</span>
            <span className="font-readout tabular-nums">{fmt(Math.round(altMax / 1000))}k ft</span>
          </div>
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-13 w-full" aria-hidden="true">
            <defs>
              <linearGradient id={`${gid}-alt`} x1="0" y1={H} x2="0" y2="0" gradientUnits="userSpaceOnUse">
                {stops.map(([o, c]) => <stop key={c} offset={1 - o} stopColor={c} />)}
                <stop offset={1} stopColor={altitudeColor(altMax)} />
              </linearGradient>
            </defs>
            <line x1="0" x2={W} y1={H - 1} y2={H - 1} stroke="var(--line, #24324a)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
            <path d={path(pts, t0, t1, (p) => p[1], altMax)} fill="none" stroke={`url(#${gid}-alt)`} strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
          </svg>
        </div>
        <div>
          <div className="flex justify-between text-[11.5px] text-muted-foreground">
            <span>Ground speed</span>
            <span className="font-readout tabular-nums">{fmt(Math.round(spdMax))} km/h</span>
          </div>
          <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-13 w-full" aria-hidden="true">
            <line x1="0" x2={W} y1={H - 1} y2={H - 1} stroke="var(--line, #24324a)" strokeWidth="1" vectorEffect="non-scaling-stroke" />
            <path d={path(pts, t0, t1, kmh, spdMax)} fill="none" stroke="#c9d4e3" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
          </svg>
        </div>
        <span
          aria-hidden="true"
          className={cn("pointer-events-none absolute top-4 bottom-4 w-px bg-sodium/80", at === null && "opacity-60")}
          style={{ left: `${x}%` }}
        />
        <div className="flex justify-between font-readout text-[11.5px] tabular-nums text-muted-foreground" aria-hidden="true">
          <span>{hm(t0)}</span>
          <span>{hm(t1)}</span>
        </div>
      </div>
    </figure>
  )
}
