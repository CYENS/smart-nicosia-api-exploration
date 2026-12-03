/* Layers rows ("Aircraft over Cyprus", "PWD traffic detectors & CCTV") and the Outside card's
   ISS visible pass readout. */
import { ENV_GROUP } from "@/components/environment/rows"
import { DotLegend } from "@/components/topics/builtin"
import { FromSources } from "@/components/sources/from-sources"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useClock } from "@/lib/clock"
import { fmtCount } from "@/lib/readouts"
import { layerToggle, registerSystemLayer } from "@/lib/registries/layers"
import { registerTopicSection } from "@/lib/registries/topics"
import { ALT_MAX, GROUND_COLOR, SELECTED_COLOR, altitudeGradient } from "@/lib/sky/altitude"
import { FAMILIES, FAMILY_LABELS, iconDataUrl } from "@/lib/sky/icons"
import { setAircraftOn, setItsOn, showAirportFlights } from "@/lib/sky/map"
import { describeFilter, matchesAirports, useLiveAircraft, useSkyLayers, type ISSPass } from "@/lib/sky/store"

function feedText(ac: ReturnType<typeof useSkyLayers.getState>["aircraft"]) {
  if (!ac.feedLabel) return ""
  if (ac.feed === "adsb_lol" && ac.fallbackReason) return `, from adsb.lol while Flightradar24 is unavailable`
  return `, from ${ac.feedLabel}`
}

function aircraftSummaryText(ac: ReturnType<typeof useSkyLayers.getState>["aircraft"], past: boolean) {
  if (!ac.on) return "Live flights over Cyprus, and every flight to or from Larnaca and Paphos"
  if (ac.status === "loading" && !ac.fetchedAt) return "Reading live flights over Cyprus"
  if (ac.status === "unavailable") {
    return past
      ? "No recorded flights for this moment (24-hour memory only)"
      : "Neither flight feed answered. The layer tries again every 12 seconds"
  }
  if (!ac.count) {
    return `${past ? "No flights recorded" : "No flights seen"} over Cyprus${feedText(ac)}`
  }
  const near = ac.count - ac.far
  const farText = ac.far && ac.airports.length
    ? `, and ${fmtCount(ac.far)} more to or from ${ac.airports.join(" and ")} further away`
    : ""
  return `${fmtCount(near)} over Cyprus${past ? " then" : ""}${farText}${feedText(ac)}`
}

const TICKS = [0, 10000, 20000, 30000, 40000]

function AltitudeScale() {
  return (
    <figure className="flex flex-col gap-1" aria-label="Colour by altitude, from the ground to 40,000 feet and above">
      <figcaption className="text-[12px] text-muted-foreground">Altitude</figcaption>
      <div className="h-2 rounded-full ring-1 ring-night/60" style={{ background: altitudeGradient() }} aria-hidden="true" />
      <div className="flex justify-between font-readout text-[11.5px] tabular-nums text-muted-foreground" aria-hidden="true">
        {TICKS.map((t) => <span key={t}>{t === 0 ? "0" : `${t / 1000}k`}{t === ALT_MAX ? "+ ft" : ""}</span>)}
      </div>
    </figure>
  )
}

function FamilyIcons() {
  return (
    <ul aria-label="Icon by aircraft type" className="grid grid-cols-2 gap-x-3 gap-y-1 text-[12.5px] text-muted-foreground">
      {FAMILIES.map((f) => (
        <li key={f} className="flex items-center gap-1.5">
          <img src={iconDataUrl(f, "#38bdf8")} alt="" className="size-5" />
          {FAMILY_LABELS[f]}
        </li>
      ))}
    </ul>
  )
}

registerSystemLayer({
  id: "sky_aircraft",
  group: ENV_GROUP,
  order: 55,
  label: "Aircraft over Cyprus",
  ...layerToggle(useSkyLayers, (s) => s.aircraft.on),
  setOn: setAircraftOn,
  Summary: function Summary() {
    const ac = useSkyLayers((s) => s.aircraft)
    const past = useClock((s) => s.at !== null)
    const f = ac.airportFilter
    const shownCount = useLiveAircraft((s) => (f ? Object.values(s.byId).filter((a) => matchesAirports(a, f)).length : 0))
    const text = f && ac.on && ac.status !== "loading"
      ? `${fmtCount(shownCount)} ${shownCount === 1 ? "flight" : "flights"} ${describeFilter(f)}${feedText(ac)}`
      : aircraftSummaryText(ac, past)
    return <span aria-live="polite">{text}</span>
  },
  Legend: function Legend() {
    const ac = useSkyLayers((s) => s.aircraft)
    const feed = ac.feed ?? "flightradar24"
    return (
      <div className="flex flex-col gap-2.5">
        {ac.airportFilter && (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-sodium/40 bg-sodium/10 px-2.5 py-1.5 text-[12.5px]">
            <span>Only flights {describeFilter(ac.airportFilter)}</span>
            <Button variant="ghost" size="sm" onClick={() => showAirportFlights(null)}>Show all flights</Button>
          </div>
        )}
        <AltitudeScale />
        <DotLegend
          label="Other colours"
          items={[
            [GROUND_COLOR, "On the ground"],
            [SELECTED_COLOR, "Selected flight"],
          ]}
        />
        <FamilyIcons />
        <div className="flex flex-col gap-1">
          <FromSources ids={ac.past ? [feed, "twin_memory"] : [feed]} />
          <p className="text-[12px] leading-snug text-muted-foreground">
            {feed === "flightradar24"
              ? "Flightradar24's web feed is read without an open licence and may stop; adsb.lol then takes over."
              : ac.fallbackReason
                ? `Flightradar24 is unavailable (${ac.fallbackReason}). adsb.lol's community coverage is partial, and it has no routes.`
                : "adsb.lol's community coverage around Cyprus is partial, and it has no routes."}
          </p>
        </div>
      </div>
    )
  },
})

