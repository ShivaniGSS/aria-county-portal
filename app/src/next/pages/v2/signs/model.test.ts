// The Signs page's facts on the Beaverton Rd data as built: the mislabelled address plate is out of every count, the
// borderline plaque is shown with its measuring-error note, and offsets keep Guidance apart from the minimum.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Asset, Marking } from '../../../../contract'
import { findDecisions } from '../../../../data/decisions'
import type { SightRecord } from '../../../places'
import { fadedPlaces, signFacts, signPlaces } from './model'

const dir = resolve(__dirname, '../../../../../../data/boone-il/roads/beaverton-rd')
const load = <T,>(n: string) => (JSON.parse(readFileSync(`${dir}/${n}.json`, 'utf8')) as { records: T[] }).records
const assets = load<Asset>('assets').filter(a => a.quality.review !== 'rejected')
const sight = load<SightRecord>('sight')
const decisions = findDecisions({ assets, markings: load<Marking>('markings') }).filter(d => d.audience === 'portal')
const f = signFacts(decisions, assets, sight)

describe('signs page facts', () => {
  it('leaves the address plate at 197+47 out of the traffic signs', () => {
    const plate = assets.find(a => a.id.endsWith('-v7-00335'))!
    expect(plate.subclass).toBeUndefined()                               // relabelled in the review file (2026-11-27)
    expect(f.traffic.some(a => a.id === plate.id)).toBe(false)
    expect(f.low.some(a => a.id === plate.id)).toBe(false)
    expect(f.close.some(o => o.asset?.id === plate.id)).toBe(false)
    expect(decisions.filter(d => d.kind === 'sign-low').length).toBe(f.low.length)
  })
  it('separates the 12-ft Guidance from the 2-ft minimum', () => {
    expect(f.close.length).toBe(sight.filter(r => r.kind === 'sign_offset' && r.verdict === 'short').length)
    for (const o of f.close) expect(o.underMinimum).toBe(o.value < o.minimum)
  })
  it('shows the W16-8P at 115+76 as within measuring error', () => {
    const p = signPlaces(f).find(x => Math.abs(x.station_ft - 11576) < 3)!
    expect(p.detail).toMatch(/W16-8P plaque 3\.99 ft up \(4-ft min: 0\.01 ft under, within measuring error\)/)
  })
  it('keeps the place list short and every faded place at least 100 ft', () => {
    const places = [...signPlaces(f), ...fadedPlaces(decisions)]
    expect(places.length).toBeLessThanOrEqual(8)
    for (const p of fadedPlaces(decisions)) expect((p.station_end_ft ?? 0) - p.station_ft).toBeGreaterThanOrEqual(100)
  })
})
