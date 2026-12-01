// What the Signs & markings page reads from the data: which signs are traffic signs, which are mounted low
// (MUTCD 11th ed. 2A.15), which stand closer to the road than 2A.16 asks (sight.json sign_offset records), and the
// faded centre-line stretches. Pure functions, so the page and its test share them.
import type { Asset } from '../../../../contract'
import { published, type Decision } from '../../../../data/decisions'
import type { Place, SightRecord } from '../../../places'

/** Records the photo audit found mislabelled, which the asset file still carries under the old label
 *  (docs/audit_2026-11-22.md 9.2; pipeline/verify/asset_fix_check.out section 5). Matched on id and station, so a
 *  rebuilt file with renumbered ids does not silently drop a different sign. */
export const NOT_TRAFFIC: { id: string; station_ft: number; is: string }[] = [
  { id: 'beaverton-rd:beaverton-rd-v7-00335', station_ft: 19746.6, is: 'address plate' },   // labelled D3-1; an E911 plate on a short post
]
export const notTraffic = (a: Pick<Asset, 'id' | 'ref'>) => NOT_TRAFFIC.find(n => n.id === a.id && Math.abs(n.station_ft - a.ref.station_ft) <= 5)

const TRAFFIC = /^(R|W|D|S|M|OM|E)\d/i              // the MUTCD codes the low-sign rule in data/decisions.ts reads
const SIGN_MIN = 5, PLAQUE_MIN = 4                    // MUTCD 11th ed. 2A.15 P4 (rural) and P6 (a plaque below a sign)
/** photo and LiDAR panel bottoms agree to a median 0.27 ft on 79 signs (audit 9.2): closer than this to a limit is a call
 *  the measurement cannot make */
export const HEIGHT_AGREEMENT_FT = 0.27

export const isPlaque = (a: Asset) => /P$/.test(a.subclass ?? '')
export const heightMin = (a: Asset) => (isPlaque(a) ? PLAQUE_MIN : SIGN_MIN)
/** the asset id a sight.json sign_offset record was made from ("…:sign-offset-00254" -> "…-v7-00254") */
const offsetKey = (id: string) => /(\d{5})$/.exec(id)?.[1]
const assetKey = (id: string) => /-v7-(\d{5})$/.exec(id)?.[1]

const isWithheld = (a: Asset, k: string) => (a.quality.flags ?? []).includes(`dim-withheld:${k}`)
/** bottom of the sign above the near pavement edge, or undefined where it is not measured (null or withheld) */
export const mountHeight = (a: Asset) => (isWithheld(a, 'mount_height_ft') ? undefined : published(a, 'mount_height_ft'))

export interface SignOffset { asset?: Asset; rec: SightRecord; value: number; guidance: number; minimum: number; underMinimum: boolean }
export interface SignFacts {
  /** traffic signs and plaques (address plates and private signs left out) */
  traffic: Asset[]
  /** traffic signs under their 2A.15 height, from the existing sign-low rule */
  low: Asset[]
  /** sign_offset records short of 2A.16, matched to their sign */
  close: SignOffset[]
}

export function signFacts(decisions: Decision[], assets: Asset[], sight: SightRecord[] | undefined): SignFacts {
  const byKey = new Map(assets.map(a => [assetKey(a.id), a] as const))
  const close: SignOffset[] = []
  for (const r of sight ?? []) {
    if (r.kind !== 'sign_offset' || r.verdict !== 'short') continue
    const a = byKey.get(offsetKey(r.id))
    if (a && Math.abs(a.ref.station_ft - r.ref.station_ft) > 5) continue       // not the same sign
    if (a && notTraffic(a)) continue
    const v = r.measures?.offset_from_travelled_way_ft?.value
    if (typeof v !== 'number') continue
    const guidance = r.required?.offset_guidance_ft ?? 12, minimum = r.required?.offset_minimum_ft ?? 2
    close.push({ asset: a, rec: r, value: v, guidance, minimum, underMinimum: v < minimum })
  }
  const lowIds = new Set(decisions.filter(d => d.kind === 'sign-low' && d.asset).map(d => d.asset!))
  const offsetTraffic = new Set((sight ?? []).filter(r => r.kind === 'sign_offset' && /^(traffic|plaque)$/.test((r as { sign_class?: string }).sign_class ?? '')).map(r => offsetKey(r.id)))
  const traffic = assets.filter(a => a.class === 'sign' && !notTraffic(a)
    && (TRAFFIC.test(a.subclass ?? '') || /street name|stop/i.test(a.label ?? '') || offsetTraffic.has(assetKey(a.id))))
  return { traffic, low: traffic.filter(a => lowIds.has(a.id)), close }
}

const ft1 = (v: number) => `${v.toFixed(1)} ft`
const code = (a: Asset) => a.subclass ?? (a.label ?? 'sign').replace(/^sign: /, '')

/** One post (signs within 2 ft along the road, same side): its low panels and its offset, as one place. */
interface Post { s: number; side?: string; signs: Asset[]; low: Asset[]; off?: SignOffset }

const BOTH_RULE = 'MUTCD 11th ed. 2A.15: bottom of the sign 5 ft above the near pavement edge, a plaque below a sign 4 ft; 2A.16: 12 ft from the travelled way (P03, Guidance), 2 ft on low-volume rural roads (P09, Option)'
const LOW_RULE = 'MUTCD 11th ed. 2A.15: bottom of the sign at least 5 ft above the near pavement edge (rural); a plaque below a sign, 4 ft'

