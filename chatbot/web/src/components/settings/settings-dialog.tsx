/* The settings window: shadcn's Dialog with its sections as Tabs, down the left on a desktop and
   along the top on a phone (arrows move between them, Home and End to the ends), and the open
   section's rows on the right. A light backdrop with no blur, so the map stays readable behind
   it: the rain changes as its settings move. Esc or the close button gives the keyboard back to
   whatever opened it (lib/settings.ts). */
import { BellIcon, CloudRainIcon, KeyboardIcon, MapIcon, MicIcon, type LucideIcon } from "lucide-react"

import { AlertSettings, KeyboardSettings, MapSettings, WeatherSettings } from "@/components/settings/sections"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { VoiceSettings } from "@/components/voice/voice-settings"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useGeometry } from "@/lib/geometry"
import { closeSettings, setSettingsSection, settingsOpener, useSettings, type SettingsSection } from "@/lib/settings"
import { cn } from "@/lib/utils"

const SECTIONS: { id: SettingsSection; label: string; icon: LucideIcon; Body: () => React.ReactNode }[] = [
  { id: "map", label: "Map", icon: MapIcon, Body: MapSettings },
  { id: "weather", label: "Weather", icon: CloudRainIcon, Body: WeatherSettings },
  { id: "alerts", label: "Alerts", icon: BellIcon, Body: AlertSettings },
  { id: "voice", label: "Voice", icon: MicIcon, Body: VoiceSettings },
  { id: "keyboard", label: "Keyboard", icon: KeyboardIcon, Body: KeyboardSettings },
]

export function SettingsDialog() {
  const open = useSettings((s) => s.open)
  const section = useSettings((s) => s.section)
  const { desktop } = useGeometry()
  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) closeSettings() }}>
      <DialogContent
        overlayClassName="bg-black/25 supports-backdrop-filter:backdrop-blur-none"
        finalFocus={() => settingsOpener() ?? true}
        className={cn(
          "flex flex-col gap-0 overflow-hidden p-0 sm:max-w-[760px]",
          // A phone: a sheet from the bottom, so the top of the map (and its rain) still shows.
          desktop ? "h-[min(600px,calc(100dvh-3rem))]" : "top-auto bottom-2 h-[min(76dvh,600px)] translate-y-0",
        )}
      >
        <div className="flex h-12 shrink-0 items-center border-b border-line pr-12 pl-4">
          <DialogTitle className="text-[15px] font-semibold">Settings</DialogTitle>
          <DialogDescription className="sr-only">The map, the weather on it, alerts, talking and keys. Kept on this device.</DialogDescription>
        </div>
        <Tabs
          orientation={desktop ? "vertical" : "horizontal"}
          value={section}
          onValueChange={(v) => setSettingsSection(v as SettingsSection)}
          className="min-h-0 flex-1 gap-0"
        >
          <TabsList
            aria-label="Sections"
            activateOnFocus // a section shows as the arrows reach it, as WAI-ARIA has it for panels that show at once
            className={cn(
              "shrink-0 bg-transparent",
              desktop ? "w-44 items-stretch gap-0.5 border-r border-line p-2" : "h-11 w-full justify-start gap-1 overflow-x-auto border-b border-line px-2",
            )}
          >
            {SECTIONS.map((s) => (
              <TabsTrigger key={s.id} value={s.id} className={cn("gap-2.5 text-[14px]", desktop ? "h-9 flex-none px-2.5" : "h-8 flex-none px-2.5")}>
                <s.icon />
                {s.label}
              </TabsTrigger>
            ))}
          </TabsList>
          {SECTIONS.map((s) => (
            <TabsContent key={s.id} value={s.id} className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pt-4 pb-6">
              <h3 className="text-[15px] font-semibold">{s.label}</h3>
              <s.Body />
            </TabsContent>
          ))}
        </Tabs>
      </DialogContent>
    </Dialog>
  )
}
