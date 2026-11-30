/* The inspector's built-in sections, registered by kind and order. */
import {
  ArrowLeftRightIcon, ArrowRightIcon, CameraIcon, CheckIcon, ChevronRightIcon, ExternalLinkIcon, EyeIcon,
  EyeOffIcon, FlipHorizontal2Icon, ImagePlusIcon, InfoIcon, LandPlotIcon, LockIcon, MapPinIcon, MoveIcon,
  RotateCcwIcon, SearchIcon, XIcon,
} from "lucide-react"
import { useEffect, useMemo, useState } from "react"

import { Sparkline } from "@/components/inspector/sparkline"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from "@/components/ui/item"
import { Marker, MarkerContent } from "@/components/ui/marker"
import { Skeleton } from "@/components/ui/skeleton"
import { Slider } from "@/components/ui/slider"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  cardinalLabel, clearCameraProjection, DEFAULT_FOCAL_MM, DEFAULT_HEIGHT_M, DEFAULT_PITCH_DEG,
  estimateCameraBearing, fovForFocalMm, getSavedAim, invalidateCameraLinesCache, lineColor, MAX_FOCAL_MM,
  MAX_HEIGHT_M, MAX_PITCH_DEG, MIN_FOCAL_MM, MIN_HEIGHT_M, MIN_PITCH_DEG, moveCameraDragPin, saveCameraAim,
  setCameraDraft, showCameraProjection, startCameraDragPin, stopCameraDragPin, streetViewPitchDeg, useCameraDraft,
  type CameraAim,
} from "@/lib/camera-projection"
import {
  ago, clockTime, evictEntity, kindMeta, metres, type CameraPhoto, type CountingLine, type Entity, type Reading,
  type Relation,
} from "@/lib/entities"
import { useNow } from "@/lib/hooks"
import { inspect } from "@/lib/inspector"
import { openSearch } from "@/lib/layout"
import { getMap, setSelection } from "@/lib/map/engine"
import { refreshTrafficCounts } from "@/lib/mobility/map"
import { registerInspectorSection, type SectionProps } from "@/lib/registries/inspector-sections"
import { openSources } from "@/lib/sources"
import { cn } from "@/lib/utils"

function Section({ title, children, className }: { title: string; children: React.ReactNode; className?: string }) {
  return (
    <section aria-label={title} className={cn("flex flex-col gap-2.5", className)}>
      <h3 className="text-[12.5px] text-muted-foreground">{title}</h3>
      {children}
    </section>
  )
}

function value(r: Reading) {
  const v = typeof r.value === "number" ? r.value.toLocaleString("en-GB", { maximumFractionDigits: 1 }) : r.value
  return { v, unit: r.unit }
}

// The reading that says the most about each kind, read out large.
const HEADLINE: Record<string, string> = {
  street_light: "power_w", waste_bin: "level_pct", air_station: "caqi",
  building_3d: "height_m", register_building: "height_m",
  road_segment: "speed_kmh", bus: "delay_min", bus_line: "running",
}

function headlineOf(e: Entity): Reading | null {
  const key = HEADLINE[e.kind]
  const r = e.readings.find((x) => x.key === key)
  if (!r) return null
  if (e.kind === "street_light" && e.state?.value !== "on") return null // a dark lamp's power is last night's
  return r
}

// The headline: one number, large, with its age, over the last 24 hours.
function Headline({ entity, series, seriesStatus, band }: SectionProps) {
  const now = useNow()
  const r = headlineOf(entity)
  const m = entity.moment?.applies ? entity.moment : null
  const live = !!r?.as_of && !m
  const today = series?.totals_24h
  const counted = today && (today.people ?? today.total)
  return (
    <div className="flex flex-col gap-3">
      {r && (
        <div className="flex flex-col gap-1">
          <p className="flex items-baseline gap-1.5 font-readout leading-none">
            <span className={cn("text-[40px] font-semibold tracking-[-0.01em]", live ? "text-sodium" : "text-foreground")}>{value(r).v}</span>
            {r.unit && <span className="text-[17px] text-muted-foreground">{r.unit}</span>}
          </p>
          <p className="text-[13px] text-muted-foreground">
            {r.label}{m ? `, at ${m.label}` : r.as_of ? `, reported ${ago(r.as_of, now)}` : ""}
          </p>
        </div>
      )}
      {!r && counted !== undefined && (
        <div className="flex flex-col gap-1">
          <p className="font-readout text-[40px] leading-none font-semibold text-sodium">{counted.toLocaleString("en-GB")}</p>
          <p className="text-[13px] text-muted-foreground">{today?.people !== undefined ? "People counted in the last 24 hours" : "Counted in the last 24 hours"}</p>
        </div>
      )}
      {m && !m.known && (
        <p className="text-[13.5px] leading-snug text-muted-foreground">The twin's memory holds nothing for {m.label}, so its state then is unknown. The line below shows what it does hold.</p>
      )}
      {!r && !counted && entity.state?.reason && entity.kind === "street_light" && !(m && !m.known) && (
        <p className="text-[13.5px] leading-snug text-muted-foreground">{capitalise(entity.state.reason)}.</p>
      )}
      {entity.has_series && seriesStatus === "loading" && (
        <div className="flex flex-col gap-1.5" aria-label="Loading the last 24 hours">
          <Skeleton className="h-3.5 w-28" />
          <Skeleton className="h-16 w-full" />
        </div>
      )}
      {series && !series.error && series.points?.length > 1 && (
        <Sparkline series={series} band={band} live={!entity.moment} title={entity.moment ? `${series.label}, 24 hours around ${entity.moment.label}` : `${series.label}, last 24 hours`} />
      )}
      {entity.has_series && (seriesStatus === "error" || series?.error) && (
        <p className="text-[12.5px] text-muted-foreground">The city's API didn't send the last 24 hours. The readings above are live.</p>
      )}
      {entity.has_series && seriesStatus === "ready" && !series && (
        <p className="text-[12.5px] text-muted-foreground">No history from the city's API for the last 24 hours.</p>
      )}
    </div>
  )
}

function capitalise(s: string) {
  return s.charAt(0).toUpperCase() + s.slice(1)
}

function Readings({ entity }: SectionProps) {
  const head = headlineOf(entity)
  const rest = entity.readings.filter((r) => r !== head)
  if (!rest.length) return null
  return (
    <Section title={rest.some((r) => r.as_of) ? "Readings" : "Figures"}>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
        {rest.map((r) => (
          <div key={r.key} className="flex min-w-0 flex-col gap-0.5">
            <dt className="truncate font-condensed text-[12px] text-muted-foreground">{r.label}</dt>
            <dd className="font-readout text-[17px] leading-tight font-semibold">
              {value(r).v}{r.unit && <span className="ml-1 text-[13px] font-normal text-muted-foreground">{r.unit}</span>}
            </dd>
          </div>
        ))}
      </dl>
    </Section>
  )
}

// A register listing, said plainly: what the register calls it, and what it isn't.
function RegisterNote({ entity }: SectionProps) {
  const status = entity.attributes.find((a) => a.label === "Status")?.value
  const register = entity.attributes.find((a) => a.label === "Register")?.value
  return (
    <Marker className="items-start rounded-lg border border-signal/30 bg-signal/[0.06] px-3 py-2.5 text-[13px] leading-snug">
      <MarkerContent>
        Listed as <span lang="el">{status}</span> on the <span lang="el">{register}</span> register. A listing is a case
        on a public register, not an engineering verdict that it will fall.
      </MarkerContent>
    </Marker>
  )
}

const SKIP_ATTRS = new Set(["Status", "Register"])

