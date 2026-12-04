// Section layers: Foreslope, Backslope, Ditch depth, Shoulder, Clear zone, Objects in it. Each is measured on every
// 25-ft LiDAR section, both sides; the plan shades the roadside where the layer applies.
import type { Section } from '../../contract'
import { sta } from '../../data/format'
import { TRACK, Unmeasured } from '../TrackChart'
import { INK, place, plural, RED, side, val, type Draw, type Layer, type LayerCtx } from './types'

const RDG = 'Standard: Roadside Design Guide, 4th ed.: **1:4 or flatter** is recoverable, **1:3 to 1:4** traversable, **steeper than 1:3** critical.\nMeasured: from the pavement edge to the **ditch bottom**.'
type K = 'L' | 'R'
const SIDES: [K, 1 | -1][] = [['L', -1], ['R', 1]]
const edgeOf = (s: Section, k: K) => (k === 'L' ? s.pavement_edge_ft?.L ?? -10 : s.pavement_edge_ft?.R ?? 10)
const ditchOff = (s: Section, k: K) => { const v = (s.ditch_offset_ft as Record<string, unknown> | undefined)?.[k]; return typeof v === 'number' ? v : undefined }
const sideWord = (c: LayerCtx, k: K) => (k === 'L' ? c.names.ditchL : c.names.ditchR)
const near = (c: LayerCtx, st: number) => c.sections.reduce<Section | undefined>((b, s) => (!b || Math.abs(s.ref.station_ft - st) < Math.abs(b.ref.station_ft - st) ? s : b), undefined)
const ratio = (v: number) => `1:${v.toFixed(1)}`
/** ticks by side on the track: left (east) above the middle line, right (west) below */
const ticks = (c: LayerCtx, y0: number, h: number, items: { s: number; k: K; red?: boolean; title?: string }[]) => <>
  <line x1={0} x2={c.length} y1={y0 + h / 2} y2={y0 + h / 2} stroke="#D6D6D0" vectorEffect="non-scaling-stroke" />
  {items.map((x, i) => <rect key={i} x={x.s - c.length / 1600} width={c.length / 800} y={x.k === 'L' ? y0 + 2 : y0 + h / 2 + 1} height={h / 2 - 3} fill={x.red ? RED : TRACK.ink}>{x.title && <title>{x.title}</title>}</rect>)}</>

