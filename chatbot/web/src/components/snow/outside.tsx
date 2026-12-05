/* The snow on the Outside card: when snow falls anywhere on the island at the clock's moment, one
   line says where and above what height, the next how the twin knows (measured at a station, or
   modelled or forecast by a named model run), and two actions: Go there (Troodos with the ground
   raised, the flakes falling between the eye and the mountain) and, when the webcams answer, the
   nearest camera. A trial says it is one, with a way to end it. Nothing shows without snow. */
import { CameraIcon, MountainSnowIcon, SnowflakeIcon, XIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { inspectId } from "@/lib/inspector"
import { goToSnow } from "@/lib/snow/go"
import { snowLine } from "@/lib/snow/mask"
import { setSnowTrial, useSnow } from "@/lib/snow/store"
import { useWeatherMap } from "@/lib/weather/map"

export function SnowOutside() {
  const answer = useSnow((s) => s.answer)
  const trial = useSnow((s) => s.trial)
  const webcam = useSnow((s) => s.webcam)
  const weatherOn = useWeatherMap((s) => s.on)
  const line = snowLine(answer)
  return (
    // Polite: a reader hears the line when snow starts or stops, not on every moment.
    <div aria-live="polite" aria-atomic="true">
      {line && (
        <section aria-label="Snow on the island" className="flex flex-col gap-1.5 rounded-lg border border-line bg-muted/40 px-3 py-2.5">
          <p className="flex items-start gap-2 text-[13.5px] leading-snug font-medium">
            <SnowflakeIcon className="mt-0.5 size-4 shrink-0 text-snow" aria-hidden="true" />
            <span>{line.text}</span>
          </p>
          {line.basis && (
            <p className="pl-6 text-[12.5px] leading-snug text-muted-foreground">
              {trial ? "A trial to see the flakes, not the weather" : `${line.basis.charAt(0).toUpperCase()}${line.basis.slice(1)}`}
            </p>
          )}
          {!weatherOn && <p className="pl-6 text-[12.5px] text-muted-foreground">Weather on the map is off, so no flakes fall</p>}
          <div className="flex flex-wrap gap-1.5 pt-0.5 pl-6">
            <Button size="sm" variant="outline" onClick={() => goToSnow(answer)}>
              <MountainSnowIcon data-icon="inline-start" />
              Go there
            </Button>
            {webcam && (
              <Button size="sm" variant="outline" onClick={() => inspectId(webcam.id)}>
                <CameraIcon data-icon="inline-start" />
                See it on a webcam
              </Button>
            )}
            {trial && (
              <Button size="sm" variant="ghost" onClick={() => setSnowTrial(false)}>
                <XIcon data-icon="inline-start" />
                End the trial
              </Button>
            )}
          </div>
        </section>
      )}
    </div>
  )
}
