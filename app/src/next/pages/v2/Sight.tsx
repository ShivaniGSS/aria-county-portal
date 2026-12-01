// The Sight page: the photo and the engineer's view (as on the Overview), opened on the plan with its profile, with the
// centre line as painted and the stopping sight distance drawn along the station track and this page's places numbered
// on it. Built to the canvas board "Sight". Data: sight.json, geometry.json, markings.json (docs/sight_geometry.md).
import { useCallback, useMemo } from 'react'
import { useParams } from 'react-router-dom'
import type { Asset, Marking } from '../../../contract'
import type { Decision } from '../../../data/decisions'
import { sta } from '../../../data/format'
import { useDataset } from '../../../data/source'
import { RoadPage } from '../../../pages/RoadPage'
import { hillPlaces, intersectionPlaces, overheadPlaces, stopsAt, type Place, type PlaceInput, type SightRecord } from '../../places'
import { NextHeader } from '../../Shell'
import { TRACK, TrackChart } from '../../TrackChart'
import { useRoad } from '../../useRoad'
import { centreRuns, type PaintRun } from './sight/paint'

type Cross = { name: string; station_ft: number }
type Series = SightRecord & { series?: { start_ft: number; step_ft: number; values: (number | null)[]; capped_at_ft?: number } }
type Geo = { kind: string; verdict?: string; measures?: Record<string, { value?: number | null }> }

const short = (name: string) => name.replace(/ (Rd|Road|Trl|Trail)$/, '')
const near = (cross: Cross[], s: number) => cross.reduce<Cross | undefined>((b, x) => (!b || Math.abs(x.station_ft - s) < Math.abs(b.station_ft - s) ? x : b), undefined)
const av = (r: SightRecord) => r.measures?.available_ft?.value ?? undefined

/** Green Book 2018 Eq. 3-2/3-3 on level road (t = 2.5 s, a = 11.2 ft/s²), rounded up to 5 ft as in Table 3-1: the
 *  same formula sight.json uses; its short stretches carry the grade-corrected value. */
export const ssdLevel = (v: number) => Math.ceil((1.47 * v * 2.5 + v ** 2 / (30 * (11.2 / 32.2))) / 5) * 5

/** The posted zone: between the two R2-1 speed-limit signs (docs/sight_geometry.md: 152+73 to 171+52, 45 mph);
 *  55 mph statutory elsewhere (625 ILCS 5/11-601(d-1)). */
export function speedZone(assets: Asset[]): [number, number] | undefined {
  const r = assets.filter(a => a.class === 'sign' && a.subclass === 'R2-1').map(a => a.ref.station_ft).sort((a, b) => a - b)
  return r.length >= 2 ? [r[0]!, r[r.length - 1]!] : undefined
}

/** One line on curves, from geometry.json, for the hill cards (there are no curve places: none matters). */
function curveLine(geometry: Geo[] | undefined): string | undefined {
  const bends = (geometry ?? []).filter(g => g.kind === 'horizontal_curve').map(g => g.measures?.deflection_deg?.value).filter((v): v is number => typeof v === 'number')
  const signs = (geometry ?? []).find(g => g.kind === 'curve_signs')
  if (!bends.length) return undefined
  const none = signs?.measures?.curves_needing_devices?.value === 0
  return `Curves: largest bend ${Math.max(...bends).toFixed(1)}°${none ? ', none needs an advisory speed (MUTCD Table 2C-4)' : ''}.`
}

/** The sight page's places: hills that hide the road, short intersection views, the passing zone that ends late,
 *  low overhang, and the crossings this data cannot check. Ranked by required ÷ measured, then numbered along the road. */
