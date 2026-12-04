/* Weather forecasting on /admin: choose which forecasting service powers future moments on the
   city clock (free keyless models or API-keyed commercial services), set the forecast horizon,
   and test live responses. */
import { CheckCircle2Icon, CloudSunIcon, ExternalLinkIcon, FlaskConicalIcon, TriangleAlertIcon } from "lucide-react"
import { Fragment, useEffect, useId } from "react"
import { toast } from "sonner"

import { Dot } from "@/components/admin/job-row"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemSeparator, ItemTitle } from "@/components/ui/item"
import { Spinner } from "@/components/ui/spinner"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { ago, number } from "@/lib/collectors"
import { cn } from "@/lib/utils"
import {
  changeWeatherAdmin, loadWeatherAdmin, testWeatherProvider, useWeatherAdmin,
  type WeatherAdminReport, type WeatherForecastConfig, type WeatherProviderSpec,
} from "@/lib/weather/admin"

const HORIZONS = [2, 5, 7, 10, 16]

function tierBadge(tier: WeatherProviderSpec["tier"]) {
  if (tier === "free") return <Badge variant="secondary">Free</Badge>
  if (tier === "freemium") return <Badge variant="outline">Freemium</Badge>
  return <Badge variant="outline" className="border-sodium/40 text-sodium">Paid</Badge>
}

async function apply(patch: Partial<WeatherForecastConfig>, done: string) {
  const problem = await changeWeatherAdmin(patch)
  if (problem) toast.error(problem)
  else toast.success(done)
}

export function WeatherForecastSection({ unlocked }: { unlocked: boolean }) {
  const { report, error } = useWeatherAdmin()
  useEffect(() => { void loadWeatherAdmin() }, [unlocked])

  return (
    <section aria-labelledby="forecast-title" className="flex flex-col gap-3">
      <h2 id="forecast-title" className="flex items-center gap-2 font-medium">
        <CloudSunIcon className="size-4 text-forecast" aria-hidden="true" />
        Weather forecasting
      </h2>
      <p className="max-w-2xl text-sm text-muted-foreground">
        Choose the forecast service and horizon used when you scrub the city clock into the future.
        Changes apply immediately without restarting the server.
      </p>
      {!report ? (
        error ? (
          <Alert variant="destructive">
            <TriangleAlertIcon />
            <AlertTitle>Weather forecast settings couldn't be read</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner />
            Reading weather forecast services
          </p>
        )
      ) : (
        <ForecastBody r={report} />
      )}
    </section>
  )
}