/* ---------- Foreslope ---------- */
const fore = (c: LayerCtx) => c.sections.flatMap(s => SIDES.map(([k]) => ({ s, k, v: side(s, 'foreslope_ratio', k) }))).filter((x): x is { s: Section; k: K; v: number } => x.v != null)
const steep = (c: LayerCtx) => fore(c).filter(x => x.v < 4)
/** neighbouring steep sides (within 50 ft, same side) are one stretch, opened at its steepest */
function stretches(c: LayerCtx) {
  const out: { k: K; xs: { s: Section; v: number }[] }[] = []
  for (const k of ['L', 'R'] as const) {
    for (const x of steep(c).filter(q => q.k === k).sort((a, b) => a.s.ref.station_ft - b.s.ref.station_ft)) {
      const l = out.filter(g => g.k === k).pop()
      if (l && x.s.ref.station_ft - l.xs[l.xs.length - 1]!.s.ref.station_ft <= 50) l.xs.push(x); else out.push({ k, xs: [x] })
    }
  }
  return out.sort((a, b) => a.xs[0]!.s.ref.station_ft - b.xs[0]!.s.ref.station_ft)
}
export const foreslope: Layer = {
  key: 'foreslope', tool: 'section', label: 'Foreslope',
  headline: c => { const n = fore(c).filter(x => x.v < 3).length; return { text: n ? `${n} over 1:3` : 'none over 1:3', over: n > 0 } },
  start: c => [...fore(c)].sort((a, b) => a.v - b.v)[0]?.s.ref.station_ft,
  draw: c => {
    const d: Draw = { bands: [], labels: [] }
    for (const x of fore(c)) {
      const doff = ditchOff(x.s, x.k)
      if (doff == null || x.v >= 6) continue
      const e = edgeOf(x.s, x.k), crit = x.v < 3
      d.bands!.push({ s0: x.s.ref.station_ft - 12.5, s1: x.s.ref.station_ft + 12.5, o0: e, o1: doff, fill: crit ? RED : INK, opacity: crit ? 0.4 : x.v < 4 ? 0.32 : 0.1, title: `Foreslope ${ratio(x.v)}` })
      if (x.v < 4) d.labels!.push({ s: x.s.ref.station_ft, o: doff + (x.k === 'L' ? -5 : 5), text: ratio(x.v), tone: crit ? 'red' : 'ink' })
    }
    return d
  },
  track: (c, y0, h) => ticks(c, y0, h, steep(c).map(x => ({ s: x.s.ref.station_ft, k: x.k, red: x.v < 3, title: `${ratio(x.v)} · ${sta(x.s.ref.station_ft)}` }))),
  trackLabel: 'Ticks: sides between 1:3 and 1:4, east above, west below. Red: steeper than 1:3.',
  places: c => stretches(c).map(g => {
    const w = [...g.xs].sort((a, b) => a.v - b.v)[0]!, a = g.xs[0]!.s.ref.station_ft, b = g.xs[g.xs.length - 1]!.s.ref.station_ft
    return place(`fore-${g.k}-${Math.round(a)}`, 'clear-zone', `Foreslope ${ratio(w.v)}, ${w.v < 3 ? 'critical' : 'not recoverable'}`, w.s.ref.station_ft, undefined,
      `${sideWord(c, g.k)} side${g.xs.length > 1 ? `, ${g.xs.length} sections from ${sta(a)} to ${sta(b)}` : ''}. Ditch ${(side(w.s, 'ditch_depth_ft', g.k) ?? 0).toFixed(1)} ft deep.`, RDG, undefined, w.v < 3)
  }),
  card: (c, st) => {
    const s = near(c, st), all = fore(c), n34 = all.filter(x => x.v >= 3 && x.v < 4).length, n3 = all.filter(x => x.v < 3).length
    const whole = `Whole road: ${plural(n34, 'side')} between 1:3 and 1:4, ${n3 ? `${n3} steeper` : 'none steeper'}.`
    const here = s ? SIDES.map(([k]) => ({ k, v: side(s, 'foreslope_ratio', k) })).filter((x): x is { k: K; v: number } => x.v != null) : []
    if (!s || !here.length) return { where: sta(st), title: 'No ditch here', body: `No foreslope where the ditch is under 0.3 ft deep. ${whole}`, note: RDG }
    const w = here.sort((a, b) => a.v - b.v)[0]!
    const dep = side(s, 'ditch_depth_ft', w.k), doff = ditchOff(s, w.k), back = side(s, 'backslope_ratio', w.k)
    return { where: `${sta(s.ref.station_ft)} · ${sideWord(c, w.k).toLowerCase()} side`, title: `Foreslope ${ratio(w.v)}${w.v < 3 ? ', critical' : w.v < 4 ? ', not recoverable' : ', recoverable'}`, over: w.v < 3,
      body: `Ditch ${dep?.toFixed(1) ?? '–'} ft deep${doff != null ? `, ${Math.abs(doff - edgeOf(s, w.k)).toFixed(1)} ft past the edge` : ''}${back != null ? `; backslope ${ratio(back)}` : ''}.${gap(s, w.k) ? ' The scan has a hole between the edge and this ditch, so its depth is not observed directly; the ground does fall steeply off the edge.' : ''} ${whole}`, note: RDG }
  },
}

