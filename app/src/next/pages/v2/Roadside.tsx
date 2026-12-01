// The Roadside page: the photo and the engineer's view (as on the Overview), opened on the Section tool in 3D, with the
// foreslopes steeper than 1:4 drawn along the station track (edge steps over the limit in red) and the roadside places
// numbered on it. Built to the canvas board "Roadside".
import { useCallback } from 'react'
import { useParams } from 'react-router-dom'
import type { Section } from '../../../contract'
import type { SideNames } from '../../../engineer/naming'
import { RoadPage } from '../../../pages/RoadPage'
import { NextHeader } from '../../Shell'
import { useStandards } from '../../standards'
import { useRoad } from '../../useRoad'
import { RoadsideChart, upperSide } from './roadside/Chart'
import { roadsidePlaces } from './roadside/places'
import { Simulator } from './roadside/Simulator'
import './roadside.css'

export { roadsidePlaces } from './roadside/places'

export function RoadsidePage() {
  const { roadId } = useParams()
  const R = useRoad(roadId)
  const { s: std } = useStandards()
  const items = useCallback((d: { sections?: Section[]; names: SideNames }) => roadsidePlaces(d, std), [std])
  const up = upperSide(R.names), lo = up === 'L' ? 'R' : 'L'
  const nm = (k: 'L' | 'R') => (k === 'L' ? R.names.ditchL : R.names.ditchR)
  const chart = useCallback(({ length, station, pick }: { length: number; station: number; pick: (s: number) => void }) => (
    <RoadsideChart length={length} station={station} pick={pick} sections={R.sections} names={R.names} std={std} />
  ), [R.sections, R.names, std])
  // the simulator only with the Section tool, on the section it has cut
  const tools = useCallback(({ overlay, cut, station }: { overlay: string; cut: number | null; station: number }) =>
    overlay === 'section' ? <Simulator sections={R.sections} names={R.names} std={std} station={cut ?? station} /> : null, [R.sections, R.names, std])
  return (
    <RoadPage header={h => <NextHeader manifest={R.manifest.status === 'ready' ? R.manifest.data : undefined} page="roadside" onSearch={h.onSearch} />}
      start={{ overlay: 'section', mode: '3d' }} items={items} noun="place"
      tools={tools} chart={chart} chartLabel={`Foreslopes steeper than 1:${std.recoverable_ratio} · ${nm(up)} above, ${nm(lo)} below`} />
  )
}
