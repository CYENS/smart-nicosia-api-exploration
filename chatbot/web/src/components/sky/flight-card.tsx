/* The flight card: what a flight tracker's panel shows, in the twin's own look. The photo and
   its credit, the flight and type, the route with each airport's local times, how far along it
   is, the aircraft, its recent flights, altitude and speed through the flight, and the source.
   Live numbers come from the layer's latest poll; the route, photo and history were read once,
   when the flight was opened. */
import { PlaneIcon } from "lucide-react"
import { useState, type ReactNode } from "react"

import { FlightProfile, type ProfilePoint } from "@/components/sky/flight-profile"
import { FromSources } from "@/components/sources/from-sources"
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion"
import { Badge } from "@/components/ui/badge"
import { Marker, MarkerContent } from "@/components/ui/marker"
import { Progress } from "@/components/ui/progress"
import { useClock } from "@/lib/clock"
import type { Entity } from "@/lib/entities"
import type { SectionProps } from "@/lib/registries/inspector-sections"
import { altitudeColor } from "@/lib/sky/altitude"
import { useLiveAircraft } from "@/lib/sky/store"
import { cn } from "@/lib/utils"

type Airport = {
  iata?: string | null
  icao?: string | null
  name?: string | null
  city?: string | null
  country?: string | null
  lat?: number | null
  lon?: number | null
  tz?: string | null
  tz_abbr?: string | null
  utc_offset_s?: number | null
}

type Times = {
  scheduled_departure?: number | null
  actual_departure?: number | null
  scheduled_arrival?: number | null
  estimated_arrival?: number | null
  actual_arrival?: number | null
}

type RecentFlight = {
  fr24_id?: string | null
  flight_number?: string | null
  from?: Airport | null
  to?: Airport | null
  departed?: number | null
}

export type SkyAircraftInfo = {
  hex: string
  callsign: string
  flight_number?: string | null
  airline?: string | null
  airline_name?: string | null
  type?: string | null
  model?: string | null
  family?: string | null
  registration?: string | null
  registration_country?: string | null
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
  times?: Times | null
  photo?: { src: string; link?: string | null; credit?: string | null; source?: string | null } | null
  recent_flights?: RecentFlight[]
  profile?: ProfilePoint[]
  data_source?: string
  feed?: "flightradar24" | "adsb_lol"
  feed_label?: string
  details?: boolean
  coverage_note?: string
}

const SQUAWKS: Record<string, string> = {
  "7500": "hijack code",
  "7600": "radio failure code",
  "7700": "emergency code",
}

const fmt = (n: number) => n.toLocaleString("en-GB")

function timeAt(ts: number | null | undefined, tz: string | null | undefined) {
  if (!ts) return null
  return new Date(ts * 1000).toLocaleTimeString("en-GB", {
    timeZone: tz || "Asia/Nicosia", hour: "2-digit", minute: "2-digit",
  })
}

function dayAt(ts: number, tz: string | null | undefined) {
  return new Date(ts * 1000).toLocaleDateString("en-GB", { timeZone: tz || "Asia/Nicosia", day: "numeric", month: "short" })
}

function zoneLabel(port: Airport | null | undefined) {
  if (!port?.tz_abbr && port?.utc_offset_s == null) return null
  const h = (port?.utc_offset_s ?? 0) / 3600
  const off = port?.utc_offset_s == null ? "" : `UTC${h >= 0 ? "+" : "-"}${Math.abs(h)}`
  return [port?.tz_abbr, off].filter(Boolean).join(", ")
}

function duration(s: number) {
  const m = Math.max(0, Math.round(s / 60))
  if (m < 60) return `${m} min`
  return `${Math.floor(m / 60)} h ${m % 60} min`
}

function km(lat1: number, lon1: number, lat2: number, lon2: number) {
  const r = Math.PI / 180
  const a = Math.sin(((lat2 - lat1) * r) / 2) ** 2 +
    Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2
  return 2 * 6371 * Math.asin(Math.sqrt(a))
}