/* ---------- Backslope ---------- */
const BACK_RULE = 'Guidance: Roadside Design Guide, 4th ed.: a backslope of **1:3 or flatter** is traversable; steeper ones are fine if smooth.\nMeasured: ditch bottom to the **top of the bank**.\nLimit: **none applied**.'
const back = (c: LayerCtx) => c.sections.flatMap(s => SIDES.map(([k]) => ({ s, k, v: side(s, 'backslope_ratio', k), top: (s.backslope_top_ft as Record<string, unknown> | undefined)?.[k] as number | undefined }))).filter((x): x is { s: Section; k: K; v: number; top: number | undefined } => x.v != null)
export const backslope: Layer = {
  key: 'backslope', tool: 'section', label: 'Backslope',
  headline: c => { const n = back(c).filter(x => x.v < 3).length; return { text: n ? `${n} over 1:3` : 'none over 1:3' } },
  draw: c => ({ bands: back(c).filter(x => x.v < 6 && x.top != null && ditchOff(x.s, x.k) != null).map(x => ({ s0: x.s.ref.station_ft - 12.5, s1: x.s.ref.station_ft + 12.5, o0: ditchOff(x.s, x.k)!, o1: x.top!, fill: INK, opacity: x.v < 3 ? 0.32 : 0.12, title: `Backslope ${ratio(x.v)}` })),
    labels: back(c).filter(x => x.v < 3 && x.top != null).map(x => ({ s: x.s.ref.station_ft, o: x.top! + (x.k === 'L' ? -4 : 4), text: ratio(x.v) })) }),
  track: (c, y0, h) => ticks(c, y0, h, back(c).filter(x => x.v < 3).map(x => ({ s: x.s.ref.station_ft, k: x.k, title: `${ratio(x.v)} · ${sta(x.s.ref.station_ft)}` }))),
  trackLabel: 'Ticks: backslopes steeper than 1:3, east above, west below. No limit applies, so nothing is red.',
  places: () => [],
  card: (c, st) => {
    const s = near(c, st), here = s ? SIDES.map(([k]) => ({ k, v: side(s, 'backslope_ratio', k), hgt: side(s, 'backslope_height_ft', k) })).filter(x => x.v != null) : []
    const n = back(c).filter(x => x.v < 3).length
    return { where: s ? sta(s.ref.station_ft) : sta(st), title: here.length ? here.map(x => `${sideWord(c, x.k)} ${ratio(x.v!)}`).join(' · ') : 'No backslope here',
      body: `${here.map(x => x.hgt != null ? `${sideWord(c, x.k)} bank ${x.hgt.toFixed(1)} ft high` : '').filter(Boolean).join(', ')}${here.length ? '. ' : ''}Whole road: ${plural(n, 'side')} steeper than 1:3.`, note: BACK_RULE }
  },
}

