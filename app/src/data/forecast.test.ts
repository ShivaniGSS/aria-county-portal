import { describe, expect, it } from 'vitest'
import type { Forecast } from '../contract'
import { average, classWords, factor, firstYearAt, horizons, rate, restoreAt, spentBy, stretches, usd, workMiles } from './forecast'

// four tenth-miles, two years after the survey; the third is the cracked one
const seg = (i: number, surveyed: number, no_work: number[], group: 'cracked' | 'rest' = 'rest') => ({
  id: `r:forecast:${i}`, ref: { road_id: 'r', station_ft: 528 * i, station_end_ft: 528 * (i + 1) }, surveyed, group, no_work,
  no_work_class: no_work.map(v => Math.floor(v + 0.5)), quality: { review: 'unreviewed' },
})
const f = {
  start_year: 2027, years: [2026, 2027, 2031], price_year: 2024, rates: { inflation: 0.03, inflation_high: 0.05, discount: 0.041 },
  plans: [{ key: 'overlay', label: 'Overlay at 4', jobs: [{ year: 2027, treatment: 'overlay_2', miles: 0.1, cost: 16_000 }, { year: 2030, treatment: 'overlay_2', miles: 0.3, cost: 48_000 }] }],
  restore: [{ year: 2027, cost: 100_000 }, { year: 2031, cost: 400_000 }],
  records: [seg(0, 6, [5.2, 4.9, 4.2]), seg(1, 6, [5.2, 4.9, 4.2]), seg(2, 4, [3.2, 2.9, 1.8], 'cracked'), seg(3, 7, [6.4, 6.1, 5.4])],
} as unknown as Forecast

describe('pavement forecast', () => {
  it('averages by length, for the road and for one group', () => {
    expect(average(f, null)).toBeCloseTo(5.75, 6)
    expect(average(f, 2031)).toBeCloseTo((4.2 + 4.2 + 1.8 + 5.4) / 4, 6)
    expect(average(f, 2031, 'cracked')).toBeCloseTo(1.8, 6)
    expect(average({ ...f, records: [] }, 2031)).toBeUndefined()
  })
  it('counts miles by rating and by the work that rating needs', () => {
    expect(classWords(f, 2031)).toBe('0.1 mi at 2, 0.2 mi at 4, 0.1 mi at 5')
    expect(workMiles(f, null).map(v => +v.toFixed(1))).toEqual([0.3, 0.1, 0, 0])
    expect(workMiles(f, 2031).map(v => +v.toFixed(1))).toEqual([0, 0.3, 0, 0.1])
  })
  it('finds when a group first needs reconstruction, and the stretches at 4 or lower', () => {
    expect(firstYearAt(f, 2, 'cracked')).toBe(2031)
    expect(firstYearAt(f, 2)).toBeUndefined()
    expect(stretches(f, null)).toEqual([{ from: 1056, to: 1584, rating: 4 }])
    expect(stretches(f, 2031)).toEqual([{ from: 0, to: 1056, rating: 4 }, { from: 1056, to: 1584, rating: 2 }])
  })
  it('counts horizons from the first plan year', () => {
    expect(horizons(f)).toEqual([{ year: 2031, n: 5 }])
  })
  it('inflates from the price year and discounts back to the first plan year', () => {
    expect(factor(f, 'plain', 2030)).toBe(1)
    expect(factor(f, 'inflated', 2030)).toBeCloseTo(1.03 ** 6, 9)
    expect(factor(f, 'inflated', 2030, true)).toBeCloseTo(1.05 ** 6, 9)
    expect(factor(f, 'npv', 2030)).toBeCloseTo(1.03 ** 6 / 1.041 ** 3, 9)
    expect(factor(f, 'npv', 2027)).toBeCloseTo(1.03 ** 3, 9)
  })
  it('keeps a running total per plan and a one-year restore bill', () => {
    const plan = f.plans[0]!
    expect(spentBy(f, plan, 'plain', 2029)).toBe(16_000)
    expect(spentBy(f, plan, 'plain', 2031)).toBe(64_000)
    expect(spentBy(f, plan, 'inflated', 2031)).toBeCloseTo(16_000 * 1.03 ** 3 + 48_000 * 1.03 ** 6, 6)
    expect(restoreAt(f, 'inflated', 2031)).toBeCloseTo(400_000 * 1.03 ** 7, 6)
    expect(restoreAt(f, 'plain', 2040)).toBeUndefined()
  })
  it('writes money and rates the way the pages show them', () => {
    expect(usd(1_789_000)).toBe('$1.79M')
    expect(usd(0)).toBe('$0')
    expect(rate(0.03)).toBe('3%')
    expect(rate(0.041)).toBe('4.1%')
  })
})
