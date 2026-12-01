import type { Roughness } from '../contract'
import { slice, type StationTable } from '../map/along'
import { sta } from './format'

/** FHWA ride-quality bands for IRI (in/mi): good under 95, fair 95-170, poor over 170. */
export const IRI_BANDS = [
  { key: 'good', label: 'Good', range: 'under 95', color: '#1F6E5A' },
  { key: 'fair', label: 'Fair', range: '95–170', color: '#9B87E0' },
  { key: 'poor', label: 'Poor', range: 'over 170', color: '#B42318' },
] as const
export const IRI_UNRELIABLE = '#B5B5AE'

const band = (v: number) => (v < 95 ? IRI_BANDS[0] : v <= 170 ? IRI_BANDS[1] : IRI_BANDS[2])

/** 100-ft lane IRI (the mean of both wheel paths, as IDOT reports it) as map segments, coloured by the value with the
 * LiDAR noise removed; under 1.5x the noise floor and on gravel they go grey. */
export function roughnessFeatures(recs: Roughness[], table: StationTable): GeoJSON.FeatureCollection {
  const features: GeoJSON.Feature[] = []
  for (const r of recs) {
    if (r.wheel_path !== 'mean' || r.base_length_ft !== 100 || r.iri_in_mi?.value == null || r.ref.station_end_ft == null) continue
    const flags = r.quality?.flags ?? []
    const unpaved = flags.some(f => f.startsWith('unpaved'))
    const noisy = flags.includes('near-noise-floor')
    const v = r.iri_in_mi!.value as number
    const c = r.iri_corrected_in_mi?.value ?? v
    const lane = r.lane === 'R' ? 'Right lane' : 'Left lane'
    const where = `${lane}, ${sta(r.ref.station_ft)} to ${sta(r.ref.station_end_ft)}`
    const tip = unpaved ? `${where}: gravel, IRI not reported`
      : noisy ? `${where}: not rated`
      : `${where}: IRI ${c} in/mi (${band(c).label.toLowerCase()})`
    features.push({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates: slice(table, r.ref.station_ft, r.ref.station_end_ft) },
      properties: { lane: r.lane, color: unpaved || noisy ? IRI_UNRELIABLE : band(c).color, dashed: unpaved || noisy, tip },
    })
  }
  return { type: 'FeatureCollection', features }
}