function Photo({ ac }: { ac: SkyAircraftInfo }) {
  const [failed, setFailed] = useState(false)
  const p = ac.photo
  if (!p || failed) return null
  const credit = [p.credit, p.source].filter(Boolean).join(", ")
  return (
    <figure className="relative -mx-1 overflow-hidden rounded-lg border border-border/70 bg-night">
      <img
        src={p.src}
        alt={`${ac.registration ?? "The aircraft"}${ac.model ? `, ${ac.model}` : ""}`}
        className="aspect-[16/9] w-full object-cover"
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
      />
      {credit && (
        <figcaption className="absolute bottom-1.5 left-1.5 max-w-[85%] truncate rounded bg-night/80 px-1.5 py-0.5 text-[11px] text-muted-foreground">
          {p.link ? (
            <a href={p.link} target="_blank" rel="noreferrer noopener" className="underline decoration-dotted underline-offset-2 outline-none hover:text-foreground focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60">
              Photo: {credit}
            </a>
          ) : `Photo: ${credit}`}
        </figcaption>
      )}
    </figure>
  )
}

function Identity({ ac }: { ac: SkyAircraftInfo }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="font-readout text-[20px] leading-none font-semibold">{ac.callsign}</span>
        {ac.flight_number && ac.flight_number !== ac.callsign && <Badge variant="secondary" className="font-readout">{ac.flight_number}</Badge>}
        {ac.type && <Badge variant="outline" className="font-readout">{ac.type}</Badge>}
      </div>
      {(ac.airline_name || ac.airline) && <p className="text-[13px] text-muted-foreground">{ac.airline_name ?? ac.airline}</p>}
    </div>
  )
}

function End({ port, align, label }: { port: Airport | null | undefined; align: "start" | "end"; label: string }) {
  const zone = zoneLabel(port)
  return (
    <div className={cn("flex min-w-0 flex-col gap-0.5", align === "end" ? "items-end text-right" : "items-start")}>
      <span className="sr-only">{label}</span>
      <span className="font-readout text-[30px] leading-none font-semibold tracking-[0.01em]">{port?.iata ?? port?.icao ?? "?"}</span>
      <span className="line-clamp-2 text-[12.5px] leading-snug" title={port?.name ?? undefined}>
        {port?.city ?? port?.name ?? (port ? "Airport not named" : "Not known")}
      </span>
      {zone && <span className="text-[11.5px] text-muted-foreground">{zone}</span>}
    </div>
  )
}

function TimeCell({ label, value, live }: { label: string; value: string | null; live?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-2 px-2.5 py-1.5">
      <span className="text-[11.5px] text-muted-foreground">{label}</span>
      <span className="flex items-center gap-1 font-readout text-[15px] tabular-nums">
        {live && value && <span aria-hidden="true" className="size-1.5 rounded-full bg-sodium" />}
        {value ?? "Not known"}
      </span>
    </div>
  )
}

