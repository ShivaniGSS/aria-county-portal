// Pavement layers: PASER, IRI (ride), Cracks, Potholes and patches, Ruts, Depressions and swells, Width, Crown, Edge.
import type { Distress, Rating, Roughness, Section } from '../../contract'
import { sta } from '../../data/format'
import { Limit, TRACK, Unmeasured } from '../TrackChart'
import { edgePlaces } from '../places'
import { IRI_BANDS } from '../../data/roughness'
import { end, flags, INK, merged, painted, place, plural, RED, side, val, WHITE, type Draw, type Layer, type LayerCtx } from './types'

const IRI_LIMIT = 170, IRI_TOP = 250, STEP_LIMIT = 2, CROWN_MIN = 1
const WHEEL: Record<string, number> = { 'L:outer': -7.65, 'L:inner': -2.05, 'R:inner': 2.05, 'R:outer': 7.65 }

const paved = (r: Roughness) => !flags(r).some(f => f.startsWith('unpaved') || f.startsWith('excluded') || f === 'near-noise-floor')
const iri = (r: Roughness) => val(r.iri_corrected_in_mi)
const lane100 = (c: LayerCtx) => c.roughness.filter(r => r.base_length_ft === 100 && r.wheel_path === 'mean' && paved(r) && iri(r) != null)
const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)]! : NaN }
const rated = (c: LayerCtx) => c.ratings.filter(r => r.system === 'PASER' && typeof r.value === 'number').sort((a, b) => a.ref.station_ft - b.ref.station_ft)
const ratingAt = (c: LayerCtx, st: number) => rated(c).find(r => st >= r.ref.station_ft && st < end(r, 528))
const unpaved = (c: LayerCtx) => c.surface.filter(s => s.type !== 'asphalt')
const pale = (c: LayerCtx, y0: number, h: number) => unpaved(c).map(s => <rect key={`u${s.from_ft}`} x={s.from_ft} width={s.to_ft - s.from_ft} y={y0} height={h} fill={TRACK.pale} />)
const range = (a: number, b: number) => `${sta(a)} to ${sta(b)}`
const edges = (s: Section): [number, number] => [s.pavement_edge_ft?.L ?? -10, s.pavement_edge_ft?.R ?? 10]
/** per-section bands across the pavement, so a band follows the measured edges */
const laneBands = (c: LayerCtx, a: number, b: number, fill: string, opacity: number, title?: string): NonNullable<Draw['bands']> =>
  c.sections.filter(s => s.ref.station_ft >= a - 12.5 && s.ref.station_ft < b + 12.5).map(s => {
    const [l, r] = edges(s)
    return { s0: Math.max(a, s.ref.station_ft - 12.5), s1: Math.min(b, s.ref.station_ft + 12.5), o0: l, o1: r, fill, opacity, title }
  }).filter(x => x.s1 > x.s0)
const edgeLine = (c: LayerCtx, k: 'L' | 'R') => c.sections.filter(painted).map(s => [s.ref.station_ft, edges(s)[k === 'L' ? 0 : 1]] as [number, number])

/* ---------- Condition (PASER) ---------- */
export const PASER_GREY: Record<number, string> = { 10: '#E6E6E2', 9: '#D9D9D4', 8: '#C9C9C3', 7: '#B5B5AF', 6: '#9A9A94', 5: '#6B6B66' }
const PASER_OP: Record<number, number> = { 10: 0.03, 9: 0.04, 8: 0.05, 7: 0.06, 6: 0.12, 5: 0.2 }
const PASER_RULE = 'Standard: PASER asphalt manual (Wisconsin TIC 2002). A rating of **4 or lower** means structural improvement (an **overlay**).\nMeasured: rated **by eye from the photos**, every tenth of a mile.'
const PASER_MIN = 4

function paserRuns(c: LayerCtx) {
  const runs: Rating[][] = []
  for (const r of rated(c).filter(x => (x.value as number) <= PASER_MIN)) {
    const l = runs[runs.length - 1]
    if (l && Math.abs(r.ref.station_ft - end(l[l.length - 1]!, 528)) <= 1) l.push(r); else runs.push([r])
  }
  return runs
}
const bd = (r: Rating, k: string) => { const v = (r.breakdown as Record<string, unknown> | undefined)?.[k]; return typeof v === 'number' ? v : 0 }

