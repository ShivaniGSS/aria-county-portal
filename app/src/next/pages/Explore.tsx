// Explore: the photo and the engineer's view with the toolbar as it was (Plan, Section, Strip, Pavement, Assets, 2D/3D,
// Scale, Measure, Point cloud). Each tool carries a row of layer chips; a layer is one check run over the whole road.
// Built to the canvas "ARIA layered tools".
import { useMemo } from 'react'
import { useParams } from 'react-router-dom'
import { settled, useDataset } from '../../data/source'
import { RoadPage } from '../../pages/RoadPage'
import { TOOL_LAYERS } from '../layers'
import type { Drain, Geo, LayerCtx } from '../layers/types'
import type { SightRecord } from '../places'
import { NextHeader } from '../Shell'
import { useRoad } from '../useRoad'

/** Everything the layers read, once the road and its sections are in (the other datasets fill in as they arrive). */
export function useLayerCtx(roadId: string | undefined) {
  const R = useRoad(roadId)
  const dist = useDataset(R.manifest, roadId, 'distresses')
  const rat = useDataset(R.manifest, roadId, 'ratings')
  const sight = useDataset(R.manifest, roadId, 'sight')
  const geo = useDataset(R.manifest, roadId, 'geometry')
  const drain = useDataset(R.manifest, roadId, 'drainage')
  const crash = useDataset(R.manifest, roadId, 'crashes')
  const rec = <T,>(d: { status: string; data?: unknown }) => (d.status === 'ready' ? ((d.data as { records?: T[] }).records ?? []) : [])
  const ctx = useMemo<LayerCtx | undefined>(() => (R.road && R.sections ? {
    road: R.road, length: R.road.length_ft, sections: [...R.sections].sort((a, b) => a.ref.station_ft - b.ref.station_ft),
    roughness: R.roughness ?? [], markings: R.markings ?? [], profile: R.profile ?? [], assets: R.assets,
    distresses: rec(dist), ratings: rec(rat), sight: rec<SightRecord>(sight), geometry: rec<Geo>(geo), drainage: rec<Drain>(drain), crashes: rec(crash),
    decisions: R.decisions, names: R.names, surface: R.surface ?? [],
    crashYears: crash.status === 'ready' ? ((crash.data as { coverage?: { years?: number[] } }).coverage?.years ?? []) : [],
    distressChecks: dist.status === 'ready' ? ((dist.data as { validation?: LayerCtx['distressChecks'] }).validation ?? []) : [],
  } : undefined), [R.road, R.sections, R.roughness, R.markings, R.profile, R.assets, R.decisions, R.names, R.surface, dist, rat, sight, geo, drain, crash])
  return { R, ctx, loaded: settled({ status: R.loaded }, dist, rat, sight, geo, drain, crash) }
}

export function ExplorePage() {
  const { roadId } = useParams()
  const { R, ctx } = useLayerCtx(roadId)
  const layers = useMemo(() => ({ tools: TOOL_LAYERS, ctx }), [ctx])
  return <RoadPage header={h => <NextHeader manifest={R.manifest.status === 'ready' ? R.manifest.data : undefined} page="explore" onSearch={h.onSearch} />}
    start={{ overlay: 'pavement', mode: '2d' }} layers={layers} />
}
