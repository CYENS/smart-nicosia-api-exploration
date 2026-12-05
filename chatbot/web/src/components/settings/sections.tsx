/* The settings window's sections, each a list of rows: what a setting is and does on the left,
   its control on the right (stacked on a phone). Every setting here is kept on this device and
   is the same one the rest of the page uses: the base map and 3D view the Layers sheet switches,
   the weather and its rain, the alerts' notifications and the name an incident's history shows. */
import { MoonIcon, RotateCcwIcon, SunIcon, SunMoonIcon } from "lucide-react"
import { Fragment, useEffect, useId, useMemo, type ReactNode } from "react"

import { useCameraAngles, set3dView } from "@/components/shell/map-controls"
import { ShortcutList, useShortcutRows } from "@/components/shortcuts"
import { Button } from "@/components/ui/button"
import { Field, FieldContent, FieldDescription, FieldGroup, FieldLabel, FieldSeparator } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useClock } from "@/lib/clock"
import type { Basemap } from "@/lib/map/basemap"
import { nicosiaTime, setBasemapMode, useMapUi } from "@/lib/map/engine"
import { skyAt } from "@/lib/map/sky"
import { setSnowTrial, useSnow } from "@/lib/snow/store"
import { setName, useWatch } from "@/lib/watch/store"
import { setNotify, useNotify } from "@/lib/watch/stream"
import { RAIN_TUNING_RANGE, conditionsOf, type RainTuning } from "@/lib/weather/look"
import {
  isTuned, resetRainTuning, setFlashesOn, setRainTrial, setRainTuning, setSound, setWeatherOn, useWeatherMap, type RainTrial,
} from "@/lib/weather/map"

// -- one row -----------------------------------------------------------------------------------

// A setting: its name and what it does, then its control. `id` names the control's own id (a
// switch, an input) so the label points at it; `labelId` is for controls named by aria-labelledby
// (a toggle group, a slider).
export function Row({ label, description, id, labelId, disabled, children }: {
  label: string; description: ReactNode; id?: string; labelId?: string; disabled?: boolean; children: ReactNode
}) {
  return (
    <Field orientation="responsive" data-disabled={disabled || undefined} className="gap-x-6 gap-y-2.5">
      <FieldContent>
        <FieldLabel htmlFor={id} id={labelId}>{label}</FieldLabel>
        <FieldDescription aria-live="polite">{description}</FieldDescription>
      </FieldContent>
      {children}
    </Field>
  )
}

// Rows with a thin line between them.
export function Rows({ children }: { children: ReactNode[] }) {
  const rows = children.filter(Boolean)
  return (
    <FieldGroup className="gap-4">
      {rows.map((row, i) => (
        <Fragment key={i}>
          {i > 0 && <FieldSeparator />}
          {row}
        </Fragment>
      ))}
    </FieldGroup>
  )
}

// -- Map ---------------------------------------------------------------------------------------

export function MapSettings() {
  const mode = useMapUi((s) => s.basemapMode)
  const clockAt = useClock((s) => s.at)
  const skyNow = useMapUi((s) => s.skyNow)
  const sky = useMemo(() => (clockAt === null ? skyNow : skyAt(new Date(clockAt))), [clockAt, skyNow])
  const { pitch } = useCameraAngles()
  const baseId = useId()
  return (
    <Rows>
      {[
        <Row key="base" label="Base map" labelId={baseId} description={
          mode === "auto"
            ? `Follows the sun${clockAt === null ? "" : " at the clock's moment"}: ${sky.dark ? "night" : "day"} until ${nicosiaTime(sky.next.at)}`
            : mode === "night" ? "Night, whatever the time" : "Day, whatever the time"
        }>
          <ToggleGroup
            aria-labelledby={baseId}
            variant="outline"
            size="sm"
            spacing={0}
            value={[mode]}
            onValueChange={(v) => { if (v[0] && v[0] !== mode) setBasemapMode(v[0] as "auto" | Basemap) }}
          >
            <ToggleGroupItem value="auto"><SunMoonIcon />Auto</ToggleGroupItem>
            <ToggleGroupItem value="night"><MoonIcon />Night</ToggleGroupItem>
            <ToggleGroupItem value="day"><SunIcon />Day</ToggleGroupItem>
          </ToggleGroup>
        </Row>,
        <Row key="3d" label="3D buildings" id="settings-3d" description="Tilt the map so the buildings stand up">
          <Switch id="settings-3d" checked={pitch > 10} onCheckedChange={(on) => set3dView(on)} />
        </Row>,
      ]}
    </Rows>
  )
}

