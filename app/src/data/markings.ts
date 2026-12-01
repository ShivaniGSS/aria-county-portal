import type { Marking } from '../contract'
import { sta } from './format'

/** Paint colours as drawn on the map and the photos; a line with no LiDAR paint is drawn dotted. */
export const PAINT = { yellow: '#E8B10E', white: '#FFFFFF' } as const
export const NO_PAINT = '#B42318'

const TYPE_LABEL: Record<Marking['type'], string> = {
  centre_no_passing: 'Centre line, no passing',
  centre_passing: 'Centre line, passing allowed',
  centre_one_way_passing: 'Centre line, passing one direction',
  centre: 'Centre line, passing-zone type not confirmed',
  edge: 'Edge line',
  lane: 'Lane line',
  stop_bar: 'Stop bar',
  other: 'Marking',
}

export const noPaint = (m: Marking) => !!m.quality.flags?.includes('no-lidar-paint')

export function markingLabel(m: Marking): string {
  return noPaint(m) ? 'Centre line, faded' : TYPE_LABEL[m.type]
}

/** One line of text an engineer can act on: what, where, how much paint is left. */
export function markingTip(m: Marking): string {
  const where = m.ref.station_end_ft != null ? `${sta(m.ref.station_ft)} to ${sta(m.ref.station_end_ft)}` : sta(m.ref.station_ft)
  const bits = [markingLabel(m), where]
  if (m.pattern) bits.push(m.pattern)
  if (m.width_in?.value != null) bits.push(`${m.width_in.value} in wide`)
  if (m.paint_remaining_pct?.value != null) bits.push(`${m.paint_remaining_pct.value}% of its length intact`)
  return bits.join(' · ')
}

export function markingFeatures(recs: Marking[]): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: recs.filter(m => m.geometry?.type === 'LineString').map(m => ({
      type: 'Feature',
      geometry: m.geometry as GeoJSON.LineString,
      properties: {
        color: noPaint(m) ? NO_PAINT : PAINT[m.colour ?? 'white'],
        style: noPaint(m) ? 'none' : m.pattern === 'dashed' ? 'dashed' : 'solid',
        tip: markingTip(m),
      },
    })),
  }
}