export const condition: Layer = {
  key: 'condition', tool: 'pavement', label: 'PASER', window: [30, 70],
  headline: c => { const v = rated(c).map(r => r.value as number); return v.length ? { text: `${Math.min(...v)}–${Math.max(...v)}`, over: Math.min(...v) <= PASER_MIN } : null },
  draw: c => {
    const d: Draw = { veil: true, bands: [], lines: [], labels: [] }
    for (const r of rated(c)) {
      const v = r.value as number, a = r.ref.station_ft, b = end(r, 528), bad = v <= PASER_MIN
      d.bands!.push(...laneBands(c, a, b, bad ? RED : INK, bad ? 0.22 : PASER_OP[v] ?? 0.15, `PASER ${v}`))
      for (const x of [a, b]) d.lines!.push({ pts: [[x, -16], [x, 16]], stroke: INK, px: 1.5 })
      for (let s = Math.ceil((a + 30 - 50) / 100) * 100 + 50; s < b - 30; s += 100) d.labels!.push({ s, o: -22, text: `PASER ${v}`, tone: bad ? 'onred' : 'ink' })
    }
    return d
  },
  track: (c, y0, h) => <>{pale(c, y0, h)}{rated(c).map(r => <rect key={r.ref.station_ft} x={r.ref.station_ft + 8} width={end(r, 528) - r.ref.station_ft - 16} y={y0 + 2} height={h - 4}
    fill={(r.value as number) <= PASER_MIN ? RED : PASER_GREY[r.value as number] ?? TRACK.grey}><title>{`PASER ${r.value} · ${range(r.ref.station_ft, end(r, 528))}`}</title></rect>)}</>,
  trackLabel: 'Each block is a tenth-mile with its PASER rating, darker = worse. Red: 4 or lower.',
  places: c => paserRuns(c).map(g => {
    const a = g[0]!.ref.station_ft, b = end(g[g.length - 1]!, 528)
    const al = g.reduce((s, r) => s + bd(r, 'stops_with_alligator'), 0), wp = g.reduce((s, r) => s + bd(r, 'stops_with_wheel_path_longitudinal'), 0), n = g.reduce((s, r) => s + bd(r, 'judged'), 0)
    return place(`paser-${Math.round(a)}`, 'distress', `PASER ${g[0]!.value}`, a, b, `Alligator cracking at ${al} of ${n} photo stops, wheel-path cracks at ${wp}. ${range(a, b)}.`, PASER_RULE)
  }),
  card: (c, st) => {
    const r = ratingAt(c, st), all = rated(c)
    const counts = new Map<number, number>(); for (const x of all) counts.set(x.value as number, (counts.get(x.value as number) ?? 0) + 1)
    const [mode, nm] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0] ?? [0, 0]
    const low = all.filter(x => (x.value as number) <= PASER_MIN).length
    const whole = `Whole road: PASER ${mode} on ${nm} of ${all.length} tenth-miles${low ? `; ${low} at 4 or lower` : ''}.`
    if (!r) return { where: sta(st), title: 'Not rated here', body: `Gravel and the crossings are not rated. ${whole}`, note: PASER_RULE }
    const v = r.value as number, ir = lane100(c).filter(x => x.ref.station_ft >= r.ref.station_ft && x.ref.station_ft < end(r, 528)).map(x => Math.round(iri(x)!))
    const ride = ir.length ? ` IRI ${Math.min(...ir) === Math.max(...ir) ? Math.min(...ir) : `${Math.min(...ir)}–${Math.max(...ir)}`} in/mi here${Math.max(...ir) > IRI_LIMIT ? `, over ${IRI_LIMIT} in places` : ''} (measured from the LiDAR; see IRI).` : ''
    return { where: `${range(r.ref.station_ft, end(r, 528))} · both lanes`, title: v <= PASER_MIN ? `PASER ${v}: needs an overlay` : `PASER ${v}${r.category ? ` · ${r.category}` : ''}`, over: v <= PASER_MIN,
      body: `Alligator cracking at ${bd(r, 'stops_with_alligator')} of ${bd(r, 'judged')} photo stops, wheel-path cracks at ${bd(r, 'stops_with_wheel_path_longitudinal')}.${ride} ${whole}`, note: PASER_RULE }
  },
}

/* ---------- Ride (IRI) ---------- */
const IRI_RULE = 'Measured: IRI (International Roughness Index) from the **LiDAR profile**, with the survey\'s own **noise removed**.\nOn the plan: lines mark the **four wheel paths** where it was measured, coloured by **FHWA ride quality**.\nNumbers: each lane\'s IRI **per 100 ft**, the mean of its two wheel paths.'
const iriBand = (v: number) => (v < 95 ? IRI_BANDS[0] : v <= 170 ? IRI_BANDS[1] : IRI_BANDS[2])
const IRI_LEGEND = IRI_BANDS.map(b => ({ color: b.color, label: `${b.label}: ${b.range} in/mi` }))
const roughAt = (c: LayerCtx) => {
  const at = new Map<number, { a: number; b: number; L?: number; R?: number }>()
  for (const r of lane100(c)) {
    const cur = at.get(r.ref.station_ft) ?? { a: r.ref.station_ft, b: end(r, 100) }
    if (r.lane === 'L' || r.lane === 'R') cur[r.lane] = iri(r)
    at.set(r.ref.station_ft, cur)
  }
  return [...at.values()].sort((x, y) => x.a - y.a)
}
const lanes = (c: LayerCtx, v: { L?: number; R?: number }) => [v.L != null ? `${Math.round(v.L)} ${c.names.laneL}` : null, v.R != null ? `${Math.round(v.R)} ${c.names.laneR}` : null].filter(Boolean).join(', ')