export function sightPlaces(input: Pick<PlaceInput, 'sight' | 'assets' | 'cross'> & { geometry?: Geo[] }, max = 9): Decision[] {
  const sight = input.sight ?? [], cross = input.cross ?? []
  const stops = stopsAt(input.assets ?? [], cross)
  const curve = curveLine(input.geometry)
  const hills = hillPlaces(sight, stops).map(p => (curve ? { ...p, rule: `${p.rule}. ${curve}` } : p))

  const pz: Place[] = sight.filter(r => r.kind === 'passing_zone' && r.verdict === 'short').map(r => {
    const got = r.measures?.psd_min_ft?.value ?? 0, need = r.required?.psd_setting ?? 0, len = r.measures?.length_ft?.value
    return { id: `place-${r.id}`, kind: 'sight', title: 'Passing zone ends late', station_ft: r.ref.station_ft, station_end_ft: r.ref.station_end_ft,
      detail: `${r.direction} ${got} ft of ${need} ft passing sight · ${r.speed_mph} mph · last ${len} ft of the zone`,
      rule: `${r.standard ?? 'MUTCD 11th ed. Section 3B.03'}. Marginal: within the 10-ft step and 25-ft paint bins`, audience: 'portal', severity: need / Math.max(got, 1) }
  })

  // the worst overhang is its own place; those only just under the reference are one place, like the low signs
  const oh = overheadPlaces(sight).sort((a, b) => b.severity - a.severity)
  const clear = (p: Place) => Number(/lowest ([\d.]+) ft/.exec(p.detail)?.[1] ?? NaN)
  const big = oh.filter(p => p.severity >= 1.1), small = oh.filter(p => p.severity < 1.1)
  const overhang: Place[] = [...big]
  if (small[0]) {
    const w = small[0], more = small.slice(1).map(p => sta(p.station_ft))
    overhang.push({ ...w, id: `${w.id}-marginal`, title: 'Branches just under 14 ft', station_end_ft: undefined,
      detail: `lowest ${clear(w)} ft above the road · 14 ft reference${more.length ? ` · also at ${more.join(', ')}` : ''} · leaf-off` })
  }

  // crossings where Beaverton stops: the sight triangle runs along the cross street, outside the survey
  const notChecked: Place[] = sight.filter(r => r.kind === 'intersection' && r.verdict === 'not-checked').map(r => {
    const c = near(cross, r.ref.station_ft), name = c ? short(c.name) : 'the crossing'
    const approach = sight.filter(x => x.kind === 'ssd_short' && x.blocker?.ref && Math.abs(x.blocker.ref.station_ft - r.ref.station_ft) <= 150)
      .sort((a, b) => (a.direction ?? '').localeCompare(b.direction ?? '')).reverse()
    const stopNote = approach.length ? ` Beaverton stops here: the approach sees ${approach.map(x => `${av(x)} ft ${x.direction}`).join(', ')} to the stop sign.` : ' Beaverton stops here.'
    return { id: `place-${r.id}`, kind: 'sight', title: `${name}: view not checked`, station_ft: r.ref.station_ft,
      detail: `not checked · ${r.measures?.covered_reach_ft?.value ?? '–'} of ${r.required?.isd_55 ?? '–'} ft surveyed along ${name}`,
      rule: `${(r.standard ?? 'AASHTO Green Book 2018, 9.5.3.2').replace(/, with .*$/, '')}.${stopNote}`, audience: 'portal', severity: 0 }
  })

  const all = [...hills, ...intersectionPlaces(sight, cross), ...pz, ...overhang]
  return [...all.sort((a, b) => b.severity - a.severity), ...notChecked].slice(0, max).sort((a, b) => a.station_ft - b.station_ft)
    .map(({ severity: _s, ...d }) => d)
}

/* ---------- the chart: two thin rows ---------- */
// row 1, the centre line as painted: two lines (LT above, RT below, looking up-station) or one dashed line
const Y1 = 3.5, Y2 = 8.5, YM = 6
// row 2, stopping sight distance: 0 ft at the bottom, the 800-ft cap at the top
const TOP = 16, BOT = 43, CAP = 800
const y = (d: number) => BOT - (Math.min(d, CAP) / CAP) * (BOT - TOP)
const line = { strokeWidth: 1.4, vectorEffect: 'non-scaling-stroke' as const, fill: 'none' }
const DASH = '4 3'

function Paint({ runs }: { runs: PaintRun[] }) {
  const seg = (k: string, s0: number, s1: number, yy: number, dashed: boolean) =>
    <line key={k} x1={s0} x2={s1} y1={yy} y2={yy} stroke={TRACK.paint} {...line} strokeDasharray={dashed ? DASH : undefined} />
  return <g>{runs.flatMap((r, i) => {
    const k = `${i}`
    switch (r.paint) {
      case 'none': return [seg(`${k}a`, r.s0, r.s1, Y1, false), seg(`${k}b`, r.s0, r.s1, Y2, false)]
      case 'both': return [seg(k, r.s0, r.s1, YM, true)]
      case 'SB': return [seg(`${k}a`, r.s0, r.s1, Y1, false), seg(`${k}b`, r.s0, r.s1, Y2, true)]   // SB lane is RT: dashed below
      case 'NB': return [seg(`${k}a`, r.s0, r.s1, Y1, true), seg(`${k}b`, r.s0, r.s1, Y2, false)]
      case 'one': return [seg(`${k}a`, r.s0, r.s1, Y1, false), seg(`${k}b`, r.s0, r.s1, Y2, true)]
      default: return [<rect key={k} x={r.s0} width={r.s1 - r.s0} y={0} height={12} fill={TRACK.pale} />]   // type not read
    }
  })}</g>
}

/** points of one direction's series, broken where there is no value or the sight runs out only because the road ends */
function seriesPaths(r: Series): { s: number; d: number }[][] {
  const sr = r.series
  if (!sr) return []
  const s0 = sr.start_ft, s1 = sr.start_ft + sr.step_ft * (sr.values.length - 1), cap = sr.capped_at_ft ?? CAP
  const out: { s: number; d: number }[][] = []
  let cur: { s: number; d: number }[] = []
  sr.values.forEach((d, i) => {
    const s = s0 + i * sr.step_ft
    const roadEnd = d != null && d < cap && (r.direction === 'SB' ? s + d >= s1 - sr.step_ft : s - d <= s0 + sr.step_ft)
    if (d == null || roadEnd) { if (cur.length > 1) out.push(cur); cur = [] } else cur.push({ s, d })
  })
  if (cur.length > 1) out.push(cur)
  return out
}

