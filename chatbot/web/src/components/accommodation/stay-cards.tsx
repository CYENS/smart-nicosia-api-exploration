/* Interactive stay cards rendered inline below a search_accommodation answer.
   Supports client-side sort (Recommended, Cheapest, Top rated), expanding beyond the top 5,
   inspecting any stay on the map, and opening competing partner deals (Booking.com, Airbnb,
   Agoda, direct hotel). */
import { BedDoubleIcon, ExternalLinkIcon, MapPinIcon, StarIcon } from "lucide-react"
import { useMemo, useState } from "react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { inspect } from "@/lib/inspector"
import { registerTurnCard, type TurnCardProps } from "@/lib/registries/turn-cards"
import { cn } from "@/lib/utils"

type Deal = {
  advertiser: string
  price_per_night: number | null
  price_total: number | null
  url?: string | null
}

type StayCardData = {
  id: string
  name: string
  property_type?: string | null
  stars?: number | null
  review_score?: number | null
  review_count?: number | null
  price_per_night?: number | null
  price_total?: number | null
  currency?: string
  best_advertiser?: string | null
  deal_url?: string | null
  badges?: string[]
  deals?: Deal[]
  amenities?: string[]
  image_url?: string | null
  area?: string | null
  distance_m?: number | null
  lat?: number | null
  lon?: number | null
}

type SortKey = "recommended" | "price" | "rating"

function formatPrice(val: number | null | undefined, currency: string) {
  if (val === null || val === undefined) return null
  return `${currency} ${Math.round(val).toLocaleString("en-GB")}`
}

