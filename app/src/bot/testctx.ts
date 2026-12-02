// The road's datasets read from disk into the shape the pages build (useLayerCtx), for tests. The data folder is not
// in the repository, so tests that use this skip when it is absent.
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Forecast, Manifest } from '../contract'
import { findDecisions } from '../data/decisions'
import { sideNames } from '../engineer/naming'
import type { StationTable } from '../map/along'
import type { LayerCtx } from '../next/layers/types'
import { surveyFromManifest, SURVEY } from '../next/useRoad'

const ROOT = resolve(process.cwd(), '../data/boone-il')
export const HAS_DATA = existsSync(resolve(ROOT, 'manifest.json'))

const read = <T,>(path: string): T => JSON.parse(readFileSync(resolve(ROOT, path), 'utf8')) as T

export function loadRoad(roadId = 'beaverton-rd') {
  const manifest = read<Manifest>('manifest.json')
  const ds = manifest.roads.find(r => r.id === roadId)!.datasets as Record<string, { path: string; captured_on?: string } | undefined>
  const get = <T,>(name: string): T | undefined => (ds[name] ? read<T>(ds[name]!.path) : undefined)
  const recs = <T,>(name: string): T[] => (get<{ records?: T[] }>(name)?.records ?? [])
  const road = recs<LayerCtx['road']>('road')[0]!
  const assets = recs<LayerCtx['assets'][number]>('assets').filter(a => a.quality.review !== 'rejected')
  const markings = recs<LayerCtx['markings'][number]>('markings'), roughness = recs<LayerCtx['roughness'][number]>('roughness'), profile = recs<LayerCtx['profile'][number]>('profile')
  const crash = get<{ coverage?: { years?: number[] } }>('crashes'), dist = get<{ validation?: LayerCtx['distressChecks'] }>('distresses')
  const ctx: LayerCtx = {
    road, length: road.length_ft, sections: recs<LayerCtx['sections'][number]>('sections').sort((a, b) => a.ref.station_ft - b.ref.station_ft),
    roughness, markings, profile, assets, distresses: recs('distresses'), ratings: recs('ratings'), sight: recs('sight'), geometry: recs('geometry'), drainage: recs('drainage'), crashes: recs('crashes'),
    decisions: findDecisions({ assets, markings, roughness, profile }).filter(d => d.audience === 'portal'), names: sideNames(road.stations as StationTable | undefined),
    surface: (road.surface as LayerCtx['surface'] | undefined) ?? [], crashYears: crash?.coverage?.years ?? [], distressChecks: dist?.validation ?? [],
  }
  return { manifest, ctx, forecast: get<Forecast>('forecast'), survey: surveyFromManifest(ds) ?? SURVEY[roadId] }
}