/* ---------- Ditch depth ---------- */
const DITCH_RULE = 'Measured: ground at the pavement edge **minus the ditch bottom**: the first low past the edge at least **0.5 ft deep** with ground rising beyond it (a field lower than the ditch is not the ditch).\nScan gaps: where the scan has a hole between the edge and the ditch, the depth is **not observed directly** and is left out of the deepest.\nLimit: **none applied**.'
/** no LiDAR ground over 5 ft between the edge and this ditch: its depth is not observed directly (100+45) */
const gap = (s: Section, k: K) => (s.quality?.flags ?? []).includes(`ditch-beyond-scan-gap:${k}`)
const depths = (c: LayerCtx, k: K) => c.sections.filter(s => !gap(s, k)).map(s => [s.ref.station_ft, side(s, 'ditch_depth_ft', k)] as [number, number | undefined]).filter((x): x is [number, number] => x[1] != null)
export const ditch: Layer = {
  key: 'ditch', tool: 'section', label: 'Ditch depth',
  headline: c => { const v = [...depths(c, 'L'), ...depths(c, 'R')].map(x => x[1]); return v.length ? { text: `to ${Math.max(...v).toFixed(1)} ft` } : null },
  draw: c => ({ labels: c.sections.filter(s => Math.round(s.ref.station_ft) % 100 < 25).flatMap(s => SIDES.flatMap(([k]) => {
    const v = side(s, 'ditch_depth_ft', k), o = ditchOff(s, k)
    return v != null && o != null ? [{ s: s.ref.station_ft, o: o + (k === 'L' ? -4 : 4), text: `${v.toFixed(1)} ft` }] : []
  })) }),
  track: (c, y0, h) => {
    const y = (v: number, top: boolean) => top ? y0 + h / 2 - (Math.min(v, 6) / 6) * (h / 2 - 1) : y0 + h / 2 + (Math.min(v, 6) / 6) * (h / 2 - 1)
    return <><line x1={0} x2={c.length} y1={y0 + h / 2} y2={y0 + h / 2} stroke="#D6D6D0" vectorEffect="non-scaling-stroke" />
      {(['L', 'R'] as const).map(k => <polyline key={k} points={depths(c, k).map(([s, v]) => `${s},${y(v, k === 'L').toFixed(1)}`).join(' ')} fill="none" stroke={TRACK.ink} strokeWidth={1} vectorEffect="non-scaling-stroke" />)}</>
  },
  trackLabel: 'Ditch depth by side, 0 to 6 ft out from the middle line: east up, west down.',
  places: () => [],
  card: (c, st) => {
    const s = near(c, st), here = s ? SIDES.map(([k]) => ({ k, v: side(s, 'ditch_depth_ft', k) })).filter(x => x.v != null) : []
    return { where: s ? sta(s.ref.station_ft) : sta(st), title: here.length ? here.map(x => `${sideWord(c, x.k)} ${x.v!.toFixed(1)} ft`).join(' · ') : 'No ditch here',
      body: 'Low spots where water collects are on the Safety tool.', note: DITCH_RULE }
  },
}

/* ---------- Shoulder ---------- */
export const shoulder: Layer = {
  key: 'shoulder', tool: 'section', label: 'Shoulder',
  headline: c => (c.sections.some(s => side(s, 'shoulder_width_ft', 'L') != null || side(s, 'shoulder_width_ft', 'R') != null) ? null : { text: 'none paved' }),
  track: c => <Unmeasured s0={0} s1={c.length} />,
  trackLabel: 'Pale: no paved shoulder to measure.',
  places: () => [],
  card: () => ({ where: 'Whole road', title: 'No paved shoulder', body: 'Past the asphalt is a 1–2.5 ft unpaved strip falling with the ground. Its outer line differs by about a foot between the photos and the LiDAR, so its width is not given.', note: 'Edge drop-off at the pavement edge is on Pavement › Edge.' }),
}

