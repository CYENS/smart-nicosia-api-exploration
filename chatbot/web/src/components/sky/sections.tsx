/* Inspector sections: the flight card for `aircraft` (route with its airports, live numbers,
   aircraft and the feed it came from), and notes for `its_cctv` and `its_detector`. */
import { PlaneIcon } from "lucide-react"

import { FromSources } from "@/components/sources/from-sources"
import { Marker, MarkerContent } from "@/components/ui/marker"
import type { Entity } from "@/lib/entities"
import { registerInspectorSection, type SectionProps } from "@/lib/registries/inspector-sections"
import { altitudeColor } from "@/lib/sky/altitude"
import { useLiveAircraft } from "@/lib/sky/store"
import { cn } from "@/lib/utils"

type ItsSiteInfo = {
  site_id: string
  kind: "cctv" | "detector"
  subtype?: string | null
  direction?: string | null
  live_values?: boolean
}

type SkyEntity = Entity & {
  aircraft?: SkyAircraftInfo
  its?: ItsSiteInfo
}

type Airport = {
  iata?: string | null
  icao?: string | null
  name?: string | null
  city?: string | null
  country?: string | null
  lat?: number | null
  lon?: number | null
}

type SkyAircraftInfo = {
  hex: string
  callsign: string
  flight_number?: string | null
  airline?: string | null
  airline_name?: string | null
  type?: string | null
  model?: string | null
  family?: string | null
  registration?: string | null
  altitude_ft?: number | null
  speed_kmh?: number | null
  ground_speed_kt?: number | null
  vertical_rate_fpm?: number | null
  squawk?: string | null
  track_deg?: number | null
  on_ground?: boolean
  origin?: Airport | null
  destination?: Airport | null
  status_text?: string | null
  departed?: string | null
  scheduled_departure?: string | null
  scheduled_arrival?: string | null
  estimated_arrival?: string | null
  feed?: "flightradar24" | "adsb_lol"
  feed_label?: string
  fr24_id?: string | null
  details?: boolean
  coverage_note?: string
}

const SQUAWKS: Record<string, string> = {
  "7500": "Hijack code",
  "7600": "Radio failure code",
  "7700": "Emergency code",
}

const fmt = (n: number) => n.toLocaleString("en-GB")

function AirportEnd({ port, align, label }: { port: Airport | null | undefined; align: "start" | "end"; label: string }) {
  const city = port?.city && !(port.name ?? "").includes(port.city) ? port.city : null
  return (
    <div className={cn("flex min-w-0 flex-col", align === "end" ? "items-end text-right" : "items-start")}>
      <span className="text-[11.5px] text-muted-foreground">{label}</span>
      <span className="font-readout text-[26px] leading-none font-semibold tracking-[0.01em]">
        {port?.iata ?? port?.icao ?? "?"}
      </span>
      <span className="line-clamp-2 text-[12.5px] leading-snug text-muted-foreground" title={port?.name ?? undefined}>
        {port?.name ?? (port ? "Airport name not known" : "Not known")}
        {city ? `, ${city}` : ""}
      </span>
    </div>
  )
}

function Route({ ac }: { ac: SkyAircraftInfo }) {
  const { origin, destination } = ac
  if (!origin && !destination) {
    return (
      <p className="text-[12.5px] leading-snug text-muted-foreground">
        {ac.feed === "adsb_lol"
          ? "No route: adsb.lol, the feed answering now, doesn't carry one."
          : "The route isn't published for this flight."}
      </p>
    )
  }
  const times = [
    ac.departed ? `Took off ${ac.departed}` : ac.scheduled_departure ? `Due off ${ac.scheduled_departure}` : null,
    ac.estimated_arrival ? `lands about ${ac.estimated_arrival}` : ac.scheduled_arrival ? `due in ${ac.scheduled_arrival}` : null,
  ].filter(Boolean)
  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-[1fr_auto_1fr] items-start gap-2" aria-label={`Route: from ${origin?.name ?? origin?.iata ?? "unknown"} to ${destination?.name ?? destination?.iata ?? "unknown"}`} role="group">
        <AirportEnd port={origin} align="start" label="From" />
        <PlaneIcon aria-hidden="true" className="mt-5 size-4 text-muted-foreground" />
        <AirportEnd port={destination} align="end" label="To" />
      </div>
      {times.length > 0 && (
        <p className="text-[12.5px] text-muted-foreground">
          {times.join(", ")}
        </p>
      )}
      {ac.feed === "flightradar24" && !ac.details && (
        <p className="text-[12px] leading-snug text-muted-foreground">
          The airport names and times couldn't be read just now; the codes come from the live feed.
        </p>
      )}
    </div>
  )
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-[11.5px] text-muted-foreground">{label}</dt>
      <dd className="truncate font-readout text-[15px] tabular-nums">{children}</dd>
    </div>
  )
}

