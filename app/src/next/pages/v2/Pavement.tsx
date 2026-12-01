// The Pavement page: the photo and the engineer's view (as on the Overview), opened on the Pavement tool in 2D, with
// roughness and the PASER rating drawn along the station track and the worst pavement places numbered on it.
// Built to the canvas board "Pavement"; the numbers and their trust are in docs/pavement.md.
import { useCallback, useMemo } from 'react'
import { useParams } from 'react-router-dom'
import type { Distress, Rating, Roughness } from '../../../contract'
import { RoadPage } from '../../../pages/RoadPage'
import { sta } from '../../../data/format'
import { useDataset } from '../../../data/source'
import type { Decision } from '../../../data/decisions'
import type { Place } from '../../places'
import { NextHeader } from '../../Shell'
import { Limit, TrackChart, TRACK, Unmeasured } from '../../TrackChart'
import { useRoad } from '../../useRoad'

const IRI_LIMIT = 170      // FHWA: over 170 in/mi is poor (the same placeholder the Overview uses until the county sets its own)
const IRI_TOP = 250        // the roughness row is clipped here; anything higher is drawn at the top
const IRI_RULE = 'FHWA: over 170 in/mi is poor; noise removed'
const PASER_RULE = 'Asphalt PASER (Wisconsin TIC 2002), rated by eye from the photos; no county minimum set'
const BY_EYE = 'Rated by eye from the photos; size and severity not measured; no county standard set'

type Lanes = { laneL: string; laneR: string }
const paved = (r: Roughness) => !(r.quality?.flags ?? []).some(f => f.startsWith('unpaved') || f.startsWith('excluded') || f === 'near-noise-floor')
const iri = (r: Roughness) => r.iri_corrected_in_mi?.value ?? undefined
const end = (r: { ref: { station_ft: number; station_end_ft?: number } }, len: number) => r.ref.station_end_ft ?? r.ref.station_ft + len

/** Lane values as "847 NB, 584 SB" (worst first) or "433 NB" for one lane. */
const lanesText = (v: { L?: number; R?: number }, names: Lanes) =>
  (['R', 'L'] as const).filter(l => v[l] != null).sort((a, b) => (v[b] ?? 0) - (v[a] ?? 0))
    .map(l => `${Math.round(v[l]!)} ${l === 'R' ? names.laneR : names.laneL}`).join(', ')

/** Bumps from the LiDAR bump list (25-ft running IRI over 250 in/mi), leaving out the one where a vehicle was in the scan. */
function bumpPlaces(distresses: Distress[], names: Lanes): Place[] {
  return distresses.filter(d => d.type === 'other' && d.quantity.unit === 'in/mi' && typeof d.quantity.value === 'number'
    && !(d.quality.flags ?? []).includes('vehicle-in-scan')).map(d => {
    const v = d.quantity.value as number, lane = d.ref.lane
    const peak = /peak L (\d+), R (\d+)/.exec(d.quantity.method ?? '')
    const lanes = lane === 'L' ? { L: v } : lane === 'R' ? { R: v } : peak ? { L: Number(peak[1]), R: Number(peak[2]) } : { R: v }
    const at = /at the (.+?) crossing/.exec(d.quality.note ?? '')?.[1]
    const peakAt = Number(/peak at station ([\d.]+)/.exec(d.sample_unit ?? '')?.[1] ?? NaN)
    const where = at ? `at ${at.replace(/ (Rd|Road)$/, '')}` : Number.isFinite(peakAt) ? `peak at ${sta(peakAt)}` : sta(d.ref.station_ft)
    return { id: `place-${d.id}`, kind: 'bump', title: at ? `Rough crossing at ${at.replace(/ (Rd|Road)$/, '')}` : 'Bump', station_ft: d.ref.station_ft,
      station_end_ft: d.ref.station_end_ft, audience: 'portal', severity: v / IRI_LIMIT,
      detail: `IRI ${lanesText(lanes, names)} in/mi over 25 ft · limit ${IRI_LIMIT} · ${where}`,
      rule: `${IRI_RULE}; a 25-ft running IRI from the LiDAR, not the tenth-mile rating` }
  })
}