function StayRow({ stay, currency }: { stay: StayCardData; currency: string }) {
  const [imgBroken, setImgBroken] = useState(false)
  const nightly = formatPrice(stay.price_per_night, stay.currency || currency)
  const total = formatPrice(stay.price_total, stay.currency || currency)
  const canInspect = stay.lat != null && stay.lon != null
  const primaryDeal = stay.deal_url || stay.deals?.find((d) => d.url)?.url || null
  const advertisers = (stay.deals ?? [])
    .map((d) => d.advertiser)
    .filter((v, i, arr) => v && arr.indexOf(v) === i)
    .slice(0, 3)

  return (
    <article
      className="flex flex-col gap-2.5 rounded-xl border border-line bg-console/75 p-3 transition-colors hover:border-line/90"
    >
      <div className="flex items-start gap-3">
        <div className="relative flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-line bg-raised">
          {stay.image_url && !imgBroken ? (
            <img
              src={stay.image_url}
              alt={stay.name}
              loading="lazy"
              onError={() => setImgBroken(true)}
              className="size-full object-cover"
            />
          ) : (
            <BedDoubleIcon className="size-5 text-muted-foreground" aria-hidden="true" />
          )}
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-start justify-between gap-x-2 gap-y-1">
            <button
              type="button"
              onClick={() =>
                inspect(
                  { id: stay.id, at: canInspect ? [stay.lon!, stay.lat!] : undefined },
                  { fly: canInspect, focus: true },
                )
              }
              className="text-left text-[14px] leading-snug font-semibold text-foreground underline-offset-3 hover:underline focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
            >
              {stay.name}
            </button>
            {nightly && (
              <div className="shrink-0 text-right">
                <p className="font-readout text-[15px] leading-none font-semibold text-sodium tabular-nums">
                  {nightly}
                  <span className="text-[11.5px] font-normal text-muted-foreground">/night</span>
                </p>
                {total && (
                  <p className="mt-0.5 font-readout text-[11.5px] text-muted-foreground tabular-nums">
                    {total} total
                  </p>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[12px] text-muted-foreground">
            {stay.stars != null && stay.stars > 0 && (
              <span className="inline-flex items-center gap-0.5 text-foreground/90">
                <StarIcon className="size-3 fill-sodium text-sodium" aria-hidden="true" />
                {stay.stars}-star
              </span>
            )}
            {stay.review_score != null && (
              <span className="font-readout tabular-nums text-foreground">
                {stay.review_score.toFixed(1)}/10
                {stay.review_count != null && (
                  <span className="text-muted-foreground"> ({stay.review_count.toLocaleString("en-GB")})</span>
                )}
              </span>
            )}
            {stay.distance_m != null && (
              <span className="font-readout tabular-nums">
                {stay.distance_m < 1000
                  ? `${stay.distance_m} m away`
                  : `${(stay.distance_m / 1000).toFixed(1)} km away`}
              </span>
            )}
          </div>

          {(stay.badges?.length || advertisers.length) ? (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {advertisers.map((adv) => (
                <Badge key={adv} variant="secondary" className="h-5 px-2 text-[11px] font-normal">
                  {adv}
                </Badge>
              ))}
              {(stay.badges ?? []).slice(0, 2).map((b) => (
                <Badge key={b} variant="outline" className="h-5 border-sodium/35 px-2 text-[11px] font-normal text-sodium">
                  {b}
                </Badge>
              ))}
            </div>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            size="xs"
            variant="ghost"
            onClick={() =>
              inspect(
                { id: stay.id, at: canInspect ? [stay.lon!, stay.lat!] : undefined },
                { fly: canInspect, focus: true },
              )
            }
          >
            <MapPinIcon data-icon="inline-start" />
            {canInspect ? "On map & details" : "Details"}
          </Button>
          {primaryDeal && (
            <Button
              size="xs"
              variant="outline"
              nativeButton={false}
              render={<a href={primaryDeal} target="_blank" rel="noopener noreferrer" />}
            >
              View deal{stay.best_advertiser ? ` on ${stay.best_advertiser}` : ""}
              <ExternalLinkIcon data-icon="inline-end" />
            </Button>
          )}
        </div>
        <span className="font-readout text-[11.5px] text-muted-foreground">{stay.id}</span>
      </div>
    </article>
  )
}

export function AccommodationTurnCard({ data }: TurnCardProps) {
  const stays = useMemo(
    () => (Array.isArray(data.stays) ? (data.stays as StayCardData[]) : []),
    [data.stays],
  )
  const [sort, setSort] = useState<SortKey>("recommended")
  const [expanded, setExpanded] = useState(false)

  const sorted = useMemo(() => {
    const list = [...stays]
    if (sort === "price") {
      list.sort((a, b) => (a.price_per_night ?? 1e9) - (b.price_per_night ?? 1e9))
    } else if (sort === "rating") {
      list.sort((a, b) => (b.review_score ?? 0) - (a.review_score ?? 0))
    }
    return list
  }, [stays, sort])

  if (!stays.length) return null

  const destination = String(data.destination ?? "Nicosia")
  const checkIn = String(data.check_in ?? "")
  const checkOut = String(data.check_out ?? "")
  const nights = Number(data.nights ?? 2)
  const currency = String(data.currency ?? "EUR")
  const datesAssumed = Boolean(data.dates_assumed)
  const visible = expanded ? sorted : sorted.slice(0, 5)
  const remaining = sorted.length - visible.length

  return (
    <section
      aria-label={`Accommodation in ${destination}`}
      className="flex flex-col gap-2.5 rounded-xl border border-line bg-raised/55 p-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate text-[13.5px] font-semibold text-foreground">{destination}</h3>
            {datesAssumed && (
              <Badge variant="outline" className="h-5 px-2 text-[11px] text-muted-foreground">
                Sample dates
              </Badge>
            )}
          </div>
          {checkIn && checkOut && (
            <p className="font-readout text-[12px] text-muted-foreground tabular-nums">
              {checkIn} to {checkOut} ({nights} {nights === 1 ? "night" : "nights"})
            </p>
          )}
        </div>

        <ToggleGroup
          value={[sort]}
          onValueChange={(next) => {
            const val = next[next.length - 1] as SortKey | undefined
            if (val) setSort(val)
          }}
          variant="outline"
          size="sm"
          aria-label="Sort accommodation"
        >
          <ToggleGroupItem value="recommended" className="h-7 px-2 text-[12px]">
            Best
          </ToggleGroupItem>
          <ToggleGroupItem value="price" className="h-7 px-2 text-[12px]">
            Price
          </ToggleGroupItem>
          <ToggleGroupItem value="rating" className="h-7 px-2 text-[12px]">
            Rating
          </ToggleGroupItem>
        </ToggleGroup>
      </div>

      <div className="flex flex-col gap-2">
        {visible.map((stay) => (
          <StayRow key={stay.id} stay={stay} currency={currency} />
        ))}
      </div>

      {sorted.length > 5 && (
        <Button
          size="sm"
          variant="ghost"
          className={cn("w-full justify-center text-[12.5px]")}
          onClick={() => setExpanded((e) => !e)}
        >
          {expanded ? "Show fewer stays" : `Show ${remaining} more ${remaining === 1 ? "stay" : "stays"}`}
        </Button>
      )}
    </section>
  )
}

registerTurnCard("accommodation_results", AccommodationTurnCard)
