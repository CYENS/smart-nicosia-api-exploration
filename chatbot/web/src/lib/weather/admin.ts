/* Weather forecasting settings on /admin (chatbot/weather_forecast.py): read by anyone who can
   open the twin, changed with the admin password unlocked in this tab (lib/collectors.ts). */
import { create } from "zustand"

import { adminHeaders } from "@/lib/collectors"

export type WeatherProviderSpec = {
  id: string
  name: string
  short: string
  tier: "free" | "freemium" | "paid"
  commercial: string
  requires_key: boolean
  env_var: string | null
  configured: boolean
  active: boolean
  horizon_days: number
  resolution: string
  update_cycle: string
  pricing: string
  description: string
  url: string
  licence: string | null
  source_id: string
}

export type WeatherForecastConfig = {
  provider: string
  horizon_days: number
}

export type WeatherTestResult = {
  ok: boolean
  provider: string
  provider_name: string
  hours_count?: number
  first_hour?: string | null
  last_hour?: string | null
  sample?: { time: string; temp_c: number | null; sky: string | null; wind_kmh: number | null } | null
  error: string | null
}

export type WeatherAdminReport = {
  config: WeatherForecastConfig
  defaults: WeatherForecastConfig
  providers: WeatherProviderSpec[]
  status: {
    provider: string
    ok: boolean | null
    fetched_at: string | null
    hours_count: number
    from: string | null
    to: string | null
    error: string | null
  }
  admin: { configured: boolean; unlocked: boolean }
}

export const useWeatherAdmin = create<{
  report: WeatherAdminReport | null
  error: string | null
  saving: boolean
  testing: boolean
  testResult: WeatherTestResult | null
}>(() => ({
  report: null, error: null, saving: false, testing: false, testResult: null,
}))

export async function loadWeatherAdmin() {
  try {
    const res = await fetch("/api/admin/weather", { headers: adminHeaders() })
    if (!res.ok) throw new Error(`The server answered ${res.status}.`)
    useWeatherAdmin.setState({ report: await res.json(), error: null })
  } catch (e) {
    useWeatherAdmin.setState({ error: (e as Error).message || "The server didn't answer." })
  }
}

export async function changeWeatherAdmin(patch: Partial<WeatherForecastConfig>): Promise<string | null> {
  useWeatherAdmin.setState({ saving: true })
  try {
    const res = await fetch("/api/admin/weather", {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...adminHeaders() },
      body: JSON.stringify(patch),
    })
    const body = await res.json().catch(() => null)
    if (!res.ok) {
      const detail = typeof body?.detail === "string" ? body.detail : `The server answered ${res.status}.`
      return detail.replace(/^./, (c: string) => c.toUpperCase())
    }
    useWeatherAdmin.setState({ report: body, testResult: null })
    return null
  } catch {
    return "The server didn't answer. Try again in a moment."
  } finally {
    useWeatherAdmin.setState({ saving: false })
  }
}

export async function testWeatherProvider(provider?: string): Promise<WeatherTestResult | null> {
  useWeatherAdmin.setState({ testing: true })
  try {
    const res = await fetch("/api/admin/weather/test", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...adminHeaders() },
      body: JSON.stringify(provider ? { provider } : {}),
    })
    const body = await res.json().catch(() => null)
    if (!res.ok) {
      const detail = typeof body?.detail === "string" ? body.detail : `The server answered ${res.status}.`
      const err: WeatherTestResult = {
        ok: false, provider: provider ?? "", provider_name: provider ?? "Provider",
        error: detail.replace(/^./, (c: string) => c.toUpperCase()),
      }
      useWeatherAdmin.setState({ testResult: err })
      return err
    }
    useWeatherAdmin.setState({ testResult: body })
    void loadWeatherAdmin()
    return body as WeatherTestResult
  } catch {
    const err: WeatherTestResult = {
      ok: false, provider: provider ?? "", provider_name: provider ?? "Provider",
      error: "The server didn't answer. Try again in a moment.",
    }
    useWeatherAdmin.setState({ testResult: err })
    return err
  } finally {
    useWeatherAdmin.setState({ testing: false })
  }
}