export const ride: Layer = {
  key: 'ride', tool: 'pavement', label: 'IRI', window: [30, 70],
  headline: c => {
    const v = lane100(c).map(r => iri(r)!), n = roughAt(c).filter(x => Math.max(x.L ?? 0, x.R ?? 0) > IRI_LIMIT).length
    return v.length ? { text: `${Math.round(median(v))}${n ? ` · ${n} rough` : ''}`, over: n > 0 } : null
  },
  start: c => { const w = roughAt(c).sort((x, y) => Math.max(y.L ?? 0, y.R ?? 0) - Math.max(x.L ?? 0, x.R ?? 0))[0]; return w ? w.a + 50 : undefined },
  draw: c => {
    const d: Draw = { veil: true, lines: [], labels: [] }
    for (const r of c.roughness) {
      if (r.base_length_ft !== 100 || r.wheel_path === 'mean') continue
      const off = WHEEL[`${r.lane}:${r.wheel_path}`]
      if (off == null) continue
      const a = r.ref.station_ft, b = end(r, 100), v = paved(r) ? iri(r) : undefined
      const pts: [number, number][] = [[a, off], [b, off]]
      if (v == null) d.lines!.push({ pts, stroke: WHITE, px: 2, dash: '2 4', title: 'Not measured here' })
      else d.lines!.push({ pts, stroke: iriBand(v).color, px: v > IRI_LIMIT ? 3 : 2, halo: true, title: `IRI ${Math.round(v)} in/mi, ${iriBand(v).label.toLowerCase()}` })
    }
    for (const r of lane100(c)) { const v = iri(r)!; d.labels!.push({ s: r.ref.station_ft + 50, o: r.lane === 'L' ? -15 : 15, text: `IRI ${Math.round(v)}`, tone: v > IRI_LIMIT ? 'red' : 'ink' }) }
    return d
  },
  track: (c, y0, h) => {
    const y = (v: number) => y0 + h - (Math.min(v, IRI_TOP) / IRI_TOP) * h
    const line = (lane: 'L' | 'R') => lane100(c).filter(r => r.lane === lane).sort((a, b) => a.ref.station_ft - b.ref.station_ft).map(r => `${r.ref.station_ft + 50},${y(iri(r)!).toFixed(1)}`).join(' ')
    return <>{pale(c, y0, h)}<Limit length={c.length} y={y(IRI_LIMIT)} />
      {(['L', 'R'] as const).map(l => <polyline key={l} points={line(l)} fill="none" stroke={TRACK.ink} strokeWidth={1} vectorEffect="non-scaling-stroke" />)}
      {lane100(c).map(r => <rect key={`${r.lane}${r.ref.station_ft}`} x={r.ref.station_ft} width={100} y={y0 + h - (r.lane === 'L' ? 8 : 4)} height={3.5} fill={iriBand(iri(r)!).color}><title>{`${r.lane === 'L' ? c.names.laneL : c.names.laneR} ${sta(r.ref.station_ft)}: IRI ${Math.round(iri(r)!)} in/mi, ${iriBand(iri(r)!).label.toLowerCase()}`}</title></rect>)}</>
  },
  trackLabel: `Lines: each lane's IRI per 100 ft; dashed: ${IRI_LIMIT} in/mi. Strips under them, one per lane: dark green good (under 95), light violet fair (95–170), red poor (over 170).`,
  places: c => roughAt(c).filter(x => Math.max(x.L ?? 0, x.R ?? 0) > IRI_LIMIT).map(x =>
    place(`iri100-${Math.round(x.a)}`, 'rough', `IRI ${[x.L, x.R].filter((v): v is number => v != null).map(Math.round).join(' and ')} in/mi`, x.a, x.b,
      `${lanes(c, x)} over this 100 ft. ${range(x.a, x.b)}.`, IRI_RULE)),
  card: (c, st) => {
    const x = roughAt(c).find(r => st >= r.a && st < r.b)
    const n = roughAt(c).filter(r => Math.max(r.L ?? 0, r.R ?? 0) > IRI_LIMIT).length
    const whole = `Whole road: about ${Math.round(median(lane100(c).map(r => iri(r)!)))} in/mi (this survey’s 1-ft profile may read up to 6–7 % low); ${n ? `${plural(n, '100-ft stretch', '100-ft stretches')} over ${IRI_LIMIT}` : `none over ${IRI_LIMIT}`}.`
    if (!x) return { where: sta(st), title: 'IRI not measured here', body: `Gravel, crossings and spots where the wheel paths could not be placed are left out (white dashes). ${whole}`, note: IRI_RULE, legend: IRI_LEGEND }
    const w = Math.max(x.L ?? 0, x.R ?? 0)
    return { where: `${range(x.a, x.b)} · both lanes`, title: `IRI ${lanes(c, x)} · ${w > IRI_LIMIT ? 'poor' : w >= 95 ? 'fair' : 'good'}`, over: w > IRI_LIMIT,
      body: `In/mi over this 100 ft, ${w > IRI_LIMIT ? `over the FHWA ${IRI_LIMIT} limit for poor ride` : w >= 95 ? 'fair by FHWA (95–170)' : 'good by FHWA (under 95)'}. ${whole}`, note: IRI_RULE, legend: IRI_LEGEND }
  },
}

/* ---------- Cracks ---------- */
const CRACK = ['transverse', 'longitudinal', 'alligator', 'edge'] as const
const CRACK_RULE = 'Measured: cracks seen in each photo, in the stretch **24 to 78 ft ahead** of the camera. Each box is one photo\'s stretch: the cracks named were seen somewhere in it, **not traced one by one**.\nNot measured: **crack width**, so severity is not given.\nIn the LiDAR: the wider cracks also show as **thin dark lines** in the LiDAR picture.\nTip: click a box to look from that photo.'
const isCrack = (d: Distress) => (CRACK as readonly string[]).includes(d.type)
/** the photo stop a photo record came from (its id carries the stop) and the stretch it rated */
const stopOf = (d: Distress) => d.id.split(':')[2] ?? ''
export interface Stretch { stop: string; photoAt: number; a: number; b: number; transverse: number; wheel: boolean; centre: boolean; alligator: boolean; edge: boolean }
function stretches(c: LayerCtx): Stretch[] {
  const by = new Map<string, Stretch>()
  for (const d of c.distresses.filter(isCrack)) {
    const k = stopOf(d), a = d.ref.station_ft, b = end(d, 54)
    const w = by.get(k) ?? { stop: k, photoAt: a - 24, a, b, transverse: 0, wheel: false, centre: false, alligator: false, edge: false }
    if (d.type === 'transverse') w.transverse += val(d.quantity) ?? 1
    if (d.type === 'longitudinal') { if (d.ref.side === 'C') w.centre = true; else w.wheel = true }
    if (d.type === 'alligator') w.alligator = true
    if (d.type === 'edge') w.edge = true
    by.set(k, w)
  }
  return [...by.values()].sort((x, y) => x.a - y.a)
}
/** what one photo saw, in words: "2 transverse · wheel path · alligator" */
export const seenText = (w: Stretch) => [w.transverse ? `${Math.round(w.transverse)} transverse` : '', w.wheel ? 'wheel path' : '', w.centre ? 'centre joint' : '',
  w.alligator ? 'alligator' : '', w.edge ? 'edge' : ''].filter(Boolean).join(' · ')
/** the cracks seen from one photo stop (by its id), for the outline on the photo; null where none were recorded */
export const crackStretch = (c: LayerCtx, stop: string) => stretches(c).find(w => w.stop === stop.toLowerCase()) ?? null

