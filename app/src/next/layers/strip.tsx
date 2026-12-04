// Alignment layers (tool key "strip"): Crests and sags, Grades, Curves. The Alignment tool shows the plan-and-profile sheet; the layer picks what
// the track and the card follow.
import { sta } from '../../data/format'
import { TRACK } from '../TrackChart'
import { end, place, plural, RED, val, type Geo, type Layer, type LayerCtx } from './types'

const K_RULE = 'Standard: AASHTO Green Book 2018, Tables 3-34 (**crest K**) and 3-37 (**sag K**), at the speed limit.\nMeasured: from the **LiDAR crown line**.'
const vc = (c: LayerCtx) => c.geometry.filter(g => g.kind === 'vertical_curve').sort((a, b) => a.ref.station_ft - b.ref.station_ft)
const shortCrests = (c: LayerCtx) => vc(c).filter(g => g.curve_type === 'crest' && g.verdict === 'short')
const mid = (g: Geo) => (g.ref.station_ft + end(g, 0)) / 2
const crown = (c: LayerCtx) => c.profile.filter((p): p is typeof p & { crown_z_ft: number } => typeof p.crown_z_ft === 'number')
const profileLine = (c: LayerCtx, y0: number, h: number) => {
  const p = crown(c), zs = p.map(q => q.crown_z_ft), lo = Math.min(...zs), hi = Math.max(...zs)
  return { pts: p.map(q => `${q.station_ft},${(y0 + h - 2 - ((q.crown_z_ft - lo) / Math.max(1, hi - lo)) * (h - 6)).toFixed(1)}`).join(' '), lo, hi }
}
/** grade between neighbouring profile points 100 ft apart, % (+ = rising up-station) */
const grades = (c: LayerCtx) => {
  const p = crown(c), out: [number, number][] = []
  for (let i = 0; i < p.length; i++) { const j = p.findIndex((q, k) => k > i && q.station_ft - p[i]!.station_ft >= 100); if (j < 0) break; out.push([(p[i]!.station_ft + p[j]!.station_ft) / 2, (100 * (p[j]!.crown_z_ft - p[i]!.crown_z_ft)) / (p[j]!.station_ft - p[i]!.station_ft)]) }
  return out
}

export const curvesV: Layer = {
  key: 'vertical', tool: 'strip', label: 'Crests and sags',
  headline: c => { const n = shortCrests(c).length; return { text: `${vc(c).length} · short ${n}`, over: n > 0 } },
  start: c => shortCrests(c).filter(g => !(g.quality?.flags ?? []).includes('stop-approach'))[0]?.ref.station_ft,
  track: (c, y0, h) => { const l = profileLine(c, y0, h); return <><polyline points={l.pts} fill="none" stroke={TRACK.ink} strokeWidth={1} vectorEffect="non-scaling-stroke" />
    {shortCrests(c).map(g => <ellipse key={g.id} cx={mid(g)} cy={y0 + 4} rx={c.length / 300} ry={4} fill={RED}><title>{`Crest K ${val(g.measures.K)} · ${sta(mid(g))}`}</title></ellipse>)}</> },
  trackLabel: 'Line: centre-line elevation. Red dots: crests too short for 55 mph.',
  places: c => shortCrests(c).map(g => place(g.id.replace(/^.*:/, ''), 'sight', `Crest K ${val(g.measures.K)}, needs ${g.required?.K_55}`, g.ref.station_ft, end(g, 0),
    `${sta(g.ref.station_ft)} to ${sta(end(g, 0))}: ${val(g.measures.g1_pct)?.toFixed(1)}% to ${val(g.measures.g2_pct)?.toFixed(1)}% over ${val(g.measures.length_ft)} ft.${(g.quality?.flags ?? []).includes('stop-approach') ? ' At a stop, where traffic is stopping.' : ''}`, K_RULE)),
  items: c => shortCrests(c).map(g => {
    const v = g.speed_mph ?? 55, K = g.required?.[`K_${v}`], S = g.required?.[`ssd_${v}`]
    return { station_ft: mid(g), text: `${sta(g.ref.station_ft)} to ${sta(end(g, 0))} · crest vertical curve · ${v} mph · K ${val(g.measures.K) ?? '–'}, needed ${K ?? '–'} · sight distance provided ${val(g.measures.ssd_provided_ft) ?? '–'} ft, needed ${S ?? '–'} ft${(g.quality?.flags ?? []).includes('stop-approach') ? ' · at a stop' : ''}` }
  }),
  card: (c, st) => {
    const g = vc(c).find(x => st >= x.ref.station_ft - 50 && st <= end(x, 0) + 50), n = shortCrests(c).length, l = profileLine(c, 0, 44)
    const whole = `${plural(vc(c).length, 'vertical curve')}; ${n} crest${n === 1 ? '' : 's'} too short for 55 mph. Elevation ${Math.round(l.lo)} to ${Math.round(l.hi)} ft.`
    if (!g) return { where: 'Whole road · profile', title: n ? `${plural(n, 'crest')} too short` : 'Every crest is long enough', over: n > 0, body: whole, note: K_RULE }
    const bad = g.verdict === 'short'
    return { where: `${sta(g.ref.station_ft)} to ${sta(end(g, 0))} · ${g.curve_type}`, title: `${g.curve_type === 'crest' ? 'Crest' : 'Sag'} K ${val(g.measures.K)}${bad ? `, needs ${g.required?.K_55}` : ''}`, over: bad && g.curve_type === 'crest',
      body: `${val(g.measures.g1_pct)?.toFixed(1)}% to ${val(g.measures.g2_pct)?.toFixed(1)}% over ${val(g.measures.length_ft)} ft. ${whole}`, note: K_RULE }
  },
}

