/* A parking bay as the map draws it (lib/map/bays.ts), for the legends and the settings: the
   chosen symbol unless `symbol` names another, at its own proportions. */
import { baySize, bayUrl, useBaySymbol, type BayState, type BaySymbol } from "@/lib/map/bays"

export function BayIcon({ state, symbol, scale = 0.72 }: { state: BayState; symbol?: BaySymbol; scale?: number }) {
  const chosen = useBaySymbol((s) => s.symbol)
  const sym = symbol ?? chosen
  const [w, h] = baySize(sym, state)
  return <img src={bayUrl(state, sym)} width={w * scale} height={h * scale} alt="" aria-hidden="true" className="shrink-0" />
}