/** 100-ft stretches over the limit (lane means, noise removed); both lanes of one stretch are one place. */
function rough100Places(roughness: Roughness[], names: Lanes): Place[] {
  const bad = roughness.filter(r => r.base_length_ft === 100 && r.wheel_path === 'mean' && paved(r) && (iri(r) ?? 0) > IRI_LIMIT)
  const at = new Map<number, Roughness[]>()
  for (const r of bad) at.set(r.ref.station_ft, [...(at.get(r.ref.station_ft) ?? []), r])
  return [...at.entries()].map(([a, recs]) => {
    const v: { L?: number; R?: number } = {}
    for (const r of recs) if (r.lane === 'L' || r.lane === 'R') v[r.lane] = iri(r)!
    const worst = Math.max(...recs.map(r => iri(r)!))
    return { id: `place-iri100-${Math.round(a)}`, kind: 'rough', title: 'Rough pavement', station_ft: a, station_end_ft: end(recs[0]!, 100), audience: 'portal',
      severity: worst / IRI_LIMIT, detail: `IRI ${lanesText(v, names)} in/mi over 100 ft · limit ${IRI_LIMIT} · ${sta(a)} to ${sta(end(recs[0]!, 100))}`,
      rule: `${IRI_RULE}; 100-ft lane mean` } satisfies Place
  })
}

/** The worst PASER rating on the road (adjacent segments with it joined), with the alligator cracking that set it. */
function paserPlaces(ratings: Rating[]): Place[] {
  const rated = ratings.filter(r => r.system === 'PASER' && typeof r.value === 'number').sort((a, b) => a.ref.station_ft - b.ref.station_ft)
  if (!rated.length) return []
  const low = Math.min(...rated.map(r => r.value as number))
  const runs: Rating[][] = []
  for (const r of rated.filter(x => x.value === low)) {
    const last = runs[runs.length - 1]
    if (last && Math.abs(r.ref.station_ft - end(last[last.length - 1]!, 528)) <= 1) last.push(r); else runs.push([r])
  }
  const n = (r: Rating, k: string) => { const v = r.breakdown?.[k]; return typeof v === 'number' ? v : 0 }
  return runs.map(g => {
    const a = g[0]!.ref.station_ft, b = end(g[g.length - 1]!, 528)
    const al = g.reduce((s, r) => s + n(r, 'stops_with_alligator'), 0), judged = g.reduce((s, r) => s + n(r, 'judged'), 0)
    return { id: `place-paser-${Math.round(a)}`, kind: 'distress', title: `PASER ${low}`, station_ft: a, station_end_ft: b, audience: 'portal',
      severity: 1,   // no county PASER minimum: listed, not ranked against a limit
      detail: `PASER ${low}${g[0]!.category ? ` (${g[0]!.category})` : ''} · alligator cracking at ${al} of ${judged} stops · ${sta(a)} to ${sta(b)}`,
      rule: `${PASER_RULE}; capped at 4 where a quarter or more of the stops show alligator cracking` } satisfies Place
  })
}

function potholePlaces(distresses: Distress[]): Place[] {
  return distresses.filter(d => d.type === 'pothole').map(d => {
    const k = typeof d.quantity.value === 'number' ? d.quantity.value : 1
    return { id: `place-${d.id}`, kind: 'distress', title: k > 1 ? `${k} potholes` : 'Pothole', station_ft: d.ref.station_ft, station_end_ft: d.ref.station_end_ft,
      audience: 'portal', severity: 1, detail: `${k} pothole${k > 1 ? 's' : ''} seen in the photo · size not measured · ${sta(d.ref.station_ft)} to ${sta(end(d, 54))}`, rule: BY_EYE } satisfies Place
  })
}

/** The page's places: bumps, 100-ft stretches over the limit, the worst PASER and potholes. Places that overlap (within
 *  50 ft) are one place, named by the most severe; the card adds what else is there. Numbered along the road. */
export function pavementPlaces(d: { roughness?: Roughness[]; distresses?: Distress[]; ratings?: Rating[]; names: Lanes }, max = 8): Decision[] {
  const all = [...bumpPlaces(d.distresses ?? [], d.names), ...rough100Places(d.roughness ?? [], d.names), ...paserPlaces(d.ratings ?? []), ...potholePlaces(d.distresses ?? [])]
    .sort((a, b) => a.station_ft - b.station_ft)
  const groups: Place[][] = []
  for (const p of all) {
    const g = groups[groups.length - 1]
    if (g && p.station_ft - Math.max(...g.map(x => x.station_end_ft ?? x.station_ft)) <= 50) g.push(p); else groups.push([p])
  }
  const merged = groups.map(g => {
    const top = [...g].sort((a, b) => b.severity - a.severity)[0]!
    const holes = g.filter(x => x !== top && x.title.includes('othole')).length
    return { ...top, station_ft: Math.min(...g.map(x => x.station_ft)), station_end_ft: Math.max(...g.map(x => x.station_end_ft ?? x.station_ft)),
      detail: `${top.detail}${holes ? ` · ${holes > 1 ? `${holes} potholes` : 'a pothole'} too` : ''}` }
  })
  return merged.sort((a, b) => b.severity - a.severity).slice(0, max).sort((a, b) => a.station_ft - b.station_ft).map(({ severity: _s, ...p }) => p)
}

