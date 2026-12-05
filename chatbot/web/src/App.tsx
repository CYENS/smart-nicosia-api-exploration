import { createElement, useEffect, useLayoutEffect, useRef, type CSSProperties } from "react"

import { BaseMapNotice } from "@/components/base-map-notice"
import { ChatPanel } from "@/components/chat/chat-panel"
import { Inspector } from "@/components/inspector/inspector"
import "@/components/layers/system-rows" // the Layers sheet's City systems rows
import "@/components/layers/lidar-rows" // and its row for what changed since the 2014 survey
import { MapMenu } from "@/components/map-menu"
import { SearchMenu } from "@/components/search-menu"
import { AskBar } from "@/components/shell/ask-bar"
import { GlobalKeys } from "@/components/shell/global-keys"
import { LayersSheet } from "@/components/shell/layers-sheet"
import { MapControls } from "@/components/shell/map-controls"
import { NowLine } from "@/components/shell/now-line"
import { TopicCard } from "@/components/shell/topic-card"
import { TopicChips } from "@/components/shell/topic-chips"
import { SettingsDialog } from "@/components/settings/settings-dialog"
import { Shortcuts } from "@/components/shortcuts"
import { SourcesPanel } from "@/components/sources/sources-panel"
import { Stage } from "@/components/stage"
import { CityClock } from "@/components/clock/city-clock"
import { CompareSwipe } from "@/components/clock/compare-swipe"
import { ViewCard } from "@/components/view-card"
import { VoiceDock } from "@/components/voice/voice-dock"
import { VoiceKeys } from "@/components/voice/voice-keys"
import "@/components/view-section" // "View from here" in the inspector
import "@/components/topics/builtin" // Buses, Parking, Traffic and Outside
import { Toaster } from "@/components/ui/sonner"
import { TooltipProvider } from "@/components/ui/tooltip"
import { startClock } from "@/lib/clock"
import { parseHash, startDeepLinks } from "@/lib/deeplink"
import { useGeometry } from "@/lib/geometry"
import { useLayout } from "@/lib/layout"
import { startCredits } from "@/lib/map/credits"
import { initMap, setInsets, setOverlayInsets } from "@/lib/map/engine"
import "@/lib/mobility" // buses, stops and road speeds: their workspace, kinds, layers and commands
import "@/lib/reports" // road reports: closures, jams, accidents and roadworks on the map, the Traffic card and Layers
import "@/lib/facilities" // car parks, chargers, bike stations, scooter zones and racks: kinds, layers, Parking card
import "@/lib/watch" // the incident inbox, its Layers row, marks on the clock, toasts from the live stream
import "@/lib/hazards" // earthquakes, weather warnings and fire danger: Layers row, Outside line, incident extents
import "@/lib/environment" // sun, shade, terrain, air, noise and weather: workspace, spot, layers
import "@/lib/forecast" // the forecast over Cyprus: the Weather workspace, its colour fields, legend and probe
import "@/lib/forecast/spot" // the spot forecast: any place or point of Cyprus, its table, meteogram and nearest station
import "@/lib/streets" // speed limits, slow zones, signals, crossings, cycleways, bus lanes, cameras
import "@/lib/sky" // aircraft over Nicosia, visible ISS passes, and PWD CCTV & loop detectors
import "@/lib/scenarios" // the Scenario lab: its workspace, split map, sections and saved runs
import "@/lib/weather" // the weather of the clock's moment on the map: light, sky, cloud, rain, haze
import "@/lib/snow" // snow falling on Troodos where and when it snows: flakes, the Outside line, Falling snow
// After the environment: "What's here?" is the spot's menu item and icon, and its card holds the
// environment's "What's it like here?" too.
import "@/lib/here" // "What's here?": any point of the map, its card, the click, press and Ctrl K
import "@/components/power/sections" // the island's grid: the Outside card's section, the inspector, the peak on the clock
import "@/components/map-light" // the Outside card's day of light: the twilights, sunrise and sunset at the clock's date
import "@/lib/tonight" // Tonight in Nicosia: duty pharmacies, Visit Cyprus events, and open-now places
import "@/lib/accommodation" // Accommodation search cards and stay inspector section
import "@/lib/fabric" // urban fabric: summer ground heat, modelled 2022 population, 15-min walkability & street slopes
import "@/lib/review" // the counting cameras walkthrough: its workspace, Ctrl K command and /#review link
import "@/lib/webcams" // webcams around Cyprus: Layers row, markers, inspector, gallery (Alt 8), chat card
import { useWorkspace, useWorkspaceSide } from "@/lib/registries/workspaces"
import { useView } from "@/lib/view"

