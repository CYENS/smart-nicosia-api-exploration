/* The spot table: a WAI-ARIA grid, columns of hours under day headers, rows in groups that open
   and close, the labels, the day row and the time row kept in view while it scrolls. Tab enters it
   once; arrows move by a cell, Home and End to the row's ends, Page Up and Page Down by a day;
   Enter (or a click) sets the city clock to the column; Esc goes back to the header. Now is a
   sodium rule; the clock's moment, a sodium outline round its column. */
import { ChevronRightIcon } from "lucide-react"
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react"

import { cellLook } from "@/components/forecast/spot/cells"
import { Collapsible, CollapsibleTrigger } from "@/components/ui/collapsible"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Skeleton } from "@/components/ui/skeleton"
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { setAt, useClock } from "@/lib/clock"
import { setGroupOpen, setLastRow, useSpotChoices } from "@/lib/forecast/spot/store"
import {
  COL_W, COL_W_WIDE, GROUPS, LABEL_W, LABEL_W_PHONE, ROW_H, cellSpoken, columnAt, columnLine, dayStarts, defaultOpen, hourOf,
  lefts, move, rowsFor, widthOf, xOf, type GridRow, type GroupId, type Pos, type RowDef, type WindUnit,
} from "@/lib/forecast/spot/table"
import { useForecast } from "@/lib/forecast/store"
import type { SpotForecast } from "@/lib/forecast/spot/types"
import { cn } from "@/lib/utils"

const DAY_H = 34
const TIME_H = 22
const GROUP_H = 26
const MAX_H = 560

function reducedMotion() {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches
}