// PASER shades, darker = worse (grey only: there is no county PASER standard, so nothing is red)
const PASER_FILL: Record<number, string> = { 10: '#F1F1EE', 9: '#E6E6E2', 8: '#D9D9D4', 7: '#C9C9C3', 6: '#A9A9A3', 5: '#7E7E78', 4: '#55554F', 3: '#3D3D3A', 2: '#2A2A28', 1: '#1A1A19' }
const ROW1 = 27, ROW2 = 32   // roughness in 0-27 px, PASER band in 32-44 px

function PavementChart({ length, station, pick, roughness, ratings, surface }: { length: number; station: number; pick: (s: number) => void
  roughness: Roughness[]; ratings: Rating[]; surface?: { from_ft: number; to_ft: number; type: string }[] }) {
  // worst lane per 100 ft, noise removed; a 100 ft with no lane measured is drawn pale
  const bars = useMemo(() => {
    const at = new Map<number, { a: number; b: number; v?: number }>()
    for (const r of roughness) {
      if (r.base_length_ft !== 100 || r.wheel_path !== 'mean') continue
      const cur = at.get(r.ref.station_ft) ?? { a: r.ref.station_ft, b: end(r, 100) }
      const v = paved(r) ? iri(r) : undefined
      if (v != null) cur.v = Math.max(cur.v ?? 0, v)
      at.set(r.ref.station_ft, cur)
    }
    return [...at.values()].sort((x, y) => x.a - y.a)
  }, [roughness])
  const y = (v: number) => ROW1 - (Math.min(v, IRI_TOP) / IRI_TOP) * ROW1
  const unpaved = (surface ?? []).filter(s => s.type !== 'asphalt')
  return (
    <TrackChart length={length} station={station} label="Roughness, worst lane per 100 ft, and PASER rating along the road" onPick={pick}>
      {unpaved.map(s => <Unmeasured key={s.from_ft} s0={s.from_ft} s1={s.to_ft} />)}
      {bars.map(b => (b.v == null
        ? (unpaved.some(s => b.a >= s.from_ft - 1 && b.b <= s.to_ft + 1) ? null : <rect key={b.a} x={b.a} width={b.b - b.a} y={0} height={ROW1} fill={TRACK.pale} />)
        : <rect key={b.a} x={b.a} width={b.b - b.a} y={y(b.v)} height={ROW1 - y(b.v)} fill={b.v > IRI_LIMIT ? TRACK.over : TRACK.grey} />))}
      <Limit length={length} y={y(IRI_LIMIT)} />
      {ratings.filter(r => r.system === 'PASER' && typeof r.value === 'number').map(r => (
        <rect key={r.ref.station_ft} x={r.ref.station_ft} width={end(r, 528) - r.ref.station_ft} y={ROW2} height={TRACK.h - ROW2} fill={PASER_FILL[r.value as number] ?? TRACK.grey} />
      ))}
    </TrackChart>
  )
}

export function PavementPage() {
  const { roadId } = useParams()
  const R = useRoad(roadId)
  const dDs = useDataset(R.manifest, roadId, 'distresses')
  const rDs = useDataset(R.manifest, roadId, 'ratings')
  const distresses = dDs.status === 'ready' ? dDs.data.records : undefined
  const ratings = rDs.status === 'ready' ? rDs.data.records : undefined
  const items = useCallback((d: { roughness?: Roughness[]; names: Lanes }) => pavementPlaces({ ...d, distresses, ratings }), [distresses, ratings])
  const chart = useCallback((p: { length: number; station: number; pick: (s: number) => void }) =>
    <PavementChart {...p} roughness={R.roughness ?? []} ratings={ratings ?? []} surface={R.surface} />, [R.roughness, ratings, R.surface])
  return <RoadPage header={h => <NextHeader manifest={R.manifest.status === 'ready' ? R.manifest.data : undefined} page="pavement" onSearch={h.onSearch} />}
    start={{ overlay: 'pavement', mode: '2d' }} items={items} noun="place" chart={chart}
    chartLabel={`Roughness per 100 ft (limit ${IRI_LIMIT}, top cut at ${IRI_TOP}) · PASER below`} />
}
