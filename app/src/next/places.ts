// The Overview's short list: the few places on the road an engineer should look at first, ranked by how far past
// its limit each one is (measured against required, as a ratio, so different checks can be compared), numbered along
// the road. Every kind of finding joins this list as its data arrives.
import type { Asset, Roughness, Section } from '../contract'
import type { Decision } from '../data/decisions'
import { sta } from '../data/format'

const IRI_LIMIT = 170   // FHWA: over 170 in/mi is poor (placeholder until the county sets its own)
const SIGN_MIN = 5      // MUTCD 11th ed. 2A.15: bottom of a rural sign at least 5 ft above the pavement edge
const STEP_LIMIT = 2    // edge drop-off, in (placeholder county standard)

type Lanes = { laneL: string; laneR: string }
export type Place = Decision & { severity: number }
type M = { value?: number | null }
/** The fields of a sight.json record the Overview reads (the contract has the full shape). */
export interface SightRecord {
  id: string; kind: string; verdict: string; direction?: string; speed_mph?: number; standard?: string; finding?: string
  ref: { station_ft: number; station_end_ft?: number; offset_ft?: number; side?: string }
  measures?: Record<string, M>; required?: Record<string, number>
  blocker?: { kind?: string; what?: string; ref?: { station_ft: number } } | null
}
export interface PlaceInput {
  decisions: Decision[]; roughness?: Roughness[]; sections?: Section[]; sight?: SightRecord[]; assets?: Asset[]
  cross?: { name: string; station_ft: number }[]; names: Lanes
}

const base = (id: string, kind: Decision['kind'], title: string, s0: number, s1: number | undefined, detail: string, rule: string, severity: number): Place =>
  ({ id, kind, title, station_ft: s0, station_end_ft: s1, detail, rule, audience: 'portal', severity })

const paved = (r: Roughness) => !(r.quality?.flags ?? []).some(f => f.startsWith('unpaved') || f.startsWith('excluded') || f === 'near-noise-floor')
const iri = (r: Roughness) => r.iri_corrected_in_mi?.value ?? undefined

/** Tenth-miles over the limit (lane means, noise removed); both lanes of one tenth-mile are one place. */
export function roughPlaces(roughness: Roughness[], names: Lanes): Place[] {
  const bad = roughness.filter(r => r.base_length_ft === 528 && r.wheel_path === 'mean' && paved(r) && (iri(r) ?? 0) > IRI_LIMIT)
  const segs = new Map<number, Roughness[]>()
  for (const r of bad) segs.set(r.ref.station_ft, [...(segs.get(r.ref.station_ft) ?? []), r])
  const out: { a: number; b: number; recs: Roughness[] }[] = []
  for (const [a, recs] of [...segs.entries()].sort((x, y) => x[0] - y[0])) {
    const b = recs[0]!.ref.station_end_ft ?? a + 528, last = out[out.length - 1]
    if (last && a - last.b <= 1) { last.b = b; last.recs.push(...recs) } else out.push({ a, b, recs: [...recs] })
  }
  return out.map(({ a, b, recs }) => {
    const worst = (lane: 'L' | 'R') => Math.max(0, ...recs.filter(r => r.lane === lane).map(r => iri(r) ?? 0))
    const lanes = (['R', 'L'] as const).filter(l => worst(l) > 0)
    const nm = (l: 'L' | 'R') => (l === 'R' ? names.laneR : names.laneL)
    return base(`place-iri-${Math.round(a)}`, 'rough', 'Rough pavement', a, b,
      `${lanes.length === 2 ? 'Both lanes' : nm(lanes[0]!)} · IRI ${lanes.map(l => `${Math.round(worst(l))}${lanes.length === 2 ? ` ${nm(l)}` : ''}`).join(', ')} in/mi · limit ${IRI_LIMIT}`,
      'FHWA: over 170 in/mi is poor; tenth-mile lane mean, noise removed', Math.max(...lanes.map(worst)) / IRI_LIMIT)
  })
}

/** The lowest sign stands for all of them; the card says how many more there are. */
export function signPlace(decisions: Decision[]): Place[] {
  const low = decisions.filter(d => d.kind === 'sign-low')
  const h = (d: Decision) => Number(/([\d.]+) ft/.exec(d.detail)?.[1] ?? SIGN_MIN)
  const worst = low.reduce<Decision | undefined>((b, d) => (!b || h(d) < h(b) ? d : b), undefined)
  if (!worst) return []
  const more = low.length - 1
  return [{ ...worst, id: `place-${worst.id}`, detail: `${worst.detail}${more ? ` · ${more} more low sign${more > 1 ? 's' : ''}` : ''}`, severity: SIGN_MIN / Math.max(h(worst), 0.5) }]
}

/** Where Beaverton itself stops: a stop sign (R1-1) within 150 ft of a cross street. */
export const stopsAt = (assets: Asset[], cross: { station_ft: number }[]) =>
  cross.map(c => c.station_ft).filter(s => assets.some(a => a.class === 'sign' && a.subclass === 'R1-1' && Math.abs(a.ref.station_ft - s) <= 150))

/** Stopping sight distance short of required, one place per hill (both directions over one crest), leaving out the
 *  approaches to a stop where Beaverton itself stops (drivers are stopping there anyway). */
