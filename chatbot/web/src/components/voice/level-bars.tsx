/* Five bars that move with a level: the person's voice while they talk, the twin's while it does.
   Driven from requestAnimationFrame straight into the bars' style, not through React. With reduced
   motion they stand still in a fixed shape, and only their brightness says it is live. */
import { useEffect, useRef, useState } from "react"

import { cn } from "@/lib/utils"

const SHAPE = [0.55, 0.8, 1, 0.8, 0.55]
const QUERY = "(prefers-reduced-motion: reduce)"

function useReducedMotion() {
  const [reduced, setReduced] = useState(() => typeof window !== "undefined" && window.matchMedia(QUERY).matches)
  useEffect(() => {
    const m = window.matchMedia(QUERY)
    const on = () => setReduced(m.matches)
    m.addEventListener("change", on)
    return () => m.removeEventListener("change", on)
  }, [])
  return reduced
}

export function LevelBars({ level, active, className }: { level: () => number; active: boolean; className?: string }) {
  const bars = useRef<(HTMLSpanElement | null)[]>([])
  const reduced = useReducedMotion()

  useEffect(() => {
    if (reduced) {
      bars.current.forEach((bar, i) => { if (bar) bar.style.transform = `scaleY(${(0.3 + 0.5 * SHAPE[i]).toFixed(3)})` })
      return
    }
    let raf = 0
    let smooth = 0
    const loop = () => {
      smooth = smooth * 0.6 + (active ? level() : 0) * 0.4
      bars.current.forEach((bar, i) => {
        if (!bar) return
        const h = 0.18 + 0.82 * Math.min(1, smooth * SHAPE[i] * (0.85 + 0.3 * Math.sin(performance.now() / 90 + i * 1.7)))
        bar.style.transform = `scaleY(${h.toFixed(3)})`
      })
      raf = requestAnimationFrame(loop)
    }
    raf = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(raf)
  }, [active, level, reduced])

  return (
    <span aria-hidden="true" className={cn("flex h-5 items-center gap-[3px]", className)}>
      {SHAPE.map((_, i) => (
        <span
          key={i}
          ref={(el) => { bars.current[i] = el }}
          className={cn("h-full w-[3px] origin-center rounded-full bg-current transition-opacity", !active && "opacity-40")}
          style={{ transform: "scaleY(0.18)" }}
        />
      ))}
    </span>
  )
}
