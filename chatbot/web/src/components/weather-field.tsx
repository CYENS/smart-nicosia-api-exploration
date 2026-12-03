/* "Weather on the map", in the Layers sheet's Map section: the switch, what the map shows with it
   on (the same word as the now line), at the clock's moment, and while it is on a speaker that
   turns the weather's sounds on and off, and a cog that opens the settings at their Weather
   section (the rain's look, the lightning, the sound's volume, and weather to try them on). */
import { SettingsIcon, Volume2Icon, VolumeOffIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Switch } from "@/components/ui/switch"
import { Toggle } from "@/components/ui/toggle"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { useClock } from "@/lib/clock"
import { openSettings } from "@/lib/settings"
import { isTuned, setSound, setWeatherOn, useWeatherMap } from "@/lib/weather/map"

export function WeatherField() {
  const on = useWeatherMap((s) => s.on)
  const word = useWeatherMap((s) => s.word)
  const past = useClock((s) => s.at !== null)
  const said = !on
    ? "Off: the map keeps a clear sky"
    : word
      ? `${word}, as ${past ? "it was at the clock's moment" : "it is outside now"}`
      : "Cloud, rain, mist and dust, as they are outside"
  return (
    <Field orientation="horizontal">
      <FieldContent>
        <FieldLabel htmlFor="ls-weather">Weather on the map</FieldLabel>
        <FieldDescription aria-live="polite">{said}</FieldDescription>
      </FieldContent>
      {on && <WeatherSoundToggle />}
      {on && <WeatherSettingsButton />}
      <Switch id="ls-weather" checked={on} onCheckedChange={(v) => setWeatherOn(v)} />
    </Field>
  )
}

// The rain and the thunder to hear, or not: pressed (sodium) while they play.
function WeatherSoundToggle() {
  const sound = useWeatherMap((s) => s.sound.on)
  return (
    <Tooltip>
      <TooltipTrigger
        render={<Toggle size="sm" aria-label="Weather sounds" pressed={sound} onPressedChange={(v) => setSound({ on: v })} />}
      >
        {sound ? <Volume2Icon /> : <VolumeOffIcon />}
      </TooltipTrigger>
      <TooltipContent>{sound ? "Weather sounds on" : "Weather sounds off"}</TooltipContent>
    </Tooltip>
  )
}

function WeatherSettingsButton() {
  const tuned = useWeatherMap((s) => isTuned(s.tuning))
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            className="relative"
            aria-label={tuned ? "Weather settings, rain changed" : "Weather settings"}
            aria-haspopup="dialog"
            onClick={(e) => openSettings("weather", e.currentTarget)}
          />
        }
      >
        <SettingsIcon />
        {/* The rain changed from the look as it is made: a sodium dot, so it isn't forgotten. */}
        {tuned && <span aria-hidden="true" className="absolute top-1 right-1 size-1.5 rounded-full bg-sodium" />}
      </TooltipTrigger>
      <TooltipContent>Weather settings</TooltipContent>
    </Tooltip>
  )
}
