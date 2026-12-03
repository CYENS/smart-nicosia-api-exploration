import { MOD_KEY } from "@/components/chat/composer"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Kbd } from "@/components/ui/kbd"
import { useLayout } from "@/lib/layout"
import { useWorkspace } from "@/lib/registries/workspaces"

// Every shortcut on the page: here (? opens it) and in the settings' Keyboard section.
export function useShortcutRows(): [React.ReactNode, string][] {
  const workspaces = useWorkspace((s) => s.list)
  return [
    [<Kbd key="k">{MOD_KEY} K</Kbd>, "Search devices, streets, places, file numbers, commands and questions"],
    [<Kbd key="/">/</Kbd>, "Write a question"],
    [<Kbd key="esc">Esc</Kbd>, "Close the inspector, or the menu that is open"],
    [<Kbd key="f">F</Kbd>, "Fly to the thing in the inspector"],
    [<Kbd key="hold-space">Hold Space</Kbd>, "Talk to the twin while it is held, for noisy rooms (outside a field)"],
    [<Kbd key="esc-voice">Esc</Kbd>, "While talking: stop the twin's voice; press again to end the conversation"],
    [<><Kbd>←</Kbd> <Kbd>→</Kbd></>, "Read the 24-hour sparkline moment by moment, once it has the focus"],
    [<Kbd key="t">T</Kbd>, "Put the keyboard on the city clock"],
    [<><Kbd>←</Kbd> <Kbd>→</Kbd></>, "On the clock: a quarter hour back or on (with Shift, an hour; Page Up and Page Down, a day)"],
    [<><Kbd>Home</Kbd> <Kbd>L</Kbd></>, "Back to live"],
    [<Kbd key="space">Space</Kbd>, "On the clock: play or pause"],
    [<><Kbd>[</Kbd> <Kbd>]</Kbd></>, "On the clock: the previous or next alarm, dusk, dawn or moment an answer pointed to"],
    ...workspaces.filter((w) => w.key).map((w): [React.ReactNode, string] => [<Kbd key={w.id}>Alt {w.key}</Kbd>, `Open ${w.description.split(":")[0]}`]),
    [<Kbd key=",">{MOD_KEY} ,</Kbd>, "Open the settings"],
    [<Kbd key="?">?</Kbd>, "Show these shortcuts"],
  ]
}

export function ShortcutList({ rows }: { rows: [React.ReactNode, string][] }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-4 gap-y-2.5 text-[14px]">
      {rows.map(([keys, what], i) => (
        <div key={i} className="contents">
          <dt className="flex justify-end gap-1">{keys}</dt>
          <dd className="text-muted-foreground">{what}</dd>
        </div>
      ))}
    </dl>
  )
}

export function Shortcuts() {
  const open = useLayout((s) => s.shortcutsOpen)
  const rows = useShortcutRows()
  return (
    <Dialog open={open} onOpenChange={(shortcutsOpen) => useLayout.setState({ shortcutsOpen })}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>Everything on the page also works with Tab, Enter and the arrow keys.</DialogDescription>
        </DialogHeader>
        <ShortcutList rows={rows} />
      </DialogContent>
    </Dialog>
  )
}