function Attributes({ entity }: SectionProps) {
  const rows = entity.attributes.filter((a) => !(entity.kind === "register_building" && SKIP_ATTRS.has(a.label)))
  if (!rows.length) return null
  return (
    <Section title="About">
      <dl className="grid grid-cols-[minmax(0,38%)_1fr] gap-x-3 gap-y-1.5 text-[13.5px] leading-snug">
        {rows.map((a) => (
          <div key={a.label} className="contents">
            <dt className="text-muted-foreground">{a.label}</dt>
            <dd className="min-w-0 break-words" lang={/[Ͱ-Ͽ]/.test(String(a.value)) ? "el" : undefined}>
              {isUrl(a.value) ? (
                <a href={String(a.value)} target="_blank" rel="noreferrer" className="underline decoration-sodium underline-offset-3 hover:text-sodium">
                  {String(a.value).replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")}
                </a>
              ) : String(a.value)}
            </dd>
          </div>
        ))}
      </dl>
    </Section>
  )
}

function isUrl(v: unknown) {
  return typeof v === "string" && /^https?:\/\//.test(v)
}

function RelationRow({ r }: { r: Relation }) {
  const meta = kindMeta(r.relation === "street" ? "street" : r.kind)
  const Icon = r.relation === "parcel" ? LandPlotIcon : meta.icon
  const detail = [r.label, r.detail, metres(r.distance_m)].filter(Boolean).join(", ")
  const media = (
    <ItemMedia variant="icon" className="relative">
      <Icon className="text-muted-foreground" />
      {r.color && <span className="absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-console" style={{ background: r.color }} aria-hidden="true" />}
    </ItemMedia>
  )
  const body = (
    <ItemContent className="min-w-0">
      <ItemTitle className="line-clamp-1 w-full" lang={/[Ͱ-Ͽ]/.test(r.name ?? "") ? "el" : undefined}>{r.name}</ItemTitle>
      <ItemDescription className="line-clamp-1 text-[12.5px]">{detail}</ItemDescription>
    </ItemContent>
  )
  // A list item that holds a button (the button keeps its role, so it is announced as one).
  if (r.id) {
    return (
      <div role="listitem">
        <Item
          size="xs"
          className="cursor-pointer text-left hover:bg-accent/60"
          render={<button type="button" onClick={() => inspect({ id: r.id!, at: r.lon !== undefined ? [r.lon, r.lat!] : undefined }, { fly: true, focus: true })} />}
        >
          {media}{body}
          <ItemActions><ChevronRightIcon className="size-4 text-muted-foreground" aria-hidden="true" /></ItemActions>
        </Item>
      </div>
    )
  }
  if (r.relation === "street" && r.name) {
    return (
      <div role="listitem">
        <Item
          size="xs"
          className="cursor-pointer text-left hover:bg-accent/60"
          aria-label={`Search ${r.name}`}
          render={<button type="button" onClick={() => openSearch(r.name!)} />}
        >
          {media}{body}
          <ItemActions><SearchIcon className="size-4 text-muted-foreground" aria-hidden="true" /></ItemActions>
        </Item>
      </div>
    )
  }
  return <div role="listitem"><Item size="xs">{media}{body}</Item></div>
}


function Relations({ entity }: SectionProps) {
  if (!entity.relations.length) return null
  return (
    <Section title="Around it">
      <ItemGroup className="gap-0.5 -mx-2.5 w-auto">
        {entity.relations.map((r, i) => <RelationRow key={`${r.relation}:${r.id ?? r.name}:${i}`} r={r} />)}
      </ItemGroup>
    </Section>
  )
}

function Sources({ entity }: SectionProps) {
  if (!entity.sources.length) return null
  return (
    <Section title="Where this comes from">
      <ul className="flex flex-col gap-1.5 text-[12.5px] leading-snug text-muted-foreground">
        {entity.sources.map((s) => (
          <li key={s.name} lang={/[Ͱ-Ͽ]/.test(s.name) ? "el" : undefined}>
            {s.url ? (
              <a href={s.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-foreground underline decoration-line underline-offset-3 hover:text-sodium">
                {s.name}<ExternalLinkIcon className="size-3" aria-hidden="true" />
              </a>
            ) : <span className="text-foreground">{s.name}</span>}
            {s.detail && <span>, {s.detail}</span>}
            {s.as_of && <span>, as of {s.as_of.length > 10 ? clockTime(s.as_of) : s.as_of}</span>}
            {s.source && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={`About ${s.name}: publisher, licence and freshness`}
                      className="ml-1 inline-flex translate-y-[2px] rounded-sm text-muted-foreground outline-none hover:text-sodium focus-visible:text-sodium focus-visible:ring-2 focus-visible:ring-ring/60"
                      onClick={(e) => openSources(s.source!, e.currentTarget)}
                    />
                  }
                >
                  <InfoIcon className="size-3.5" aria-hidden="true" />
                </TooltipTrigger>
                <TooltipContent>Publisher, licence and how fresh it is</TooltipContent>
              </Tooltip>
            )}
          </li>
        ))}
      </ul>
    </Section>
  )
}

function lineClassesLabel(types: string[]) {
  const hasPeople = types.includes("people")
  const hasBike = types.includes("bike")
  const hasVehicles = types.some((t) => t === "car" || t === "motorcycle" || t === "bus" || t === "truck")
  const parts = []
  if (hasVehicles) parts.push("Vehicles")
  if (hasPeople) parts.push("People")
  if (hasBike && !hasVehicles) parts.push("Bikes")
  return parts.length ? parts.join(", ") : "Crossings"
}

function clampCoord(v: number) {
  return Math.max(0.015, Math.min(0.985, v))
}

function chevronPoints(tx: number, ty: number, ux: number, uy: number, size = 4.2) {
  const px = -uy
  const py = ux
  const ax = tx - ux * size + px * (size * 0.72)
  const ay = ty - uy * size + py * (size * 0.72)
  const bx = tx - ux * size - px * (size * 0.72)
  const by = ty - uy * size - py * (size * 0.72)
  return `${ax.toFixed(1)},${ay.toFixed(1)} ${tx.toFixed(1)},${ty.toFixed(1)} ${bx.toFixed(1)},${by.toFixed(1)}`
}

type StreetViewMeta = {
  available: boolean
  date?: string | null
  copyright?: string | null
  source?: string
  reason?: string
}

