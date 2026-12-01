import type { RoadRecord } from '../contract'

/** Where a station falls on IDOT's key routes: route, its type in words, and the route mileage. */
export interface RoutePos { key: string; type?: string; mile?: number }

type Seg = NonNullable<RoadRecord['agency_segments']>[number]

/** piecewise-linear y at x through (x, y) pairs sorted by x; flat beyond the ends */
const interp = (x: number, pts: [number, number][]) => {
  const first = pts[0]!, last = pts[pts.length - 1]!
  if (x <= first[0]) return first[1]
  for (let i = 1; i < pts.length; i++) {
    const [x0, y0] = pts[i - 1]!, [x1, y1] = pts[i]!
    if (x <= x1) return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0 || 1)
  }
  return last[1]
}

const segAt = (road: RoadRecord | undefined, station: number): Seg | undefined =>
  road?.agency_segments?.find(g => station >= g.from_ft && station <= g.to_ft)

export function routeAt(road: RoadRecord | undefined, station: number): RoutePos | undefined {
  const g = segAt(road, station)
  if (!g) return undefined
  const t = g.ties as [number, number][] | undefined
  return { key: g.key, type: g.route_type, mile: t && t.length > 1 ? interp(station, t) : undefined }
}

/** "Rt 5-0009 · mile 1.36" (IDOT gives mileage to 0.01 mi) */
export const routeLabel = (r: RoutePos | undefined) => (!r ? '' : r.mile != null ? `Rt ${r.key} · mile ${r.mile.toFixed(2)}` : `Rt ${r.key}`)

/**
 * "5-0009 1.36", "Rt 5-0009 mile 1.36" or "mile 1.36" (on the route at `here`) -> station, or an error message.
 * null when the text is not a route mileage at all.
 */
export function parseRouteMile(road: RoadRecord | undefined, text: string, here: number): number | string | null {
  const m = text.trim().match(/^(?:rt\.?\s*)?(?:(\d)\s*-\s*(\d{1,4})\s*)?(?:mile|mi\.?|mp|@)?\s*(\d+(?:\.\d+)?)$/i)
  if (!m || (!m[2] && !/mile|mi|mp|@/i.test(text))) return null
  const key = m[2] ? `${m[1]}-${m[2].padStart(4, '0')}` : segAt(road, here)?.key
  const mile = Number(m[3])
  const g = road?.agency_segments?.find(s => s.key === key)
  const t = g?.ties as [number, number][] | undefined
  if (!g || !t || t.length < 2) return key ? `Rt ${key} is not on this road` : 'No IDOT route here'
  const miles = t.map(p => p[1])
  const lo = Math.min(...miles), hi = Math.max(...miles)
  if (mile < lo - 0.005 || mile > hi + 0.005) return `On this road, Rt ${g.key} runs mile ${lo.toFixed(2)} to ${hi.toFixed(2)}`
  return interp(mile, t.map(([s, m]): [number, number] => [m, s]).sort((a, b) => a[0] - b[0]))
}
