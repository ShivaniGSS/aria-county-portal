// The frame every road page shares: header with the page tabs, the straight-line diagram, the station track, the photo on demand.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { Image as ImageIcon, Search, Settings, Share2, X } from 'lucide-react'
import type { Asset, Manifest, PhotoStation, RoadRecord } from '../contract'
import { miles, parseSta, sta } from '../data/format'
import { parseRouteMile, routeAt, routeLabel } from '../data/route'
import { PhotoPane } from '../pages/PhotoPane'
import { Button } from '../ui/Button'
import { Menu } from '../ui/Menu'

export const BASE = '/next'
export const PAGES = [
  { key: 'road', label: 'Road' },
  { key: 'explore', label: 'Explore' },
  { key: 'reports', label: 'Reports' },
] as const
/** the pages in the header, and the discipline pages they replaced (old links still land on the right tool) */
export type PageKey = (typeof PAGES)[number]['key'] | 'overview' | 'pavement' | 'roadside' | 'sight' | 'signs'
export const TOOL_FOR: Partial<Record<PageKey, string>> = { pavement: 'pavement', roadside: 'section', sight: 'plan', signs: 'assets' }

/** a link to a road page that keeps the station you are at; an old discipline page opens its tool in Explore */
export function pageHref(roadId: string, page: PageKey, st?: number | null, tool?: string) {
  const t = tool ?? TOOL_FOR[page]
  const q = new URLSearchParams()
  if (t) q.set('tool', t)
  if (st != null) q.set('st', String(Math.round(st)))
  return `#${BASE}/road/${roadId}/${t ? 'explore' : page === 'overview' ? 'road' : page}${q.toString() ? `?${q}` : ''}`
}

export function NextHeader({ manifest, onSearch, page }: { manifest?: Manifest; onSearch?: (q: string) => string | null; page?: PageKey | 'settings' }) {
  const { roadId } = useParams()
  const nav = useNavigate()
  const [params] = useSearchParams()
  const st = params.get('st') === null ? null : Number(params.get('st'))
  const [q, setQ] = useState('')
  const [msg, setMsg] = useState('')
  const road = manifest?.roads.find(r => r.id === roadId)
  const say = (m: string) => { setMsg(m); setTimeout(() => setMsg(''), 2500) }
  const share = async () => { try { await navigator.clipboard.writeText(location.href); say('Link copied') } catch { say('Copy the address bar to share') } }
  return (
    <header className="hdr nx-hdr">
      <div className="hdr__left">
        <a className="hdr__logo" href={`#${BASE}/`} aria-label="ARIA, county overview">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M5 2 L3 14 M11 2 L13 14" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" /><path d="M8 3v2M8 7.5v2M8 12v2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
        </a>
        {manifest && manifest.roads.length > 0 ? (
          <Menu label="Choose a road" value={roadId ?? ''}
            button={<><span className="hdr__road">{road?.name ?? manifest.county.name}</span><Caret /></>}
            options={manifest.roads.map(r => ({ value: r.id, title: r.name, detail: r.length_ft ? miles(r.length_ft) : undefined }))}
            onChange={id => nav(`${BASE}/road/${id}/${page && page !== 'settings' ? page : 'overview'}`)} />
        ) : <span className="hdr__road">{manifest?.county.name ?? 'ARIA'}</span>}
        {road?.length_ft && <span className="hdr__meta">{miles(road.length_ft)}</span>}
      </div>
      {roadId ? (
        <nav className="nx-tabs" aria-label="Road pages">
          {PAGES.map(p => <a key={p.key} href={pageHref(roadId, p.key, p.key === 'explore' ? st : null)} aria-current={page === p.key || (p.key === 'explore' && !!page && page in TOOL_FOR) ? 'page' : undefined}>{p.label}</a>)}
        </nav>
      ) : <div />}
      <div className="hdr__right">
        {onSearch && (
          <form className="hdr__search" role="search" onSubmit={e => { e.preventDefault(); if (!q.trim()) return; const err = onSearch(q); say(err ?? ''); if (!err) setQ('') }}>
            <Search size={14} strokeWidth={1.75} aria-hidden="true" />
            <input value={q} onChange={e => setQ(e.target.value)} aria-label="Go to station, route mile or asset" placeholder="Go to station, mile or asset" />
          </form>
        )}
        <a className="btn btn--ghost btn--icon" href={`#${BASE}/settings${roadId ? `?road=${roadId}` : ''}`} aria-label="County standards" title="County standards" aria-current={page === 'settings' ? 'page' : undefined}>
          <Settings size={15} strokeWidth={1.75} aria-hidden="true" />
        </a>
        <Button onClick={share}><Share2 size={14} strokeWidth={1.75} aria-hidden="true" />Share</Button>
        <span className="visually-hidden" role="status" aria-live="polite">{msg}</span>
        {msg && <span className="hdr__toast" aria-hidden="true">{msg}</span>}
      </div>
    </header>
  )
}

