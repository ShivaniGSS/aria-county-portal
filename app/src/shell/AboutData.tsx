import { X } from 'lucide-react'
import type { Validation } from '../contract'
import { miles, sta } from '../data/format'

interface Props {
  road: { name: string; length_ft: number; county?: string; origin?: string; routes?: { key: string; route_type?: string; from_mile?: number; to_mile?: number }[] }
  stops: number
  assets: number
  markingsCheck?: Validation
  /** the road's data package (CSV, GeoJSON, GeoPackage), when exported */
  download?: string
  /** the LiDAR image and point cloud are available for this road */
  lidar?: { image: boolean; points: boolean }
  /** the profile dataset's vertical_datum: set once the LiDAR elevations are tied to USGS 3DEP (NAVD88) */
  datum?: string
  onClose: () => void
}

/** One place for what the data is and how far to trust it, in plain terms (principle 3 of the product plan). */
export function AboutData({ road, stops, assets, markingsCheck, download, lidar, datum, onClose }: Props) {
  const paint = markingsCheck?.find(v => v.scope === 'centre')?.value
  const types = markingsCheck?.find(v => v.scope === 'centre_type')
  const n = types ? Number(/^(\d+) steps/.exec(types.reference ?? '')?.[1] ?? 0) : 0
  const range = /\+\d\.\d\d to \+\d\.\d\d ft/.exec(datum ?? '')?.[0]
  const rows: [string, string][] = [
    ['Stations', `0+00 at ${road.origin ?? 'the start of the survey'}, increasing to ${sta(road.length_ft)}. Within 0.5 ft of distances along IDOT's centre line at every crossing.`],
    ...(road.routes?.some(r => r.to_mile != null) ? [['IDOT routes', `${road.routes.filter(r => r.to_mile != null).map(r => `${r.key}${r.route_type ? ` (${r.route_type.toLowerCase()})` : ''} mile ${r.from_mile!.toFixed(2)}–${r.to_mile!.toFixed(2)}`).join('; ')}. Mileage from IDOT's roadway inventory, interpolated between its segment ends; our lengths agree with IDOT's within 1%.`] as [string, string]] : []),
    ['Positions', 'Measured from mobile LiDAR. Cross-sections line up with USGS 3DEP elevation data within 0.5 ft horizontally.'],
    ['Elevations', datum
      ? `NAVD88 as realised by USGS 3DEP. The survey's own heights sit below it by an amount that changes along the road (the survey provider confirmed 3.21–3.41 ft), so each elevation has had the difference at its own station added${range ? ` (${range})` : ''}, measured against the USGS 3DEP 1-m elevation model at 230 points. On stretches left out of that fit the result is within about 0.04 ft of 3DEP (median; 9 in 10 within 0.12 ft). Photos and LiDAR use the same correction. Grades, slopes and depths are unaffected.`
      : 'On the survey\'s vertical datum, 3.2 ft below NAVD88 as checked against USGS 3DEP. Grades, slopes and depths are unaffected.'],
    ['Assets', `${assets} objects, found in the photos and measured from the LiDAR. Repeat measurements of poles on a second drive agree within 0.1 ft.`],
    ['Pavement markings', `Measured from the paint in the LiDAR${paint ? `; ${Math.round(paint * 100)}% of centre-line points lie within 0.5 ft of the paint seen in the photos` : ''}.${types && n ? ` Passing-zone type from the photos, correct on ${Math.round(types.value * n)} of ${n} spot checks.` : ''}`],
    ['Roughness (IRI)', 'Computed per ASTM E1926 from the LiDAR surface, per lane, every 100 ft. Not yet compared with an inertial profiler on this road.'],
    ['Cross-sections', 'Every 25 ft, from the LiDAR ground. Pavement and shoulder edges from the photos.'],
  ]
  if (lidar?.image || lidar?.points) rows.push(['LiDAR image and points', [
    lidar.image && 'A top-down LiDAR intensity image 80 ft either side of the drive, 0.25 ft per pixel; its paint lines sit on the measured markings.',
    lidar.points && 'The point cloud in true colour, one point every 0.35 ft within 60 ft of the drive, on the same elevations as the profile.',
  ].filter(Boolean).join(' ')])
  return (
    <div className="about" role="dialog" aria-modal="true" aria-labelledby="about-title" onClick={onClose}>
      <article className="about__panel" onClick={e => e.stopPropagation()}>
        <header className="about__head">
          <div><span className="about__sub">{road.county ?? ''} · {miles(road.length_ft)} · {stops} photo stops</span><h2 id="about-title">About this data · {road.name}</h2></div>
          <button type="button" className="ecard__x" aria-label="Close" onClick={onClose}><X size={16} aria-hidden="true" /></button>
        </header>
        <p className="about__lede">Surveyed with a Leica Pegasus mobile LiDAR and 360° camera. Every number in the portal is measured from that survey.</p>
        <dl className="about__dl">{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
        {download && (
          <footer className="about__foot">
            <div><strong>Download the data</strong><span>Assets, markings, roughness and profile as CSV, GeoJSON and GeoPackage (EPSG:3435), with a README.</span></div>
            <a className="btn btn--primary" href={download} download>Download</a>
          </footer>
        )}
      </article>
    </div>
  )
}