export function hillPlaces(sight: SightRecord[], stops: number[]): Place[] {
  const short = sight.filter(r => r.kind === 'ssd_short' && r.verdict === 'short' && r.blocker?.ref
    && !stops.some(s => Math.abs(r.blocker!.ref!.station_ft - s) <= 150))
  const hills: SightRecord[][] = []
  for (const r of short.sort((a, b) => a.blocker!.ref!.station_ft - b.blocker!.ref!.station_ft)) {
    const h = hills.find(g => Math.abs(g[0]!.blocker!.ref!.station_ft - r.blocker!.ref!.station_ft) <= 50)
    if (h) h.push(r); else hills.push([r])
  }
  return hills.map(g => {
    const av = (r: SightRecord) => r.measures?.available_ft?.value ?? 0, rq = (r: SightRecord) => r.required?.ssd_setting ?? 0
    const crest = g[0]!.blocker!.ref!.station_ft
    const a = Math.min(...g.map(r => r.ref.station_ft)), b = Math.max(...g.map(r => r.ref.station_end_ft ?? r.ref.station_ft))
    // opens at the crest, where the view is cut; the card names the stretch that cannot see far enough
    return base(`place-hill-${Math.round(crest)}`, 'sight', `Hill at ${sta(crest)} hides the road ${g.length > 1 ? 'both ways' : g[0]!.direction}`, crest, undefined,
      g.map(r => `${r.direction} ${av(r)} ft of ${rq(r)} ft`).join(' · ') + ` · ${g[0]!.speed_mph ?? 55} mph · ${sta(a)} to ${sta(b)}`,
      'AASHTO Green Book 2018: stopping sight distance, 3.5-ft eye to a 2-ft object', Math.max(...g.map(r => rq(r) / Math.max(av(r), 1))))
  })
}

const LEG: Record<string, string> = { n: 'north', s: 'south', e: 'east', w: 'west' }
/** "isd-randall-w-left-leafoff" -> "west leg, looking left" */
const legWord = (id: string) => { const m = /isd-[a-z]+-([nsew])-(left|right)/.exec(id); return m ? `${LEG[m[1]!]} leg, looking ${m[2]}` : 'from the cross street' }

export function intersectionPlaces(sight: SightRecord[], cross: { name: string; station_ft: number }[]): Place[] {
  return sight.filter(r => r.kind === 'intersection' && r.verdict === 'short').map(r => {
    const av = r.measures?.available_ft?.value ?? 0, rq = r.required?.isd_setting ?? 0
    const c = cross.reduce<{ name: string; station_ft: number } | undefined>((b, x) => (!b || Math.abs(x.station_ft - r.ref.station_ft) < Math.abs(b.station_ft - r.ref.station_ft) ? x : b), undefined)
    return base(`place-${r.id}`, 'sight', `Short view at ${c?.name.replace(/ (Rd|Road)$/, '') ?? 'the crossing'}`, r.ref.station_ft, undefined,
      `${av} ft of ${rq} ft · ${legWord(r.id)}`, 'AASHTO Green Book 2018, Ch. 9: departure sight triangle, stop on the minor road', rq / Math.max(av, 1))
  })
}

/** Low overhang over the travelled way; neighbouring objects within 50 ft are one place. */
export function overheadPlaces(sight: SightRecord[]): Place[] {
  const low = sight.filter(r => r.kind === 'overhead' && r.verdict === 'short').sort((a, b) => a.ref.station_ft - b.ref.station_ft)
  const groups: SightRecord[][] = []
  for (const r of low) { const g = groups[groups.length - 1]; if (g && r.ref.station_ft - g[g.length - 1]!.ref.station_ft <= 50) g.push(r); else groups.push([r]) }
  return groups.map(g => {
    const cl = Math.min(...g.map(r => r.measures?.clearance_ft?.value ?? 99)), rq = g[0]!.required?.clearance_ft ?? 14
    return base(`place-overhead-${Math.round(g[0]!.ref.station_ft)}`, 'overhead', 'Low overhang over the road', g[0]!.ref.station_ft, g.length > 1 ? g[g.length - 1]!.ref.station_ft : undefined,
      `lowest ${cl} ft above the road · ${rq} ft reference · leaf-off`, g[0]!.standard ?? '', rq / Math.max(cl, 1))
  })
}

/** Edge steps at or over the limit, where the edge was placed from the paint (not at junctions or on gravel). */
export function edgePlaces(sections: Section[], names: { L: string; R: string }): Place[] {
  const out: Place[] = []
  for (const s of sections) {
    const fl = s.quality?.flags ?? []
    if (fl.some(f => f.startsWith('unpaved') || f === 'edge-no-paint' || f === 'edges-assumed')) continue
    for (const k of ['L', 'R'] as const) {
      const v = (s.edge_dropoff_in as Record<string, M | undefined> | undefined)?.[k]?.value
      if (typeof v === 'number' && v >= STEP_LIMIT)
        out.push(base(`place-step-${Math.round(s.ref.station_ft)}-${k}`, 'edge-step', `Edge drops ${v.toFixed(1)} in`, s.ref.station_ft, undefined,
          `${names[k]} edge · ${v.toFixed(1)} in at the pavement edge (paint + 0.45 ft) · limit ${STEP_LIMIT} in`, 'County drop-off limit (placeholder 2 in); edge from the photo ruler check', v / STEP_LIMIT))
    }
  }
  return out
}

export function overviewPlaces({ decisions, roughness, sections, sight, assets, cross, names }: PlaceInput, max = 4): Decision[] {
  const stops = stopsAt(assets ?? [], cross ?? [])
  const all = [...roughPlaces(roughness ?? [], names), ...signPlace(decisions), ...hillPlaces(sight ?? [], stops),
    ...intersectionPlaces(sight ?? [], cross ?? []), ...overheadPlaces(sight ?? []), ...edgePlaces(sections ?? [], { L: 'LT', R: 'RT' })]
  return all.sort((a, b) => b.severity - a.severity).slice(0, max).sort((a, b) => a.station_ft - b.station_ft)
    .map(({ severity: _s, ...d }) => d)
}