/** a photo window counts in the tenth-mile holding its midpoint, as the PASER rating does (ratings.py) */
const mid54 = (d: { ref: { station_ft: number; station_end_ft?: number } }) => (d.ref.station_ft + end(d, 54)) / 2
const inSeg = (s: number, r: Rating) => s >= r.ref.station_ft && s < end(r, 528)
export const cracks: Layer = {
  key: 'cracks', tool: 'pavement', label: 'Cracks', window: [30, 70],
  headline: c => ({ text: c.distresses.filter(isCrack).length.toLocaleString() }),
  draw: c => {
    const d: Draw = { veil: true, bands: [], labels: [] }
    for (const w of stretches(c)) {
      const sec = c.sections.reduce<Section | undefined>((b, s) => (!b || Math.abs(s.ref.station_ft - (w.a + w.b) / 2) < Math.abs(b.ref.station_ft - (w.a + w.b) / 2) ? s : b), undefined)
      const [l, r] = sec ? edges(sec) : [-10, 10]
      d.bands!.push({ s0: w.a + 1.5, s1: w.b - 1.5, o0: l + 0.6, o1: r - 0.6, fill: INK, opacity: 0, stroke: INK, pick: w.photoAt, title: `Seen from the photo at ${sta(w.photoAt)}: ${seenText(w)}` })
      d.labels!.push({ s: (w.a + w.b) / 2, o: l / 2, text: seenText(w), tone: 'ink' })
    }
    return d
  },
  track: (c, y0, h) => {
    const segs = rated(c).map(r => ({ a: r.ref.station_ft, b: end(r, 528), n: c.distresses.filter(d => isCrack(d) && inSeg(mid54(d), r)).length }))
    const mx = Math.max(1, ...segs.map(s => s.n))
    return <>{pale(c, y0, h)}{segs.map(s => <rect key={s.a} x={s.a + 8} width={s.b - s.a - 16} y={y0 + h - (s.n / mx) * (h - 2)} height={(s.n / mx) * (h - 2)} fill={TRACK.grey}><title>{`${s.n} crack records · ${range(s.a, s.b)}`}</title></rect>)}</>
  },
  trackLabel: 'Bars: crack records per tenth-mile. No standard applies, so nothing is red.',
  places: c => merged(c.distresses.filter(d => d.type === 'alligator').map(d => [d.ref.station_ft, end(d, 10)] as [number, number])).map(([a, b]) => place(`alligator-${Math.round(a)}`, 'distress', 'Alligator cracking', a, b,
    `Seen in the photos from ${range(a, b)}. Alligator cracking means the pavement is failing under the wheels.`, CRACK_RULE, undefined, false)),
  card: (c, st) => {
    // the stretch rated by the photo on show (the view stands at the photo), so card, box and photo agree
    const all = stretches(c), w = all.find(x => Math.abs(x.photoAt - st) < 27)
    const r = ratingAt(c, st), inTenth = r ? all.filter(x => inSeg((x.a + x.b) / 2, r)) : []
    const tenth = r ? ` In this tenth-mile (${range(r.ref.station_ft, end(r, 528))}): cracks seen from ${inTenth.length} photos, alligator in ${inTenth.filter(x => x.alligator).length}.` : ''
    if (!w) return { where: `photo at ${sta(st)}`, title: 'No cracks recorded', body: `No crack was recorded in the stretch this photo was rated over (24 to 78 ft ahead).${tenth}`, note: CRACK_RULE }
    const title = w.alligator ? 'Alligator cracking' : w.wheel && w.transverse ? 'Cracked along and across' : w.wheel ? 'Cracked along the wheel paths' : w.transverse ? 'Cracked across' : w.centre ? 'Open centre joint' : 'Edge cracking'
    return { where: `${range(w.a, w.b)} · photo at ${sta(w.photoAt)}`, title, body: `Seen: ${seenText(w)}.${tenth}`, note: CRACK_RULE }
  },
}

/* ---------- Potholes and patches ---------- */
const POT_RULE = 'Pothole: an **open hole with depth**.\nPatch: pavement **removed and replaced, or overlaid** (ASTM D6433).\nChecked: dark spots seen in the photos were checked in the **LiDAR picture**. Darker there too: the material is different, **most likely a patch** (an oil stain can look the same). Not darker: a **stain, shadow or damp**.\nNot measured: **size**.'
const SPOT = 'unconfirmed-patch-or-stain'
const spots = (c: LayerCtx) => c.distresses.filter(d => d.type === 'patching' && flags(d).includes(SPOT)).sort((a, b) => a.ref.station_ft - b.ref.station_ft)
const holes = (c: LayerCtx) => c.distresses.filter(d => d.type === 'pothole')
/** what the LiDAR check made of a dark spot */
const verdict = (d: Distress) => (flags(d).includes('patch-seen-in-lidar') ? 'patch' : flags(d).includes('small-patch-seen-in-lidar') ? 'small' : flags(d).includes('not-in-lidar') ? 'none' : 'unchecked')
const patchLike = (c: LayerCtx) => spots(c).filter(d => verdict(d) === 'patch' || verdict(d) === 'small')
const VERDICT_TEXT = { patch: 'patch: darker in the LiDAR too', small: 'small patch or filled hole: darker in the LiDAR too', none: 'dark in the photo only: stain, shadow or damp', unchecked: 'dark spot: patch or stain?' }
const VERDICT_TITLE = { patch: 'Patch', small: 'Small patch or filled hole', none: 'Stain or shadow, not a patch', unchecked: 'Patch or stain?' }
/** where the photo that saw a spot was taken, and how far ahead the spot is ("photo X, forward face, 28-42 ft ahead") */
const spotAhead = (d: Distress): [number, number] => { const m = /(\d+)-(\d+) ft ahead/.exec(d.sample_unit ?? ''); return m ? [+m[1]!, +m[2]!] : [24, 78] }
const spotPhoto = (d: Distress) => d.ref.station_ft - spotAhead(d)[0]
const lidarNote = (d: Distress) => /^LiDAR: (.*?)\. First rating/.exec(d.quality.note ?? '')?.[1]
/** the dark spot seen from one photo stop, for the outline on the photo */
export const spotStretch = (c: LayerCtx, stop: string) => {
  const d = spots(c).find(x => x.id.split(':')[2] === stop.toLowerCase())
  return d ? { from: spotAhead(d)[0], to: spotAhead(d)[1], text: VERDICT_TEXT[verdict(d)] } : null
}
export const potholes: Layer = {
  key: 'potholes', tool: 'pavement', label: 'Potholes', window: [30, 70],
  headline: c => ({ text: `${holes(c).length || 'none'} · Patches ${patchLike(c).length}${spots(c).some(d => verdict(d) === 'unchecked') ? ` · ${spots(c).filter(d => verdict(d) === 'unchecked').length} to check` : ''}`, over: holes(c).length > 0 }),
  start: c => patchLike(c)[0] && spotPhoto(patchLike(c)[0]!),
  draw: c => {
    const d: Draw = { veil: true, bands: [], labels: [] }
    for (const x of spots(c).filter(y => verdict(y) !== 'none')) {
      const v = verdict(x)
      d.bands!.push({ s0: x.ref.station_ft, s1: end(x, 10), o0: -9.5, o1: 9.5, fill: INK, opacity: 0, stroke: INK, dash: v === 'unchecked' ? '5 4' : undefined, pick: spotPhoto(x), title: lidarNote(x) ?? x.quantity?.method })
      d.labels!.push({ s: (x.ref.station_ft + end(x, 10)) / 2, o: -13, text: v === 'patch' ? 'patch' : v === 'small' ? 'small patch' : 'patch or stain?', tone: 'ink' })
    }
    return d
  },
  track: (c, y0, h) => <>{pale(c, y0, h)}<line x1={0} x2={c.length} y1={y0 + h / 2} y2={y0 + h / 2} stroke="#D6D6D0" vectorEffect="non-scaling-stroke" />
    {spots(c).filter(d => verdict(d) !== 'none').map(d => <rect key={d.id} x={d.ref.station_ft - c.length / 320} width={c.length / 160} y={y0 + h / 2 - 4} height={8} fill="none" stroke={INK} strokeWidth={1.5}
      strokeDasharray={verdict(d) === 'unchecked' ? '3 2' : undefined} vectorEffect="non-scaling-stroke"><title>{`${VERDICT_TITLE[verdict(d)]} · ${sta(d.ref.station_ft)}`}</title></rect>)}</>,
  trackLabel: 'No open pothole was found. Squares: patches, seen in the photos and darker in the LiDAR too.',
  places: c => patchLike(c).map(d => place(d.id, 'distress', VERDICT_TITLE[verdict(d)], d.ref.station_ft, end(d, 10),
    `LiDAR: ${lidarNote(d) ?? 'darker area'}. Seen from the photo at ${sta(spotPhoto(d))}.`, POT_RULE, undefined, false)),
  card: (c, st) => {
    const all = spots(c), d = all.find(x => Math.abs(spotPhoto(x) - st) < 27)
    const none = all.filter(x => verdict(x) === 'none').length
    const whole = `No open pothole was found. ${plural(patchLike(c).length, 'patch', 'patches')}: dark in the photos and darker in the LiDAR too.${none ? ` ${plural(none, 'other dark spot')} in the photos left no trace in the LiDAR: stains, shadows or damp.` : ''}`
    if (!d) return { where: 'Whole road', title: holes(c).length ? plural(holes(c).length, 'pothole') : 'No open potholes', body: whole, note: POT_RULE }
    const v = verdict(d)
    return { where: `${range(d.ref.station_ft, end(d, 10))} · photo at ${sta(spotPhoto(d))}`, title: VERDICT_TITLE[v],
      body: `${lidarNote(d) ? `LiDAR: ${lidarNote(d)}.` : 'Not yet checked in the LiDAR picture.'} Seen from the photo at ${sta(spotPhoto(d))}, ${spotAhead(d)[0]}–${spotAhead(d)[1]} ft ahead.`, note: POT_RULE }
  },
}

