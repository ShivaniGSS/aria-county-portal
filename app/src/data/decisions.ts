import type { Asset, Marking, ProfilePoint, Roughness } from '../contract'
import { sta } from './format'

/** Something on the road that needs an engineer's decision, found by a stated rule on measured data. */
export interface Decision {
  id: string
  kind: 'sign-low' | 'faded-centre' | 'rough' | 'ditch-low' | 'check-measure' | 'sight' | 'edge-step' | 'overhead' | 'bump' | 'distress' | 'sign-offset' | 'crash' | 'clear-zone' | 'paint'
  title: string
  detail: string
  station_ft: number
  station_end_ft?: number
  asset?: string
  rule: string
  /** who sees it: the county (portal) or only us (QA: data backlog, rules not yet validated) */
  audience: 'portal' | 'qa'
  /** past a standard (red on its card); a layer's place that is only worth a look sets it false */
  over?: boolean
}

const num = (a: Asset, k: keyof NonNullable<Asset['dims']>) => { const v = a.dims?.[k]?.value; return typeof v === 'number' ? v : undefined }
/** a plaque on the same post whose bottom matches the sign's: the LiDAR took both panels as one (61+98 W2-2, 115+76, 154+82) */
export const mergedPlaque = (a: Asset, all: Asset[]) => {
  const h = num(a, 'mount_height_ft')
  return h == null ? undefined : all.find(p => p !== a && p.class === 'sign' && /P$/.test(p.subclass ?? '') && p.quality.review !== 'rejected'
    && Math.abs(p.ref.station_ft - a.ref.station_ft) < 2 && Math.abs((p.ref.offset_ft ?? 0) - (a.ref.offset_ft ?? 0)) < 1
    && Math.abs((num(p, 'mount_height_ft') ?? 99) - h) < 0.3)
}
const TRAFFIC = /^(R|W|D|S|M|OM|E)\d/i
// shown to counties: findings on validated rules. QA only: our measurement backlog, and ditch low points until their rule is validated
const AUDIENCE: Record<Decision['kind'], Decision['audience']> = { 'sign-low': 'portal', 'faded-centre': 'portal', rough: 'portal', 'check-measure': 'qa', 'ditch-low': 'qa', sight: 'portal', 'edge-step': 'portal', overhead: 'portal',
  bump: 'portal', distress: 'portal', 'sign-offset': 'portal', crash: 'portal', 'clear-zone': 'portal', paint: 'portal' }

/** Values outside physical ranges: the measurement, not the object, needs a look (docs/audit_2026-11-22.md 6.4). */
const RANGES: [Asset['class'], keyof NonNullable<Asset['dims']>, number, number, string][] = [
  ['utility_pole', 'lean_deg', 0, 8, 'lean'], ['utility_pole', 'diameter_in', 6, 18, 'diameter'],
  ['driveway', 'throat_width_ft', 8, 60, 'width at the road'], ['driveway', 'width_ft', 8, 80, 'width'],
  ['turnout', 'throat_width_ft', 5, 60, 'width at the road'], ['turnout', 'width_ft', 5, 60, 'width'], ['sign', 'width_ft', 0.5, 6, 'panel width'],
]