function CameraFrameDiagram({ lines, active, pinned, backdropUrl, backdropMeta, backdropVisible, onHover, onPin, onFrameHover }: {
  lines: CountingLine[]
  active: number | null
  pinned: number | null
  backdropUrl?: string | null
  backdropMeta?: StreetViewMeta | null
  backdropVisible?: boolean
  onHover: (i: number | null) => void
  onPin: (i: number) => void
  onFrameHover: (over: boolean) => void
}) {
  const [settledUrl, setSettledUrl] = useState<string | null>(null)
  const [failedUrl, setFailedUrl] = useState<string | null>(null)

  const geoLines = lines
    .map((line, idx) => ({ line, idx }))
    .filter(({ line }) =>
      typeof line.x1 === "number" && typeof line.y1 === "number" &&
      typeof line.x2 === "number" && typeof line.y2 === "number" &&
      Number.isFinite(line.x1) && Number.isFinite(line.y1) &&
      Number.isFinite(line.x2) && Number.isFinite(line.y2))
  if (!geoLines.length) return null

  const refW = geoLines[0].line.w || 3200
  const refH = geoLines[0].line.h || 1800
  const W = 320
  const H = Math.max(160, Math.min(240, Math.round(W * (refH / refW))))

  // Compute badge coordinates first, staggering along segments when nearby lines cluster.
  const placedBadges: { x: number; y: number }[] = []
  const items = geoLines.map(({ line, idx }) => {
    const x1 = clampCoord(line.x1!) * W
    const y1 = clampCoord(line.y1!) * H
    const x2 = clampCoord(line.x2!) * W
    const y2 = clampCoord(line.y2!) * H
    const dx = x2 - x1
    const dy = y2 - y1
    const len = Math.hypot(dx, dy) || 1
    const nx = dy / len
    const ny = -dx / len
    const mx = (x1 + x2) / 2
    const my = (y1 + y2) / 2

    const candidates = [0.5, 0.32, 0.68, 0.2, 0.8]
    let bx = mx
    let by = my
    let bestClearance = -1
    for (const t of candidates) {
      const cx = Math.max(12, Math.min(W - 12, x1 + dx * t))
      const cy = Math.max(12, Math.min(H - 12, y1 + dy * t))
      const clearance = placedBadges.length
        ? Math.min(...placedBadges.map((p) => Math.hypot(cx - p.x, cy - p.y)))
        : 999
      if (clearance >= 22) {
        bx = cx
        by = cy
        break
      }
      if (clearance > bestClearance) {
        bestClearance = clearance
        bx = cx
        by = cy
      }
    }
    placedBadges.push({ x: bx, y: by })
    return { line, idx, x1, y1, x2, y2, mx, my, nx, ny, bx, by, color: lineColor(line, idx) }
  })

  const showPhoto = Boolean(backdropVisible && backdropUrl && failedUrl !== backdropUrl)
  const hasPrevious = Boolean(showPhoto && settledUrl && settledUrl !== backdropUrl)

  return (
    <div className="flex flex-col gap-1.5">
      <div
        className="relative overflow-hidden rounded-lg border border-line bg-[#08111f] transition-colors hover:border-sodium/50"
        onMouseEnter={() => onFrameHover(true)}
        onMouseLeave={() => { onFrameHover(false); onHover(null) }}
      >
        {showPhoto && hasPrevious && (
          <img
            src={settledUrl!}
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full object-cover"
          />
        )}
        {showPhoto && (
          <>
            <img
              key={backdropUrl}
              src={backdropUrl!}
              alt="Estimated Street View perspective matching the camera aim"
              onLoad={() => setSettledUrl(backdropUrl!)}
              onError={() => setFailedUrl(backdropUrl!)}
              className="pointer-events-none absolute inset-0 h-full w-full object-cover"
            />
            <div className="pointer-events-none absolute inset-0 bg-[#08111f]/25" aria-hidden="true" />
          </>
        )}
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="relative z-10 block h-auto w-full select-none"
          role="img"
          aria-label="Counting lines inside the camera frame"
        >
          {/* Rule-of-thirds viewfinder guides */}
          <g stroke={showPhoto ? "rgba(255,255,255,0.16)" : "rgba(255,255,255,0.06)"} strokeWidth="1" strokeDasharray="3 4">
            <line x1={W / 3} y1={0} x2={W / 3} y2={H} />
            <line x1={(2 * W) / 3} y1={0} x2={(2 * W) / 3} y2={H} />
            <line x1={0} y1={H / 3} x2={W} y2={H / 3} />
            <line x1={0} y1={(2 * H) / 3} x2={W} y2={(2 * H) / 3} />
          </g>
          {/* Subtle corner brackets */}
          <path
            d={`M8,16 L8,8 L16,8 M${W - 16},8 L${W - 8},8 L${W - 8},16 M8,${H - 16} L8,${H - 8} L16,${H - 8} M${W - 16},${H - 8} L${W - 8},${H - 8} L${W - 8},${H - 16}`}
            fill="none"
            stroke={showPhoto ? "rgba(255,255,255,0.34)" : "rgba(255,255,255,0.18)"}
            strokeWidth="1.2"
            strokeLinecap="round"
          />
          <text
            x={W - 10}
            y={H - 8}
            textAnchor="end"
            fontSize="9"
            fill={showPhoto ? "rgba(255,255,255,0.72)" : "rgba(255,255,255,0.34)"}
          >
            {refW}x{refH}
          </text>

          {items.map(({ line, idx, x1, y1, x2, y2, mx, my, nx, ny, bx, by, color }) => {
            const isActive = active === idx
            const dimmed = active !== null && !isActive
            const dir = line.direction
            const arrowLen = 13
            const showPlus = dir === 0 || dir === 1
            const showMinus = dir === 0 || dir === 2
            const ax = mx === bx && my === by ? (x1 * 0.35 + x2 * 0.65) : mx
            const ay = mx === bx && my === by ? (y1 * 0.35 + y2 * 0.65) : my
            return (
              <g key={`${line.analytics_id ?? ""}:${line.name}`} opacity={dimmed ? 0.28 : 1}>
                {/* Dark backing when over Street View photo so colors stay crisp */}
                {showPhoto && (
                  <line
                    x1={x1} y1={y1} x2={x2} y2={y2}
                    stroke="rgba(8,17,31,0.75)"
                    strokeWidth={isActive ? 5.6 : 4.4}
                    strokeLinecap="round"
                  />
                )}
                {/* Glow */}
                <line
                  x1={x1} y1={y1} x2={x2} y2={y2}
                  stroke={color}
                  strokeWidth={isActive ? 7.5 : 5}
                  strokeOpacity={isActive ? 0.38 : 0.18}
                  strokeLinecap="round"
                />
                {/* Tripwire */}
                <line
                  x1={x1} y1={y1} x2={x2} y2={y2}
                  stroke={color}
                  strokeWidth={isActive ? 3.2 : 2.2}
                  strokeLinecap="round"
                />
                <circle cx={x1} cy={y1} r={isActive ? 3.2 : 2.3} fill={color} />
                <circle cx={x2} cy={y2} r={isActive ? 3.2 : 2.3} fill={color} />

                {/* Direction arrows */}
                {showPlus && (
                  <g stroke={color} strokeWidth={1.6} fill="none" strokeLinecap="round" strokeLinejoin="round">
                    <line x1={ax} y1={ay} x2={ax + nx * arrowLen} y2={ay + ny * arrowLen} />
                    <polyline points={chevronPoints(ax + nx * arrowLen, ay + ny * arrowLen, nx, ny)} />
                  </g>
                )}
                {showMinus && (
                  <g stroke={color} strokeWidth={1.6} fill="none" strokeLinecap="round" strokeLinejoin="round">
                    <line x1={ax} y1={ay} x2={ax - nx * arrowLen} y2={ay - ny * arrowLen} />
                    <polyline points={chevronPoints(ax - nx * arrowLen, ay - ny * arrowLen, -nx, -ny)} />
                  </g>
                )}

                {/* Numbered pill badge */}
                <g transform={`translate(${bx}, ${by})`}>
                  <circle
                    r={isActive ? 9.5 : 8.5}
                    fill="#0b1526"
                    stroke={color}
                    strokeWidth={isActive ? 2 : 1.6}
                  />
                  <text
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize="10"
                    fontWeight="700"
                    fill="#f8fafc"
                  >
                    {idx + 1}
                  </text>
                </g>

                {/* Invisible wide hover/click target */}
                <line
                  x1={x1} y1={y1} x2={x2} y2={y2}
                  stroke="transparent"
                  strokeWidth={14}
                  className="cursor-pointer"
                  onMouseEnter={() => onHover(idx)}
                  onMouseLeave={() => onHover(null)}
                  onClick={() => onPin(idx)}
                />
              </g>
            )
          })}
        </svg>
      </div>
      {showPhoto && (
        <p className="text-[11px] text-muted-foreground">
          Estimated view from Google Street View
          {backdropMeta?.date ? ` (${backdropMeta.date}` : ""}
          {backdropMeta?.copyright ? `${backdropMeta?.date ? ", " : " ("}${backdropMeta.copyright})` : backdropMeta?.date ? ")" : ""}
          . Street level perspective (about 2.5 m high).
        </p>
      )}
      {!showPhoto && backdropMeta && !backdropMeta.available && backdropMeta.reason === "no_imagery" && (
        <p className="text-[11px] text-muted-foreground">No Street View imagery found within 50 m.</p>
      )}
      <p className="text-[11.5px] text-muted-foreground">
        {pinned !== null
          ? `Showing rough road estimate for line ${pinned + 1}. Click it again to clear.`
          : "Hover the frame to estimate all lines on the road, or click a line to pin it."}
      </p>
    </div>
  )
}