// -- Weather -----------------------------------------------------------------------------------

const SLIDERS: { key: keyof RainTuning; label: string; description: string }[] = [
  { key: "clarity", label: "Drop clarity", description: "How clearly each drop shows against the map" },
  { key: "amount", label: "Number of drops", description: "More or fewer drops for the same rain" },
  { key: "length", label: "Streak length", description: "How far each drop streaks as it falls" },
]

const percent = (v: number) => `${Math.round(v * 100)}%`

const TRIAL_HINTS: Record<RainTrial, string> = {
  light: "Light rain on the map while these settings are open",
  heavy: "Heavy rain on the map while these settings are open",
  storm: "A thunderstorm on the map while these settings are open",
}

export function WeatherSettings() {
  const on = useWeatherMap((s) => s.on)
  const word = useWeatherMap((s) => s.word)
  const trial = useWeatherMap((s) => s.trial)
  const tuned = useWeatherMap((s) => isTuned(s.tuning))
  const raining = useWeatherMap((s) => conditionsOf(s.weather).rain > 0.01)
  const flashes = useWeatherMap((s) => s.flashes)
  const still = useWeatherMap((s) => s.still)
  const sound = useWeatherMap((s) => s.sound.on)
  const past = useClock((s) => s.at !== null)
  const snowTrial = useSnow((s) => s.trial)
  const tryId = useId()
  // However the section closes (another section, Esc, the window closing), a rain trial ends.
  // The snow trial stays until it is switched back or ended from its line on the Outside card,
  // so Troodos can be visited with it; it is never remembered.
  useEffect(() => () => setRainTrial(null), [])
  const moment = past ? "at the clock's moment" : "now"
  const hint = !on
    ? "Turn on the weather to see the rain"
    : snowTrial
      ? "Snow over Troodos above 1,400 m (not Nicosia's weather). It stays when these settings close: end it here or on the Outside card"
      : trial
        ? TRIAL_HINTS[trial]
        : raining ? `The rain as it is ${moment}` : `No rain ${moment}: try light or heavy rain, or snow on Troodos, to see a change`
  const flashHint = still
    ? "Off while your device asks for less motion"
    : flashes
      ? "In a thunderstorm the sky lights up and bolts strike"
      : "Off: a thunderstorm shows its dark cloud and rain without flashing"
  return (
    <Rows>
      {[
        <Row key="on" label="Weather on the map" id="settings-weather" description={
          !on ? "Off: the map keeps a clear sky" : word ? `${word}, as ${past ? "it was at the clock's moment" : "it is outside now"}` : "Cloud, rain, mist and dust, as they are outside"
        }>
          <Switch id="settings-weather" checked={on} onCheckedChange={(v) => setWeatherOn(v)} />
        </Row>,
        <Row key="flashes" label="Lightning flashes" id="settings-flashes" description={flashHint} disabled={!on || still}>
          <Switch id="settings-flashes" checked={flashes && !still} disabled={!on || still} onCheckedChange={(v) => setFlashesOn(v)} />
        </Row>,
        <Row key="sound" label="Weather sounds" id="settings-sound" description={
          sound ? "Soft rain while it rains, and thunder after each flash in a storm" : "Off: the weather is silent"
        } disabled={!on}>
          <Switch id="settings-sound" checked={sound} disabled={!on} onCheckedChange={(v) => setSound({ on: v })} />
        </Row>,
        <VolumeRow key="volume" disabled={!on || !sound} />,
        <Row key="try" label="Try it with" labelId={tryId} description={hint} disabled={!on}>
          <ToggleGroup
            aria-labelledby={tryId}
            variant="outline"
            size="sm"
            spacing={0}
            disabled={!on}
            className="flex-wrap"
            value={[snowTrial ? "snow" : trial ?? "actual"]}
            onValueChange={(v) => {
              const pick = v[0]
              if (!pick) return
              setSnowTrial(pick === "snow")
              setRainTrial(pick === "actual" || pick === "snow" ? null : (pick as RainTrial))
            }}
          >
            <ToggleGroupItem value="actual">Actual</ToggleGroupItem>
            <ToggleGroupItem value="light">Light rain</ToggleGroupItem>
            <ToggleGroupItem value="heavy">Heavy rain</ToggleGroupItem>
            <ToggleGroupItem value="storm">Storm</ToggleGroupItem>
            <ToggleGroupItem value="snow">Snow on Troodos</ToggleGroupItem>
          </ToggleGroup>
        </Row>,
        ...SLIDERS.map((s) => <TuningRow key={s.key} which={s.key} label={s.label} description={s.description} disabled={!on} />),
        <Row key="reset" label="Default look" description={tuned ? "Put the rain back as it is made" : "The rain is as it is made"} disabled={!on}>
          {/* Still focusable once it has reset, so the keyboard stays here rather than falling to the page. */}
          <Button variant="outline" size="sm" className="aria-disabled:opacity-50 aria-disabled:hover:bg-transparent" disabled={!tuned} focusableWhenDisabled onClick={resetRainTuning}>
            <RotateCcwIcon data-icon="inline-start" />
            Reset
          </Button>
        </Row>,
      ]}
    </Rows>
  )
}