export function signPlaces(f: SignFacts): Place[] {
  const posts: Post[] = []
  const postOf = (s: number, side?: string) => {
    let p = posts.find(q => Math.abs(q.s - s) <= 2 && q.side === side)
    if (!p) { p = { s, side, signs: [], low: [] }; posts.push(p) }
    return p
  }
  for (const a of f.low) { const p = postOf(a.ref.station_ft, a.ref.side); p.low.push(a); p.signs.push(a) }
  for (const o of f.close) {
    const p = postOf(o.rec.ref.station_ft, o.rec.ref.side)
    if (!p.off || o.value < p.off.value) p.off = o
    if (o.asset && !p.signs.includes(o.asset)) p.signs.push(o.asset)
  }
  const out: (Place & { borderline: boolean; lowSev: number; offSev: number })[] = posts.map(p => {
    const low = [...p.low].sort((a, b) => (mountHeight(a) ?? 99) / heightMin(a) - (mountHeight(b) ?? 99) / heightMin(b))
    const lowSev = Math.max(0, ...low.map(a => heightMin(a) / Math.max(mountHeight(a) ?? heightMin(a), 0.5)))
    const o = p.off
    const offSev = o ? (o.underMinimum ? 10 + o.minimum / Math.max(o.value, 0.1) : o.guidance / Math.max(o.value, 0.5)) : 0
    const borderline = low.some(a => { const h = mountHeight(a); return h != null && heightMin(a) - h < HEIGHT_AGREEMENT_FT })
    const parts: string[] = []
    for (const a of low) {
      const h = mountHeight(a), min = heightMin(a), what = `${code(a)}${isPlaque(a) ? ' plaque' : ''}`
      parts.push(h == null ? `${what} height not measured`
        : min - h < HEIGHT_AGREEMENT_FT ? `${what} ${h.toFixed(2)} ft up (${min}-ft min: ${(min - h).toFixed(2)} ft under, within measuring error)`
        : `${what} ${ft1(h)} up (${min}-ft min)`)
    }
    if (o) parts.push(`${ft1(o.value)} from the road (${o.underMinimum ? `${o.minimum}-ft minimum` : `${o.guidance}-ft Guidance, should`})`)
    const unconfirmed = p.signs.some(a => a.quality.review === 'unreviewed' && (a.quality.flags ?? []).includes('panel-size-implausible'))
    if (unconfirmed) parts.push('not confirmed in the photos, may be counted twice')
    const what = low.length && o ? 'Sign low and close to the road' : low.length ? (borderline && lowSev < 1.02 ? 'Plaque at its height limit' : 'Sign mounted low') : 'Sign close to the road'
    const anchor = low[0] ?? o?.asset ?? p.signs[0]
    return {
      id: `place-sign-${Math.round(p.s)}-${p.side ?? ''}`, kind: 'sign-offset' as const, title: what, station_ft: p.s, asset: anchor?.id,
      detail: parts.join(' · '), rule: low.length && o ? BOTH_RULE : low.length ? LOW_RULE : o?.rec.standard ?? 'MUTCD 11th ed. 2A.16',
      audience: 'portal' as const, severity: Math.max(lowSev, offSev), borderline, lowSev, offSev,
    }
  })
  // ranked by required / measured; a reading at the limit is always shown (it needs a field check either way)
  const ranked = [...out].sort((a, b) => b.severity - a.severity)
  const pick = ranked.slice(0, 6)
  for (const p of ranked) if (p.borderline && !pick.includes(p)) pick.push(p)
  // the worst low sign and the closest sign carry the road's counts
  const worstLow = [...out].sort((a, b) => b.lowSev - a.lowSev)[0], worstOff = [...out].sort((a, b) => b.offSev - a.offSev)[0]
  const nGuid = f.close.filter(o => !o.underMinimum).length, nMin = f.close.length - nGuid
  return pick.map(({ borderline: _b, lowSev: _l, offSev: _o, ...p }) => ({
    ...p,
    title: p.id === worstLow?.id && f.low.length ? `Lowest of ${f.low.length} low signs`
      : p.id === worstOff?.id && f.close.length ? `Closest of ${f.close.length} signs under ${f.close[0]!.guidance} ft${nMin ? ` (${nMin} under ${f.close[0]!.minimum} ft)` : ''}`
      : p.title,
  }))
}

/** Faded centre line, 100 ft or more (the existing faded-centre rule), longest first; the longest carries the count. */
export function fadedPlaces(decisions: Decision[], max = 2): Place[] {
  const faded = decisions.filter(d => d.kind === 'faded-centre').map(d => ({ d, len: (d.station_end_ft ?? d.station_ft) - d.station_ft }))
    .sort((a, b) => b.len - a.len)
  return faded.slice(0, max).map(({ d, len }, i) => ({
    ...d, id: `place-${d.id}`, kind: 'paint' as const, severity: len / 100,
    title: i === 0 && faded.length > 1 ? `Longest of ${faded.length} faded centre lines` : 'Faded centre line',
    detail: `${Math.round(len)} ft with no paint bright to the LiDAR · the photos show a line`,
    rule: 'Centre line visible in the photos but not retroreflective to the LiDAR anywhere along it (100 ft or more)',
  }))
}
