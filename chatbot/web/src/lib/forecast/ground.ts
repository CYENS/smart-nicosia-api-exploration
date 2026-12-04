/* The ground under the forecast, for numbers printed on the map: the land mask and the terrain
   on the 0.005 degree lattice and each model's own ground on the display lattice, read from the
   server's static textures (GET /api/fields/static/...) the field's shader reads, so a printed
   temperature is moved to the height of the ground as the shader and the server's point move
   it. Each texture is read once and kept. */
import type { Catalog, Domain } from "@/lib/forecast/catalog"

export type Grid = { nx: number; ny: number; data: Uint8ClampedArray } // the red channel, row 0 at the north

const grids = new Map<string, Promise<Grid | null>>()

function readGrid(url: string): Promise<Grid | null> {
  let p = grids.get(url)
  if (!p) {
    p = fetch(url)
      .then((r) => (r.ok ? r.blob() : null))
      .then((b) => (b ? createImageBitmap(b, { colorSpaceConversion: "none", premultiplyAlpha: "none" }) : null))
      .then((bmp) => {
        if (!bmp) return null
        const c = document.createElement("canvas")
        c.width = bmp.width
        c.height = bmp.height
        const ctx = c.getContext("2d", { willReadFrequently: true })!
        ctx.drawImage(bmp, 0, 0)
        const rgba = ctx.getImageData(0, 0, bmp.width, bmp.height).data
        const data = new Uint8ClampedArray(bmp.width * bmp.height)
        for (let i = 0; i < data.length; i++) data[i] = rgba[i * 4]
        return { nx: bmp.width, ny: bmp.height, data }
      })
      .catch(() => null)
    grids.set(url, p)
  }
  return p
}

type Box = [number, number, number, number]

// A grid over a box sampled at a point: between its four nearest texels, or the nearest.
export function sampleGrid(g: Grid, box: Box, lon: number, lat: number, nearest = false): number | null {
  const [w, s, e, n] = box
  const fx = ((lon - w) / (e - w)) * (g.nx - 1)
  const fy = ((n - lat) / (n - s)) * (g.ny - 1)
  if (fx < -0.5 || fy < -0.5 || fx > g.nx - 0.5 || fy > g.ny - 0.5) return null
  const x = Math.max(0, Math.min(g.nx - 1, fx)), y = Math.max(0, Math.min(g.ny - 1, fy))
  if (nearest) return g.data[Math.round(y) * g.nx + Math.round(x)]
  const x0 = Math.min(g.nx - 2, Math.floor(x)), y0 = Math.min(g.ny - 2, Math.floor(y))
  const tx = x - x0, ty = y - y0
  const at = (xx: number, yy: number) => g.data[yy * g.nx + xx]
  return at(x0, y0) * (1 - tx) * (1 - ty) + at(x0 + 1, y0) * tx * (1 - ty) + at(x0, y0 + 1) * (1 - tx) * ty + at(x0 + 1, y0 + 1) * tx * ty
}

export type Ground = {
  land: (lon: number, lat: number) => boolean | null
  ground: (lon: number, lat: number) => number | null // metres
  modelGround: (lon: number, lat: number) => number | null // metres
}

// The ground for a model's numbers; parts the server lacks answer null (and nothing is moved).
export async function groundFor(cat: Catalog, domain: Domain, heightsUrl: string | null): Promise<Ground> {
  const [land, terrain, heights] = await Promise.all([
    cat.land ? readGrid(cat.land) : null, cat.terrain ? readGrid(cat.terrain) : null, heightsUrl ? readGrid(heightsUrl) : null,
  ])
  const box = domain.bbox
  const scale = cat.terrainScale || 8
  return {
    land: (lon, lat) => { const v = land ? sampleGrid(land, box, lon, lat, true) : null; return v === null ? null : v >= 128 },
    ground: (lon, lat) => { const v = terrain ? sampleGrid(terrain, box, lon, lat) : null; return v === null ? null : v * scale },
    modelGround: (lon, lat) => { const v = heights ? sampleGrid(heights, box, lon, lat) : null; return v === null ? null : v * scale },
  }
}