/* ---------- Clear zone ---------- */
const CZ_RULE = 'Recoverable width: from the edge line out to the first **slope steeper than 1:4**, **ditch bottom** or **fixed object**.\nClear zone: Roadside Design Guide, 4th ed., Table 3-1, at **55 mph** and **under 750 vehicles a day** (traffic is not on file), by the foreslope.\nCautious reading: **every ditch ends** the recoverable width. A gentle ditch a car could cross (the Guide\'s Figures 3-6 and 3-7) is not yet counted through.\nSee also: sides with a foreslope steeper than 1:4 are on **Foreslope**.'
type CZ = { from_ft?: number; to_ft?: number; status?: string; limit?: string }
const cz = (s: Section, k: K) => (s.clear_zone_ft as Record<string, CZ> | undefined)?.[k]
const rec = (s: Section, k: K) => val((s.recoverable_width_ft as Record<string, unknown> | undefined)?.[k])
const pavedS = (c: LayerCtx) => c.sections.filter(s => !(s.quality?.flags ?? []).some(f => f.startsWith('unpaved')))
const czSides = (c: LayerCtx) => pavedS(c).flatMap(s => SIDES.map(([k]) => ({ s, k, z: cz(s, k) }))).filter(x => x.z?.status)
const CZ_WORD: Record<string, string> = { short: 'short of the clear zone', 'within-range': 'within the clear-zone range', meets: 'meets the clear zone' }
/** sides with less recovery room than the clear zone */
export const shortSides = (c: LayerCtx) => czSides(c).filter(x => x.z!.status === 'short').length
export const clearZone: Layer = {
  key: 'clear', tool: 'section', label: 'Clear zone',
  headline: c => { const n = shortSides(c); return { text: `${n.toLocaleString()} short`, over: n > 0 } },
  draw: c => {
    const d: Draw = { bands: [] }
    for (const s of c.sections) for (const [k, g] of SIDES) {
      const w = rec(s, k), tw = (s.traveled_way_edge_ft as Record<string, unknown> | undefined)?.[k], z = cz(s, k)
      if (w == null || typeof tw !== 'number') continue
      const short = z?.status === 'short'
      d.bands!.push({ s0: s.ref.station_ft - 12.5, s1: s.ref.station_ft + 12.5, o0: tw, o1: tw + g * Math.min(w, 60), fill: short ? RED : INK, opacity: short ? 0.22 : 0.1,
        title: `Recoverable ${w.toFixed(1)} ft${z?.from_ft != null ? `, clear zone ${z.from_ft}–${z.to_ft} ft` : ''}` })
    }
    return d
  },
  track: (c, y0, h) => ticks(c, y0, h, czSides(c).filter(x => x.z!.status === 'short').map(x => ({ s: x.s.ref.station_ft, k: x.k, red: true, title: `Recoverable ${rec(x.s, x.k)?.toFixed(1)} ft · ${sta(x.s.ref.station_ft)}` }))),
  trackLabel: 'Red ticks: sides whose recoverable width is short of the clear zone, east above, west below.',
  places: () => [],
  card: (c, st) => {
    const all = czSides(c), cnt = (st: string) => all.filter(x => x.z!.status === st).length
    const n = cnt('short'), steep = cnt('non-recoverable-slope') + cnt('critical-slope')
    const whole = `Whole road: ${n.toLocaleString()} of ${all.length.toLocaleString()} paved sides short, ${cnt('within-range').toLocaleString()} within the range, ${cnt('meets').toLocaleString()} meet; ${steep.toLocaleString()} have a foreslope steeper than 1:4 (see Foreslope).`
    const s = near(c, st), here = s ? SIDES.map(([k]) => ({ k, v: rec(s, k), z: cz(s, k) })).filter(x => x.v != null) : []
    const worst = here.find(x => x.z?.status === 'short') ?? here[0]
    return { where: s ? sta(s.ref.station_ft) : sta(st), title: here.length ? `Recoverable ${here.map(x => `${x.v!.toFixed(0)} ft ${sideWord(c, x.k).toLowerCase()}`).join(', ')}` : 'Not measured here',
      over: here.some(x => x.z?.status === 'short'),
      body: `${worst?.z?.from_ft != null ? `${sideWord(c, worst.k)} side ${CZ_WORD[worst.z.status ?? ''] ?? worst.z.status} of ${worst.z.from_ft}–${worst.z.to_ft} ft${worst.z.limit ? `; the width ends at the ${worst.z.limit}` : ''}. ` : ''}${whole}`, note: CZ_RULE }
  },
}