/* ---------- Ruts ---------- */
const RUT_RULE = 'Measured: the largest gap under a **6-ft straightedge** laid across each lane on the LiDAR cross-section; the **median** of the 25-ft sections in each 100 ft.\nDetection limit: what height noise alone reads. Under it the rut is **not measurable**, which does **not mean zero**.\nLeft out: **gravel**.'
/** paved 100-ft lane segments with a rut reading: a depth above the detection limit, or null (not measurable) */
const rutRecs = (c: LayerCtx) => c.roughness.filter(r => r.base_length_ft === 100 && r.wheel_path === 'mean' && r.rut_in && !flags(r).some(f => f.startsWith('unpaved')))
const rutDepth = (r: Roughness) => (typeof r.rut_in?.value === 'number' ? r.rut_in.value : null)
export const ruts: Layer = {
  key: 'ruts', tool: 'pavement', label: 'Ruts', window: [30, 70],
  headline: c => {
    const d = rutRecs(c).map(rutDepth).filter((v): v is number => v != null)
    return rutRecs(c).length ? { text: d.length ? `up to ${Math.max(...d).toFixed(2)} in` : 'none' } : null
  },
  draw: c => ({ veil: true, lines: c.roughness.filter(r => r.base_length_ft === 100 && r.wheel_path !== 'mean' && WHEEL[`${r.lane}:${r.wheel_path}`] != null && paved(r))
    .map(r => ({ pts: [[r.ref.station_ft, WHEEL[`${r.lane}:${r.wheel_path}`]!], [end(r, 100), WHEEL[`${r.lane}:${r.wheel_path}`]!]] as [number, number][], stroke: WHITE, px: 3, opacity: 0.55 })) }),
  track: (c, y0, h) => <><Unmeasured s0={0} s1={c.length} />
    {rutRecs(c).filter(r => rutDepth(r) != null).map(r => <rect key={`${r.lane}${r.ref.station_ft}`} x={r.ref.station_ft} width={end(r, 100) - r.ref.station_ft} y={r.lane === 'L' ? y0 + 2 : y0 + h / 2 + 1} height={h / 2 - 3} fill={TRACK.grey}>
      <title>{`${rutDepth(r)!.toFixed(2)} in · ${range(r.ref.station_ft, end(r, 100))}`}</title></rect>)}</>,
  trackLabel: 'Pale: nothing the survey can resolve. Grey: a measurable rut (left lane above, right below).',
  places: () => [],
  card: (c, st) => {
    const all = rutRecs(c), deep = all.filter(r => rutDepth(r) != null).sort((a, b) => rutDepth(b)! - rutDepth(a)!)
    const whole = deep.length
      ? `${deep.length} of ${all.length} paved 100-ft lane segments read a rut above the detection limit, the deepest ${rutDepth(deep[0]!)!.toFixed(2)} in at ${range(deep[0]!.ref.station_ft, end(deep[0]!, 100))}. The rest sit within the survey’s noise.`
      : `In all ${all.length} paved 100-ft lane segments the wheel paths sit within the survey’s noise.`
    const here = all.filter(r => st >= r.ref.station_ft && st < end(r, 100))
    const hd = here.map(rutDepth).filter((v): v is number => v != null)
    if (!here.length) return { where: 'Whole road · paved lanes', title: deep.length ? `Ruts up to ${rutDepth(deep[0]!)!.toFixed(2)} in` : 'No measurable rut', body: whole, note: RUT_RULE }
    return { where: `${range(here[0]!.ref.station_ft, end(here[0]!, 100))} · both lanes`, title: hd.length ? `Rut ${Math.max(...hd).toFixed(2)} in` : 'No measurable rut here', body: whole, note: RUT_RULE }
  },
}