// `wide`: the wide view's narrower columns, and as tall as `maxH` allows.
export function SpotTable({ spot, phone, onEscape, wide = false, maxH = MAX_H }: {
  spot: SpotForecast; phone: boolean; onEscape?: () => void; wide?: boolean; maxH?: number
}) {
  const unit = useForecast((s) => s.speedUnit)
  const cb = useForecast((s) => s.colourBlind)
  const W = wide ? COL_W_WIDE : COL_W
  const opened = useSpotChoices((s) => s.open)
  const follow = useSpotChoices((s) => s.follow)
  const clockAt = useClock((s) => s.at)
  const now = useClock((s) => s.now)
  const viewport = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLTableElement>(null)
  const [pos, setPos] = useState<Pos>({ r: 1, c: 0 })
  const [hover, setHover] = useState<number | null>(null)
  const [focused, setFocused] = useState(false)

  const open = useMemo(() => ({ ...defaultOpen(phone), ...opened }), [phone, opened])
  const LW = phone ? LABEL_W_PHONE : LABEL_W
  const rows = useMemo(() => rowsFor(spot, unit), [spot, unit])
  const grid: GridRow[] = useMemo(() => {
    const out: GridRow[] = []
    for (const g of GROUPS) {
      const mine = rows.filter((r) => r.group === g.id)
      if (!mine.length) continue
      out.push({ kind: "group", group: g.id })
      if (open[g.id]) for (const row of mine) out.push({ kind: "row", row })
    }
    return out
  }, [rows, open])
  const cols = spot.columns
  const starts = useMemo(() => dayStarts(cols), [cols])
  const ls = useMemo(() => lefts(cols, W), [cols, W])
  const total = cols.reduce((s, c) => s + widthOf(c, W), 0)
  const clockCol = clockAt === null ? null : columnAt(cols, clockAt)
  const nowX = xOf(cols, now, W)
  const safe = { r: Math.min(pos.r, grid.length - 1), c: Math.min(pos.c, cols.length - 1) }
  const height = DAY_H + TIME_H + grid.reduce((h, g) => h + (g.kind === "group" ? GROUP_H : ROW_H), 0) + 12

  const focusCell = useCallback((p: Pos) => {
    const el = gridRef.current?.querySelector<HTMLElement>(`[data-pos="${p.r}:${grid[p.r]?.kind === "group" ? "g" : p.c}"]`)
    el?.focus({ preventScroll: true })
    el?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: reducedMotion() ? "auto" : "smooth" })
  }, [grid])

  // Following the clock: the moment's column scrolled into view as the clock moves.
  useEffect(() => {
    if (!follow || clockCol === null || !viewport.current) return
    const v = viewport.current
    const x = LW + ls[clockCol]
    const w = widthOf(cols[clockCol], W)
    if (x < v.scrollLeft + LW || x + w > v.scrollLeft + v.clientWidth) {
      v.scrollTo({ left: Math.max(0, x - LW - 2 * W[3]), behavior: reducedMotion() ? "auto" : "smooth" })
    }
  }, [follow, clockCol, ls, cols, LW, W])

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault()
      e.stopPropagation() // back to the table's header, not out of the inspector
      onEscape?.()
      return
    }
    const here = grid[safe.r]
    if ((e.key === "Enter" || e.key === " ") && here?.kind === "row") {
      e.preventDefault()
      setAt(cols[safe.c].ms)
      return
    }
    const next = move(safe, e.key, e.ctrlKey || e.metaKey, grid, cols.length, starts)
    if (!next) return
    e.preventDefault()
    setPos(next)
    focusCell(next)
  }

  const shown = hover ?? (focused ? safe.c : null)
  const tabbable = (r: number, c: number | "g") => (safe.r === r && (c === "g" || safe.c === c) ? 0 : -1)

  return (
    <div className="flex flex-col gap-1.5">
      <ScrollArea
        className="w-full rounded-md border border-line [&_[data-slot=scroll-area-viewport]]:snap-x [&_[data-slot=scroll-area-viewport]]:snap-proximity"
        style={{ height: Math.min(maxH, height) }}
        viewport={{ ref: viewport, tabIndex: -1, style: { scrollPaddingLeft: LW } }}
      >
        <div className="relative" style={{ width: LW + total }} onPointerLeave={() => setHover(null)}>
          <table
            ref={gridRef} role="grid" aria-label={`Forecast for ${spot.name}, ${spot.model.label}`}
            aria-rowcount={grid.length + 2} aria-colcount={cols.length + 1} onKeyDown={onKey}
            onFocus={() => setFocused(true)} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setFocused(false) }}
            className="w-max table-fixed border-separate border-spacing-0 font-readout text-[12.5px]"
          >
            <colgroup>
              <col style={{ width: LW }} />
              {cols.map((c) => <col key={c.ms} style={{ width: widthOf(c, W) }} />)}
            </colgroup>
            <TableHeader className="[&_tr]:border-0">
              <TableRow role="row" className="border-0 hover:bg-transparent">
                <TableHead role="columnheader" className="sticky top-0 left-0 z-30 h-[34px] bg-console px-2 text-[11.5px] font-normal text-muted-foreground">
                  {spot.step === 1 ? "Hourly" : "Every 3 h"}
                </TableHead>
                {spot.days.map((d) => {
                  const first = cols.findIndex((c) => c.day === d.date)
                  return (
                    <TableHead
                      key={d.date} role="columnheader" colSpan={d.columns} aria-colindex={first + 2}
                      className="sticky top-0 z-20 h-[34px] snap-start border-l border-line bg-console px-0 align-top font-normal"
                    >
                      <span className="sticky inline-flex max-w-full flex-col overflow-hidden px-1.5 pt-1 leading-tight" style={{ left: LW }}>
                        <span className="truncate text-[12.5px] font-semibold text-foreground">{d.label}</span>
                        <span className="truncate text-[10.5px] text-muted-foreground">{d.sunrise} to {d.sunset}</span>
                      </span>
                    </TableHead>
                  )
                })}
              </TableRow>
              <TableRow role="row" className="border-0 hover:bg-transparent">
                <TableHead role="columnheader" className="sticky top-[34px] left-0 z-30 h-[22px] border-b border-line bg-console px-2 text-[11.5px] font-normal text-muted-foreground">
                  Hour
                </TableHead>
                {cols.map((c, i) => (
                  <TableHead
                    key={c.ms} role="columnheader" aria-label={`${c.t.slice(0, 10)} ${c.t.slice(11, 16)}`}
                    className={cn("sticky top-[34px] z-20 h-[22px] border-b border-line px-0 text-center text-[11.5px] font-normal text-muted-foreground",
                      c.night ? "bg-night" : "bg-console", starts.includes(i) && "border-l")}
                  >
                    {hourOf(c.t)}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            {GROUPS.map((g) => {
              const mine = rows.filter((r) => r.group === g.id)
              if (!mine.length) return null
              const gi = grid.findIndex((x) => x.kind === "group" && x.group === g.id)
              const isOpen = !!open[g.id]
              return (
                <Collapsible key={g.id} open={isOpen} onOpenChange={(o) => setGroupOpen(g.id, o)} render={<TableBody className="[&_tr:last-child]:border-0" />}>
                  <TableRow role="row" className="border-0 hover:bg-transparent">
                    <TableHead role="rowheader" colSpan={cols.length + 1} className="h-[26px] border-b border-line bg-console p-0">
                      <CollapsibleTrigger
                        data-pos={`${gi}:g`} tabIndex={tabbable(gi, "g")} onFocus={() => setPos((p) => ({ r: gi, c: p.c }))}
                        aria-controls={mine.map((row) => rowId(spot.id, row)).join(" ")}
                        className="sticky left-0 flex h-[26px] items-center gap-1 rounded-sm px-2 text-[12px] font-medium text-foreground outline-none hover:text-sodium focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <ChevronRightIcon aria-hidden="true" className={cn("size-3.5 transition-transform motion-reduce:transition-none", isOpen && "rotate-90")} />
                        {g.label}
                      </CollapsibleTrigger>
                    </TableHead>
                  </TableRow>
                  {isOpen && mine.map((row) => {
                    const ri = grid.findIndex((x) => x.kind === "row" && x.row.key === row.key)
                    return (
                      <TableRow key={row.key} id={rowId(spot.id, row)} role="row" className="border-0 hover:bg-transparent">
                        <TableHead role="rowheader" scope="row" className="sticky left-0 z-10 h-7 border-b border-line/60 bg-console px-2 text-left text-[11.5px] font-normal">
                          <span className={cn("block truncate", row.key === "feels" || row.key === "chance" ? "text-muted-foreground" : "text-foreground/90")}>
                            {phone ? row.short : row.label}
                            {row.unit && <span className="text-muted-foreground"> {row.unit}</span>}
                          </span>
                        </TableHead>
                        {cols.map((c, i) => (
                          <Cell key={c.ms} row={row} spot={spot} i={i} unit={unit} cb={cb} ri={ri} tab={tabbable(ri, i)}
                            dayEdge={starts.includes(i)} onHover={(k) => { setHover(k); setLastRow(row.key) }}
                            onPick={(p) => { setPos(p); setAt(c.ms) }} onFocusCell={(p) => { setPos(p); setLastRow(row.key) }} />
                        ))}
                      </TableRow>
                    )
                  })}
                </Collapsible>
              )
            })}
          </table>
          {nowX !== null && (
            <div aria-hidden="true" className="pointer-events-none absolute bottom-0 z-[25] w-0.5 bg-sodium" style={{ left: LW + nowX - 1, top: DAY_H }}>
              <span className="absolute -top-0.5 left-1/2 -translate-x-1/2 rounded-sm bg-sodium px-1 text-[10px] leading-[14px] font-semibold text-night">Now</span>
            </div>
          )}
          {clockCol !== null && (
            <div aria-hidden="true" className="pointer-events-none absolute bottom-0 z-[24] rounded-[3px] ring-2 ring-sodium ring-inset"
              style={{ left: LW + ls[clockCol], width: widthOf(cols[clockCol], W), top: DAY_H }} />
          )}
        </div>
      </ScrollArea>
      <p className="min-h-[18px] truncate text-[12px] text-muted-foreground" aria-hidden="true">
        {shown !== null && cols[shown] ? columnLine(spot, shown, unit) : clockCol !== null ? `Clock: ${columnLine(spot, clockCol, unit)}` : "Enter or a click on a column moves the city clock there"}
      </p>
    </div>
  )
}

function rowId(spotId: string, row: RowDef) {
  return `${spotId}-${row.key}`
}

type CellProps = {
  row: RowDef; spot: SpotForecast; i: number; unit: WindUnit; cb: boolean; ri: number; tab: number
  dayEdge: boolean; onHover: (i: number) => void; onPick: (p: Pos) => void; onFocusCell: (p: Pos) => void
}

function Cell({ row, spot, i, unit, cb, ri, tab, dayEdge, onHover, onPick, onFocusCell }: CellProps) {
  const look = cellLook(row, spot, i, unit, cb)
  const night = spot.columns[i].night && !look.style.background
  return (
    <TableCell
      role="gridcell" data-pos={`${ri}:${i}`} tabIndex={tab} aria-label={cellSpoken(row, spot, i, unit)}
      onPointerEnter={() => onHover(i)} onClick={() => onPick({ r: ri, c: i })} onFocus={() => onFocusCell({ r: ri, c: i })}
      className={cn("relative h-7 cursor-pointer border-b border-line/40 p-0 text-center outline-none focus-visible:z-[26] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
        night && "bg-night/80", dayEdge && "border-l border-l-line")}
      style={look.style}
    >
      <span className={cn("relative flex h-full w-full items-center justify-center overflow-hidden whitespace-pre leading-none", look.className)}>
        {look.body}
      </span>
    </TableCell>
  )
}

// The table's frame while the forecast loads: the labels already there, the cells in grey.
export function SpotTableSkeleton({ phone }: { phone: boolean }) {
  const labels = [["Wind", ["Direction", "Wind", "Gusts"]], ["Air", ["Temperature", "Feels like"]], ["Sky", ["Sky", "Clouds", "Rain"]]] as const
  return (
    <div className="overflow-hidden rounded-md border border-line" aria-busy="true" aria-label="Loading the forecast">
      <div className="flex h-[56px] border-b border-line"><div style={{ width: LABEL_W }} /><Skeleton className="m-2 h-8 flex-1" /></div>
      {labels.map(([g, rs]) => (
        <Fragment key={g}>
          <div className="flex h-[26px] items-center border-b border-line px-2 text-[12px] font-medium">{g}</div>
          {(phone && g !== "Wind" ? [] : rs).map((r) => (
            <div key={r} className="flex h-7 items-center border-b border-line/40">
              <span className="shrink-0 truncate px-2 text-[11.5px] text-foreground/90" style={{ width: LABEL_W }}>{r}</span>
              <div className="flex flex-1 gap-1 pr-1">{Array.from({ length: 7 }, (_, k) => <Skeleton key={k} className="h-4 flex-1" />)}</div>
            </div>
          ))}
        </Fragment>
      ))}
    </div>
  )
}

export type { GroupId }
