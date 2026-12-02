// Everything one road page of the multi-page portal reads, loaded once per page (the fetches are cached across pages).
import { useMemo } from 'react'
import { findDecisions } from '../data/decisions'
import { settled, useDataset, useManifest } from '../data/source'
import { useLidarTiles } from '../engineer/lidar'
import { sideNames } from '../engineer/naming'
import type { StationTable } from '../map/along'
import { isQA } from '../state/qa'

/** Survey dates the team has given us, used only when the manifest's datasets carry none (uGRIDD to confirm the day). */
export const SURVEY: Record<string, string> = { 'beaverton-rd': 'March 2023' }

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
/** a contract survey date in words: '2023-03' -> 'March 2023', '2023-03-14' -> '14 March 2023' */
export function surveyWords(d: string): string {
  const [y, m, day] = d.split('-')
  const month = MONTHS[Number(m) - 1]
  if (!y || !month) return d
  return day ? `${Number(day)} ${month} ${y}` : `${month} ${y}`
}

/** the survey date the road's datasets carry (captured_on in the manifest; the most common one), in words */
export function surveyFromManifest(datasets: Record<string, { captured_on?: string } | undefined> | undefined): string | undefined {
  const n = new Map<string, number>()
  for (const d of Object.values(datasets ?? {})) if (d?.captured_on) n.set(d.captured_on, (n.get(d.captured_on) ?? 0) + 1)
  const best = [...n.entries()].sort((a, b) => b[1] - a[1])[0]
  return best ? surveyWords(best[0]) : undefined
}

export function useRoad(roadId: string | undefined) {
  const manifest = useManifest()
  const roadDs = useDataset(manifest, roadId, 'road')
  const photoDs = useDataset(manifest, roadId, 'photo_stations')
  const assetDs = useDataset(manifest, roadId, 'assets')
  const sectionDs = useDataset(manifest, roadId, 'sections')
  const markDs = useDataset(manifest, roadId, 'markings')
  const roughDs = useDataset(manifest, roadId, 'roughness')
  const profileDs = useDataset(manifest, roadId, 'profile')
  const contourDs = useDataset(manifest, roadId, 'contours')
  const lidar = useLidarTiles(useDataset(manifest, roadId, 'pointcloud'))
  const qa = useMemo(() => isQA(), [])

  const road = roadDs.status === 'ready' ? roadDs.data.records?.[0] : undefined
  const stations = useMemo(() => (photoDs.status === 'ready' ? [...(photoDs.data.records ?? [])].sort((a, b) => a.ref.station_ft - b.ref.station_ft) : []), [photoDs])
  const records = useMemo(() => (assetDs.status === 'ready' ? assetDs.data.records ?? [] : []), [assetDs])
  const assets = useMemo(() => records.filter(a => a.quality.review !== 'rejected'), [records])
  const sections = sectionDs.status === 'ready' ? sectionDs.data.records : undefined
  const markings = markDs.status === 'ready' ? markDs.data.records : undefined
  const roughness = roughDs.status === 'ready' ? roughDs.data.records : undefined
  const profile = profileDs.status === 'ready' ? profileDs.data.records : undefined
  const contours = contourDs.status === 'ready' ? contourDs.data.records : undefined
  const table = road?.stations as StationTable | undefined
  const names = useMemo(() => sideNames(table), [table])
  const decisions = useMemo(() => findDecisions({ assets, markings, roughness, profile }).filter(d => qa || d.audience === 'portal'), [assets, markings, roughness, profile, qa])
  const surface = road?.surface as { from_ft: number; to_ft: number; type: string }[] | undefined
  const missing = manifest.status === 'ready' && !manifest.data.roads.some(r => r.id === roadId)
  return { manifest, road, table, stations, assets, sections, markings, roughness, profile, contours, lidar, names, decisions, surface, qa, missing,
    /** whether every dataset the checks read has finished loading */
    loaded: settled(manifest, roadDs, assetDs, sectionDs, markDs, roughDs, profileDs),
    datum: profileDs.status === 'ready' ? profileDs.data.vertical_datum : undefined,
    survey: roadId ? (surveyFromManifest(manifest.status === 'ready' ? manifest.data.roads.find(r => r.id === roadId)?.datasets : undefined) ?? SURVEY[roadId]) : undefined, markingsCheck: markDs.status === 'ready' ? markDs.data.validation : undefined }
}
export type RoadData = ReturnType<typeof useRoad>

/** what engineers call each side: LT/RT looking up-station, with the compass side */
export const sideLabel = (names: { ditchL: string; ditchR: string }, s: 'L' | 'R') => (s === 'L' ? `LT (${names.ditchL})` : `RT (${names.ditchR})`)
