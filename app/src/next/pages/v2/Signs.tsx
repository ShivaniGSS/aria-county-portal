// The Signs page: the photo and the engineer's view (as on the Overview), opened on the Assets tool in 3D, with two thin
// rows along the station track and this page's places numbered on it. Built to the canvas board "Signs".
//   Signs: every traffic sign a short grey tick; red and tall where mounted low (MUTCD 11th ed. 2A.15); a red dot under
//          the tick where it stands closer to the road than 2A.16 asks (round: under the 12-ft Guidance; square: under
//          the 2-ft minimum).
//   Paint: the centre line as painted (yellow); a gap where the photos show a line the LiDAR finds no paint in; a pale
//          band on gravel, where there is no centre line to measure.
import { useMemo } from 'react'
import { useParams } from 'react-router-dom'
import type { Marking } from '../../../contract'
import { noPaint } from '../../../data/markings'
import { useDataset } from '../../../data/source'
import { RoadPage } from '../../../pages/RoadPage'
import type { Place, PlaceInput, SightRecord } from '../../places'
import { NextHeader } from '../../Shell'
import { TRACK, TrackChart } from '../../TrackChart'
import { useRoad } from '../../useRoad'
import { fadedPlaces, signFacts, signPlaces, type SignFacts } from './signs/model'

/** The page's places: sign posts ranked by required ÷ measured (low first where worse, under-6-ft offsets ahead of the
 *  rest by ratio), any reading at its limit, then the two longest faded centre-line stretches; numbered along the road. */
export function signsPlaces({ decisions, assets, sight }: Pick<PlaceInput, 'decisions' | 'assets' | 'sight'>): Place[] {
  const f = signFacts(decisions, assets ?? [], sight)
  return [...signPlaces(f), ...fadedPlaces(decisions)].sort((a, b) => a.station_ft - b.station_ft)
}
const items = (d: Pick<PlaceInput, 'decisions' | 'assets' | 'sight'>) => signsPlaces(d).map(({ severity: _s, ...p }) => p)

/** merged [from, to] ranges */
const merge = (r: [number, number][]) => {
  const out: [number, number][] = []
  for (const [a, b] of [...r].sort((x, y) => x[0] - y[0])) { const l = out[out.length - 1]; if (l && a <= l[1] + 1) l[1] = Math.max(l[1], b); else out.push([a, b]) }
  return out
}

const Y = { base: 20, tick: 14, tall: 3, dot: 25, paint: 36, band0: 31, band1: 41 }

function SignsChart({ length, station, pick, f, markings, gravel }: { length: number; station: number; pick: (s: number) => void; f: SignFacts; markings?: Marking[]; gravel: [number, number][] }) {
  const low = new Set(f.low.map(a => a.id))
  const centre = (markings ?? []).filter(m => m.type.startsWith('centre'))
  const span = (m: Marking): [number, number] => [m.ref.station_ft, m.ref.station_end_ft ?? m.ref.station_ft]
  // a double line is two records over the same stations: paint shows wherever either line has paint
  const painted = merge(centre.filter(m => !noPaint(m)).map(span))
  const v = { vectorEffect: 'non-scaling-stroke' as const }
  return (
    <TrackChart length={length} station={station} onPick={pick}
      label={`Signs: ${f.traffic.length} traffic signs, ${f.low.length} mounted low, ${f.close.length} closer to the road than 12 ft. Centre-line paint along the road.`}>
      {gravel.map(([a, b]) => <rect key={`g${a}`} x={a} width={b - a} y={Y.band0} height={Y.band1 - Y.band0} fill={TRACK.pale} />)}
      {painted.map(([a, b]) => <line key={`p${a}`} x1={a} x2={b} y1={Y.paint} y2={Y.paint} stroke={TRACK.paint} strokeWidth={3} {...v} />)}
      {f.traffic.filter(a => !low.has(a.id)).map(a => <line key={a.id} x1={a.ref.station_ft} x2={a.ref.station_ft} y1={Y.tick} y2={Y.base} stroke={TRACK.grey} strokeWidth={1} {...v} />)}
      {f.low.map(a => <line key={a.id} x1={a.ref.station_ft} x2={a.ref.station_ft} y1={Y.tall} y2={Y.base} stroke={TRACK.over} strokeWidth={2} {...v} />)}
      {f.close.map(o => <line key={o.rec.id} x1={o.rec.ref.station_ft} x2={o.rec.ref.station_ft} y1={Y.dot} y2={Y.dot} stroke={TRACK.over}
        strokeWidth={o.underMinimum ? 6 : 4} strokeLinecap={o.underMinimum ? 'square' : 'round'} {...v} />)}
    </TrackChart>
  )
}

export function SignsPage() {
  const { roadId } = useParams()
  const R = useRoad(roadId)
  const sightDs = useDataset(R.manifest, roadId, 'sight')
  const sight = sightDs.status === 'ready' ? (sightDs.data.records as unknown as SightRecord[]) : undefined
  const f = useMemo(() => signFacts(R.decisions, R.assets, sight), [R.decisions, R.assets, sight])
  const gravel = useMemo(() => (R.surface ?? []).filter(s => s.type === 'gravel').map(s => [s.from_ft, s.to_ft] as [number, number]), [R.surface])
  return (
    <RoadPage header={h => <NextHeader manifest={R.manifest.status === 'ready' ? R.manifest.data : undefined} page="signs" onSearch={h.onSearch} />}
      start={{ overlay: 'assets', mode: '3d' }} items={items} noun="place"
      chart={p => <SignsChart {...p} f={f} markings={R.markings} gravel={gravel} />}
      chartLabel="signs · centre line" />
  )
}
