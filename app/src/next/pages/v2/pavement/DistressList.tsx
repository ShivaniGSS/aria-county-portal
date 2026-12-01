// The Pavement tool's "Distresses" layer: what the photo rating saw within 150 ft of the station, plus any LiDAR bump
// there. Cracks were rated by eye from the forward photos, so severity is not measured (docs/pavement.md 2).
import type { Distress } from '../../../../contract'
import { sta } from '../../../../data/format'
import '../pavement.css'

const WINDOW = 150
const KINDS: { key: string; label: string; match: (d: Distress) => boolean; counted?: boolean }[] = [
  { key: 'transverse', label: 'Transverse cracks', match: d => d.type === 'transverse', counted: true },
  { key: 'centre', label: 'Crack along the centre joint', match: d => d.type === 'longitudinal' && d.id.endsWith('longitudinal-centre') },
  { key: 'lane', label: 'Crack in a wheel path or lane', match: d => d.type === 'longitudinal' && !d.id.endsWith('longitudinal-centre') },
  { key: 'alligator', label: 'Alligator cracking', match: d => d.type === 'alligator' },
  { key: 'edge', label: 'Edge cracking', match: d => d.type === 'edge' },
  { key: 'patching', label: 'Patches', match: d => d.type === 'patching', counted: true },
  { key: 'pothole', label: 'Potholes', match: d => d.type === 'pothole', counted: true },
]
const isBump = (d: Distress) => d.type === 'other' && d.quantity.unit === 'in/mi'

export function DistressList({ distresses, station, surface }: { distresses?: Distress[]; station: number; surface?: { from_ft: number; to_ft: number; type: string }[] }) {
  const near = (distresses ?? []).filter(d => (d.ref.station_end_ft ?? d.ref.station_ft) >= station - WINDOW && d.ref.station_ft <= station + WINDOW)
  const onAsphalt = (surface ?? []).some(s => s.type === 'asphalt' && station >= s.from_ft && station <= s.to_ft)
  const rows = KINDS.map(k => {
    const recs = near.filter(k.match)
    const n = k.counted ? recs.reduce((s, d) => s + (typeof d.quantity.value === 'number' ? d.quantity.value : 1), 0) : recs.length
    return { ...k, recs, text: k.counted ? `${n}` : `at ${n} stop${n === 1 ? '' : 's'}` }
  }).filter(r => r.recs.length)
  const bumps = near.filter(isBump)
  return (
    <article className="ecard pave-dl" aria-label="Distresses near this station">
      <div className="ecard__head">
        <span className="ecard__sub">Rated by eye from the photos · severity not measured</span>
        <h2 className="ecard__title">Distresses, {sta(Math.max(0, station - WINDOW))} to {sta(station + WINDOW)}</h2>
      </div>
      {!distresses ? <p className="pave-dl__note">Loading…</p>
        : !onAsphalt ? <p className="pave-dl__note">Gravel here: not rated.</p>
          : rows.length + bumps.length === 0 ? <p className="pave-dl__note">Nothing recorded within {WINDOW} ft (some stops in heavy shadow were not judged).</p>
            : (
              <dl>
                {rows.map(r => <div key={r.key} style={{ display: 'contents' }}><dt>{r.label}</dt><dd>{r.text}</dd></div>)}
                {bumps.map(b => (
                  <div key={b.id} style={{ display: 'contents' }}>
                    <dt>Bump, measured by the LiDAR{(b.quality.flags ?? []).includes('vehicle-in-scan') ? ' (a vehicle was in the scan: probably not a bump)' : ''}</dt>
                    <dd>{Math.round(b.quantity.value as number)} in/mi over 25 ft</dd>
                  </div>
                ))}
              </dl>
            )}
      <p className="pave-dl__note">Each photo covers the road 24 to 78 ft ahead of the camera. Counts are per photo stop.</p>
    </article>
  )
}
