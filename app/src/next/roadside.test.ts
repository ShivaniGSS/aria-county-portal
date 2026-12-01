import { describe, expect, it } from 'vitest'
import type { Section } from '../contract'
import { checkSections, findings, simulateSide } from './roadside'
import { DEFAULTS } from './standards'

// a built section, mirrored both sides: lane 10 ft at 2%, a 3-in drop, a 4-ft shoulder at 4%,
// a 1.5V:1H foreslope 3 ft high (steeper than 1:1), a 7-ft flat ditch bottom, a 1:3 backslope up 2 ft, then flat
function ground(d: number) {
  if (d <= 10) return 100 - 0.02 * d
  const zE = 100 - 0.2 - 0.25
  if (d <= 14) return zE - 0.04 * (d - 10)
  const zH = zE - 0.16
  if (d <= 16) return zH - 1.5 * (d - 14)
  if (d <= 23) return zH - 3
  if (d <= 29) return zH - 3 + (d - 23) / 3
  return zH - 1
}
const pts: [number, number][] = []
for (let o = -50; o <= 50; o += 0.5) pts.push([o, ground(Math.abs(o))])
// data without the pipeline's roadside fields: everything is measured here from the points
const sec = (s: number): Section => ({ ref: { road_id: 'x', station_ft: s, offset_ft: 0 }, points: pts, pavement_edge_ft: { L: -10, R: 10 },
  cross_slope_pct: { L: { value: 2, unit: 'pct' }, R: { value: 2, unit: 'pct' } } } as unknown as Section)
// as the pipeline publishes it (roadside_edges.py): step with its measured uncertainty, edge fall, ditch, edge-to-ditch foreslope
const M = (value: number | null, unit: string) => ({ value, unit })
const pub = (s: number, foreR: number): Section => ({ ...sec(s), ref: { road_id: 'x', station_ft: s, offset_ft: 0.5 },
  points: pts.map(([o, z]) => [o - 0.5, z]),                    // offsets from the reference point, 0.5 ft right of the road centre line
  edge_dropoff_in: { L: { ...M(0.4, 'in'), uncertainty: { value: 0.7, level: 'max' } }, R: { ...M(2.3, 'in'), uncertainty: { value: 0.5, level: 'max' } } },
  edge_fall_pct: { L: M(22, 'pct'), R: M(22, 'pct') },
  ditch_depth_ft: { L: M(3.4, 'ft'), R: M(3.4, 'ft') }, ditch_offset_ft: { L: -19.5, R: 19.5 },
  foreslope_ratio: { L: { value: 3.5, unit: 'H:1V' }, R: { value: foreR, unit: 'H:1V' } },
  shoulder_width_ft: { L: M(null, 'ft'), R: M(null, 'ft') } } as unknown as Section)


describe('roadside checks', () => {
  const checks = checkSections([sec(0), sec(25), sec(50)], DEFAULTS)
  const c = checks[0]!.R
  it('measures the step, edge fall, ditch and edge-to-ditch foreslope from the points when the pipeline has not', () => {
    expect(c.dropoff_in).toBeCloseTo(3, 0)
    expect(c.edge_fall_pct).toBeCloseTo(4, 0)
    expect(c.ditch!.below_edge_ft).toBeCloseTo(3.41, 1)
    expect(c.foreslope_ratio).toBeCloseTo(6 / 3.41, 1)      // edge (10 ft) to the ditch bottom (16 ft), 3.41 ft down
    expect(c.worst).toBe('critical')                        // 1:1.8 edge to ditch, although a 2-ft band is steeper than 1:1
    expect(c.shoulder_ft).toBeUndefined()                   // shoulders are not measured
    expect(c.rollover_pct).toBeUndefined()
  })
  it('keeps the 2-ft bands as a picture: the 1:1 piece and the 1:3 backslope are drawn', () => {
    const steep = c.bands.find(b => b.cls === 'steep')!
    expect(steep.part).toBe('fore')
    expect(steep.d0).toBeGreaterThan(13.5); expect(steep.d1).toBeLessThan(16.6)
    expect(c.bands.some(b => b.part === 'back' && b.cls === 'traversable')).toBe(true)
  })
  it('finds foreslopes from edge to ditch, not from the bands', () => {
    const f = findings(checks, DEFAULTS, s => (s === 'L' ? 'LT' : 'RT'))
    expect(f.filter(x => x.kind === 'steep')).toHaveLength(0)
    const cr = f.filter(x => x.kind === 'critical')
    expect(cr).toHaveLength(2)
    expect(cr[0]!.s1 - cr[0]!.s0).toBe(75)
    expect(cr[0]!.detail).toMatch(/1V:1\.8H/)
    const drop = f.filter(x => x.kind === 'dropoff')
    expect(drop).toHaveLength(2)
  })
  it('reads the pipeline values when they are there', () => {
    const k = checkSections([pub(0, 2.8), pub(25, 3.2), pub(50, 2.9)], DEFAULTS)
    const L = k[0]!.L, R = k[0]!.R
    expect(L.dropoff_in).toBe(0.4); expect(L.dropoff_unc_in).toBe(0.7); expect(L.edge_fall_pct).toBe(22)
    expect(R.edge).toBe(10)                                 // edges from the road centre line; points + ref.offset_ft
    expect(R.ditch!.d).toBe(19.5); expect(R.ditch!.below_edge_ft).toBe(3.4)
    expect(L.foreslope_ratio).toBe(3.5); expect(L.worst).toBe('traversable')
    expect(R.worst).toBe('critical')
    expect(R.shoulder_ft).toBeUndefined()
    const f = findings(k, DEFAULTS, s => (s === 'L' ? 'LT' : 'RT'))
    const cr = f.filter(x => x.kind === 'critical')
    expect(cr.map(x => [x.side, x.s0, x.s1])).toEqual([['R', 0, 75]])      // a one-section gap is bridged
    expect(f.filter(x => x.kind === 'dropoff').map(x => x.side)).toEqual(['R'])
    expect(f.some(x => x.kind === 'steep' || x.kind === 'rollover' || x.kind === 'shoulder')).toBe(false)
  })
  it('simulates a 3-in lift', () => {
    const none = simulateSide(c, 3, 'none', DEFAULTS)
    expect(none.dropoff_in).toBe(6)
    expect(none.fill_ft2).toBe(0)
    const sh = simulateSide(c, 3, 'shoulder', DEFAULTS)
    expect(sh.dropoff_in).toBe(0)
    expect(sh.fill_ft2).toBeGreaterThan(0.5)
    expect(sh.toe!).toBeGreaterThan(12)
    expect(sh.foreslope_ratio).toBeDefined()
    const se = simulateSide(c, 3, 'safety-edge', DEFAULTS)
    expect(se.edge_shape).toMatch(/30/)
  })
})
