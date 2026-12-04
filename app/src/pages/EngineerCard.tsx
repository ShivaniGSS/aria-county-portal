import { useCallback, useEffect, useState } from 'react'
import { NoteLines, plainNote } from '../next/layers/LayerCard'
import { useFoldOutside } from '../ui/useFoldOutside'
import type { Asset } from '../contract'
import { ASSET_CLASS } from '../data/assetClasses'
import type { Decision } from '../data/decisions'
import { decisionWhere, published } from '../data/decisions'
import { sta } from '../data/format'
import type { SideNames } from '../engineer/naming'
import type { RoutePos } from '../data/route'

type Review = { state: 'field' | 'accepted'; on: string }
const KEY = 'aria.review.'
const readReview = (id: string): Review | null => { try { const v = localStorage.getItem(KEY + id); return v ? JSON.parse(v) as Review : null } catch { return null } }
const writeReview = (id: string, r: Review | null) => { try { if (r) localStorage.setItem(KEY + id, JSON.stringify(r)); else localStorage.removeItem(KEY + id) } catch { /* private mode: the choice lasts this session only */ } }

const num = (a: Asset | undefined, k: keyof NonNullable<Asset['dims']>) => published(a, k)
const ft = (v?: number, d = 1) => (v == null ? '–' : `${v.toFixed(d)} ft`)
const pull = (re: RegExp, s: string) => re.exec(s)?.[1]

interface Props {
  /** QA mode: show the rule, the review trail and where the choice is stored */
  qa?: boolean
  asset?: Asset
  decision?: Decision
  index?: number; count?: number
  /** what one step is called: item (the queue) or place (the Overview) */
  noun?: string
  names: SideNames
  /** IDOT key route and mileage at the item */
  route?: RoutePos
  onClose: () => void
  onStepAsset: (d: -1 | 1) => void
  onStepDecision: (d: -1 | 1) => void
  /** one line under the layer chips; Details opens the rest */
  bar?: boolean
}