/* ---------- Depressions and swells ---------- */
const DEP_RULE = 'Standard: ASTM D6433. A **depression** is a dip of **1/2 in or more** under a 10-ft straightedge (low 1/2–1 in, medium 1–2 in, high over 2 in). A **swell** is a hump of 1/2 in or more, usually 10 ft or longer.\nMeasured: over the **whole lane** on a 0.5-ft grid of LiDAR ground points; at least **2 sq ft** (swells **5 ft** long).\nLeft out: **60 ft around cross streets**, where the crossing road\'s crown is shape, and the **outer foot** of the pavement (Pavement › Edge).'
const depChecks = (c: LayerCtx) => (c.distressChecks ?? []).filter(v => v.scope === 'depression-check')
const depVal = (c: LayerCtx, m: string) => depChecks(c).find(v => v.metric.startsWith(m))?.value
const depRecs = (c: LayerCtx) => c.distresses.filter(d => d.type === 'depression' || flags(d).includes('swell')).sort((a, b) => a.ref.station_ft - b.ref.station_ft)
const CROSS_GAP = 60
export const depressions: Layer = {
  key: 'depressions', tool: 'pavement', label: 'Depressions', window: [30, 70],
  headline: c => (depChecks(c).length ? { text: depRecs(c).length ? `${depRecs(c).length}` : 'none' } : null),
  start: c => depRecs(c)[0]?.ref.station_ft,
  draw: c => {
    const d: Draw = { veil: true, bands: [], labels: [] }
    const from = depVal(c, 'depression check: resolved from'), to = depVal(c, 'depression check: resolved to')
    // the strip of lane the scan can't resolve at 1/2 in: pale, the one colour for "not measured"
    if (from != null && from > -9) d.bands!.push({ s0: 0, s1: c.length, o0: -9, o1: from, fill: '#ECECE8', opacity: 0.75, title: 'The scan can’t resolve 1/2 in here: dips and humps of that size are equally common, which is noise' })
    if (to != null && to < 9) d.bands!.push({ s0: 0, s1: c.length, o0: to, o1: 9, fill: '#ECECE8', opacity: 0.75, title: 'The scan can’t resolve 1/2 in here' })
    for (const x of c.road.cross_streets ?? []) d.bands!.push({ s0: x.station_ft - CROSS_GAP, s1: x.station_ft + CROSS_GAP, o0: -9, o1: 9, fill: '#ECECE8', opacity: 0.6, title: `${x.name}: left out, the crossing road’s crown is shape` })
    for (const r of depRecs(c)) {
      const o = r.ref.offset_ft ?? 0
      d.bands!.push({ s0: r.ref.station_ft, s1: end(r, 2), o0: o - 1, o1: o + 1, fill: INK, opacity: 0, stroke: INK, title: r.quality.note })
      d.labels!.push({ s: (r.ref.station_ft + end(r, 2)) / 2, o: o + (o < 0 ? -2.5 : 2.5), text: r.quality.note?.split(' over')[0] ?? '', tone: 'ink' })
    }
    return d
  },
  track: (c, y0, h) => <>{pale(c, y0, h)}{(c.road.cross_streets ?? []).map(x => <rect key={x.name} x={x.station_ft - CROSS_GAP} width={2 * CROSS_GAP} y={y0} height={h} fill={TRACK.pale} />)}
    <line x1={0} x2={c.length} y1={y0 + h / 2} y2={y0 + h / 2} stroke="#D6D6D0" vectorEffect="non-scaling-stroke" />
    {depRecs(c).map(r => <rect key={r.id} x={r.ref.station_ft - c.length / 320} width={c.length / 160} y={y0 + h / 2 - 4} height={8} fill="none" stroke={INK} strokeWidth={1.5} vectorEffect="non-scaling-stroke"><title>{r.quality.note}</title></rect>)}</>,
  trackLabel: 'Squares: depressions and swells of 1/2 in or more. Pale: gravel and the cross streets, left out.',
  places: c => depRecs(c).map(r => place(r.id, 'distress', r.type === 'depression' ? 'Depression' : 'Swell', r.ref.station_ft, end(r, 2), `${r.quality.note}.`, DEP_RULE, undefined, false)),
  card: (c, st) => {
    const all = depRecs(c), from = depVal(c, 'depression check: resolved from'), to = depVal(c, 'depression check: resolved to'), noise = depVal(c, 'depression check: straightedge noise')
    const r = all.find(x => st >= x.ref.station_ft - 20 && st <= end(x, 2) + 20)
    const span = from != null && to != null ? `from ${Math.abs(from).toFixed(0)} ft ${from < 0 ? c.names.laneL : c.names.laneR} side to ${Math.abs(to).toFixed(0)} ft ${to < 0 ? c.names.laneL : c.names.laneR} side of the centre line` : 'across the lanes'
    const gap = from != null && from > -9 ? ` The outer ${(9 + from).toFixed(0)} ft of the ${c.names.laneL} lane (shaded) is beyond what the scan resolves at 1/2 in: dips and humps of that size turn up equally often there, which is noise.` : ''
    const whole = `Checked ${span}${noise != null ? `; the straightedge reads within about ${noise.toFixed(2)} in on sound pavement` : ''}.${gap}`
    if (r) return { where: `${range(r.ref.station_ft, end(r, 2))}`, title: r.type === 'depression' ? 'Depression' : 'Swell', body: `${r.quality.note}. ${whole}`, note: DEP_RULE }
    return { where: 'Whole road', title: all.length ? `${plural(all.length, 'depression or swell', 'depressions and swells')}` : 'No depressions or swells', body: all.length ? whole : `No dip or hump of 1/2 in or more over 2 sq ft. ${whole}`, note: DEP_RULE }
  },
}