function CountingLineRow({ line, idx, active, pinned, onHover, onPin }: {
  line: CountingLine
  idx: number
  active: boolean
  pinned: boolean
  onHover: (i: number | null) => void
  onPin: (i: number) => void
}) {
  const hasCount = typeof line.total === "number"
  const dir1 = line.dir1 ?? 0
  const dir2 = line.dir2 ?? 0
  const dirTotal = dir1 + dir2
  const showDirSplit = line.direction === 0 && typeof line.dir1 === "number" && typeof line.dir2 === "number" && dirTotal > 0
  const dir1Pct = dirTotal > 0 ? Math.round((100 * dir1) / dirTotal) : 50
  const showMix = typeof line.vehicles === "number" && typeof line.people === "number" && line.vehicles > 0 && line.people > 0
  const color = lineColor(line, idx)
  return (
    <button
      type="button"
      onMouseEnter={() => onHover(idx)}
      onMouseLeave={() => onHover(null)}
      onClick={() => onPin(idx)}
      aria-pressed={pinned}
      className={cn(
        "flex w-full cursor-pointer flex-col gap-1.5 rounded-lg border px-3 py-2.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/60",
        active ? "border-sodium/60 bg-raised/70" : "border-line bg-night/45 hover:bg-raised/45",
      )}
    >
      <div className="flex w-full items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-2">
          <span
            className="mt-0.5 inline-flex size-4.5 shrink-0 items-center justify-center rounded-full border bg-night text-[10.5px] leading-none font-bold text-foreground tabular-nums"
            style={{ borderColor: color }}
          >
            {idx + 1}
          </span>
          <span className="min-w-0 text-[13.5px] leading-snug font-medium text-foreground">{line.name}</span>
        </div>
        {hasCount && (
          <span className="shrink-0 font-readout text-[15px] leading-snug font-semibold text-sodium tabular-nums">
            {line.total!.toLocaleString("en-GB")}
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-muted-foreground">
        <span className="inline-flex items-center gap-1">
          {line.direction === 0 ? <ArrowLeftRightIcon className="size-3" aria-hidden="true" /> : <ArrowRightIcon className="size-3" aria-hidden="true" />}
          {line.direction_label}
        </span>
        <span>{lineClassesLabel(line.types)}</span>
        {showMix && (
          <span>{line.vehicles!.toLocaleString("en-GB")} vehicles, {line.people!.toLocaleString("en-GB")} people</span>
        )}
        {pinned && <span className="text-sodium">On map</span>}
      </div>
      {showDirSplit && (
        <div className="flex w-full flex-col gap-1 pt-0.5">
          <div className="flex h-1.5 w-full overflow-hidden rounded-full bg-raised" aria-hidden="true">
            <div className="h-full bg-sodium" style={{ width: `${dir1Pct}%` }} />
            <div className="h-full bg-sky-400/80" style={{ width: `${100 - dir1Pct}%` }} />
          </div>
          <div className="flex items-center justify-between font-readout text-[11.5px] text-muted-foreground tabular-nums">
            <span>Dir 1: {dir1.toLocaleString("en-GB")}</span>
            <span>Dir 2: {dir2.toLocaleString("en-GB")}</span>
          </div>
        </div>
      )}
    </button>
  )
}

function CameraCountingLinesInner({ entity }: SectionProps) {
  const draftCenter = useCameraDraft((s) => (s.draft?.id === entity.id ? s.draft.center : null))
  const activeCenter = draftCenter ?? entity.center
  const lines = useMemo(() => entity.counting_lines ?? [], [entity.counting_lines])
  const aspect = useMemo(() => {
    const ref = lines.find((l) => l.w && l.h)
    return ref?.w && ref?.h ? ref.w / ref.h : 16 / 9
  }, [lines])
  const [hovered, setHovered] = useState<number | null>(null)
  const [frameHovered, setFrameHovered] = useState(false)
  const [pinned, setPinned] = useState<number | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [manualAim, setManualAim] = useState<CameraAim | null>(() => getSavedAim(entity.id, aspect))
  const [autoYaw, setAutoYaw] = useState<number>(() =>
    activeCenter ? estimateCameraBearing(activeCenter, lines, entity.name) : 0,
  )
  const hasGeo = Boolean(activeCenter) && lines.some(
    (l) => typeof l.x1 === "number" && typeof l.y1 === "number" && typeof l.x2 === "number" && typeof l.y2 === "number",
  )
  const yawDeg = manualAim?.yawDeg ?? autoYaw
  const focalMm = manualAim?.focalMm ?? DEFAULT_FOCAL_MM
  const fovDeg = fovForFocalMm(focalMm, aspect)
  const pitchDeg = manualAim?.pitchDeg ?? DEFAULT_PITCH_DEG
  const heightM = manualAim?.heightM ?? DEFAULT_HEIGHT_M
  const active = hovered ?? pinned
  const visibleOnMap = hasGeo && (active !== null || frameHovered || showAll)
  const dayLabel = entity.counting_lines_day
    ? (entity.moment ? `Day totals for ${entity.counting_lines_day}` : "Day totals for today")
    : null

  const [svMeta, setSvMeta] = useState<StreetViewMeta | null>(null)
  const [showBackdrop, setShowBackdrop] = useState(true)
  const [debouncedPov, setDebouncedPov] = useState(() => ({ yawDeg, fovDeg, pitchDeg, heightM }))

  useEffect(() => {
    if (!activeCenter || !hasGeo) return
    const ctrl = new AbortController()
    const qs = new URLSearchParams({
      lat: activeCenter[1].toFixed(6),
      lon: activeCenter[0].toFixed(6),
    })
    fetch(`/api/cameras/streetview/meta?${qs.toString()}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((meta: StreetViewMeta) => setSvMeta(meta))
      .catch(() => {})
    return () => ctrl.abort()
  }, [activeCenter, hasGeo])

  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedPov({ yawDeg, fovDeg, pitchDeg, heightM })
    }, 450)
    return () => window.clearTimeout(t)
  }, [yawDeg, fovDeg, pitchDeg, heightM])

  const svImageUrl = useMemo(() => {
    if (!activeCenter || !svMeta?.available || !showBackdrop) return null
    const ref = lines.find((l) => l.w && l.h)
    const imgW = 640
    const imgH = ref?.w && ref?.h ? Math.max(240, Math.min(480, Math.round(640 * (ref.h / ref.w)))) : 360
    const qs = new URLSearchParams({
      lat: activeCenter[1].toFixed(6),
      lon: activeCenter[0].toFixed(6),
      heading: String(debouncedPov.yawDeg),
      pitch: String(streetViewPitchDeg(debouncedPov.pitchDeg, debouncedPov.heightM)),
      fov: String(Math.round(debouncedPov.fovDeg)),
      w: String(imgW),
      h: String(imgH),
      source: svMeta.source || "outdoor",
    })
    return `/api/cameras/streetview?${qs.toString()}`
  }, [activeCenter, lines, svMeta, showBackdrop, debouncedPov])

  useEffect(() => {
    if (visibleOnMap && activeCenter) {
      showCameraProjection(activeCenter, lines, active, {
        cameraId: entity.id,
        cameraName: entity.name,
        yawDeg,
        focalMm,
        fovDeg,
        pitchDeg,
        heightM,
      })
    } else {
      clearCameraProjection()
    }
    return () => clearCameraProjection()
  }, [visibleOnMap, active, activeCenter, entity.id, entity.name, lines, yawDeg, focalMm, fovDeg, pitchDeg, heightM])

  const refreshAutoYaw = () => {
    if (!manualAim && activeCenter) {
      setAutoYaw(estimateCameraBearing(activeCenter, lines, entity.name, { focalMm, fovDeg, pitchDeg, heightM }))
    }
  }

  const buildAim = (patch: Partial<CameraAim>): CameraAim => {
    const nextFocal = patch.focalMm ?? focalMm
    return {
      yawDeg: patch.yawDeg ?? yawDeg,
      focalMm: nextFocal,
      fovDeg: Math.round(fovForFocalMm(nextFocal, aspect)),
      pitchDeg: patch.pitchDeg ?? pitchDeg,
      heightM: patch.heightM ?? heightM,
    }
  }

  const updateAim = (patch: Partial<CameraAim>) => {
    const next = buildAim(patch)
    setManualAim(next)
    saveCameraAim(entity.id, next, aspect)
    setShowAll(true)
  }

  const flip180 = () => {
    const base = manualAim
      ? manualAim.yawDeg
      : (activeCenter ? estimateCameraBearing(activeCenter, lines, entity.name, { focalMm, fovDeg, pitchDeg, heightM }) : autoYaw)
    updateAim({ yawDeg: (base + 180) % 360 })
  }

  const resetAim = () => {
    setManualAim(null)
    saveCameraAim(entity.id, null, aspect)
    if (activeCenter) {
      setAutoYaw(estimateCameraBearing(activeCenter, lines, entity.name))
    }
  }

  const togglePin = (i: number) => {
    refreshAutoYaw()
    setPinned((p) => (p === i ? null : i))
  }

  const toggleShowOnMap = () => {
    refreshAutoYaw()
    if (showAll || pinned !== null) {
      setShowAll(false)
      setPinned(null)
    } else {
      setShowAll(true)
    }
  }

  return (
    <Section title={`Counting lines (${lines.length})`}>
      {dayLabel && <p className="-mt-1.5 text-[12px] text-muted-foreground">{dayLabel}</p>}
      <CameraFrameDiagram
        lines={lines}
        active={active}
        pinned={pinned}
        backdropUrl={svImageUrl}
        backdropMeta={svMeta}
        backdropVisible={showBackdrop}
        onHover={(i) => { if (i !== null) refreshAutoYaw(); setHovered(i) }}
        onPin={togglePin}
        onFrameHover={(over) => { if (over) refreshAutoYaw(); setFrameHovered(over) }}
      />
      {hasGeo && (
        <div className="flex flex-col gap-2.5 rounded-lg border border-line bg-night/45 px-3 py-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-baseline gap-1.5 text-[12px]">
              <span className="font-medium text-foreground">Aim on map</span>
              <span className="font-readout font-semibold text-sodium tabular-nums">
                {yawDeg}° {cardinalLabel(yawDeg)}
              </span>
              <span className="text-muted-foreground">({manualAim ? "saved" : "auto"})</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {svMeta?.available && (
                <Button
                  type="button"
                  size="xs"
                  variant={showBackdrop ? "secondary" : "outline"}
                  onClick={() => setShowBackdrop((v) => !v)}
                >
                  <CameraIcon data-icon="inline-start" />
                  {showBackdrop ? "Hide photo" : "Street view"}
                </Button>
              )}
              <Button
                type="button"
                size="xs"
                variant={showAll || pinned !== null ? "secondary" : "outline"}
                onClick={toggleShowOnMap}
              >
                <EyeIcon data-icon="inline-start" />
                {showAll || pinned !== null ? "Hide" : "Show"}
              </Button>
              <Button type="button" size="xs" variant="outline" onClick={flip180}>
                <FlipHorizontal2Icon data-icon="inline-start" />
                Flip 180°
              </Button>
              {manualAim && (
                <Button type="button" size="xs" variant="ghost" onClick={resetAim}>
                  <RotateCcwIcon data-icon="inline-start" />
                  Reset
                </Button>
              )}
            </div>
          </div>
          <div className="grid grid-cols-[54px_1fr_56px] items-center gap-x-2.5 gap-y-2 text-[12px]">
            <span className="text-muted-foreground">Bearing</span>
            <Slider
              min={0}
              max={355}
              step={5}
              value={[yawDeg]}
              aria-label="Camera bearing"
              onValueChange={(val) => {
                const v = Array.isArray(val) ? val[0] : val
                if (typeof v === "number") updateAim({ yawDeg: v })
              }}
            />
            <span className="text-right font-readout text-muted-foreground tabular-nums">{yawDeg}°</span>
            <span className="text-muted-foreground">Lens</span>
            <Slider
              min={MIN_FOCAL_MM}
              max={MAX_FOCAL_MM}
              step={0.1}
              value={[focalMm]}
              aria-label="Camera lens focal length"
              onValueChange={(val) => {
                const v = Array.isArray(val) ? val[0] : val
                if (typeof v === "number") updateAim({ focalMm: v })
              }}
            />
            <span className="text-right font-readout text-muted-foreground tabular-nums">{focalMm.toFixed(1)} mm</span>
            <span className="text-muted-foreground">Tilt</span>
            <Slider
              min={MIN_PITCH_DEG}
              max={MAX_PITCH_DEG}
              step={1}
              value={[pitchDeg]}
              aria-label="Camera downward tilt"
              onValueChange={(val) => {
                const v = Array.isArray(val) ? val[0] : val
                if (typeof v === "number") updateAim({ pitchDeg: v })
              }}
            />
            <span className="text-right font-readout text-muted-foreground tabular-nums">{pitchDeg}°</span>
            <span className="text-muted-foreground">Height</span>
            <Slider
              min={MIN_HEIGHT_M}
              max={MAX_HEIGHT_M}
              step={0.5}
              value={[heightM]}
              aria-label="Camera mounting height"
              onValueChange={(val) => {
                const v = Array.isArray(val) ? val[0] : val
                if (typeof v === "number") updateAim({ heightM: v })
              }}
            />
            <span className="text-right font-readout text-muted-foreground tabular-nums">{heightM.toFixed(1)} m</span>
          </div>
          <p className="text-[11px] text-muted-foreground tabular-nums">
            Avigilon H5A 1/1.8&quot; optics, <span className="font-readout">{Math.round(fovDeg)}°</span> horizontal view
          </p>
        </div>
      )}
      <div className="flex flex-col gap-2">
        {lines.map((line, i) => (
          <CountingLineRow
            key={`${line.analytics_id ?? ""}:${line.name}`}
            line={line}
            idx={i}
            active={active === i}
            pinned={pinned === i}
            onHover={(idx) => { if (idx !== null) refreshAutoYaw(); setHovered(idx) }}
            onPin={togglePin}
          />
        ))}
      </div>
    </Section>
  )
}

function CameraCountingLines({ entity, ...rest }: SectionProps) {
  return <CameraCountingLinesInner key={entity.id} entity={entity} {...rest} />
}

function parseCoords(latS: string, lonS: string): [number, number] | null {
  const lat = Number(latS.trim())
  const lon = Number(lonS.trim())
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  if (lat < 34.9 || lat > 35.4 || lon < 33.0 || lon > 33.7) return null
  return [lon, lat]
}

const ADMIN_PW_KEY = "twin.admin-password"

function CameraLocationSection({ entity }: SectionProps) {
  const edit = entity.location_edit
  const draftCenter = useCameraDraft((s) => (s.draft?.id === entity.id ? s.draft.center : null))
  const activeCenter = draftCenter ?? entity.center

  const [editing, setEditing] = useState(false)
  const [latText, setLatText] = useState(() => (entity.center ? entity.center[1].toFixed(6) : ""))
  const [lonText, setLonText] = useState(() => (entity.center ? entity.center[0].toFixed(6) : ""))
  const [noteText, setNoteText] = useState(() => edit?.note ?? "")
  const [saving, setSaving] = useState(false)
  const [needPassword, setNeedPassword] = useState(false)
  const [password, setPassword] = useState("")
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [savedMsg, setSavedMsg] = useState<string | null>(null)

  useEffect(() => {
    if (!editing) {
      stopCameraDragPin()
      return
    }
    const start = useCameraDraft.getState().draft?.center ?? entity.center
    if (!start) return
    startCameraDragPin(start, (next) => {
      setCameraDraft({ id: entity.id, center: next })
      setLatText(next[1].toFixed(6))
      setLonText(next[0].toFixed(6))
      setErrorMsg(null)
    })
    return () => stopCameraDragPin()
  }, [editing, entity.id, entity.center])

  useEffect(() => {
    return () => {
      stopCameraDragPin()
      setCameraDraft(null)
    }
  }, [entity.id])

  const openEditor = () => {
    const start: [number, number] = entity.center ?? (() => {
      const c = getMap()?.getCenter()
      return c ? [c.lng, c.lat] : [33.365, 35.173]
    })()
    setLatText(start[1].toFixed(6))
    setLonText(start[0].toFixed(6))
    setNoteText(edit?.note ?? "")
    setCameraDraft({ id: entity.id, center: start })
    setEditing(true)
    setErrorMsg(null)
    setSavedMsg(null)
  }

  const cancelEdit = () => {
    setEditing(false)
    stopCameraDragPin()
    setCameraDraft(null)
    setLatText(entity.center ? entity.center[1].toFixed(6) : "")
    setLonText(entity.center ? entity.center[0].toFixed(6) : "")
    setNoteText(edit?.note ?? "")
    setNeedPassword(false)
    setErrorMsg(null)
    if (entity.center) setSelection({ center: entity.center, geometry: entity.geometry, footprints: entity.footprints })
    else setSelection(null)
  }

  const syncFromInputs = (nextLat: string, nextLon: string) => {
    const pair = parseCoords(nextLat, nextLon)
    if (pair) {
      setCameraDraft({ id: entity.id, center: pair })
      moveCameraDragPin(pair)
    }
  }

  const handleLatChange = (val: string) => {
    // Support pasting "35.173950, 33.364820" directly from Google Maps.
    const m = val.match(/^\s*(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*$/)
    if (m) {
      const a = Number(m[1])
      const b = Number(m[2])
      if (a >= 34.9 && a <= 35.4 && b >= 33.0 && b <= 33.7) {
        setLatText(m[1])
        setLonText(m[2])
        setErrorMsg(null)
        syncFromInputs(m[1], m[2])
        return
      }
    }
    setLatText(val)
    setErrorMsg(null)
    syncFromInputs(val, lonText)
  }

  const handleLonChange = (val: string) => {
    setLonText(val)
    setErrorMsg(null)
    syncFromInputs(latText, val)
  }

  const saveLocation = async () => {
    if (!edit) return
    const coords = parseCoords(latText, lonText)
    if (!coords) {
      setErrorMsg("Enter valid Nicosia coordinates (lat ~35.17, lon ~33.36).")
      return
    }
    setSaving(true)
    setErrorMsg(null)
    let storedPw: string | null
    try { storedPw = sessionStorage.getItem(ADMIN_PW_KEY) } catch { storedPw = null }
    const pw = password.trim() || storedPw
    const headers: Record<string, string> = { "Content-Type": "application/json" }
    if (pw) headers["X-Admin-Password"] = pw
    try {
      const res = await fetch("/api/cameras/location", {
        method: "PUT",
        headers,
        body: JSON.stringify({
          analytics_ids: edit.analytics_ids,
          lat: Number(coords[1].toFixed(6)),
          lon: Number(coords[0].toFixed(6)),
          note: noteText,
        }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        const detail = typeof body.detail === "string" ? body.detail : `Save failed (${res.status}).`
        if (res.status === 403) {
          try { sessionStorage.removeItem(ADMIN_PW_KEY) } catch { /* ignore */ }
          setNeedPassword(true)
        }
        setErrorMsg(detail.replace(/^./, (c: string) => c.toUpperCase()))
        return
      }
      if (password.trim()) {
        try { sessionStorage.setItem(ADMIN_PW_KEY, password.trim()) } catch { /* ignore */ }
      }
      stopCameraDragPin()
      setCameraDraft(null)
      setEditing(false)
      setNeedPassword(false)
      setPassword("")
      setSavedMsg("Saved to camera_locations.csv")
      evictEntity(entity.id)
      invalidateCameraLinesCache()
      refreshTrafficCounts()
      inspect({ id: entity.id }, { fly: false })
    } catch {
      setErrorMsg("Could not reach the server to save.")
    } finally {
      setSaving(false)
    }
  }

  const coordsParam = activeCenter ? `${activeCenter[1].toFixed(6)},${activeCenter[0].toFixed(6)}` : null
  const savedAimForLink = getSavedAim(entity.id)
  const mapsUrl = coordsParam
    ? `https://www.google.com/maps/search/?api=1&query=${coordsParam}`
    : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${entity.name.replace(/^Camera\s+/i, "")} Nicosia Cyprus`)}`
  const streetViewUrl = coordsParam
    ? `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${coordsParam}${
        savedAimForLink
          ? `&heading=${savedAimForLink.yawDeg}&pitch=${streetViewPitchDeg(savedAimForLink.pitchDeg, savedAimForLink.heightM)}&fov=${savedAimForLink.fovDeg}`
          : ""
      }`
    : null

  return (
    <Section title="Check location">
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          size="sm"
          nativeButton={false}
          render={<a href={mapsUrl} target="_blank" rel="noreferrer" />}
        >
          <MapPinIcon data-icon="inline-start" />
          Google Maps
          <ExternalLinkIcon data-icon="inline-end" className="opacity-60" />
        </Button>
        {streetViewUrl && (
          <Button
            variant="outline"
            size="sm"
            nativeButton={false}
            render={<a href={streetViewUrl} target="_blank" rel="noreferrer" />}
          >
            Street View
            <ExternalLinkIcon data-icon="inline-end" className="opacity-60" />
          </Button>
        )}
        {edit && !editing && (
          <Button type="button" variant="outline" size="sm" onClick={openEditor}>
            <MoveIcon data-icon="inline-start" />
            {entity.center ? "Adjust position" : "Place on map"}
          </Button>
        )}
      </div>
      {edit && !editing && savedMsg && (
        <p className="inline-flex items-center gap-1.5 text-[12px] text-sodium">
          <CheckIcon className="size-3.5" aria-hidden="true" />
          {savedMsg}
        </p>
      )}
      {edit && editing && (
        <div className="flex flex-col gap-2.5 rounded-lg border border-sodium/45 bg-night/55 p-3">
          <p className="text-[12px] leading-snug text-muted-foreground">
            Drag the orange handle on the map, or paste coordinates from Google Maps.
          </p>
          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 text-[11.5px] text-muted-foreground">
              <span>Latitude</span>
              <Input
                value={latText}
                onChange={(e) => handleLatChange(e.target.value)}
                placeholder="35.173950"
                className="h-7.5 font-readout text-[12.5px] tabular-nums"
              />
            </label>
            <label className="flex flex-col gap-1 text-[11.5px] text-muted-foreground">
              <span>Longitude</span>
              <Input
                value={lonText}
                onChange={(e) => handleLonChange(e.target.value)}
                placeholder="33.364820"
                className="h-7.5 font-readout text-[12.5px] tabular-nums"
              />
            </label>
          </div>
          <label className="flex flex-col gap-1 text-[11.5px] text-muted-foreground">
            <span>Note</span>
            <Input
              value={noteText}
              onChange={(e) => setNoteText(e.target.value)}
              placeholder="Corner, landmark, confidence"
              className="h-7.5 text-[12.5px]"
            />
          </label>
          {needPassword && (
            <label className="flex flex-col gap-1 text-[11.5px] text-muted-foreground">
              <span className="inline-flex items-center gap-1 text-foreground">
                <LockIcon className="size-3" aria-hidden="true" />
                Admin password
              </span>
              <Input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Required to save CSV changes"
                className="h-7.5 text-[12.5px]"
              />
            </label>
          )}
          {errorMsg && <p className="text-[12px] text-signal">{errorMsg}</p>}
          <div className="flex items-center gap-2 pt-0.5">
            <Button type="button" size="sm" disabled={saving} onClick={() => void saveLocation()}>
              {saving ? "Saving..." : "Save"}
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={cancelEdit}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </Section>
  )
}

function CameraMapLinks({ entity, ...rest }: SectionProps) {
  return <CameraLocationSection key={entity.id} entity={entity} {...rest} />
}

type CameraModelInfo = {
  id: "bullet" | "dome"
  title: string
  code: string
  desc: string
  img: string
}

const CAMERA_MODELS: Record<"bullet" | "dome", CameraModelInfo> = {
  bullet: {
    id: "bullet",
    title: "Avigilon H5A Outdoor Bullet",
    code: "6.0C-H5A-BO1-IR",
    desc: "Off-white rectangular aluminum body with top sunshield hood and pole mounting arm.",
    img: `${import.meta.env.BASE_URL}cameras/avigilon-h5a-bullet.jpg`,
  },
  dome: {
    id: "dome",
    title: "Avigilon H5A Outdoor Dome",
    code: "6.0C-H5A-DO1-IR",
    desc: "Compact round aluminum housing (~16 cm wide) with a polycarbonate dome bubble.",
    img: `${import.meta.env.BASE_URL}cameras/avigilon-h5a-dome.jpg`,
  },
}

type LightboxPhoto = { url: string; title: string; subtitle?: string; photoId?: string; isModel?: boolean }

function compressImageToDataUrl(file: File, maxDim = 1400, quality = 0.84): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error("Could not read image file."))
    reader.onload = () => {
      const fallback = String(reader.result || "")
      const img = new Image()
      img.onerror = () => {
        if (fallback.startsWith("data:image/")) resolve(fallback)
        else reject(new Error("Unsupported image format."))
      }
      img.onload = () => {
        const w = img.naturalWidth || img.width
        const h = img.naturalHeight || img.height
        if (!w || !h) {
          resolve(fallback)
          return
        }
        const scale = Math.min(1, maxDim / Math.max(w, h))
        const cw = Math.max(1, Math.round(w * scale))
        const ch = Math.max(1, Math.round(h * scale))
        const canvas = document.createElement("canvas")
        canvas.width = cw
        canvas.height = ch
        const ctx = canvas.getContext("2d")
        if (!ctx) {
          resolve(fallback)
          return
        }
        ctx.drawImage(img, 0, 0, cw, ch)
        resolve(canvas.toDataURL("image/jpeg", quality))
      }
      img.src = fallback
    }
    reader.readAsDataURL(file)
  })
}

function modelInfoForEntity(entity: Entity): CameraModelInfo | null {
  const modelAttr = entity.attributes.find((a) => a.label === "Model")?.value
  const raw = modelAttr !== undefined ? String(modelAttr).toUpperCase() : ""
  if (raw.includes("BO1")) return CAMERA_MODELS.bullet
  if (raw.includes("DO1")) return CAMERA_MODELS.dome
  return null
}

function CameraPhotosInner({ entity }: SectionProps) {
  const matchedModel = modelInfoForEntity(entity)
  const attached: CameraPhoto[] = entity.photos ?? []

  const [adding, setAdding] = useState(false)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [caption, setCaption] = useState("")
  const [uploading, setUploading] = useState(false)
  const [needPassword, setNeedPassword] = useState(false)
  const [password, setPassword] = useState("")
  const [errorMsg, setErrorMsg] = useState<string | null>(null)
  const [lightbox, setLightbox] = useState<LightboxPhoto | null>(null)
  const [hiding, setHiding] = useState(false)

  useEffect(() => {
    if (!lightbox) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault()
        e.stopImmediatePropagation()
        setLightbox(null)
      }
    }
    window.addEventListener("keydown", onKey, { capture: true })
    return () => window.removeEventListener("keydown", onKey, { capture: true })
  }, [lightbox])

  const readAdminPw = () => {
    let storedPw: string | null
    try { storedPw = sessionStorage.getItem(ADMIN_PW_KEY) } catch { storedPw = null }
    return password.trim() || storedPw
  }

  const pickFile = async (file: File | null) => {
    if (!file) return
    setErrorMsg(null)
    try {
      const dataUrl = await compressImageToDataUrl(file)
      setPreviewUrl(dataUrl)
    } catch (e) {
      setErrorMsg((e as Error).message || "Could not prepare photo.")
    }
  }

  const submitPhoto = async () => {
    if (!previewUrl) {
      setErrorMsg("Choose a photo or screenshot first.")
      return
    }
    setUploading(true)
    setErrorMsg(null)
    const pw = readAdminPw()
    const headers: Record<string, string> = { "Content-Type": "application/json" }
    if (pw) headers["X-Admin-Password"] = pw
    try {
      const res = await fetch("/api/cameras/photos", {
        method: "POST",
        headers,
        body: JSON.stringify({
          camera_id: entity.id,
          data_url: previewUrl,
          caption: caption.trim(),
        }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        const detail = typeof body.detail === "string" ? body.detail : `Upload failed (${res.status}).`
        if (res.status === 403) {
          try { sessionStorage.removeItem(ADMIN_PW_KEY) } catch { /* ignore */ }
          setNeedPassword(true)
        }
        setErrorMsg(detail.replace(/^./, (c: string) => c.toUpperCase()))
        return
      }
      if (password.trim()) {
        try { sessionStorage.setItem(ADMIN_PW_KEY, password.trim()) } catch { /* ignore */ }
      }
      setAdding(false)
      setPreviewUrl(null)
      setCaption("")
      setPassword("")
      setNeedPassword(false)
      evictEntity(entity.id)
      inspect({ id: entity.id }, { fly: false })
    } catch {
      setErrorMsg("Could not reach the server to upload.")
    } finally {
      setUploading(false)
    }
  }

  const hidePhoto = async (photoId: string) => {
    setHiding(true)
    setErrorMsg(null)
    const pw = readAdminPw()
    const headers: Record<string, string> = { "Content-Type": "application/json" }
    if (pw) headers["X-Admin-Password"] = pw
    try {
      const res = await fetch(`/api/cameras/photos/${encodeURIComponent(photoId)}/hide`, {
        method: "POST",
        headers,
        body: "{}",
      })
      if (!res.ok) {
        const body = await res.json().catch(() => ({}))
        const detail = typeof body.detail === "string" ? body.detail : `Could not hide photo (${res.status}).`
        if (res.status === 403) {
          try { sessionStorage.removeItem(ADMIN_PW_KEY) } catch { /* ignore */ }
          setNeedPassword(true)
          setAdding(true)
          setLightbox(null)
        }
        setErrorMsg(detail.replace(/^./, (c: string) => c.toUpperCase()))
        return
      }
      setLightbox(null)
      evictEntity(entity.id)
      inspect({ id: entity.id }, { fly: false })
    } catch {
      setErrorMsg("Could not reach the server.")
    } finally {
      setHiding(false)
    }
  }

  return (
    <Section title="Hardware & photos">
      {/* Model reference card(s) */}
      {matchedModel ? (
        <button
          type="button"
          onClick={() => setLightbox({
            url: matchedModel.img,
            title: matchedModel.title,
            subtitle: `${matchedModel.code} reference photo`,
            isModel: true,
          })}
          className="group flex w-full cursor-pointer items-center gap-3 rounded-lg border border-line bg-night/45 p-2.5 text-left transition-colors outline-none hover:border-sodium/50 hover:bg-raised/45 focus-visible:ring-2 focus-visible:ring-ring/60"
        >
          <div className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-md bg-white/95 p-1">
            <img
              src={matchedModel.img}
              alt={matchedModel.title}
              className="h-full w-full object-contain transition-transform group-hover:scale-105"
            />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-[13px] font-medium text-foreground">
              <span className="truncate">{matchedModel.title}</span>
            </div>
            <div className="font-readout text-[11.5px] text-sodium">{matchedModel.code}</div>
            <p className="mt-0.5 line-clamp-2 text-[11.5px] leading-snug text-muted-foreground">
              {matchedModel.desc}
            </p>
          </div>
        </button>
      ) : (
        <div className="flex flex-col gap-2 rounded-lg border border-line bg-night/45 p-2.5">
          <p className="text-[11.5px] leading-snug text-muted-foreground">
            Model not reported by feed. Look for one of these two Avigilon H5A units:
          </p>
          <div className="grid grid-cols-2 gap-2">
            {([CAMERA_MODELS.bullet, CAMERA_MODELS.dome] as const).map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setLightbox({ url: m.img, title: m.title, subtitle: m.code, isModel: true })}
                className="flex cursor-pointer flex-col gap-1.5 rounded-md border border-line/80 bg-night/50 p-1.5 text-left transition-colors outline-none hover:border-sodium/50 focus-visible:ring-2 focus-visible:ring-ring/60"
              >
                <div className="flex h-16 w-full items-center justify-center overflow-hidden rounded bg-white/95 p-1">
                  <img src={m.img} alt={m.title} className="h-full w-full object-contain" />
                </div>
                <div className="truncate text-[11.5px] font-medium text-foreground">
                  {m.id === "bullet" ? "Bullet (BO1-IR)" : "Dome (DO1-IR)"}
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Uploaded field / Street View photos */}
      {attached.length > 0 && (
        <div className="grid grid-cols-2 gap-2">
          {attached.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setLightbox({
                url: p.url,
                title: entity.name,
                subtitle: p.caption || (p.uploaded_at ? clockTime(p.uploaded_at) ?? undefined : undefined),
                photoId: p.id,
              })}
              className="group flex cursor-pointer flex-col overflow-hidden rounded-lg border border-line bg-night/45 text-left transition-colors outline-none hover:border-sodium/50 focus-visible:ring-2 focus-visible:ring-ring/60"
            >
              <img
                src={p.url}
                alt={p.caption || `Field photo of ${entity.name}`}
                className="aspect-[4/3] w-full object-cover transition-transform group-hover:scale-[1.03]"
              />
              {p.caption && (
                <span className="line-clamp-2 px-2 py-1 text-[11.5px] leading-snug text-muted-foreground">
                  {p.caption}
                </span>
              )}
            </button>
          ))}
        </div>
      )}

      {/* Attach photo trigger / inline form */}
      {!adding ? (
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => { setAdding(true); setErrorMsg(null) }}
          >
            <ImagePlusIcon data-icon="inline-start" />
            Attach photo
          </Button>
          {errorMsg && <span className="text-[12px] text-signal">{errorMsg}</span>}
        </div>
      ) : (
        <div className="flex flex-col gap-2.5 rounded-lg border border-sodium/45 bg-night/55 p-3">
          <label className="flex cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed border-line bg-night/40 px-3 py-2.5 text-[12.5px] text-foreground transition-colors hover:border-sodium/60">
            <CameraIcon className="size-4 text-sodium" aria-hidden="true" />
            <span>{previewUrl ? "Choose a different photo" : "Take photo or choose image"}</span>
            <input
              type="file"
              accept="image/*"
              className="sr-only"
              onChange={(e) => void pickFile(e.target.files?.[0] ?? null)}
            />
          </label>
          {previewUrl && (
            <img
              src={previewUrl}
              alt="Selected preview"
              className="max-h-40 w-full rounded-md border border-line object-cover"
            />
          )}
          <label className="flex flex-col gap-1 text-[11.5px] text-muted-foreground">
            <span>Caption</span>
            <Input
              value={caption}
              onChange={(e) => setCaption(e.target.value)}
              placeholder="Corner pole facing south, Street View crop..."
              className="h-7.5 text-[12.5px]"
            />
          </label>
          {needPassword && (
            <label className="flex flex-col gap-1 text-[11.5px] text-muted-foreground">
              <span className="inline-flex items-center gap-1 text-foreground">
                <LockIcon className="size-3" aria-hidden="true" />
                Admin password
              </span>
              <Input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Required to attach or hide photos"
                className="h-7.5 text-[12.5px]"
              />
            </label>
          )}
          {errorMsg && <p className="text-[12px] text-signal">{errorMsg}</p>}
          <div className="flex items-center gap-2 pt-0.5">
            <Button type="button" size="sm" disabled={uploading || !previewUrl} onClick={() => void submitPhoto()}>
              {uploading ? "Uploading..." : "Upload"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={uploading}
              onClick={() => { setAdding(false); setPreviewUrl(null); setErrorMsg(null) }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {/* Lightbox modal */}
      {lightbox && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={lightbox.title}
          onClick={(e) => { if (e.target === e.currentTarget) setLightbox(null) }}
          className="fixed inset-0 z-50 flex items-center justify-center bg-night/90 p-4 backdrop-blur-xs"
        >
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-line bg-console shadow-2xl">
            <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-2.5">
              <div className="min-w-0">
                <div className="truncate text-[14px] font-semibold text-foreground">{lightbox.title}</div>
                {lightbox.subtitle && (
                  <div className="truncate text-[12px] text-muted-foreground">{lightbox.subtitle}</div>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {lightbox.photoId && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={hiding}
                    onClick={() => void hidePhoto(lightbox.photoId!)}
                  >
                    <EyeOffIcon data-icon="inline-start" />
                    Hide
                  </Button>
                )}
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Close photo"
                  onClick={() => setLightbox(null)}
                >
                  <XIcon />
                </Button>
              </div>
            </div>
            <div className={cn("flex min-h-0 flex-1 items-center justify-center p-4", lightbox.isModel ? "bg-white/95" : "bg-night/70")}>
              <img
                src={lightbox.url}
                alt={lightbox.title}
                className="max-h-[72vh] max-w-full rounded object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </Section>
  )
}

function CameraPhotos({ entity, ...rest }: SectionProps) {
  return <CameraPhotosInner key={entity.id} entity={entity} {...rest} />
}

// Kinds whose own section shows their readings and attributes (the flight card), so the
// generic lists would only repeat them.
const OWN_CARD = new Set<string>(["aircraft"])

registerInspectorSection({
  id: "headline", order: 10, Component: Headline,
  when: (e) => !OWN_CARD.has(e.kind) && (!!headlineOf(e) || e.has_series || e.kind === "street_light"),
})
registerInspectorSection({
  id: "camera-lines", order: 18, kinds: ["camera"],
  when: (e) => !!(e.counting_lines && e.counting_lines.length > 0), Component: CameraCountingLines,
})
registerInspectorSection({ id: "readings", order: 20, when: (e) => !OWN_CARD.has(e.kind), Component: Readings })
registerInspectorSection({ id: "register", order: 30, kinds: ["register_building"], Component: RegisterNote })
registerInspectorSection({ id: "attributes", order: 40, when: (e) => !OWN_CARD.has(e.kind), Component: Attributes })
registerInspectorSection({ id: "camera-photos", order: 41, kinds: ["camera"], Component: CameraPhotos })
registerInspectorSection({
  id: "camera-maps", order: 42, kinds: ["camera"], when: (e) => !!e.center || !!e.location_edit, Component: CameraMapLinks,
})
registerInspectorSection({ id: "relations", order: 50, Component: Relations })
registerInspectorSection({ id: "sources", order: 90, Component: Sources })