/* ---------- Objects in it ---------- */
const OBJ_RULE = 'Standard: Roadside Design Guide, 4th ed.: **trees and poles** inside the low end of the clear-zone range are a hazard to a driver leaving the road.\nSign posts, mailboxes: fine **if they break away**, which the LiDAR can\'t show.\nMeasured: distance from the **edge line**.'
type Obj = { station_ft: number; offset_ft: number; from_traveled_way_ft: number; type: string; inside_low_end?: boolean; asset_id?: string; k: K }
/** trees and poles don't give way; whether a sign post or mailbox breaks away can't be seen in the LiDAR */
const rigid = (o: Obj) => /tree|pole/i.test(o.type)
const hazard = (o: Obj) => !!o.inside_low_end && rigid(o)
const objects = (c: LayerCtx): Obj[] => {
  const seen = new Set<string>()
  return c.sections.flatMap(s => SIDES.flatMap(([k]) => (((s.fixed_objects as Record<string, Obj[]> | undefined)?.[k]) ?? []).map(o => ({ ...o, k }))))
    .filter(o => { const id = o.asset_id ?? `${o.station_ft}:${o.offset_ft}`; if (seen.has(id)) return false; seen.add(id); return true })
    .sort((a, b) => a.station_ft - b.station_ft)
}
/** the trees and poles inside the clear zone */
export const hazardObjects = (c: LayerCtx) => objects(c).filter(hazard)
/** trees and poles inside the clear zone */
export const hazards = (c: LayerCtx) => hazardObjects(c).length
export const objectsIn: Layer = {
  key: 'objects', tool: 'section', label: 'Objects in it',
  headline: c => { const n = hazards(c); return { text: `${n}`, over: n > 0 } },
  draw: c => ({ dots: objects(c).map(o => ({ s: o.station_ft, o: o.offset_ft, r: 6, fill: hazard(o) ? RED : INK, shape: hazard(o) ? 'circle' as const : 'ring' as const, title: `${o.type} · ${o.from_traveled_way_ft.toFixed(1)} ft from the edge line` })),
    labels: objects(c).filter(o => hazard(o)).map(o => ({ s: o.station_ft, o: o.offset_ft + (o.k === 'L' ? -6 : 6), text: `${o.type} ${o.from_traveled_way_ft.toFixed(1)} ft`, tone: 'red' as const })) }),
  track: (c, y0, h) => ticks(c, y0, h, objects(c).map(o => ({ s: o.station_ft, k: o.k, red: hazard(o), title: `${o.type} · ${sta(o.station_ft)}` }))),
  trackLabel: 'Ticks: objects near the road, east above, west below. Red: a tree or pole inside the low end of the clear zone.',
  places: c => objects(c).filter(o => hazard(o)).map(o => place(`obj-${o.asset_id ?? Math.round(o.station_ft)}`, 'clear-zone', `${o.type[0]!.toUpperCase()}${o.type.slice(1)} ${o.from_traveled_way_ft.toFixed(1)} ft from the edge line`,
    o.station_ft, undefined, `${sideWord(c, o.k)} side, inside the low end of the clear zone.`, OBJ_RULE, o.asset_id)),
  card: (c, st) => {
    const all = objects(c), inside = all.filter(o => hazard(o)), soft = all.filter(o => o.inside_low_end && !rigid(o)), here = inside.filter(o => Math.abs(o.station_ft - st) < 60)
    const kinds = new Map<string, number>(); for (const o of inside) kinds.set(o.type, (kinds.get(o.type) ?? 0) + 1)
    return { where: here.length ? sta(here[0]!.station_ft) : 'Whole road', title: here.length ? `${here[0]!.type[0]!.toUpperCase()}${here[0]!.type.slice(1)} ${here[0]!.from_traveled_way_ft.toFixed(1)} ft from the edge line` : `${plural(inside.length, 'tree or pole', 'trees and poles')} inside the clear zone`, over: inside.length > 0,
      body: `Whole road: ${[...kinds.entries()].map(([t, n]) => `${n} ${t}${n > 1 ? 's' : ''}`).join(', ') || 'none'} inside the low end of the clear zone. ${soft.length} sign posts and mailboxes stand there too (grey).`, note: OBJ_RULE }
  },
}

export const SECTION: Layer[] = [foreslope, backslope, ditch, shoulder, clearZone, objectsIn]
