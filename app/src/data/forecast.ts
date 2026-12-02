// What the Forecast and Cost estimates pages read off forecast.json: the rating by year with no work, the miles that
// need each kind of work, and what the plans have spent by a year. The dataset's costs are in dollars of its
// price_year; inflation and the discount rate are applied here, from the dataset's own rates.
import type { Forecast, ForecastSegment } from '../contract'

/** a year of the forecast, or null for the survey itself */
export type Year = number | null
export type Money = 'inflated' | 'plain' | 'npv'

const mi = (r: ForecastSegment) => ((r.ref.station_end_ft ?? r.ref.station_ft) - r.ref.station_ft) / 5280
export const miles = (f: Forecast, group?: ForecastSegment['group']) => f.records.filter(r => !group || r.group === group).reduce((n, r) => n + mi(r), 0)

/** the last year of each horizon: 5, 10 ... years of budgets counted from start_year (2027 -> 2031, 2036 ...) */
export function horizons(f: Forecast): { year: number; n: number }[] {
  const last = f.years[f.years.length - 1] ?? f.start_year
  return [5, 10, 15, 20, 25].map(n => ({ year: f.start_year + n - 1, n })).filter(h => h.year <= last)
}

export const ratingAt = (f: Forecast, r: ForecastSegment, y: Year) => (y === null ? r.surveyed : r.no_work[f.years.indexOf(y)] ?? r.surveyed)
/** the whole rating that decides the work (rounded half up, as the dataset's no_work_class) */
export const classAt = (f: Forecast, r: ForecastSegment, y: Year) => (y === null ? Math.floor(r.surveyed + 0.5) : r.no_work_class[f.years.indexOf(y)] ?? Math.floor(r.surveyed + 0.5))

/** length-weighted average rating with no work, of the whole road or one group */
export function average(f: Forecast, y: Year, group?: ForecastSegment['group']): number | undefined {
  const recs = f.records.filter(r => !group || r.group === group)
  const len = recs.reduce((n, r) => n + mi(r), 0)
  return len ? recs.reduce((n, r) => n + ratingAt(f, r, y) * mi(r), 0) / len : undefined
}

/** miles at each whole rating, worst first: [[2, 0.3], [4, 2.9], [5, 0.2]] */
export function milesByClass(f: Forecast, y: Year): [number, number][] {
  const m = new Map<number, number>()
  for (const r of f.records) m.set(classAt(f, r, y), (m.get(classAt(f, r, y)) ?? 0) + mi(r))
  return [...m.entries()].sort((a, b) => a[0] - b[0])
}
/** "0.3 mi at 2, 2.9 mi at 4, 0.2 mi at 5" */
export const classWords = (f: Forecast, y: Year) => milesByClass(f, y).map(([c, n]) => `${n.toFixed(1)} mi at ${c}`).join(', ')

/** The kinds of work the forecast table counts miles under (the dataset's treatments, the two overlays as one). */
export const WORK = [
  { label: 'Seal coat or none', range: 'rated 6 to 10', min: 6, max: 10 },
  { label: 'Overlay', range: 'rated 4 or 5', min: 4, max: 5 },
  { label: 'Reclamation', range: 'rated 3', min: 3, max: 3 },
  { label: 'Reconstruction', range: 'rated 1 or 2', min: 1, max: 2 },
] as const
export const workMiles = (f: Forecast, y: Year) => WORK.map(w => f.records.reduce((n, r) => { const c = classAt(f, r, y); return n + (c >= w.min && c <= w.max ? mi(r) : 0) }, 0))

/** first year every segment of a group is at or below a rating, with no work */
export function firstYearAt(f: Forecast, rating: number, group?: ForecastSegment['group']): number | undefined {
  const recs = f.records.filter(r => !group || r.group === group)
  return recs.length ? f.years.find(y => recs.every(r => classAt(f, r, y) <= rating)) : undefined
}

/** Runs of neighbouring segments at the same rating, 4 or lower: the stretches the footer steps through. */
export function stretches(f: Forecast, y: Year): { from: number; to: number; rating: number }[] {
  const out: { from: number; to: number; rating: number }[] = []
  for (const r of [...f.records].sort((a, b) => a.ref.station_ft - b.ref.station_ft)) {
    const c = classAt(f, r, y), end = r.ref.station_end_ft ?? r.ref.station_ft
    if (c > 4) continue
    const prev = out[out.length - 1]
    if (prev && prev.rating === c && Math.abs(prev.to - r.ref.station_ft) < 1) prev.to = end
    else out.push({ from: r.ref.station_ft, to: end, rating: c })
  }
  return out
}

/** What a dollar of price_year becomes in a year: inflated to that year, or inflated and then discounted to start_year. */
export function factor(f: Forecast, mode: Money, year: number, high = false): number {
  if (mode === 'plain') return 1
  const up = (1 + (high ? f.rates.inflation_high : f.rates.inflation)) ** (year - f.price_year)
  return mode === 'npv' ? up / (1 + f.rates.discount) ** (year - f.start_year) : up
}

type Plan = Forecast['plans'][number]
/** total a plan has spent by the end of a year */
export const spentBy = (f: Forecast, plan: Plan, mode: Money, year: number, high = false) =>
  plan.jobs.reduce((n, j) => n + (j.year <= year ? j.cost * factor(f, mode, j.year, high) : 0), 0)

/** with no work until a year: the bill for restoring the whole road in that one year */
export function restoreAt(f: Forecast, mode: Money, year: number): number | undefined {
  const r = f.restore.find(x => x.year === year)
  return r ? r.cost * factor(f, mode, year) : undefined
}

/** $1.79M; nothing spent reads $0 */
export const usd = (v: number) => (v <= 0 ? '$0' : `$${(v / 1e6).toFixed(2)}M`)
/** 0.03 -> "3%", 0.041 -> "4.1%" */
export const rate = (x: number) => `${+(x * 100).toFixed(1)}%`
