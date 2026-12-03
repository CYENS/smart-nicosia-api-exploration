/* The page's own keys, wherever the keyboard is: Alt and a number opens a workspace (the rail used
   to hold these), ? shows every shortcut, Ctrl or Cmd and a comma opens the settings. */
import { useEffect } from "react"

import { typing } from "@/lib/hooks"
import { useLayout } from "@/lib/layout"
import { openWorkspace, useWorkspace } from "@/lib/registries/workspaces"
import { openSettings } from "@/lib/settings"

export function GlobalKeys() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey) {
        // Alt changes the character on some layouts (Alt 2 is ™ on a Mac): read the key's place.
        const digit = /^Digit(\d)$/.exec(e.code)?.[1] ?? e.key
        const w = useWorkspace.getState().list.find((x) => x.key === digit)
        if (w) { e.preventDefault(); openWorkspace(w.id) }
      }
      if (e.key === "?" && !typing(e)) { e.preventDefault(); useLayout.setState({ shortcutsOpen: true }) }
      // The settings, as in most apps: Ctrl or Cmd and a comma (typing or not).
      if (e.key === "," && (e.ctrlKey || e.metaKey) && !e.altKey) { e.preventDefault(); openSettings() }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])
  return null
}
