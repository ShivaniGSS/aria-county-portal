// Crash rates for the Reports page, computed from crashes.json the same way the pipeline's check does
// (pipeline/aria/adapters/crashes.py): exposure = AADT x length x 365 x years; exact (Garwood) 95% Poisson interval.
import type { Crash, DatasetMap } from '../../../../contract'
type Crashes = DatasetMap['crashes']

const cdf = (k: number, mu: number) => { let t = Math.exp(-mu), s = t; for (let i = 1; i <= k; i++) { t *= mu / i; s += t } return s }
const solve = (f: (mu: number) => number) => { let lo = 0, hi = 1000; for (let i = 0; i < 200; i++) { const m = (lo + hi) / 2; if (f(m) > 0) lo = m; else hi = m } return (lo + hi) / 2 }

/** exact 95% interval for a Poisson count n */
export function poissonCi(n: number): [number, number] {
  const lo = n === 0 ? 0 : solve(mu => 0.025 - (1 - cdf(n - 1, mu)))   // P(X >= n | lo) = 0.025
  const hi = solve(mu => cdf(n, mu) - 0.025)                           // P(X <= n | hi) = 0.025
  return [lo, hi]
}

export interface Rate { n: number; perMileYear: number; perMileYearCi: [number, number]; perMvm?: number; perMvmCi?: [number, number] }

export type { Crashes }
export function crashRates(ds: Crashes, lengthFt: number) {
  const recs = (ds.records ?? []) as Crash[]
  const years = ds.coverage?.years?.length ?? 0
  const mvm = (ds.exposure ?? []).reduce((s, e) => s + ((e.to_ft - e.from_ft) / 5280) * e.aadt, 0) * 365 * years / 1e6
  const miYears = (lengthFt / 5280) * years
  const rate = (n: number): Rate => {
    const [lo, hi] = poissonCi(n)
    return { n, perMileYear: n / miYears, perMileYearCi: [lo / miYears, hi / miYears], ...(mvm > 0 ? { perMvm: n / mvm, perMvmCi: [lo / mvm, hi / mvm] as [number, number] } : {}) }
  }
  const on = recs.filter(c => c.assigned_to === 'this_road').length
  const undecided = recs.filter(c => c.assigned_to === 'unknown').length
  return { years, mvm, on: rate(on), withUndecided: rate(on + undecided), undecided, first: ds.coverage?.years?.[0], last: ds.coverage?.years?.[years - 1] }
}

/** 0.01 for rates of 0.1 and over, two significant figures below, never "0.00" for a small non-zero rate */
export const sig = (v: number) => (v === 0 ? '0' : v >= 0.1 ? v.toFixed(2) : Number(v.toPrecision(2)).toString())