function ForecastBody({ r }: { r: WeatherAdminReport }) {
  const locked = !r.admin.unlocked
  const saving = useWeatherAdmin((s) => s.saving)
  const testing = useWeatherAdmin((s) => s.testing)
  const testResult = useWeatherAdmin((s) => s.testResult)
  const horizonId = useId()
  const active = r.providers.find((p) => p.active) ?? r.providers[0]
  const freeProviders = r.providers.filter((p) => !p.requires_key)
  const paidProviders = r.providers.filter((p) => p.requires_key)
  const statusTone = r.status.ok === true ? "live" : r.status.ok === false ? "error" : "idle"

  async function runTest() {
    const res = await testWeatherProvider(active.id)
    if (res?.ok) toast.success(`${active.short} returned ${number(res.hours_count ?? 0)} forecast hours`)
    else if (res) toast.error(res.error ?? `${active.short} test failed`)
  }

  return (
    <div className="flex flex-col gap-4">
      <Card className="border-forecast/35">
        <CardHeader>
          <CardDescription>Active forecast service</CardDescription>
          <CardTitle className="flex flex-wrap items-center gap-2">
            <Dot tone={statusTone} />
            <span>{active.name}</span>
            {tierBadge(active.tier)}
          </CardTitle>
          <CardAction>
            <Button
              variant="outline"
              size="sm"
              disabled={locked || testing}
              onClick={() => void runTest()}
            >
              {testing ? <Spinner data-icon="inline-start" /> : <FlaskConicalIcon data-icon="inline-start" />}
              {testing ? "Testing" : "Test source"}
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">
            {active.description} {active.resolution}. Updates {active.update_cycle.toLowerCase()}.
          </p>

          <Field data-disabled={locked || saving || undefined}>
            <FieldLabel id={horizonId}>Future horizon on the city clock</FieldLabel>
            <ToggleGroup
              aria-labelledby={horizonId}
              variant="outline"
              size="sm"
              spacing={0}
              className="flex-wrap"
              value={[String(r.config.horizon_days)]}
              onValueChange={(v) => {
                if (v[0] && Number(v[0]) !== r.config.horizon_days) {
                  void apply({ horizon_days: Number(v[0]) }, `Forecast horizon set to ${v[0]} days`)
                }
              }}
            >
              {HORIZONS.map((d) => (
                <ToggleGroupItem
                  key={d}
                  value={String(d)}
                  disabled={locked || saving || d > active.horizon_days}
                >
                  <span className="font-readout">{d} days</span>
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <FieldDescription>
              {active.name} provides forecasts up to {active.horizon_days} days ahead. {active.commercial}.
            </FieldDescription>
          </Field>

          {r.status.fetched_at && (
            <p className="font-readout text-xs text-muted-foreground">
              {r.status.ok
                ? `Last fetched ${ago(r.status.fetched_at)}: ${number(r.status.hours_count)} steps (${r.status.from ?? ""} to ${r.status.to ?? ""}).`
                : `Last fetch ${ago(r.status.fetched_at)} failed: ${r.status.error ?? "unknown error"}.`}
            </p>
          )}

          {testResult && (
            <Alert variant={testResult.ok ? "default" : "destructive"}>
              {testResult.ok ? <CheckCircle2Icon className="text-forecast" /> : <TriangleAlertIcon />}
              <AlertTitle>
                {testResult.ok ? `${testResult.provider_name} responded` : `${testResult.provider_name} check failed`}
              </AlertTitle>
              <AlertDescription>
                {testResult.ok
                  ? `${number(testResult.hours_count ?? 0)} forecast steps (${testResult.first_hour} to ${testResult.last_hour})${testResult.sample ? `. First step: ${testResult.sample.temp_c ?? "?"}°C, ${testResult.sample.sky ?? "unknown"}` : ""}.`
                  : testResult.error}
              </AlertDescription>
            </Alert>
          )}
        </CardContent>
      </Card>

      <ProviderGroup
        title="Free services (no API key needed)"
        providers={freeProviders}
        locked={locked}
        saving={saving}
      />

      <ProviderGroup
        title="API key services (freemium and paid)"
        providers={paidProviders}
        locked={locked}
        saving={saving}
      />
    </div>
  )
}

function ProviderGroup({ title, providers, locked, saving }: {
  title: string
  providers: WeatherProviderSpec[]
  locked: boolean
  saving: boolean
}) {
  const gid = `wx-${title.toLowerCase().replace(/[^a-z]+/g, "-")}`
  return (
    <div className="flex flex-col gap-2">
      <h3 id={gid} className="text-sm font-medium text-muted-foreground">{title}</h3>
      <ItemGroup aria-labelledby={gid} className="gap-0 rounded-xl bg-card ring-1 ring-foreground/10">
        {providers.map((p, i) => (
          <Fragment key={p.id}>
            {i > 0 && <ItemSeparator className="my-0" />}
            <Item role="listitem" size="sm" className={cn("items-start", p.active && "bg-forecast/[0.06]")}>
              <ItemMedia className="pt-1">
                <Dot tone={p.active ? "live" : p.configured ? "ok" : "idle"} />
              </ItemMedia>
              <ItemContent className="min-w-0">
                <ItemTitle className="flex flex-wrap items-center gap-2">
                  <span>{p.name}</span>
                  {tierBadge(p.tier)}
                  {p.active && (
                    <Badge variant="outline" className="border-forecast/50 bg-forecast/10 text-forecast">
                      Active
                    </Badge>
                  )}
                  {p.requires_key && !p.configured && p.env_var && (
                    <Badge variant="outline" className="text-muted-foreground">
                      Set {p.env_var}
                    </Badge>
                  )}
                </ItemTitle>
                <ItemDescription className="line-clamp-none">
                  {p.description} Up to {p.horizon_days} days, {p.resolution}.
                </ItemDescription>
                <p className="text-xs text-muted-foreground">
                  {p.pricing}. {p.commercial}.{" "}
                  <a href={p.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 underline underline-offset-2 hover:text-foreground">
                    Docs
                    <ExternalLinkIcon className="size-3" aria-hidden="true" />
                  </a>
                </p>
              </ItemContent>
              <ItemActions>
                <Button
                  size="sm"
                  variant={p.active ? "secondary" : "outline"}
                  disabled={locked || saving || p.active || !p.configured}
                  onClick={() => void apply({ provider: p.id }, `Switched weather forecast to ${p.short}`)}
                >
                  {p.active ? "Active" : "Use this source"}
                </Button>
              </ItemActions>
            </Item>
          </Fragment>
        ))}
      </ItemGroup>
    </div>
  )
}