// The open workspace's own panels, over the map (Live has none of its own), and its side panel
// in the right column (the Layers sheet takes the column while it is open).
function WorkspacePanels() {
  const panels = useWorkspace((s) => s.list.find((w) => w.id === s.active)?.Panels)
  const side = useWorkspaceSide()
  const layersOpen = useLayout((s) => s.layersOpen)
  const viewing = useView((s) => s.open)
  return (
    <>
      {panels && createElement(panels)}
      {side && !layersOpen && !viewing && createElement(side)}
    </>
  )
}

export function App() {
  const mapEl = useRef<HTMLDivElement>(null)
  const g = useGeometry()
  const chatOpen = useLayout((s) => s.chatOpen)
  const { top, right, bottom, left } = g.insets
  const { overlayRight, overlayBottom } = g

  useEffect(() => {
    // A link brings back its camera and the thing it had open.
    const link = parseHash(location.hash)
    initMap(mapEl.current!, link.camera)
    startCredits()
    startDeepLinks(link)
    startClock()
  }, [])

  // The camera centres on the part of the map the panels leave open.
  useEffect(() => {
    setInsets({ top, right, bottom, left })
  }, [top, right, bottom, left])

  useLayoutEffect(() => {
    setOverlayInsets({ right: overlayRight, bottom: overlayBottom })
  }, [overlayRight, overlayBottom])

  // MapLibre's own controls (the scale and the credits) sit just inside the panels.
  const vars = {
    "--inset-left": `${g.left}px`,
    "--inset-right": `${g.controlsRight}px`,
    "--inset-bottom": `${Math.max(bottom, overlayBottom)}px`,
  } as CSSProperties

  return (
    <TooltipProvider delay={250}>
      <div className="map-root relative h-full w-full overflow-hidden bg-night" style={vars}>
        <h1 className="sr-only">Nicosia digital twin</h1>
        {/* MapLibre makes its container position: relative, so the box around it does the placing. */}
        <div className="absolute inset-0">
          <div ref={mapEl} role="region" aria-label="Map of Nicosia" className="size-full" />
        </div>
        {/* In reading and Tab order: top left, top right, the right column, bottom left. */}
        <TopicChips />
        {chatOpen && <ChatPanel />}
        <AskBar />
        <VoiceDock />
        <NowLine />
        <CityClock />
        <MapControls />
        <Inspector />
        <ViewCard />
        <WorkspacePanels />
        <LayersSheet />
        <TopicCard />
        <Stage />
        <BaseMapNotice />
        <CompareSwipe />
        <SearchMenu />
        <MapMenu />
        <Shortcuts />
        <SettingsDialog />
        <SourcesPanel />
        <GlobalKeys />
        <VoiceKeys />
        {/* Toasts from the twin's watch: announced politely, Alt T puts the keyboard on them. */}
        <Toaster
          position="top-center"
          offset={{ top: g.insets.top + 4 }} // the top of the open map, under the clock's console when it shows
          mobileOffset={{ top: g.belowClock + 4, left: 8, right: 8 }}
          containerAriaLabel="Notifications"
          visibleToasts={4}
        />
      </div>
    </TooltipProvider>
  )
}

export default App