// How loud the weather's sounds are, the same slider as the rain's settings.
function VolumeRow({ disabled }: { disabled: boolean }) {
  const id = useId()
  const value = useWeatherMap((s) => s.sound.volume)
  return (
    <Row label="Volume" labelId={id} description="How loud the rain and the thunder are" disabled={disabled}>
      <div className="flex items-center gap-3 @md/field-group:min-w-56">
        <Slider
          aria-labelledby={id}
          disabled={disabled}
          min={0.05}
          max={1}
          step={0.05}
          largeStep={0.25}
          format={{ style: "percent", maximumFractionDigits: 0 }}
          value={[value]}
          onValueChange={(v) => {
            const n = Array.isArray(v) ? v[0] : v
            if (typeof n === "number") setSound({ volume: n })
          }}
        />
        <span aria-hidden="true" className="w-10 shrink-0 text-right font-readout text-[13px] text-muted-foreground tabular-nums">{percent(value)}</span>
      </div>
    </Row>
  )
}

// A setting with shadcn's slider and its value. Arrows step 5%, Page Up and Down 25%, Home and End
// go to the ends; the thumb says its value as a percentage.
function TuningRow({ which, label, description, disabled }: { which: keyof RainTuning; label: string; description: string; disabled: boolean }) {
  const id = useId()
  const value = useWeatherMap((s) => s.tuning[which])
  const range = RAIN_TUNING_RANGE[which]
  return (
    <Row label={label} labelId={id} description={description} disabled={disabled}>
      <div className="flex items-center gap-3 @md/field-group:min-w-56">
        <Slider
          aria-labelledby={id}
          disabled={disabled}
          min={range.min}
          max={range.max}
          step={0.05}
          largeStep={0.25}
          format={{ style: "percent", maximumFractionDigits: 0 }}
          value={[value]}
          onValueChange={(v) => {
            const n = Array.isArray(v) ? v[0] : v
            if (typeof n === "number") setRainTuning({ [which]: n })
          }}
        />
        <span aria-hidden="true" className="w-10 shrink-0 text-right font-readout text-[13px] text-muted-foreground tabular-nums">{percent(value)}</span>
      </div>
    </Row>
  )
}

// -- Alerts ------------------------------------------------------------------------------------

export function AlertSettings() {
  const notify = useNotify()
  const name = useWatch((s) => s.name)
  return (
    <Rows>
      {[
        <Row key="notify" label="Browser notifications" id="settings-notify" description={
          !notify.supported
            ? "This browser can't show notifications"
            : notify.denied
              ? "The browser blocks them for this site; allow them in its site settings"
              : "Incidents and your watches, while this page is in the background"
        }>
          <Switch id="settings-notify" checked={notify.on} disabled={!notify.supported || notify.denied} onCheckedChange={(on) => void setNotify(on)} />
        </Row>,
        <Row key="name" label="Your name" id="settings-name" description="Shown in an incident's history beside what you do on it (optional)">
          <Input id="settings-name" value={name} maxLength={60} placeholder="For example, Maria at the control room" autoComplete="name"
            className="@md/field-group:w-60" onChange={(e) => setName(e.target.value)} />
        </Row>,
      ]}
    </Rows>
  )
}

// -- Keyboard ----------------------------------------------------------------------------------

export function KeyboardSettings() {
  const rows = useShortcutRows()
  return (
    <div className="flex flex-col gap-4">
      <p className="text-[13px] text-muted-foreground">Everything on the page also works with Tab, Enter and the arrow keys.</p>
      <ShortcutList rows={rows} />
    </div>
  )
}