function AircraftSection({ entity }: SectionProps) {
  const e = entity as SkyEntity
  const base = e.aircraft
  const m = e.moment?.applies ? e.moment : null
  const live = useLiveAircraft((s) => (m ? undefined : s.byId[entity.id.toLowerCase()]))
  if (!base) return null
  // Live numbers from the layer's latest poll; the route and trail come with the entity.
  const ac: SkyAircraftInfo = live
    ? {
        ...base,
        altitude_ft: live.altitude_ft ?? base.altitude_ft,
        speed_kmh: live.speed_kmh ?? base.speed_kmh,
        ground_speed_kt: live.ground_speed_kt ?? base.ground_speed_kt,
        vertical_rate_fpm: live.vertical_rate_fpm,
        squawk: live.squawk ?? base.squawk,
        track_deg: live.track_deg ?? base.track_deg,
        on_ground: live.on_ground,
      }
    : base
  const isLive = !m && e.state?.value !== "out_of_range"
  const vr = ac.vertical_rate_fpm
  const vrText = ac.on_ground || vr == null
    ? null
    : Math.abs(vr) < 300
      ? "Level"
      : `${vr > 0 ? "Climbing" : "Descending"} ${fmt(Math.abs(vr))} ft/min`
  const emergency = ac.squawk ? SQUAWKS[ac.squawk] : undefined
  const aircraftText = [ac.model, ac.model && ac.type ? `(${ac.type})` : ac.type].filter(Boolean).join(" ")

  return (
    <section aria-label="Flight" className="flex flex-col gap-4">
      <Route ac={ac} />

      <div className="flex flex-col gap-1" aria-live={isLive ? "polite" : undefined}>
        {ac.on_ground ? (
          <p className="font-readout text-[28px] leading-none font-semibold text-muted-foreground">On the ground</p>
        ) : ac.altitude_ft != null ? (
          <p className="flex items-baseline gap-1.5 font-readout leading-none">
            <span className="text-[40px] font-semibold tracking-[-0.01em]" style={{ color: altitudeColor(ac.altitude_ft) }}>
              {fmt(ac.altitude_ft)}
            </span>
            <span className="text-[17px] text-muted-foreground">ft</span>
          </p>
        ) : null}
        <p className="text-[13px] text-muted-foreground">
          {[ac.on_ground ? null : "Altitude", vrText, m ? `at ${m.label}` : null].filter(Boolean).join(", ")}
        </p>
      </div>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
        <Fact label="Ground speed">
          {ac.speed_kmh != null ? `${fmt(Math.round(ac.speed_kmh))} km/h` : "Not known"}
          {ac.ground_speed_kt != null && <span className="text-muted-foreground"> {Math.round(ac.ground_speed_kt)} kt</span>}
        </Fact>
        <Fact label="Track">{ac.track_deg != null ? `${Math.round(ac.track_deg)}°` : "Not known"}</Fact>
        <Fact label="Aircraft">{aircraftText || "Not known"}</Fact>
        <Fact label="Registration">{ac.registration ?? "Not known"}</Fact>
        <Fact label="Airline">{ac.airline_name ?? ac.airline ?? "Not known"}</Fact>
        <Fact label="Callsign">{ac.callsign}</Fact>
        <Fact label="Squawk">
          {ac.squawk ? (
            <span className={cn(emergency && "font-semibold text-signal")}>
              {ac.squawk}{emergency ? `, ${emergency.toLowerCase()}` : ""}
            </span>
          ) : "Not sent"}
        </Fact>
        <Fact label="ICAO address">{ac.hex.startsWith("~") ? "Not sent" : ac.hex.toUpperCase()}</Fact>
      </dl>

      <div className="flex flex-col gap-1.5">
        <FromSources ids={m ? ["twin_memory", ac.feed ?? "adsb_lol"] : [ac.feed ?? "adsb_lol"]} />
        <Marker className="items-start rounded-lg border border-border/70 bg-raised/70 px-3 py-2.5 text-[12.5px] leading-snug text-muted-foreground">
          <MarkerContent>
            {ac.coverage_note ?? "Community ADS-B receiver coverage around Cyprus is partial, especially at low altitude and on quiet evenings."}
          </MarkerContent>
        </Marker>
      </div>
    </section>
  )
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

registerInspectorSection({ id: "sky-aircraft", order: 10, kinds: ["aircraft"], Component: AircraftSection })
registerInspectorSection({ id: "sky-its", order: 30, kinds: ["its_cctv", "its_detector"], Component: ItsSiteSection })