export function findDecisions(d: { assets?: Asset[]; markings?: Marking[]; roughness?: Roughness[]; profile?: ProfilePoint[] }): Decision[] {
  const out: Omit<Decision, 'audience'>[] = []   // audience is set at the end
  for (const a of d.assets ?? []) {
    if (a.quality.review === 'rejected') continue
    const mh = num(a, 'mount_height_ft')
    const plaque = /P$/.test(a.subclass ?? '')                                   // a plaque below a sign may sit 1 ft lower (MUTCD 2A.15)
    if (a.class === 'sign' && mh != null && mh < (plaque ? 4 : 5) && (TRAFFIC.test(a.subclass ?? '') || /street name|stop/i.test(a.label ?? ''))) {
      const below = plaque ? undefined : mergedPlaque(a, d.assets ?? [])
      out.push({ id: `sign-${a.id}`, kind: 'sign-low', title: below ? 'Sign may be mounted low' : 'Sign mounted low', asset: a.id, station_ft: a.ref.station_ft,
        detail: below
          ? `${a.subclass ?? 'Sign'} · the LiDAR reads it and the ${below.subclass} plaque below as one panel: ${mh.toFixed(1)} ft is the plaque’s bottom, so the sign’s own bottom is higher and not measured. Check on site.`
          : `${a.subclass ?? 'Sign'} · ${mh.toFixed(1)} ft from the pavement edge to the bottom of the sign`,
        rule: plaque ? 'MUTCD 11th ed. 2A.15: a plaque below a sign at least 4 ft in rural areas' : 'MUTCD 11th ed. 2A.15: at least 5 ft in rural areas' })
    }
    for (const [cls, k, lo, hi, what] of RANGES) {
      const v = num(a, k)
      if (a.class === cls && v != null && (v < lo || v > hi)) {
        out.push({ id: `chk-${a.id}-${k}`, kind: 'check-measure', title: 'Measurement to check', asset: a.id, station_ft: a.ref.station_ft,
          detail: `${a.class.replace('_', ' ')} ${what} reads ${v.toFixed(1)}${k.endsWith('_deg') ? '°' : k.endsWith('_in') ? ' in' : ' ft'}`, rule: `outside ${lo}–${hi}: likely a measuring error` })
        break
      }
    }
  }
  for (const m of d.markings ?? []) {
    const e = m.ref.station_end_ft ?? m.ref.station_ft
    if (m.quality.flags?.includes('no-lidar-paint') && e - m.ref.station_ft >= 100) {
      out.push({ id: `paint-${m.id}`, kind: 'faded-centre', title: 'Faded centre line', station_ft: m.ref.station_ft, station_end_ft: e,
        detail: `${Math.round(e - m.ref.station_ft)} ft · visible in the photos, not bright to the LiDAR`, rule: 'no retroreflective paint found where the photos show a line' })
    }
  }
  // rough stretches: 100-ft lane segments over 170, both lanes together, joined only where they touch or overlap
  // (as the Ride layer counts them: 48+20, 50+20 and 116+20; 49+20 to 50+20 reads 102)
  const bad = (d.roughness ?? []).filter(r => r.wheel_path === 'mean' && r.base_length_ft === 100
    && !(r.quality?.flags ?? []).some(f => f.startsWith('unpaved') || f.startsWith('excluded') || f === 'near-noise-floor')
    && (r.iri_corrected_in_mi?.value ?? 0) > 170).sort((a, b) => a.ref.station_ft - b.ref.station_ft)
  let cur: { a: number; b: number; max: Partial<Record<'L' | 'R', number>> } | null = null
  const flush = () => {
    if (!cur) return
    const lanes = (['L', 'R'] as const).filter(l => cur!.max[l] != null).map(l => `${l === 'R' ? 'right' : 'left'} lane up to ${Math.round(cur!.max[l]!)}`)
    out.push({ id: `iri-${Math.round(cur.a)}`, kind: 'rough', title: 'Rough pavement', station_ft: cur.a, station_end_ft: cur.b,
      detail: `IRI ${lanes.join(', ')} in/mi over ${Math.round(cur.b - cur.a)} ft`, rule: 'FHWA: over 170 in/mi is poor (noise removed)' })
  }
  for (const r of bad) {
    const v = r.iri_corrected_in_mi!.value as number, e = r.ref.station_end_ft ?? r.ref.station_ft + 100, l = r.lane as 'L' | 'R'
    if (cur && r.ref.station_ft - cur.b <= 1) { cur.b = Math.max(cur.b, e); cur.max[l] = Math.max(cur.max[l] ?? 0, v) } else { flush(); cur = { a: r.ref.station_ft, b: e, max: { [l]: v } } }
  }
  flush()
  for (const side of ['left', 'right'] as const) {
    const pts = (d.profile ?? []).map(p => ({ s: p.station_ft, z: p[`ditch_${side}_z_ft`] as number | null | undefined })).filter((p): p is { s: number; z: number } => typeof p.z === 'number')
    let last = -1e9
    pts.forEach((p, i) => {
      const win = pts.filter(q => Math.abs(q.s - p.s) <= 150)
      if (win.some(q => q.z < p.z)) return
      const up = pts.slice(i + 1).filter(q => q.s - p.s <= 300), dn = pts.slice(0, i).filter(q => p.s - q.s <= 300)
      if (!up.length || !dn.length) return
      const rise = Math.min(Math.max(...up.map(q => q.z)), Math.max(...dn.map(q => q.z))) - p.z
      if (rise < 0.5 || p.s - last < 150) return
      last = p.s
      out.push({ id: `ditch-${side}-${Math.round(p.s)}`, kind: 'ditch-low', title: 'Ditch low point', station_ft: p.s,
        detail: `${side === 'left' ? 'Left' : 'Right'} ditch · ${rise.toFixed(1)} ft below the ditch on both sides; no culvert in the inventory`,
        rule: 'lowest point within 150 ft, rising at least 0.5 ft both ways within 300 ft: water can stand here unless a culvert drains it' })
    })
  }
  return out.map(d => ({ ...d, audience: AUDIENCE[d.kind] })).sort((a, b) => a.station_ft - b.station_ft)
}

/** A dimension as published: values outside physical ranges are withheld until reviewed (they read as not measured). */
export function published(a: Asset | undefined, k: keyof NonNullable<Asset['dims']>): number | undefined {
  const v = a?.dims?.[k]?.value
  if (typeof v !== 'number' || !a) return undefined
  for (const [cls, key, lo, hi] of RANGES) if (a.class === cls && key === k && (v < lo || v > hi)) return undefined
  if (k === 'mount_height_ft' && a.class === 'other') return undefined         // a marker post has no mounting height
  return v
}

export const decisionWhere = (x: Decision) => (x.station_end_ft ? `${sta(x.station_ft)} to ${sta(x.station_end_ft)}` : sta(x.station_ft))
