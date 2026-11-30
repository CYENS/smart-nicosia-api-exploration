/* Inspector sections: the flight card for `aircraft` (components/sky/flight-card.tsx), and notes
   for `its_cctv` and `its_detector`. */
import { FlightCard } from "@/components/sky/flight-card"
import { Marker, MarkerContent } from "@/components/ui/marker"
import type { Entity } from "@/lib/entities"
import { registerInspectorSection, type SectionProps } from "@/lib/registries/inspector-sections"

type ItsSiteInfo = {
  site_id: string
  kind: "cctv" | "detector"
  subtype?: string | null
  direction?: string | null
  live_values?: boolean
}

type SkyEntity = Entity & {
  its?: ItsSiteInfo
}

function ItsSiteSection({ entity }: SectionProps) {
  const e = entity as SkyEntity
  const site = e.its
  if (!site) return null
  const isCctv = site.kind === "cctv"
  return (
    <Marker className="items-start rounded-lg border border-border/70 bg-raised/70 px-3 py-2.5 text-[12.5px] leading-snug text-muted-foreground">
      <MarkerContent>
        {isCctv
          ? "Static CyNAP site inventory for Public Works Department highway and arterial CCTV. No live camera stream is published openly."
          : site.live_values
            ? "CyNAP PWD loop detector with active Swarco MeasuredDataPublication flow values."
            : "Static CyNAP PWD loop detector location. Swarco MeasuredDataPublication currently lists site references without measured vehicle counts."}
      </MarkerContent>
    </Marker>
  )
}

registerInspectorSection({ id: "sky-aircraft", order: 10, kinds: ["aircraft"], Component: FlightCard })
registerInspectorSection({ id: "sky-its", order: 30, kinds: ["its_cctv", "its_detector"], Component: ItsSiteSection })