const GRADE_RULE = 'Measured: grade over **100 ft** of the LiDAR centre-line profile.\nStandard: **no grade limit** applies to an existing road, so nothing is red.'
export const gradesL: Layer = {
  key: 'grades', tool: 'strip', label: 'Grades',
  headline: c => { const g = grades(c).map(x => Math.abs(x[1])); return g.length ? { text: `up to ${Math.max(...g).toFixed(1)}%` } : null },
  track: (c, y0, h) => { const y = (g: number) => y0 + h / 2 - (Math.max(-6, Math.min(6, g)) / 6) * (h / 2 - 1)
    return <><line x1={0} x2={c.length} y1={y0 + h / 2} y2={y0 + h / 2} stroke="#D6D6D0" vectorEffect="non-scaling-stroke" />
      <polyline points={grades(c).map(([s, g]) => `${s},${y(g).toFixed(1)}`).join(' ')} fill="none" stroke={TRACK.ink} strokeWidth={1} vectorEffect="non-scaling-stroke" /></> },
  trackLabel: 'Grade per 100 ft, −6% to +6% about the middle line (+ = rising going south).',
  places: () => [],
  card: (c, st) => {
    const g = grades(c), here = g.reduce<[number, number] | undefined>((b, x) => (!b || Math.abs(x[0] - st) < Math.abs(b[0] - st) ? x : b), undefined)
    const top = g.reduce<[number, number] | undefined>((b, x) => (!b || Math.abs(x[1]) > Math.abs(b[1]) ? x : b), undefined)
    return { where: sta(st), title: here ? `${here[1] >= 0 ? 'Rising' : 'Falling'} ${Math.abs(here[1]).toFixed(1)}% going south` : 'Grade not measured here',
      body: top ? `Steepest on the road: ${Math.abs(top[1]).toFixed(1)}% at ${sta(top[0])}.` : '', note: GRADE_RULE }
  },
}

const H_RULE = 'Standard: MUTCD 11th ed. Table 2C-4: a curve sign is needed when its **advisory speed is under the limit**.\nMeasured: radius from the **painted centre line**; advisory speed by the Green Book **point-mass formula**.'
const hc = (c: LayerCtx) => c.geometry.filter(g => g.kind === 'horizontal_curve')
export const curvesH: Layer = {
  key: 'horizontal', tool: 'strip', label: 'Curves',
  headline: c => { const n = hc(c).filter(g => g.verdict !== 'meets').length; return { text: n ? `${n} need a sign` : 'none need a sign', over: n > 0 } },
  track: (c, y0, h) => <>{hc(c).map(g => <rect key={g.id} x={g.ref.station_ft} width={end(g, 0) - g.ref.station_ft} y={y0 + h / 2 - 5} height={10} fill={g.verdict === 'meets' ? TRACK.grey : RED}><title>{`Radius ${val(g.measures.radius_ft)?.toLocaleString()} ft · ${sta(g.ref.station_ft)}`}</title></rect>)}</>,
  trackLabel: 'Bars: horizontal curves. Red: one that needs a curve sign.',
  places: c => hc(c).map(g => place(g.id.replace(/^.*:/, ''), 'sight', `Bend, radius ${val(g.measures.radius_ft)?.toLocaleString()} ft`, g.ref.station_ft, end(g, 0), (g.finding ?? '').split('. ').slice(0, 2).join('. ') + '.', H_RULE, undefined, g.verdict !== 'meets')),
  card: c => { const n = hc(c).length, bad = hc(c).filter(g => g.verdict !== 'meets').length, slow = hc(c).filter(g => g.verdict === 'meets' && (val(g.measures.advisory_mph) ?? 99) < 55)
    return { where: 'Whole road · plan', title: bad ? `${plural(bad, 'curve')} need a sign` : 'No curve needs a sign', over: bad > 0, body: bad ? `${plural(n, 'bend')}; ${bad} can't be driven at the 55-mph limit without a curve warning.` : slow.length
        ? `${plural(n, 'gentle bend')}. ${slow.map(g => `The one at ${sta(g.ref.station_ft)} reads ${val(g.measures.advisory_mph)} mph, but traffic there is stopping at or starting from a stop sign`).join('; ')}; the others can be driven above 55 mph, so no curve warning is called for.`
        : `${plural(n, 'gentle bend')}; every one can be driven above 55 mph, so no curve warning is called for.`, note: H_RULE } },
}

export const STRIP: Layer[] = [curvesV, gradesL, curvesH]
