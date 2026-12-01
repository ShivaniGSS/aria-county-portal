// Every finding on the road, one row per place, for the Reports table. Built from the data directly; the groupings
// (one hill, one overhang, one low sign) come from places.ts so the ids match the place cards' review ids.
import type { Asset, Rating, RoadRecord, Section } from '../../../../contract'
import type { Decision } from '../../../../data/decisions'
import { sta } from '../../../../data/format'
import { routeAt } from '../../../../data/route'
import { hillPlaces, intersectionPlaces, overheadPlaces, stopsAt, type SightRecord } from '../../../places'
import type { PageKey } from '../../../Shell'

export interface Finding {
  id: string
  /** other ids the same place is stored under by a review (a page's own place id) */
  alt?: string[]
  kind: string
  page: PageKey
  s0: number
  s1?: number
  side: string
  measured: string
  standard: string
  sure: string
  /** required / measured: how far past its standard (undefined where the standard is a rating, not a limit) */
  ratio?: number
}

type Names = { laneL: string; laneR: string; ditchL: string; ditchR: string }
export interface FindingInput {
  decisions: Decision[]; assets: Asset[]; sections?: Section[]; sight?: SightRecord[]; ratings?: Rating[]
  cross: { name: string; station_ft: number }[]; names: Names; dropoffIn: number
}

const sideOf = (names: Names, o: number | undefined | null, s?: string) => {
  const k = s === 'L' || s === 'R' ? s : o == null ? undefined : o >= 0 ? 'R' : 'L'
  return k === 'L' ? `LT (${names.ditchL})` : k === 'R' ? `RT (${names.ditchR})` : ''
}
const checked = (a?: Asset) => (a && (a.quality.review === 'confirmed' || a.quality.review === 'corrected') ? 'sign checked' : 'sign not yet checked')
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
/** "sign: R1-1 stop at 4740 (RT): ..." -> "R1-1 stop" */
const signName = (finding = '') => finding.split(' at ')[0]!.replace(/^sign: /, '').replace(/ \(plaque\)$/, ' plaque')

export function stations(f: Pick<Finding, 's0' | 's1'>) {
  return f.s1 != null && Math.round(f.s1) !== Math.round(f.s0) ? `${sta(f.s0)} to ${sta(f.s1)}` : sta(f.s0)
}

