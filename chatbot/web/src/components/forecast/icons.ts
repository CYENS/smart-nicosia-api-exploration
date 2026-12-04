/* The Weather workspace's layers, each with its icon (the panel's list and Ctrl K). */
import {
  CloudIcon, CloudRainIcon, CloudSunIcon, ThermometerIcon, WavesIcon, WindIcon, ZapIcon, type LucideIcon,
} from "lucide-react"

import type { LayerId } from "@/lib/forecast/layers"

export const LAYER_ICONS: Record<LayerId, LucideIcon> = {
  wind: WindIcon, temperature: ThermometerIcon, rain: CloudRainIcon, clouds: CloudIcon,
  waves: WavesIcon, sea_temp: ThermometerIcon, air: CloudSunIcon, thunder: ZapIcon,
}