/** station, route mile ("5-0009 1.42", "mile 0.13") or asset id -> a station, or a message */
export function searchRoad(road: RoadRecord | undefined, assets: Asset[], here: number, go: (st: number, sel?: string) => void) {
  return (q: string): string | null => {
    const rm = parseRouteMile(road, q, here)
    if (typeof rm === 'string') return rm
    if (typeof rm === 'number') { go(rm); return null }
    const s = parseSta(q)
    if (s !== null) {
      if (road && (s < 0 || s > road.length_ft)) return `Stations run 0+00 to ${sta(road.length_ft)}`
      go(s); return null
    }
    const a = assets.find(x => x.id === q.trim() || x.subclass?.toLowerCase() === q.trim().toLowerCase())
    if (a) { go(a.ref.station_ft, a.id); return null }
    return 'No station or asset matches'
  }
}

export interface DiagramRow {
  key: string
  label: string
  segs?: { s0: number; s1: number; color: string; title?: string }[]
  dots?: { s: number; color: string; title?: string; big?: boolean }[]
  /** shown in the row when it has nothing to draw */
  empty?: string
  onPick?: (s: number) => void
}

/** The straight-line diagram: one row per check along the whole road, the cross streets above, the station you are at as a line. */
export function LineDiagram({ rows, length, station, cross, onPick, legend }: { rows: DiagramRow[]; length: number; station: number; cross?: { name: string; station_ft: number }[]; onPick: (s: number) => void; legend?: ReactNode }) {
  const pct = (s: number) => `${Math.max(0, Math.min(100, (100 * s) / length))}%`
  const pick = (e: React.MouseEvent<HTMLDivElement>, row?: DiagramRow) => {
    const r = e.currentTarget.getBoundingClientRect()
    const s = Math.round(((e.clientX - r.left) / r.width) * length)
    ;(row?.onPick ?? onPick)(Math.max(0, Math.min(length, s)))
  }
  return (
    <div className="nx-sld">
      <div className="nx-sld__row nx-sld__row--axis">
        <span />
        <div className="nx-sld__bar">
          {(cross ?? []).filter(c => c.station_ft > 40 && c.station_ft < length - 40).map(c => (
            <span key={c.name} className="nx-sld__x" style={{ left: pct(c.station_ft) }}>{c.name.replace(/ (Rd|Road|Trl|Trail)$/, '')}</span>
          ))}
        </div>
      </div>
      {rows.map(r => (
        <div key={r.key} className="nx-sld__row">
          <span className="nx-sld__label">{r.label}</span>
          <div className="nx-sld__bar" onClick={e => pick(e, r)} role="button" tabIndex={-1} aria-label={`${r.label}: click to go there`}>
            <span className="nx-sld__base" />
            {r.segs?.map((g, i) => <i key={i} className="nx-sld__seg" title={g.title} style={{ left: pct(g.s0), width: `max(2px, ${(100 * (g.s1 - g.s0)) / length}%)`, background: g.color }} />)}
            {r.dots?.map((d, i) => <b key={i} className={`nx-sld__dot${d.big ? ' is-big' : ''}`} title={d.title} style={{ left: pct(d.s), background: d.color }} />)}
            {!r.segs?.length && !r.dots?.length && r.empty && <em className="nx-sld__empty">{r.empty}</em>}
          </div>
        </div>
      ))}
      {station >= 0 && <div className="nx-sld__here" style={{ left: `calc(var(--nx-label) + (100% - var(--nx-label)) * ${Math.max(0, Math.min(1, station / length))})` }} aria-hidden="true" />}
      {legend && <div className="nx-sld__legend">{legend}</div>}
    </div>
  )
}