function Route({ ac, lat, lon }: { ac: SkyAircraftInfo; lat: number | null; lon: number | null }) {
  const now = useClock((s) => s.at ?? s.now) / 1000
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
  const t = ac.times ?? {}
  const landed = !!t.actual_arrival
  const canMeasure = lat != null && lon != null && origin?.lat != null && origin?.lon != null &&
    destination?.lat != null && destination?.lon != null
  const flown = canMeasure ? km(origin!.lat!, origin!.lon!, lat!, lon!) : null
  const left = canMeasure ? km(lat!, lon!, destination!.lat!, destination!.lon!) : null
  const pct = flown != null && left != null ? Math.round((flown / Math.max(1, flown + left)) * 100) : null
  const since = t.actual_departure ? now - t.actual_departure : null
  const until = t.estimated_arrival ? t.estimated_arrival - now : null

  return (
    <div className="flex flex-col gap-2.5">
      <div
        role="group"
        aria-label={`From ${origin?.name ?? origin?.iata ?? "an unknown airport"} to ${destination?.name ?? destination?.iata ?? "an unknown airport"}`}
        className="grid grid-cols-[1fr_auto_1fr] items-start gap-2"
      >
        <End port={origin} align="start" label="From" />
        <span className="mt-1 grid size-8 place-items-center rounded-full bg-sodium/15 text-sodium" aria-hidden="true">
          <PlaneIcon className="size-4 rotate-45" />
        </span>
        <End port={destination} align="end" label="To" />
      </div>

      {ac.times && (
        <div className="grid grid-cols-2 overflow-hidden rounded-lg border border-border/70 bg-night/40 [&>*:nth-child(odd)]:border-r [&>*:nth-child(odd)]:border-border/60 [&>*:nth-child(-n+2)]:border-b [&>*:nth-child(-n+2)]:border-border/60">
          <TimeCell label="Scheduled" value={timeAt(t.scheduled_departure, origin?.tz)} />
          <TimeCell label="Scheduled" value={timeAt(t.scheduled_arrival, destination?.tz)} />
          <TimeCell label="Took off" value={timeAt(t.actual_departure, origin?.tz)} />
          {landed
            ? <TimeCell label="Landed" value={timeAt(t.actual_arrival, destination?.tz)} />
            : <TimeCell label="Estimated" value={timeAt(t.estimated_arrival, destination?.tz)} live />}
        </div>
      )}

      {pct != null && !landed && (
        <Progress value={pct} aria-label={`${pct}% of the way, ${fmt(Math.round(flown!))} km flown and ${fmt(Math.round(left!))} km to go`} className="gap-1.5 [&_[data-slot=progress-indicator]]:bg-sodium">
          <div className="flex w-full justify-between font-readout text-[12.5px] tabular-nums text-muted-foreground">
            <span>{fmt(Math.round(flown!))} km{since != null && since > 0 ? `, ${duration(since)} ago` : ""}</span>
            <span>{fmt(Math.round(left!))} km{until != null && until > 0 ? `, in ${duration(until)}` : ""}</span>
          </div>
        </Progress>
      )}

      {ac.feed === "flightradar24" && !ac.details && (
        <p className="text-[12px] leading-snug text-muted-foreground">
          The airports' names and the times couldn't be read just now; the codes come from the live feed.
        </p>
      )}
    </div>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="text-[11.5px] text-muted-foreground">{label}</dt>
      <dd className="truncate font-readout text-[15px] tabular-nums">{children}</dd>
    </div>
  )
}

function Recent({ flights }: { flights: RecentFlight[] }) {
  if (!flights.length) return <p className="text-[12.5px] text-muted-foreground">No earlier flights listed.</p>
  return (
    <ul className="flex flex-col divide-y divide-border/60">
      {flights.map((f, i) => (
        <li key={f.fr24_id ?? i} className="flex items-baseline justify-between gap-2 py-1.5 font-readout text-[14px] tabular-nums">
          <span className="min-w-14">{f.flight_number ?? "No number"}</span>
          <span className="flex-1 truncate">
            {f.from?.iata ?? "?"} to {f.to?.iata ?? "?"}
          </span>
          <span className="text-[12.5px] text-muted-foreground">
            {f.departed ? `${dayAt(f.departed, f.from?.tz)}, ${timeAt(f.departed, f.from?.tz)}` : ""}
          </span>
        </li>
      ))}
    </ul>
  )
}