/** One card per selection (boards 02 and 11): where it is, the finding in bold, the numbers, one action. */
export function EngineerCard({ qa, asset, decision, index, count, noun = 'item', names, route, onClose, onStepAsset, onStepDecision, bar }: Props) {
  const id = decision?.id ?? asset?.id ?? ''
  const [review, setReview] = useState<Review | null>(null)
  const [folded, setFolded] = useState(!!bar)   // folded to its title line, so the image shows; stays folded while stepping
  const fold = useCallback(() => setFolded(true), [])
  const ref = useFoldOutside(!folded, fold, !!bar)
  useEffect(() => setReview(readReview(id)), [id])
  const act = (state: Review['state']) => { const r = review?.state === state ? null : { state, on: new Date().toISOString().slice(0, 10) }; writeReview(id, r); setReview(r) }

  const side = (o?: number) => (o == null ? '' : o >= 0 ? 'right' : 'left')
  const cls = asset ? (asset.class === 'other' && asset.label ? asset.label.charAt(0).toUpperCase() + asset.label.slice(1) : `${asset.subclass ? `${asset.subclass} ` : ''}${ASSET_CLASS[asset.class].label}`) : ''
  let sub = asset ? `${cls} · ${sta(asset.ref.station_ft)} ${side(asset.ref.offset_ft)}` : ''
  let title = asset ? ASSET_CLASS[asset.class].label : ''
  const rows: [string, string, boolean?][] = []
  let lead: { text: string; alert: boolean } | null = null, std: string | null = null
  const edge = num(asset, 'offset_from_edge_ft')
  if (asset) {
    if (asset.class === 'utility_pole' || asset.class === 'light_pole') {
      title = `${ft(num(asset, 'height_ft'), 0)} tall, ${ft(edge)} from the edge`
      rows.push(['From pavement edge', ft(edge)], ['Height', ft(num(asset, 'height_ft'))], ['Diameter', num(asset, 'diameter_in') ? `${num(asset, 'diameter_in')!.toFixed(1)} in` : '–'], ['Lean', num(asset, 'lean_deg') != null ? `${num(asset, 'lean_deg')!.toFixed(1)}°` : '–'])
    } else if (asset.class === 'sign') {
      title = `Bottom of sign at ${ft(num(asset, 'mount_height_ft'))}`
      rows.push(['Bottom of sign', ft(num(asset, 'mount_height_ft'))], ['From pavement edge', ft(edge)], ['Sign size', num(asset, 'sign_size_in') ? `${num(asset, 'sign_size_in')} in` : num(asset, 'width_ft') ? ft(num(asset, 'width_ft')) : '–'])
    } else if (asset.class === 'mailbox') {
      title = `Mailbox, ${ft(edge)} from the edge`
      rows.push(['Height', ft(num(asset, 'height_ft'))], ['From pavement edge', ft(edge)])
    } else if (asset.class === 'driveway' || asset.class === 'turnout') {
      title = `${ASSET_CLASS[asset.class].label}, ${ft(num(asset, 'throat_width_ft') ?? num(asset, 'width_ft'), 0)} wide`
      rows.push(['Width at the road', ft(num(asset, 'throat_width_ft'))], ['Length', ft(num(asset, 'length_ft'))])
    } else {
      title = cls
      if (edge != null) rows.push(['From pavement edge', ft(edge)])
    }
  }
  if (decision) {
    const d = decision.detail
    if (decision.kind === 'sign-low' && !decision.id.startsWith('place-')) {
      const lim = /P$/.test(asset?.subclass ?? '') ? 4 : 5          // a plaque below a sign may sit 1 ft lower (MUTCD 2A.15)
      const mh = num(asset, 'mount_height_ft') ?? lim
      title = `Mounted ${(lim - mh).toFixed(1)} ft too low`
      rows.splice(0, rows.length, ['Bottom of sign', ft(mh), true], ['Rural minimum', `${lim.toFixed(1)} ft`], ['From pavement edge', ft(edge)], ['Sign size', num(asset, 'sign_size_in') ? `${num(asset, 'sign_size_in')} in` : '–'])
    } else if (decision.kind === 'check-measure') {
      title = 'Measurement under review'
      rows.unshift(['Reads', pull(/reads (.*)$/, d) ?? '–', true])
    } else if (decision.kind === 'faded-centre') {
      sub = `Centre line · ${decisionWhere(decision)}`
      title = `Faded for ${pull(/^(\d+) ft/, d) ?? '?'} ft`
      rows.push(['Paint', 'worn', true], ['Seen in', 'photos and LiDAR'])
    } else if (decision.kind === 'rough' && decision.id.startsWith('place-iri-')) {
      // an Overview place: a tenth-mile or more, one or both lanes ("Both lanes · IRI 228 SB, 217 NB in/mi · limit 170")
      const [who, values] = d.split(' · ')
      sub = `${who} · ${decisionWhere(decision)}`
      title = `Rough ride, IRI up to ${Math.max(...(values?.match(/\d+/g) ?? ['0']).map(Number))} in/mi`
      rows.push(['IRI by lane', values?.replace(/^IRI /, '') ?? '–', true], ['Length', `${Math.round((decision.station_end_ft ?? decision.station_ft) - decision.station_ft)} ft`], ['Poor above', '170 in/mi'])
    } else if (decision.kind === 'rough' && !decision.id.startsWith('place-')) {
      const lane = decision.id.includes('-L-') ? names.laneL : names.laneR
      sub = `${lane} lane · ${decisionWhere(decision)}`
      title = `Rough ride, IRI up to ${pull(/up to (\d+)/, d) ?? '?'} in/mi`
      rows.push(['Length', `${pull(/over (\d+) ft/, d) ?? '?'} ft`], ['Poor above', '170 in/mi'])
    } else if (decision.id.startsWith('place-') || ['sight', 'edge-step', 'overhead', 'bump', 'distress', 'sign-offset', 'crash', 'clear-zone', 'paint'].includes(decision.kind)) {
      // Overview places from the sight, section and overhead checks: the finding and its standard, as measured
      sub = decisionWhere(decision)
      title = decision.title
      lead = { text: d, alert: decision.over ?? !/^not checked/i.test(d) }   // "not checked" is not a failure; a layer's place says
      std = decision.rule
    } else if (decision.kind === 'ditch-low') {
      const ditch = decision.id.includes('-left-') ? names.ditchL : names.ditchR
      sub = `${ditch} ditch · ${sta(decision.station_ft)} · low point`
      title = `Holds water: ${pull(/· ([\d.]+) ft below/, d) ?? '?'} ft below both sides`
      rows.push(['Culvert in the inventory', 'none', true], ['Rises both ways within', '300 ft'])
    }
  }
  const views = asset ? new Set(asset.seen_in?.map(s => s.photo_station)).size : 0
  if (views) rows.push(['Seen in', `${views} photo${views === 1 ? '' : 's'}`])
  const routeText = route ? (route.mile != null ? `${route.key}, mile ${route.mile.toFixed(2)}` : route.key) : null
  if (routeText && lead) sub = `${sub} · ${routeText}`                // a place card stays short: the route rides on the first line
  else if (routeText) rows.push(['IDOT route', routeText])
  const trust = asset?.quality.review && asset.quality.review !== 'unreviewed' ? `${asset.quality.review === 'confirmed' ? 'Confirmed' : 'Corrected'} by ${asset.quality.reviewed_by ?? 'review'}; no engineer yet.` : asset ? 'Not reviewed yet.' : ''

  return (
    <article ref={ref} className={`ecard${folded ? ' is-folded' : ''}${bar ? ' ecard--bar' : ''}`} aria-labelledby="ecard-title">
      <div className="ecard__head">
        <span className="ecard__sub">{sub}</span>
        <h2 className={`ecard__title${bar && (lead?.alert || rows.some(r => r[2])) ? ' is-over' : ''}`} id="ecard-title">{title}</h2>
        <span className="ecard__btns">
          {bar ? <button type="button" className="ecard__more" aria-expanded={!folded} onClick={() => setFolded(f => !f)}>{folded ? 'Details ▾' : 'Less ▴'}</button>
            : <button type="button" aria-label={folded ? 'Show the card' : 'Fold to the title'} aria-expanded={!folded} onClick={() => setFolded(f => !f)}>{folded ? '+' : '–'}</button>}
          <button type="button" aria-label="Close" onClick={onClose}>×</button>
        </span>
      </div>
      {!folded && <>
      {lead && <p className={`ecard__lead${lead.alert ? ' is-alert' : ''}`}>{lead.text}</p>}
      {rows.length > 0 && <dl>{rows.map(([k, v, alert]) => <div key={k} style={{ display: 'contents' }}><dt>{k}</dt><dd className={alert ? 'is-alert' : v === '–' ? 'is-pending' : undefined}>{v}</dd></div>)}</dl>}
      {std && (std.includes('\n') || std.includes('**') ? <NoteLines text={std} /> : <p className="ecard__std">{std}</p>)}
      {qa && (decision || trust) && <p className="ecard__note">QA · {decision ? `Rule: ${plainNote(decision.rule)}. ` : ''}{trust}</p>}
      {review && <span className="ecard__status">{review.state === 'field' ? 'Sent for field check' : 'Accepted'} · {new Date(review.on).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}{qa ? ' · stored in this browser' : ''}</span>}
      <div className="ecard__acts">
        <button type="button" className="btn btn--primary" aria-pressed={review?.state === 'field'} onClick={() => act('field')}>{review?.state === 'field' ? 'Sent for field check' : 'Send for field check'}</button>
        <button type="button" className="btn" aria-pressed={review?.state === 'accepted'} onClick={() => act('accepted')}>{review?.state === 'accepted' ? 'Accepted' : 'Accept'}</button>
      </div>
      <div className="ecard__nav">
        {decision ? <><button type="button" onClick={() => onStepDecision(-1)}>‹ Previous</button><span>{noun[0]!.toUpperCase() + noun.slice(1)} {(index ?? 0) + 1} of {count}</span><button type="button" onClick={() => onStepDecision(1)}>Next ›</button></>
          : asset ? <><button type="button" onClick={() => onStepAsset(-1)}>‹ Previous {ASSET_CLASS[asset.class].label.toLowerCase()}</button><button type="button" onClick={() => onStepAsset(1)}>Next ›</button></> : null}
      </div>
      </>}
    </article>
  )
}