/* ---------- Width ---------- */
const WIDTH_RULE = 'Measured: edge = painted edge line **+ 0.45 ft**, checked against the photos at **44 edges**.\nStandard: **none applied**. Width depends on traffic, which is not in the data, so nothing is red.'
const widths = (c: LayerCtx) => c.sections.filter(painted).map(s => [s.ref.station_ft, edges(s)[1] - edges(s)[0]] as [number, number])
export const width: Layer = {
  key: 'width', tool: 'pavement', label: 'Width', window: [30, 70],
  headline: c => { const w = widths(c).map(x => x[1]); return w.length ? { text: `${median(w).toFixed(1)} ft` } : null },
  draw: c => {
    const d: Draw = { veil: true, lines: [], labels: [] }
    for (const k of ['L', 'R'] as const) d.lines!.push({ pts: edgeLine(c, k), stroke: INK, px: 1.5, halo: true })
    for (const s of c.sections.filter(painted)) {
      if (Math.round(s.ref.station_ft) % 100 > 24) continue
      const [l, r] = edges(s)
      d.lines!.push({ pts: [[s.ref.station_ft, l], [s.ref.station_ft, r]], stroke: INK, px: 1 })
      d.labels!.push({ s: s.ref.station_ft + 4, o: 3, text: `${(r - l).toFixed(1)} ft`, anchor: 'start' })
    }
    return d
  },
  track: (c, y0, h) => {
    const y = (w: number) => y0 + h - ((Math.max(18, Math.min(24, w)) - 18) / 6) * h
    const pts = widths(c); const segs: string[][] = [[]]
    pts.forEach(([s, w], i) => { if (i && s - pts[i - 1]![0] > 60) segs.push([]); segs[segs.length - 1]!.push(`${s},${y(w).toFixed(1)}`) })
    return <>{pale(c, y0, h)}{segs.filter(x => x.length > 1).map((x, i) => <polyline key={i} points={x.join(' ')} fill="none" stroke={TRACK.ink} strokeWidth={1} vectorEffect="non-scaling-stroke" />)}</>
  },
  trackLabel: 'Line: pavement width every 25 ft, drawn from 18 to 24 ft. Gaps: crossings and gravel.',
  places: c => { const m = widths(c).reduce<[number, number] | undefined>((b, x) => (!b || x[1] < b[1] ? x : b), undefined); return m ? [place(`width-min-${Math.round(m[0])}`, 'paint', `Narrowest: ${m[1].toFixed(1)} ft`, m[0], undefined, `The narrowest painted section on the road, ${sta(m[0])}.`, WIDTH_RULE, undefined, false)] : [] },
  card: (c, st) => {
    const w = widths(c), v = w.map(x => x[1]).sort((a, b) => a - b)
    const here = w.filter(([s]) => Math.abs(s - st) <= 100).map(x => x[1])
    const m = w.reduce<[number, number] | undefined>((b, x) => (!b || x[1] < b[1] ? x : b), undefined)
    const whole = `Whole road: median ${median(v).toFixed(1)} ft, 8 in 10 sections between ${v[Math.floor(v.length / 10)]!.toFixed(1)} and ${v[Math.floor((9 * v.length) / 10)]!.toFixed(1)} ft.${m ? ` Narrowest ${m[1].toFixed(1)} ft, at ${sta(m[0])}.` : ''}`
    return { where: `${range(st - 100, st + 100)} · edge to edge`, title: here.length ? `${Math.min(...here).toFixed(1)} to ${Math.max(...here).toFixed(1)} ft wide` : 'Width not measured here', body: whole, note: WIDTH_RULE }
  },
}

/* ---------- Crown (cross slope) ---------- */
const CROWN_RULE = 'Shown: arrows point the way **water runs**.\nRed: a lane **flatter than 1%**, or one that **tilts toward the centre**.'
const slopes = (c: LayerCtx, k: 'L' | 'R') => c.sections.filter(painted).map(s => [s.ref.station_ft, side(s, 'cross_slope_pct', k)] as [number, number | undefined]).filter((x): x is [number, number] => x[1] != null)
export const crown: Layer = {
  key: 'crown', tool: 'pavement', label: 'Crown', window: [30, 70],
  headline: c => { const v = [...slopes(c, 'L'), ...slopes(c, 'R')].map(x => x[1]); const n = v.filter(x => x < CROWN_MIN).length; return v.length ? { text: n ? `${n} flat` : `${median(v).toFixed(1)}%`, over: n > 0 } : null },
  draw: c => {
    const d: Draw = { veil: true, arrows: [], labels: [] }
    for (const s of c.sections.filter(painted)) {
      if (Math.round(s.ref.station_ft) % 50 > 24) continue
      for (const [k, g] of [['L', -1], ['R', 1]] as const) {
        const v = side(s, 'cross_slope_pct', k)
        if (v == null) continue
        const col = v < CROWN_MIN ? RED : INK, [a, b] = v >= 0 ? [1.5, 8.5] : [8.5, 1.5]
        d.arrows!.push({ s: s.ref.station_ft, o0: g * a, o1: g * b, stroke: col })
        d.labels!.push({ s: s.ref.station_ft, o: g * 14, text: `${v.toFixed(1)}%`, tone: v < CROWN_MIN ? 'red' : 'ink' })
      }
    }
    return d
  },
  track: (c, y0, h) => {
    const y = (v: number) => y0 + h - ((Math.max(-1, Math.min(6, v)) + 1) / 7) * h
    return <>{pale(c, y0, h)}<Limit length={c.length} y={y(CROWN_MIN)} />
      {(['L', 'R'] as const).map(k => <polyline key={k} points={slopes(c, k).map(([s, v]) => `${s},${y(v).toFixed(1)}`).join(' ')} fill="none" stroke={TRACK.ink} strokeWidth={1} vectorEffect="non-scaling-stroke" />)}
      {(['L', 'R'] as const).flatMap(k => slopes(c, k).filter(x => x[1] < CROWN_MIN).map(([s]) => <rect key={`${k}${s}`} x={s - 10} width={Math.max(20, c.length / 500)} y={y0 + h - 4} height={4} fill={RED} />))}</>
  },
  trackLabel: 'Lines: cross slope of each lane, drawn from −1% to 6%. Dashed: 1%.',
  places: c => (['L', 'R'] as const).flatMap(k => slopes(c, k).filter(x => x[1] < CROWN_MIN).map(([s, v]) => place(`crown-${Math.round(s)}-${k}`, 'paint',
    `${k === 'L' ? c.names.laneL : c.names.laneR} lane ${v < 0 ? 'tilts inward' : 'nearly flat'}`, s, undefined, `Cross slope ${v.toFixed(1)}% at ${sta(s)}.`, CROWN_RULE))).sort((a, b) => a.station_ft - b.station_ft),
  card: (c, st) => {
    const L = slopes(c, 'L').filter(([s]) => Math.abs(s - st) <= 100).map(x => x[1]), R = slopes(c, 'R').filter(([s]) => Math.abs(s - st) <= 100).map(x => x[1])
    const all = [...slopes(c, 'L'), ...slopes(c, 'R')].map(x => x[1]), flat = all.filter(v => v < CROWN_MIN).length
    const rng = (v: number[]) => `${Math.min(...v).toFixed(1)}–${Math.max(...v).toFixed(1)}%`
    const bad = [...L, ...R].some(v => v < CROWN_MIN)
    return { where: `${range(st - 100, st + 100)} · both lanes`, title: !L.length && !R.length ? 'Cross slope not measured here' : bad ? 'A lane holds water' : 'Water runs off both lanes', over: bad,
      body: `${L.length ? `${c.names.laneLWord} falls ${rng(L)} to the ${c.names.ditchL.toLowerCase()} edge` : ''}${L.length && R.length ? ', ' : ''}${R.length ? `${c.names.laneRWord.toLowerCase()} ${rng(R)} to the ${c.names.ditchR.toLowerCase()}` : ''}. Whole road: median ${median(all).toFixed(1)}%; ${flat ? `${flat} flat or tilted inward` : 'none flat or tilted inward'}.`,
      note: CROWN_RULE }
  },
}

