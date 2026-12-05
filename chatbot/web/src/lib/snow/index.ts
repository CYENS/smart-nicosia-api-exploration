/* Snow falling on Troodos plugs into the page here (docs/snow.md): the flakes over the ground
   where snow falls at the clock's moment (lib/snow/store.ts and flakes.ts), its line on the
   Outside card, "Falling snow" in the Weather workspace (overlay.ts), and Ctrl K commands to go
   there or try it. The trial lives in the weather settings (components/settings/sections.tsx). */
import { MountainSnowIcon, SnowflakeIcon } from "lucide-react"

import { SnowOutside } from "@/components/snow/outside"
import { matches, registerSearchProvider } from "@/lib/registries/search"
import { registerTopicSection } from "@/lib/registries/topics"
import { goToSnow } from "@/lib/snow/go"
import "@/lib/snow/overlay"
import { setSnowTrial, startSnow, useSnow } from "@/lib/snow/store"

// First on the Outside card: when it snows, it is the news.
registerTopicSection({ id: "snow", topic: "outside", order: 1, Section: SnowOutside })

registerSearchProvider({
  id: "snow-commands",
  heading: "Commands",
  order: 24,
  search: (q) => {
    if (!q) return []
    const s = useSnow.getState()
    const snowing = s.answer?.state === "snowing"
    const items = [
      { key: "cmd:snow-go", icon: MountainSnowIcon, group: "Commands", title: "Go to the snow on Troodos",
        detail: snowing ? (s.answer?.summary ?? "Snowing on Troodos") : "Troodos in 3D, where it snows in winter",
        run: () => goToSnow(s.answer), words: "snow snowing troodos olympos mountain flakes winter ski" },
      { key: "cmd:snow-trial", icon: SnowflakeIcon, group: "Commands",
        title: s.trial ? "End the snow trial" : "Try snow on Troodos",
        detail: s.trial ? "Back to the weather as it is" : "Flakes over Troodos above 1,400 m, to see how snow looks (not the weather)",
        run: () => setSnowTrial(!s.trial), words: "snow trial try flakes troodos test" },
    ]
    return items.filter((c) => matches(q, c.title, c.detail, c.words))
  },
})

startSnow()
// For browser checks, beside window.__snow's state, trial and census: Go there.
Object.assign((window as unknown as { __snow: object }).__snow, { go: () => goToSnow(useSnow.getState().answer) })
