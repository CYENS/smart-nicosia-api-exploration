/* Inspector section for `stay` entities: compact top summary (thumbnail + rate + rating),
   booking options across partners, amenities, and room-level rate plans & cancellation policies. */
import { BedDoubleIcon, CheckIcon, ExternalLinkIcon, StarIcon } from "lucide-react"
import { useState } from "react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import type { Entity } from "@/lib/entities"
import { registerInspectorSection, type SectionProps } from "@/lib/registries/inspector-sections"

type StayDeal = {
  advertiser: string
  price_per_night: number | null
  price_total: number | null
  currency?: string
  url?: string | null
  badges?: string[]
}

type RatePlan = {
  name: string
  total_with_taxes: number | null
  avg_nightly_rate: number | null
  currency: string
  meal_plan?: string | null
  refundable?: boolean
  cancellation_policy?: string | null
}

type RoomOption = {
  name: string
  bed_type?: string | null
  max_occupancy?: number | null
  rate_plans?: RatePlan[]
}

type AccommodationData = {
  id: string
  name: string
  stars?: number | null
  review_score?: number | null
  review_count?: number | null
  image_url?: string | null
  photos?: string[]
  price_per_night?: number | null
  price_total?: number | null
  currency?: string
  best_advertiser?: string | null
  deal_url?: string | null
  badges?: string[]
  deals?: StayDeal[]
  amenities?: string[]
  check_in?: string | null
  check_out?: string | null
  nights?: number | null
  room_details?: {
    availability_status?: string
    check_in_time?: string | null
    check_out_time?: string | null
    rooms?: RoomOption[]
  } | null
}

function StayInspectorSection({ entity }: SectionProps) {
  const info = (entity as Entity & { accommodation?: AccommodationData }).accommodation
  const [imgBroken, setImgBroken] = useState(false)
  if (!info) return null

  const hero = info.photos?.[0] || info.image_url || null
  const currency = info.currency || "EUR"
  const deals = info.deals ?? []
  const rooms = info.room_details?.rooms ?? []

  return (
    <section aria-label="Accommodation rates and rooms" className="flex flex-col gap-3">
      <div className="flex items-center gap-3 rounded-xl border border-line bg-console/65 p-2.5">
        <div className="flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-line bg-raised sm:size-24">
          {hero && !imgBroken ? (
            <img
              src={hero}
              alt={info.name}
              onError={() => setImgBroken(true)}
              className="size-full object-cover"
            />
          ) : (
            <BedDoubleIcon className="size-6 text-muted-foreground" aria-hidden="true" />
          )}
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-1">
          {info.price_per_night != null && (
            <p className="font-readout text-[20px] leading-none font-semibold text-sodium tabular-nums sm:text-[22px]">
              {currency} {Math.round(info.price_per_night).toLocaleString("en-GB")}
              <span className="text-[12.5px] font-normal text-muted-foreground">/night</span>
            </p>
          )}
          {info.price_total != null && info.nights != null && (
            <p className="font-readout text-[12px] text-muted-foreground tabular-nums">
              {currency} {Math.round(info.price_total).toLocaleString("en-GB")} for {info.nights}{" "}
              {info.nights === 1 ? "night" : "nights"}
            </p>
          )}
          {info.review_score != null && (
            <p className="inline-flex flex-wrap items-center gap-1.5 text-[12.5px] text-foreground">
              <span className="inline-flex items-center gap-1 font-readout font-semibold tabular-nums">
                {info.stars ? <StarIcon className="size-3.5 fill-sodium text-sodium" aria-hidden="true" /> : null}
                {info.review_score.toFixed(1)}/10
              </span>
              {info.review_count != null && (
                <span className="text-muted-foreground">
                  ({info.review_count.toLocaleString("en-GB")} reviews)
                </span>
              )}
            </p>
          )}
          {info.check_in && info.check_out && (
            <p className="font-readout text-[11.5px] text-muted-foreground tabular-nums">
              {info.check_in} to {info.check_out}
            </p>
          )}
        </div>
      </div>

      {deals.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <h3 className="text-[12.5px] text-muted-foreground">Booking options</h3>
          <div className="flex flex-col gap-1.5">
            {deals.map((d, idx) => (
              <div
                key={`${d.advertiser}-${idx}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-raised/60 px-3 py-2"
              >
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-[13.5px] font-medium text-foreground">{d.advertiser}</span>
                  {d.badges && d.badges.length > 0 && (
                    <span className="inline-flex items-center gap-1 text-[11.5px] text-sodium">
                      <CheckIcon className="size-3" aria-hidden="true" />
                      {d.badges.join(", ")}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {d.price_per_night != null && (
                    <span className="font-readout text-[13.5px] font-semibold text-foreground tabular-nums">
                      {d.currency || currency} {Math.round(d.price_per_night).toLocaleString("en-GB")}/night
                    </span>
                  )}
                  {d.url && (
                    <Button
                      size="xs"
                      variant="outline"
                      nativeButton={false}
                      render={<a href={d.url} target="_blank" rel="noopener noreferrer" />}
                    >
                      Open
                      <ExternalLinkIcon data-icon="inline-end" />
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {info.amenities && info.amenities.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <h3 className="text-[12.5px] text-muted-foreground">Amenities</h3>
          <div className="flex flex-wrap gap-1.5">
            {info.amenities.map((a) => (
              <Badge key={a} variant="secondary" className="font-normal">
                {a}
              </Badge>
            ))}
          </div>
        </div>
      )}

      {rooms.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-[12.5px] text-muted-foreground">Room rates</h3>
            {(info.room_details?.check_in_time || info.room_details?.check_out_time) && (
              <span className="text-[12px] text-muted-foreground">
                Check-in {info.room_details?.check_in_time || "n/a"}, out {info.room_details?.check_out_time || "n/a"}
              </span>
            )}
          </div>
          <div className="flex flex-col gap-2">
            {rooms.map((rm, idx) => (
              <div key={`${rm.name}-${idx}`} className="rounded-lg border border-line bg-console/50 p-2.5">
                <p className="text-[13px] font-medium text-foreground">{rm.name}</p>
                {rm.bed_type && (
                  <p className="text-[12px] text-muted-foreground">Bed: {rm.bed_type}</p>
                )}
                {(rm.rate_plans ?? []).slice(0, 2).map((rp, rpi) => (
                  <div key={`${rp.name}-${rpi}`} className="mt-1.5 border-t border-line/60 pt-1.5 text-[12px]">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="text-foreground">{rp.name}</span>
                      {rp.avg_nightly_rate != null && (
                        <span className="font-readout font-semibold text-sodium tabular-nums">
                          {rp.currency} {Math.round(rp.avg_nightly_rate)}/night
                        </span>
                      )}
                    </div>
                    {rp.cancellation_policy && (
                      <p className="mt-0.5 text-[11.5px] text-muted-foreground">{rp.cancellation_policy}</p>
                    )}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  )
}

registerInspectorSection({
  id: "accommodation-detail",
  order: 12,
  kinds: ["stay"],
  Component: StayInspectorSection,
})