/* ---------- Edge drop-off ---------- */
const EDGE_RULE = 'Limit: **2 in**, a placeholder until the county sets one.\nThe ± value: how far each step moves when the edge is placed **0.17 ft** either way (the photo check of the edge).\nShaded strip: soil falling away; **darker = steeper**.'
const steps = (c: LayerCtx) => c.sections.filter(painted).flatMap(s => (['L', 'R'] as const).map(k => ({ s: s.ref.station_ft, k, v: side(s, 'edge_dropoff_in', k),
  u: (s.edge_dropoff_in?.[k] as { uncertainty?: { value?: number } } | undefined)?.uncertainty?.value })))
  .filter((x): x is { s: number; k: 'L' | 'R'; v: number; u: number | undefined } => x.v != null && x.v >= STEP_LIMIT)
const pm = (u: number | undefined) => (typeof u === 'number' ? ` ± ${u.toFixed(1)}` : '')
export const edge: Layer = {
  key: 'edge', tool: 'pavement', label: 'Edge', window: [30, 70],
  headline: c => { const n = steps(c).length; return { text: n ? `${n}` : 'none', over: n > 0 } },
  start: c => steps(c).sort((a, b) => b.v - a.v)[0]?.s,
  draw: c => {
    const d: Draw = { veil: true, bands: [], lines: [], labels: [] }
    for (const s of c.sections.filter(painted)) {
      for (const [k, g] of [['L', -1], ['R', 1]] as const) {
        const e = edges(s)[k === 'L' ? 0 : 1], fall = side(s, 'edge_fall_pct', k), stp = side(s, 'edge_dropoff_in', k)
        if (fall != null) d.bands!.push({ s0: s.ref.station_ft - 12.5, s1: s.ref.station_ft + 12.5, o0: e, o1: e + g * 2.5, fill: INK, opacity: (Math.min(Math.max(fall, 0), 40) / 40) * 0.55 })
        if (stp != null && stp >= STEP_LIMIT) {
          d.lines!.push({ pts: [[s.ref.station_ft, e - g * 1.5], [s.ref.station_ft, e + g * 4]], stroke: RED, px: 4 })
          d.labels!.push({ s: s.ref.station_ft, o: e + g * 9, text: `${stp.toFixed(1)} in step`, tone: 'onred' })
        } else if (fall != null && Math.round(s.ref.station_ft) % 50 < 25) d.labels!.push({ s: s.ref.station_ft, o: e + g * 7, text: `${fall.toFixed(0)}%`, tone: 'muted' })
      }
    }
    for (const k of ['L', 'R'] as const) d.lines!.push({ pts: edgeLine(c, k), stroke: WHITE, px: 1.5, dash: '6 4' })
    return d
  },
  track: (c, y0, h) => <>{pale(c, y0, h)}<line x1={0} x2={c.length} y1={y0 + h / 2} y2={y0 + h / 2} stroke="#D6D6D0" vectorEffect="non-scaling-stroke" />
    {steps(c).map(x => <rect key={`${x.k}${x.s}`} x={x.s - c.length / 1000} width={c.length / 500} y={x.k === 'L' ? y0 + 2 : y0 + h / 2 + 1} height={h / 2 - 3} fill={RED}><title>{`${x.v.toFixed(1)} in · ${sta(x.s)}`}</title></rect>)}</>,
  trackLabel: 'Red ticks: painted edges stepping down 2 in or more. East above the line, west below.',
  places: c => edgePlaces(c.sections, { L: c.names.ditchL, R: c.names.ditchR }).map(({ severity: _s, ...p }) => ({ ...p, rule: EDGE_RULE })),
  card: (c, st) => {
    const all = steps(c), x = all.filter(q => Math.abs(q.s - st) <= 40).sort((a, b) => b.v - a.v)[0]
    const worst = [...all].sort((a, b) => b.v - a.v)[0]
    if (!x) return { where: 'Whole road · painted edges', title: all.length ? `${plural(all.length, 'edge')} step down 2 in or more` : 'No edge steps down 2 in', over: all.length > 0,
      body: worst ? `Largest ${worst.v.toFixed(1)}${pm(worst.u)} in at ${sta(worst.s)}, ${worst.k === 'L' ? c.names.ditchL : c.names.ditchR} edge. Crossings and gravel are left out.` : 'Crossings and gravel are left out.', note: EDGE_RULE }
    return { where: `${sta(x.s)} · ${(x.k === 'L' ? c.names.ditchL : c.names.ditchR).toLowerCase()} edge`, title: `Edge steps down ${x.v.toFixed(1)}${pm(x.u)} in`, over: true,
      body: `${x === worst ? 'The largest' : 'One'} of ${all.length} painted edges at 2 in or more. Check the photo: a bulge in the edge or a driveway apron can read as a step.`, note: EDGE_RULE }
  },
}

export const PAVEMENT: Layer[] = [condition, ride, cracks, potholes, ruts, depressions, width, crown, edge]
