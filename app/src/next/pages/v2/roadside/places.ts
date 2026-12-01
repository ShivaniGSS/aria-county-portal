// The Roadside page's places and per-side readings, all from sections.json (edge = LiDAR paint + 0.45 ft).
import type { Section } from '../../../../contract'
import type { SideNames } from '../../../../engineer/naming'
import type { Place } from '../../../places'
import type { Standards } from '../../../standards'

export type Side = 'L' | 'R'
type M = { value?: number | null; uncertainty?: { value?: number } } | undefined
const val = (m: M) => (typeof m?.value === 'number' ? m.value : undefined)
const one = (v: number) => v.toFixed(1)

/** the AASHTO table every clear-zone figure in sections.json was taken from (checked 2026-11-27 against the
 *  Kentucky Transportation Cabinet's copy of RDG Table 3-1 with the July 2015 errata and the Iowa DOT Design Manual 8A-2) */
export const RDG = 'AASHTO Roadside Design Guide 4th ed. (2011), Table 3-1 · 55 mph rural limit · under 750 vpd (volume not known)'

const flagsOf = (s: Section) => s.quality?.flags ?? []
export const unpaved = (s: Section) => flagsOf(s).some(f => f.startsWith('unpaved'))
/** the edge was placed from the paint (the only edges whose step is trusted) */
export const painted = (s: Section) => !unpaved(s) && !flagsOf(s).some(f => f === 'edge-no-paint' || f === 'edges-assumed')
/** no edge measured at all (gravel, or edges assumed) */
export const unmeasured = (s: Section) => unpaved(s) || flagsOf(s).includes('edges-assumed')

export const stepOf = (s: Section, k: Side) => val((s.edge_dropoff_in as Record<Side, M> | undefined)?.[k])
export const stepUnc = (s: Section, k: Side) => (s.edge_dropoff_in as Record<Side, M> | undefined)?.[k]?.uncertainty?.value
/** edge-to-ditch foreslope, 1V:nH; only where the edges are measured */
export const foreOf = (s: Section, k: Side) => (unmeasured(s) ? undefined : val((s.foreslope_ratio as Record<Side, M> | undefined)?.[k]))

const side = (names: SideNames, k: Side) => (k === 'L' ? names.ditchL : names.ditchR)
const base = (id: string, kind: Place['kind'], title: string, s: number, detail: string, rule: string, severity: number): Place =>
  ({ id, kind, title, station_ft: s, detail, rule, audience: 'portal', severity })

/** Edge steps at or over the county limit, where the edge was placed from the paint (as places.ts edgePlaces, with the
 *  county's own limit and the step's measured uncertainty). */
export function stepPlaces(sections: Section[], names: SideNames, std: Standards): Place[] {
  const out: Place[] = []
  for (const s of sections) {
    if (!painted(s)) continue
    for (const k of ['L', 'R'] as const) {
      const v = stepOf(s, k)
      if (v == null || v < std.dropoff_in) continue
      const u = stepUnc(s, k)
      out.push(base(`place-step-${Math.round(s.ref.station_ft)}-${k}`, 'edge-step', `Edge drops ${one(v)} in`, s.ref.station_ft,
        `${one(v)} in${u != null ? ` ± ${one(u)}` : ''} step · limit ${std.dropoff_in} in · ${side(names, k)} edge`,
        `County drop-off limit ${std.dropoff_in} in; pavement edge at the edge-line paint + 0.45 ft; not field-checked`, v / std.dropoff_in))
    }
  }
  return out
}

/** Foreslopes (edge to ditch bottom) steeper than the county's critical slope. */
export function slopePlaces(sections: Section[], names: SideNames, std: Standards): Place[] {
  const out: Place[] = []
  for (const s of sections) for (const k of ['L', 'R'] as const) {
    const r = foreOf(s, k)
    if (r == null || r >= std.critical_ratio) continue
    out.push(base(`place-slope-${Math.round(s.ref.station_ft)}-${k}`, 'edge-step', `Foreslope 1V:${one(r)}H`, s.ref.station_ft,
      `1V:${one(r)}H edge to ditch · steeper than 1V:${std.critical_ratio}H · ${side(names, k)} side`,
      `AASHTO Roadside Design Guide 4th ed. (2011): steeper than 1V:${std.critical_ratio}H is critical`, std.critical_ratio / r))
  }
  return out
}

export interface FixedObject { station_ft: number; side: Side; dist: number; type: string; source: string; from: number; to: number; nonRecoverable: boolean; also: string[] }

/** Fixed objects inside the low end of the suggested clear zone, one per spot (the same object listed twice, or a sign
 *  and a mailbox on one post, within 10 ft along the road), nearest to the edge line first. */
export function fixedObjects(sections: Section[]): FixedObject[] {
  const all: FixedObject[] = []
  for (const s of sections) for (const k of ['L', 'R'] as const) {
    const cz = s.clear_zone_ft?.[k]
    for (const o of s.fixed_objects?.[k] ?? []) {
      if (!o.inside_low_end || !cz) continue
      all.push({ station_ft: o.station_ft, side: k, dist: o.from_traveled_way_ft, type: o.type, source: o.source, from: cz.from_ft, to: cz.to_ft,
        nonRecoverable: /not recoverable/.test(cz.slope_class), also: [] })
    }
  }
  all.sort((a, b) => a.dist - b.dist)
  const out: FixedObject[] = []
  for (const o of all) {
    const g = out.find(x => x.side === o.side && Math.abs(x.station_ft - o.station_ft) <= 10)
    if (g) { if (o.type !== g.type && !g.also.includes(o.type)) g.also.push(o.type) } else out.push(o)
  }
  return out
}

const cap = (t: string) => t[0]!.toUpperCase() + t.slice(1)

export function objectPlaces(sections: Section[], names: SideNames, max: number): Place[] {
  return fixedObjects(sections).slice(0, max).map(o => {
    const what = [o.type, ...o.also].map(t => t.replace(/ \(.*\)$/, '')).join(' and ')
    const lidar = o.source.startsWith('LiDAR')
    return base(`place-cz-${Math.round(o.station_ft)}-${o.side}`, 'clear-zone', `${cap(what)} ${one(o.dist)} ft from the road`, o.station_ft,
      `${one(o.dist)} ft from the edge line · clear zone ${o.from}–${o.to} ft · ${side(names, o.side)} side${lidar ? ' · a LiDAR candidate: about half prove real' : ''}`,
      RDG, o.from / Math.max(o.dist, 0.5))
  })
}

/** The Roadside page's places: every edge step at or over the limit, any critical foreslope, and the fixed objects
 *  nearest the road inside the clear zone, most severe (limit over measured) first, then numbered along the road. */
export function roadsidePlaces(d: { sections?: Section[]; names: SideNames }, std: Standards, max = 8): Place[] {
  const sections = d.sections ?? []
  const must = [...stepPlaces(sections, d.names, std), ...slopePlaces(sections, d.names, std)].sort((a, b) => b.severity - a.severity)
  const objects = objectPlaces(sections, d.names, Math.max(3, max - must.length))
  return [...must, ...objects].sort((a, b) => a.station_ft - b.station_ft)
}
