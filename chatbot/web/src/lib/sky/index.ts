/* Living sky and CyNAP ITS infrastructure plug into the twin here:
   - Inspector kinds: aircraft (ac-*), PWD CCTV cameras (cctv-*), PWD loop detectors (det-*)
   - Layers rows ("Aircraft over Cyprus", "PWD traffic detectors & CCTV")
   - Outside card section (next visible ISS pass) & City Clock track marks
   - Ctrl K command search entries */
import { CctvIcon, PlaneIcon, PlaneLandingIcon, PlaneTakeoffIcon, RadarIcon, SearchIcon } from "lucide-react"

import "@/components/sky/rows"
import "@/components/sky/sections"
import { KINDS } from "@/lib/entities"
import { KIND_ZOOM } from "@/lib/map/engine"
import { matches, registerSearchProvider, type SearchItem } from "@/lib/registries/search"
import { findAndOpenFlight, setAircraftOn, setItsOn, showAirportFlights, startSkyMap } from "@/lib/sky/map"
import {
  CYPRUS_AIRPORTS, describeFilter, flightCode, matchesAirports, useLiveAircraft, useSkyLayers, type AirportFilter,
} from "@/lib/sky/store"

KINDS.aircraft = { label: "Aircraft", icon: PlaneIcon, chip: "place" }
// A plane is seen with its trail and the way on to its airport, not at street level.
KIND_ZOOM.aircraft = 9
KINDS.its_cctv = { label: "PWD CCTV", icon: CctvIcon, chip: "device" }
KINDS.its_detector = { label: "Traffic detector", icon: RadarIcon, chip: "device" }

registerSearchProvider({
  id: "sky-commands",
  heading: "Commands",
  order: 22,
  search: (q) => {
    const { aircraft, its } = useSkyLayers.getState()
    const items: (SearchItem & { words: string })[] = [
      {
        key: "cmd:aircraft",
        icon: PlaneIcon,
        group: "Commands",
        title: aircraft.on ? "Hide aircraft over Cyprus" : "Show aircraft over Cyprus",
        detail: "Over Cyprus, and every flight to or from Larnaca and Paphos",
        run: () => setAircraftOn(!aircraft.on),
        words: "aircraft planes flights flight radar flightradar24 adsb sky fly airport larnaca paphos",
      },
      {
        key: "cmd:its",
        icon: CctvIcon,
        group: "Commands",
        title: its.on ? "Hide PWD traffic detectors & CCTV" : "Show PWD traffic detectors & CCTV",
        detail: "13 CCTV sites and 39 loop detectors from CyNAP",
        run: () => setItsOn(!its.on),
        words: "cctv camera detector loop swarco cynap pwd traffic its",
      },
    ]
    const live = Object.values(useLiveAircraft.getState().byId)
    const count = (f: AirportFilter) => live.filter((a) => matchesAirports(a, f)).length
    const detail = (f: AirportFilter) =>
      aircraft.on && aircraft.feed === "flightradar24" ? `${count(f)} now, wherever they are` : "Only those flights, on the map"
    const both: AirportFilter = { codes: ["LCA", "PFO"], direction: "both" }
    items.push({
      key: "cmd:airports-lca-pfo",
      icon: PlaneLandingIcon,
      group: "Commands",
      title: "Show flights to and from Larnaca and Paphos",
      detail: detail(both),
      run: () => showAirportFlights(both),
      words: "arrivals departures arriving leaving landing taking off flights airport larnaca larnaka lca paphos pafos pfo cyprus",
    })
    for (const port of CYPRUS_AIRPORTS) {
      const to: AirportFilter = { codes: [port.iata], direction: "to" }
      const from: AirportFilter = { codes: [port.iata], direction: "from" }
      items.push({
        key: `cmd:arrivals-${port.iata}`,
        icon: PlaneLandingIcon,
        group: "Commands",
        title: `Show flights arriving at ${port.name} (${port.iata})`,
        detail: detail(to),
        run: () => showAirportFlights(to),
        words: `arrivals arriving landing heading to inbound flights ${port.words}`,
      })
      items.push({
        key: `cmd:departures-${port.iata}`,
        icon: PlaneTakeoffIcon,
        group: "Commands",
        title: `Show flights leaving ${port.name} (${port.iata})`,
        detail: detail(from),
        run: () => showAirportFlights(from),
        words: `departures leaving taking off from outbound flights ${port.words}`,
      })
    }
    const code = flightCode(q)
    if (code) {
      items.push({
        key: `cmd:find-${code}`,
        icon: SearchIcon,
        group: "Commands",
        title: `Find flight ${code} anywhere`,
        detail: "Ask Flightradar24 for this callsign or flight number, wherever it is",
        run: () => void findAndOpenFlight(code),
        words: `${q} ${code} find flight callsign number`,
      })
    }
    if (aircraft.airportFilter) {
      items.push({
        key: "cmd:airports-all",
        icon: PlaneIcon,
        group: "Commands",
        title: "Show all flights again",
        detail: `Now showing only flights ${describeFilter(aircraft.airportFilter)}`,
        run: () => showAirportFlights(null),
        words: "all flights aircraft clear filter every plane arrivals departures",
      })
    }
    return q ? items.filter((c) => matches(q, c.title, c.detail, c.words)) : []
  },
})

startSkyMap()