export function allFindings({ decisions, assets, sections, sight = [], ratings = [], cross, names, dropoffIn }: FindingInput): Finding[] {
  const out: Finding[] = []
  const byId = new Map(assets.map(a => [a.id, a]))

  // Low signs: every one (MUTCD 2A.15 mounting height), from the same rule the sign cards use
  for (const d of decisions.filter(x => x.kind === 'sign-low')) {
    const a = d.asset ? byId.get(d.asset) : undefined
    const h = num(a?.dims?.mount_height_ft?.value)
    const need = Number(/at least (\d+) ft/.exec(d.rule)?.[1] ?? 5)
    out.push({ id: `place-${d.id}`, alt: [d.id, ...(d.asset ? [d.asset] : [])], kind: 'Sign mounted low', page: 'signs', s0: d.station_ft,
      side: sideOf(names, a?.ref.offset_ft), measured: `${a?.subclass ?? 'Sign'} · ${h != null ? `${h.toFixed(1)} ft` : 'height'} to the bottom of the sign`,
      standard: `${need} ft minimum${need === 4 ? ' (plaque)' : ''} · MUTCD 11th ed. 2A.15`, sure: `LiDAR · ${checked(a)}`, ratio: h ? need / Math.max(h, 0.5) : undefined })
  }

  // Signs too close to the road (MUTCD 2A.16): a sign and the plaque on its post are one place
  const close = sight.filter(r => r.kind === 'sign_offset' && r.verdict === 'short').sort((a, b) => a.ref.station_ft - b.ref.station_ft)
  const posts: SightRecord[][] = []
  for (const r of close) {
    const g = posts.find(p => Math.abs(p[0]!.ref.station_ft - r.ref.station_ft) <= 3 && p[0]!.ref.side === r.ref.side)
    if (g) g.push(r); else posts.push([r])
  }
  for (const g of posts) {
    const plaque = (r: SightRecord) => Number((r as { sign_class?: string }).sign_class === 'plaque')
    g.sort((a, b) => plaque(a) - plaque(b))   // the sign, then its plaque
    const off = Math.min(...g.map(r => num(r.measures?.offset_from_travelled_way_ft?.value) ?? 99))
    const need = g[0]!.required?.offset_guidance_ft ?? 12, min = g[0]!.required?.offset_minimum_ft
    const a = assets.find(x => x.id.endsWith(`-${g[0]!.id.split('-').pop()}`))
    out.push({ id: `place-${g[0]!.id.split(':').pop()}`, alt: g.map(r => r.id), kind: 'Sign close to the road', page: 'signs', s0: g[0]!.ref.station_ft,
      side: sideOf(names, g[0]!.ref.offset_ft, g[0]!.ref.side), measured: `${g.map(r => signName(r.finding)).join(' + ')} · ${off.toFixed(1)} ft from the travelled way`,
      standard: `${need} ft guidance${min != null ? `, ${min} ft allowed on low-volume roads` : ''} · MUTCD 11th ed. 2A.16`, sure: `LiDAR · ${checked(a)}`, ratio: need / Math.max(off, 0.5) })
  }

  // Edge steps at or over the county limit, where the edge was placed from the paint (as on the Roadside page)
  for (const s of sections ?? []) {
    const fl = s.quality?.flags ?? []
    if (fl.some(f => f.startsWith('unpaved') || f === 'edge-no-paint' || f === 'edges-assumed')) continue
    for (const k of ['L', 'R'] as const) {
      const m = (s.edge_dropoff_in as Record<string, { value?: number | null; uncertainty?: { value?: number } } | undefined> | undefined)?.[k]
      const v = num(m?.value)
      if (v == null || v < dropoffIn) continue
      const u = num(m?.uncertainty?.value)
      out.push({ id: `place-step-${Math.round(s.ref.station_ft)}-${k}`, kind: 'Edge drop-off', page: 'roadside', s0: s.ref.station_ft,
        side: sideOf(names, null, k), measured: `${v.toFixed(1)} in step at the pavement edge`, standard: `${dropoffIn} in · county drop-off limit`,
        sure: u != null ? `LiDAR · within ±${u.toFixed(1)} in` : 'LiDAR', ratio: v / dropoffIn })
    }
  }

  // Short stopping sight over a hill (both directions over one crest are one place)
  const stops = stopsAt(assets, cross)
  for (const p of hillPlaces(sight, stops)) {
    const parts = p.detail.split(' · ')
    const mph = parts.find(x => /mph$/.test(x))
    const g = sight.filter(r => r.kind === 'ssd_short' && r.verdict === 'short' && r.blocker?.ref && Math.abs(r.blocker.ref.station_ft - p.station_ft) <= 50)
    const a = Math.min(...g.map(r => r.ref.station_ft)), b = Math.max(...g.map(r => r.ref.station_end_ft ?? r.ref.station_ft))
    out.push({ id: p.id, kind: 'Short stopping sight (hill)', page: 'sight', s0: g.length ? a : p.station_ft, s1: g.length ? b : undefined,
      side: [...new Set(g.map(r => r.direction))].join(', '),
      measured: `${parts.filter(x => /ft of/.test(x)).join(' · ')} · crest ${sta(p.station_ft)}`,
      standard: `AASHTO Green Book 7th ed. (2018) 3.2.2${mph ? ` · ${mph}` : ''}`, sure: 'LiDAR sight lines · leaf-off', ratio: p.severity })
  }

  // Short view from a stopped cross street
  for (const p of intersectionPlaces(sight, cross)) {
    const r = sight.find(x => `place-${x.id}` === p.id)
    out.push({ id: p.id, kind: p.title, page: 'sight', s0: p.station_ft, side: sideOf(names, r?.ref.offset_ft, r?.ref.side),
      measured: p.detail.replace(' · ', ' visible · '), standard: `AASHTO Green Book 7th ed. (2018) 9.5.3.2 Case B · ${r?.speed_mph ?? 55} mph`,
      sure: 'LiDAR sight lines · leaf-off', ratio: p.severity })
  }

  // Low overhang over the travelled way
  for (const p of overheadPlaces(sight)) {
    const r = sight.find(x => x.kind === 'overhead' && x.verdict === 'short' && Math.abs(x.ref.station_ft - p.station_ft) < 1)
    const cl = /lowest ([\d.]+) ft/.exec(p.detail)?.[1], rq = r?.required?.clearance_ft ?? 14
    out.push({ id: p.id, kind: 'Low overhang', page: 'sight', s0: p.station_ft, s1: p.station_end_ft, side: sideOf(names, r?.ref.offset_ft, r?.ref.side),
      measured: `${cl ?? '?'} ft above the road`, standard: `${rq} ft reference · AASHTO Green Book 7th ed. (2018) 5.2.2`, sure: 'LiDAR · leaf-off; lower in leaf', ratio: p.severity })
  }

  // Pavement segments rated PASER 4 or lower
  for (const r of ratings.filter(x => (x.value ?? 10) <= 4)) {
    const linked = /interconnected cracking at (\d+)% of stops/.exec((r.breakdown as { how?: string } | undefined)?.how ?? '')?.[1]
    out.push({ id: `place-paser-${Math.round(r.ref.station_ft)}`, kind: `PASER ${r.value}`, page: 'pavement', s0: r.ref.station_ft, s1: r.ref.station_end_ft ?? undefined,
      side: 'Both lanes', measured: `${r.value}${r.category ? ` (${r.category})` : ''}${linked ? ` · interconnected cracking at ${linked}% of photo stops` : ''}`,
      standard: 'Asphalt PASER · Wisconsin TIC 2002', sure: 'Rated from survey photos · not field-checked' })
  }

  return out.sort((a, b) => a.s0 - b.s0)
}

/** CSV text of the rows, with IDOT route and mile at the first station */
export function findingsCsv(rows: Finding[], road: RoadRecord | undefined): string {
  const q = (v: string | number | undefined) => { const s = v == null ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s }
  const head = ['kind', 'from_station', 'to_station', 'side', 'measured', 'standard', 'how_sure', 'idot_route', 'idot_mile']
  const body = rows.map(f => {
    const r = routeAt(road, f.s0)
    return [f.kind, sta(f.s0), f.s1 != null ? sta(f.s1) : '', f.side, f.measured, f.standard, f.sure, r?.key, r?.mile != null ? r.mile.toFixed(2) : ''].map(q).join(',')
  })
  return [head.join(','), ...body].join('\n') + '\n'
}