/** The station track: the station and route mile, a scrubber in 25-ft steps, this page's findings as dots, next/previous finding. */
export function StationTrack({ road, station, onPick, marks, current, onMark, label = 'finding' }: {
  road: RoadRecord; station: number; onPick: (s: number) => void
  marks: { id: string; s: number; title: string }[]; current?: string | null; onMark: (id: string) => void; label?: string
}) {
  const cross = road.cross_streets ?? []
  const L = road.length_ft
  const step = (dir: 1 | -1) => {
    if (!marks.length) return
    const i = marks.findIndex(m => m.id === current)
    const n = i >= 0 ? marks[(i + dir + marks.length) % marks.length]
      : dir > 0 ? marks.find(m => m.s > station + 1) ?? marks[0] : [...marks].reverse().find(m => m.s < station - 1) ?? marks[marks.length - 1]
    if (n) onMark(n.id)
  }
  return (
    <div className="track nx-track" aria-label="Station">
      <span className="track__sta">{sta(station)}</span>
      <span className="track__rt">{routeLabel(routeAt(road, station))}</span>
      <div className="track__rail">
        <span className="track__line" aria-hidden="true" />
        {cross.filter(c => c.station_ft > 50 && c.station_ft < L - 50).map(c => (
          <span key={c.name} className="track__x" style={{ left: `${(100 * c.station_ft) / L}%` }}>{c.name.replace(/ (Rd|Road|Trl|Trail)$/, '')}</span>
        ))}
        <label htmlFor="nx-scrub" className="visually-hidden">Station</label>
        <input id="nx-scrub" type="range" min={0} max={L} step={25} value={station} aria-valuetext={`Station ${sta(station)}`} onChange={e => onPick(Number(e.target.value))} />
        {marks.map(m => (
          <button key={m.id} type="button" className={`track__dec${m.id === current ? ' is-on' : ''}`} style={{ left: `${(100 * m.s) / L}%` }} title={`${m.title} · ${sta(m.s)}`} aria-label={`${m.title} at ${sta(m.s)}`} onClick={() => onMark(m.id)} />
        ))}
        <span className="track__head" style={{ left: `${(100 * station) / L}%` }} aria-hidden="true" />
      </div>
      <div className="track__step">
        <button type="button" className="btn btn--icon" aria-label={`Previous ${label}`} onClick={() => step(-1)} disabled={!marks.length}>‹</button>
        <button type="button" className="btn" onClick={() => step(1)} disabled={!marks.length}>Next {label} ›</button>
      </div>
    </div>
  )
}

/** The 360° photo nearest the station, in a card over the view, only when asked for. */
export function PhotoPeek({ stations, station, asset, onClose }: { stations: PhotoStation[]; station: number; asset?: Asset; onClose: () => void }) {
  const here = useMemo(() => stations.length ? stations.reduce((b, p) => (Math.abs(p.ref.station_ft - station) < Math.abs(b.ref.station_ft - station) ? p : b)) : undefined, [stations, station])
  return (
    <div className="nx-peek" role="dialog" aria-label="360° photo">
      <PhotoPane station={here} look="ahead" asset={asset} />
      <button type="button" className="nx-peek__x" aria-label="Close the photo" onClick={onClose}><X size={14} aria-hidden="true" /></button>
    </div>
  )
}

export function PhotoButton({ on, onClick }: { on: boolean; onClick: () => void }) {
  return <button type="button" className="seg__btn" aria-pressed={on} onClick={onClick}><ImageIcon size={14} strokeWidth={1.75} aria-hidden="true" />Photo</button>
}

/** One layout for every analysis page: diagram on top, the view and its side panel, the station track. */
export function PageLayout({ header, diagram, main, side, track }: { header: ReactNode; diagram?: ReactNode; main: ReactNode; side?: ReactNode; track?: ReactNode }) {
  return (
    <div className="app">
      {header}
      <main className={`nx-page${side ? '' : ' is-wide'}`}>
        {diagram && <section className="nx-diagram" aria-label="Along the road">{diagram}</section>}
        <div className="nx-body">
          <section className="nx-main" id="view" aria-label="View">{main}</section>
          {side && <aside className="nx-side" aria-label="Details">{side}</aside>}
        </div>
        {track}
      </main>
    </div>
  )
}

/** the station from the URL, snapped to the 25-ft sections, and a setter that keeps the rest of the URL */
export function useStation(length?: number) {
  const [p, setP] = useSearchParams()
  const raw = p.get('st')
  const st = raw === null ? 0 : Math.max(0, Math.min(length ?? Infinity, Number(raw) || 0))
  const set = (patch: Record<string, string | number | null>) => setP(prev => {
    const n = new URLSearchParams(prev)
    for (const [k, v] of Object.entries(patch)) { if (v === null) n.delete(k); else n.set(k, k === 'st' ? String(Math.round(Number(v))) : String(v)) }
    return n
  }, { replace: true })
  return { st, sel: p.get('sel'), item: p.get('item'), set }
}

/** keyboard: [ and ] step 25 ft */
export function useStepKeys(step: (d: -1 | 1) => void) {
  const ref = useRef(step)
  ref.current = step
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('input, textarea, select')) return
      if (e.key === '[' || e.key === ',') ref.current(-1)
      if (e.key === ']' || e.key === '.') ref.current(1)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
}

const Caret = () => <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 L5 6.5 L8 3.5" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" /></svg>