function SightChart({ length, station, pick, runs, gravel, series, shortStretches, zone }: {
  length: number; station: number; pick: (s: number) => void; runs: PaintRun[]; gravel: [number, number][]
  series: Series[]; shortStretches: { dir: string; s0: number; s1: number }[]; zone?: [number, number]
}) {
  const pts = (p: { s: number; d: number }[]) => p.map(q => `${q.s.toFixed(0)},${y(q.d).toFixed(2)}`).join(' ')
  // the requirement: level-road SSD at 55 mph, stepping to 45 mph in the posted zone
  const r55 = y(ssdLevel(55)), r45 = y(ssdLevel(45))
  const req = zone ? `M0,${r55} H${zone[0]} V${r45} H${zone[1]} V${r55} H${length}` : `M0,${r55} H${length}`
  return (
    <TrackChart length={length} station={station} onPick={pick} label="Centre line as painted, and stopping sight distance available in each direction against the required distance (dashed); red where it is short">
      {gravel.map(([a, b]) => <rect key={a} x={a} width={b - a} y={0} height={12} fill={TRACK.pale} />)}
      <Paint runs={runs} />
      <path d={req} stroke={TRACK.grey} strokeDasharray="3 3" strokeWidth={1} vectorEffect="non-scaling-stroke" fill="none" />
      {series.flatMap(r => seriesPaths(r).map((p, i) => <polyline key={`${r.id}-${i}`} points={pts(p)} stroke={TRACK.grey} {...line} strokeWidth={1} />))}
      {shortStretches.flatMap(({ dir, s0, s1 }) => {
        const r = series.find(x => x.direction === dir)
        return seriesPaths(r ?? ({} as Series)).map((p, i) => {
          const q = p.filter(x => x.s >= s0 && x.s <= s1)
          return q.length ? <polyline key={`${dir}${s0}-${i}`} points={pts(q.length > 1 ? q : [q[0]!, { ...q[0]!, s: q[0]!.s + 10 }])} stroke={TRACK.over} {...line} strokeWidth={2} /> : null
        })
      })}
    </TrackChart>
  )
}

export function SightPage() {
  const { roadId } = useParams()
  const R = useRoad(roadId)
  const sightDs = useDataset(R.manifest, roadId, 'sight')
  const geoDs = useDataset(R.manifest, roadId, 'geometry')
  const sight = useMemo(() => (sightDs.status === 'ready' ? (sightDs.data.records as unknown as Series[]) : undefined), [sightDs])
  const geometry = useMemo(() => (geoDs.status === 'ready' ? (geoDs.data.records as unknown as Geo[]) : undefined), [geoDs])
  const items = useCallback((d: Pick<PlaceInput, 'sight' | 'assets' | 'cross'>) => sightPlaces({ ...d, geometry }), [geometry])

  const cross = R.road?.cross_streets as Cross[] | undefined
  const length = R.road?.length_ft ?? 0
  const runs = useMemo(() => (R.markings ? centreRuns(R.markings as Marking[], length) : []), [R.markings, length])
  const gravel = useMemo(() => (R.surface ?? []).filter(s => s.type === 'gravel').map(s => [s.from_ft, s.to_ft] as [number, number]), [R.surface])
  const zone = useMemo(() => speedZone(R.assets), [R.assets])
  const chartData = useMemo(() => {
    const stops = stopsAt(R.assets, cross ?? [])
    const series = (sight ?? []).filter(r => r.kind === 'ssd_series')
    // red only where the data finds it short and it is not the approach to a stop where Beaverton itself stops
    const shortStretches = (sight ?? []).filter(r => r.kind === 'ssd_short' && r.verdict === 'short'
      && !(r as { quality?: { flags?: string[] } }).quality?.flags?.includes('stop-approach')
      && !stops.some(s => r.blocker?.ref && Math.abs(r.blocker.ref.station_ft - s) <= 150))
      .map(r => ({ dir: r.direction ?? '', s0: r.ref.station_ft, s1: r.ref.station_end_ft ?? r.ref.station_ft }))
    return { series, shortStretches }
  }, [sight, R.assets, cross])

  const chart = useCallback(({ length: L, station, pick }: { length: number; station: number; pick: (s: number) => void }) =>
    <SightChart length={L} station={station} pick={pick} runs={runs} gravel={gravel} zone={zone} {...chartData} />, [runs, gravel, zone, chartData])

  return <RoadPage header={h => <NextHeader manifest={R.manifest.status === 'ready' ? R.manifest.data : undefined} page="sight" onSearch={h.onSearch} />}
    start={{ overlay: 'plan', mode: '2d' }} items={items} noun="place"
    chart={sight ? chart : undefined} chartLabel="Centre line as painted · stopping sight" />
}
