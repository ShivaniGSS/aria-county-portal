import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import type { Asset, Validation } from '../contract'
import { ASSET_CLASS, dimLabel } from '../data/assetClasses'
import { measure, positionLabel, sta, trustLabel } from '../data/format'
import { Button } from '../ui/Button'
import { Chip } from '../ui/States'

interface Props { asset: Asset; validation?: Validation; onClose: () => void; onStep: (d: -1 | 1) => void }

/** One asset: what it is, where, every dimension (pending ones say so), and how far to trust it. */
export function AssetCard({ asset, validation, onClose, onStep }: Props) {
  const c = ASSET_CLASS[asset.class]
  const off = asset.ref.offset_ft
  const checks = (validation ?? []).filter(v => v.scope === asset.class || (asset.class === 'sign' && v.scope === 'signs'))
  const views = new Set(asset.seen_in?.map(s => s.photo_station)).size
  return (
    <article className="card assetcard" aria-labelledby="assetcard-title">
      <div className="card__head">
        <div>
          <h2 className="card__title" id="assetcard-title">
            {asset.class === 'other' && asset.label ? asset.label.charAt(0).toUpperCase() + asset.label.slice(1) : `${asset.subclass ? `${asset.subclass} · ` : ''}${c.label}`}
          </h2>
          <div className="assetcard__sub">
            <span className="mono">{sta(asset.ref.station_ft)}</span>{off !== undefined ? ` · ${Math.abs(off).toFixed(1)} ft ${off >= 0 ? 'right' : 'left'} of centre` : ''}
          </div>
        </div>
        <Button variant="ghost" icon aria-label="Close" onClick={onClose}><X size={16} aria-hidden="true" /></Button>
      </div>
      <div className="card__body">
        <dl className="kv">
          {Object.entries(asset.dims ?? {}).map(([k, m]) => (
            <div key={k} style={{ display: 'contents' }}>
              <dt>{dimLabel(k)}</dt>
              <dd className={m.value === null ? 'is-pending' : undefined}>{measure(m)}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="card__body assetcard__trust">
        <div className="assetcard__chips">
          <Chip ring={asset.quality.review === 'unreviewed'} dot={asset.quality.review !== 'unreviewed' ? c.color : undefined}>{trustLabel(asset.quality)}</Chip>
          {asset.quality.confidence != null && <Chip>Model score {asset.quality.confidence.toFixed(2)}</Chip>}
          {positionLabel(asset.quality) && <Chip>{positionLabel(asset.quality)}</Chip>}
          {views > 0 && <Chip>Seen from {views} {views === 1 ? 'photo stop' : 'photo stops'}</Chip>}
        </div>
        {(asset.quality.note || asset.quality.reviewed_on) && (
          <p className="assetcard__note">
            {asset.quality.note && `${asset.quality.note.charAt(0).toUpperCase()}${asset.quality.note.slice(1)}${/[.;]$/.test(asset.quality.note) ? '' : '.'}`}{asset.quality.note && asset.quality.reviewed_on ? ' ' : ''}
            {asset.quality.reviewed_on && <span>Reviewed {asset.quality.reviewed_on}{asset.quality.reviewed_by?.includes('AI') ? '; not yet seen by an engineer.' : '.'}</span>}
          </p>
        )}
        {checks.length > 0 && (
          <ul className="assetcard__checks">
            {checks.map(v => <li key={v.metric}>{v.metric.charAt(0).toUpperCase() + v.metric.slice(1)}: <strong>{v.value <= 1 && v.metric.includes('found') ? `${Math.round(v.value * 100)}%` : v.value}</strong> <span>({v.reference})</span></li>)}
          </ul>
        )}
      </div>
      <div className="card__foot">
        <Button variant="ghost" onClick={() => onStep(-1)}><ChevronLeft size={15} aria-hidden="true" />Previous {c.label.toLowerCase()}</Button>
        <Button variant="ghost" onClick={() => onStep(1)}>Next<ChevronRight size={15} aria-hidden="true" /></Button>
      </div>
    </article>
  )
}