registerSystemLayer({
  id: "cynap_its",
  group: "sensors",
  order: 65,
  label: "PWD traffic detectors & CCTV",
  ...layerToggle(useSkyLayers, (s) => s.its.on),
  setOn: setItsOn,
  Summary: function Summary() {
    const its = useSkyLayers((s) => s.its)
    if (!its.on) return <>13 PWD CCTV sites and 39 urban loop detectors</>
    if (its.status === "loading" && !its.counts) return <>Loading CyNAP site inventory</>
    if (its.status === "unavailable") return <>Couldn't load CyNAP sites{its.error ? `: ${its.error}` : ""}</>
    if (!its.counts) return <>Loading CyNAP site inventory</>
    const { cctv, vehicle_detectors: veh, cycle_detectors: cyc } = its.counts
    const sw = its.swarco
    const swNote = sw?.has_values
      ? `${sw.measured_count} live Swarco flow values`
      : sw
        ? `Swarco publishes ${sw.site_refs} site references without flow counts yet`
        : "Static site inventory"
    return <>{`${fmtCount(cctv)} CCTV, ${fmtCount(veh)} vehicle and ${fmtCount(cyc)} cycle detectors. ${swNote}`}</>
  },
  Legend: function Legend() {
    const sw = useSkyLayers((s) => s.its.swarco)
    return (
      <div className="flex flex-col gap-1.5">
        <DotLegend
          label="PWD traffic detectors and CCTV"
          items={[
            ["#0ea5e9", "CCTV camera site"],
            ["#f59e0b", "Vehicle loop detector"],
            ["#10b981", "Cycle detector"],
          ]}
        />
        <p className="text-[12px] leading-snug text-muted-foreground">
          Static PWD site inventory (no live video).{" "}
          {sw?.has_values
            ? `Swarco live counts are active (${sw.measured_count} values).`
            : `Swarco currently sends ${sw?.site_refs ?? 92} site references with no flow counts.`}
        </p>
      </div>
    )
  },
})

function passDayLabel(iso: string, nowMs: number) {
  const dayFmt = (d: Date) =>
    d.toLocaleDateString("en-CA", { timeZone: "Asia/Nicosia" })
  const passDate = new Date(iso)
  const todayStr = dayFmt(new Date(nowMs))
  const tomorrowStr = dayFmt(new Date(nowMs + 86_400_000))
  const passStr = dayFmt(passDate)
  const hm = passDate.toLocaleTimeString("en-GB", {
    timeZone: "Asia/Nicosia",
    hour: "2-digit",
    minute: "2-digit",
  })
  if (passStr === todayStr) return `Today at ${hm}`
  if (passStr === tomorrowStr) return `Tomorrow at ${hm}`
  const weekday = passDate.toLocaleDateString("en-GB", {
    timeZone: "Asia/Nicosia",
    weekday: "short",
    day: "numeric",
    month: "short",
  })
  return `${weekday} at ${hm}`
}

function passText(pass: ISSPass, nowMs: number) {
  return `${passDayLabel(pass.start, nowMs)}, rising ${pass.duration_min} min (${pass.start_dir} to ${pass.end_dir})`
}

function OutsideISS() {
  const iss = useSkyLayers((s) => s.iss)
  const at = useClock((s) => s.at)
  const now = useClock((s) => s.now)
  const refMs = at ?? now

  return (
    <section aria-label="International Space Station" className="flex flex-col gap-2 border-t border-border/60 pt-2.5">
      <div className="flex flex-col gap-0.5" aria-live="polite">
        <span className="font-condensed text-[12px] text-muted-foreground">
          {at !== null ? "Next visible ISS pass after then" : "Next visible ISS pass"}
        </span>
        {(iss.status === "idle" || iss.status === "loading") && !iss.nextPass ? (
          <div className="flex flex-col gap-1.5 pt-0.5" aria-label="Computing ISS passes">
            <Skeleton className="h-4 w-44" />
            <Skeleton className="h-3 w-32" />
          </div>
        ) : iss.position?.visible_now ? (
          <div className="text-[13.5px] leading-snug">
            <p className="font-medium text-sodium">
              Visible overhead now, <span className="font-readout text-[15px] font-semibold">{Math.round(iss.position.elevation_deg)}°</span> {iss.position.direction}
            </p>
            {iss.nextPass && (
              <p className="text-[12.5px] text-muted-foreground">
                Peak {iss.nextPass.max_elevation_deg}°, {iss.nextPass.start_dir} to {iss.nextPass.end_dir}
              </p>
            )}
          </div>
        ) : iss.nextPass ? (
          <div className="text-[13.5px] leading-snug">
            <p>
              <span className="font-readout text-[16px] font-semibold">{iss.nextPass.max_elevation_deg}°</span> peak,{" "}
              {passText(iss.nextPass, refMs)}
            </p>
          </div>
        ) : iss.status === "unavailable" ? (
          <p className="text-[13px] leading-snug text-muted-foreground">
            Orbit elements couldn't be read right now.
          </p>
        ) : (
          <p className="text-[13px] leading-snug text-muted-foreground">
            No twilight visible pass over Nicosia in the next few days.
          </p>
        )}
      </div>
      <FromSources ids={["celestrak_iss"]} />
    </section>
  )
}

registerTopicSection({ id: "outside-iss", topic: "outside", order: 20, Section: OutsideISS })
