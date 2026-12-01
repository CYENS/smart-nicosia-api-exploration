/* Five bars that move with a level: the person's voice while they talk, the twin's while it does.
   Driven from requestAnimationFrame straight into the bars' style, not through React. With reduced
   motion they stand still at a height that says how loud, updated a few times a second. */
import { useEffect, useRef } from "react"

import { cn } from "@/lib/utils"

const SHAPE = [0.55, 0.8, 1, 0.8, 0.55]

export function LevelBars({ level, active, className }: { level: () => number; active: boolean; className?: string }) {
  const bars = useRef<(HTMLSpanElement | null)[]>([])

  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    let raf = 0
    let timer = 0
    let smooth = 0
    const draw = () => {
      const target = active ? level() : 0
      smooth = reduced ? target : smooth * 0.6 + target * 0.4
      bars.current.forEach((bar, i) => {
        if (!bar) return
        const h = reduced ? 0.35 + 0.65 * Math.min(1, smooth * 1.5) * SHAPE[i] : 0.18 + 0.82 * Math.min(1, smooth * SHAPE[i] * (0.85 + 0.3 * Math.sin(performance.now() / 90 + i * 1.7)))
        bar.style.transform = `scaleY(${h.toFixed(3)})`
      })
    }
    if (reduced) {
      draw()
      timer = window.setInterval(draw, 250)
    } else {
      const loop = () => { draw(); raf = requestAnimationFrame(loop) }
      raf = requestAnimationFrame(loop)
    }
    return () => { cancelAnimationFrame(raf); window.clearInterval(timer) }
  }, [active, level])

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
