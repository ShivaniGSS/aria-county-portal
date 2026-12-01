/** Positions along the road from its station table ([station_ft, lon, lat], ascending). */
export type StationTable = [number, number, number][]

function at(t: StationTable, s: number): [number, number] {
  let i = 1
  while (i < t.length - 1 && t[i]![0] < s) i++
  const [s0, x0, y0] = t[i - 1]!, [s1, x1, y1] = t[i]!
  const k = s1 === s0 ? 0 : Math.min(1, Math.max(0, (s - s0) / (s1 - s0)))
  return [x0 + k * (x1 - x0), y0 + k * (y1 - y0)]
}

/** The centre line between two stations, as a polyline. */
export function slice(t: StationTable, a: number, b: number): [number, number][] {
  const pts: [number, number][] = [at(t, a)]
  for (const [s, x, y] of t) if (s > a && s < b) pts.push([x, y])
  pts.push(at(t, b))
  return pts
}