export function FlightCard({ entity }: SectionProps) {
  const e = entity as Entity & { aircraft?: SkyAircraftInfo; center?: [number, number] | null }
  const base = e.aircraft
  const m = e.moment?.applies ? e.moment : null
  const live = useLiveAircraft((s) => (m ? undefined : s.byId[entity.id.toLowerCase()]))
  if (!base) return null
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
  const lat = live?.lat ?? e.center?.[1] ?? null
  const lon = live?.lon ?? e.center?.[0] ?? null
  const isLive = !m && e.state?.value !== "out_of_range"
  const vr = ac.vertical_rate_fpm
  const vrText = ac.on_ground || vr == null
    ? "Not sent"
    : Math.abs(vr) < 300 ? "Level" : `${vr > 0 ? "Up" : "Down"} ${fmt(Math.abs(vr))} ft/min`
  const emergency = ac.squawk ? SQUAWKS[ac.squawk] : undefined
  const reg = ac.registration ?? "this aircraft"
  const profile = [...(ac.profile ?? [])]
  if (live && live.altitude_ft != null && (!profile.length || live.reported > profile[profile.length - 1][0])) {
    profile.push([live.reported, live.altitude_ft, live.ground_speed_kt ?? null])
  }

  return (
    <section aria-label="Flight" className="flex flex-col gap-4">
      <Photo ac={ac} />
      <Identity ac={ac} />
      <Route ac={ac} lat={lat} lon={lon} />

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
          {[ac.on_ground ? null : "Barometric altitude", m ? `at ${m.label}` : null].filter(Boolean).join(", ")}
        </p>
      </div>

      <Accordion multiple defaultValue={["aircraft", "flight", "source"]} className="-mx-1">
        <AccordionItem value="aircraft">
          <AccordionTrigger>Aircraft</AccordionTrigger>
          <AccordionContent>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
              <div className="col-span-2"><Fact label={ac.type ? `Aircraft type (${ac.type})` : "Aircraft type"}>{ac.model ?? ac.type ?? "Not known"}</Fact></div>
              <Fact label="Registration">{ac.registration ?? "Not known"}</Fact>
              <Fact label="Registered in">{ac.registration_country ?? "Not known"}</Fact>
              <Fact label="Callsign">{ac.callsign}</Fact>
              <Fact label="ICAO address">{ac.hex.startsWith("~") ? "Not sent" : ac.hex.toUpperCase()}</Fact>
            </dl>
          </AccordionContent>
        </AccordionItem>
        {ac.recent_flights && ac.recent_flights.length > 0 && (
          <AccordionItem value="recent">
            <AccordionTrigger>Recent flights of {reg}</AccordionTrigger>
            <AccordionContent><Recent flights={ac.recent_flights} /></AccordionContent>
          </AccordionItem>
        )}
        <AccordionItem value="flight">
          <AccordionTrigger>Altitude and speed</AccordionTrigger>
          <AccordionContent className="flex flex-col gap-3">
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
              <Fact label="Vertical speed">{vrText}</Fact>
              <Fact label="Track">{ac.track_deg != null ? `${Math.round(ac.track_deg)}°` : "Not known"}</Fact>
              <Fact label="Ground speed">
                {ac.speed_kmh != null ? `${fmt(Math.round(ac.speed_kmh))} km/h` : "Not known"}
                {ac.ground_speed_kt != null && <span className="text-muted-foreground"> {Math.round(ac.ground_speed_kt)} kt</span>}
              </Fact>
              <Fact label="Squawk">
                {ac.squawk ? (
                  <span className={cn(emergency && "font-semibold text-signal")}>{ac.squawk}{emergency ? `, ${emergency}` : ""}</span>
                ) : "Not sent"}
              </Fact>
            </dl>
            {profile.length > 1 && <FlightProfile points={profile} />}
          </AccordionContent>
        </AccordionItem>
        <AccordionItem value="source">
          <AccordionTrigger>Data source</AccordionTrigger>
          <AccordionContent className="flex flex-col gap-1.5">
            <p className="text-[13.5px]">{ac.data_source ?? "Not known"}</p>
            <FromSources ids={m ? ["twin_memory", ac.feed ?? "adsb_lol"] : [ac.feed ?? "adsb_lol"]} />
            <Marker className="items-start rounded-lg border border-border/70 bg-raised/70 px-3 py-2.5 text-[12.5px] leading-snug text-muted-foreground">
              <MarkerContent>
                {ac.coverage_note ?? "Community ADS-B receiver coverage around Cyprus is partial, especially at low altitude and on quiet evenings."}
              </MarkerContent>
            </Marker>
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </section>
  )
}
