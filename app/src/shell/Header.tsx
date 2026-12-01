import { useState, type FormEvent, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { Search, Share2 } from 'lucide-react'
import type { Manifest, RatingSystem } from '../contract'
import { miles } from '../data/format'
import { RATING_SYSTEMS, useRating } from '../state/rating'
import { Button } from '../ui/Button'
import { Menu } from '../ui/Menu'

interface Props {
  manifest?: Manifest
  roadId?: string
  context?: ReactNode
  /** Value of the current place in each system, when known */
  ratingValues?: Partial<Record<RatingSystem, string>>
  onSearch?: (text: string) => string | null   // returns an error message, or null when handled
  onAbout?: () => void
  /** route prefix for the logo and the road menu ('' for the road page, '/next' for the multi-page portal) */
  base?: string
}

export function Header({ manifest, roadId, context, ratingValues, onSearch, onAbout, base = '' }: Props) {
  const nav = useNavigate()
  const { system, setSystem } = useRating()
  const [q, setQ] = useState('')
  const [msg, setMsg] = useState('')
  const road = manifest?.roads.find(r => r.id === roadId)

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!q.trim() || !onSearch) return
    const err = onSearch(q)
    setMsg(err ?? '')
    if (!err) setQ('')
  }
  const share = async () => {
    try { await navigator.clipboard.writeText(location.href); setMsg('Link copied') } catch { setMsg('Copy the address bar to share') }
    setTimeout(() => setMsg(''), 2500)
  }

  return (
    <header className="hdr">
      <div className="hdr__left">
        <a className="hdr__logo" href={`#${base}/`} aria-label="ARIA, county overview">
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M5 2 L3 14 M11 2 L13 14" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" /><path d="M8 3v2M8 7.5v2M8 12v2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
        </a>
        {manifest && manifest.roads.length > 0 ? (
          <Menu label="Choose a road" value={roadId ?? ''}
            button={<><span className="hdr__road">{road?.name ?? manifest.county.name}</span><Caret /></>}
            options={manifest.roads.map(r => ({ value: r.id, title: r.name, detail: r.length_ft ? miles(r.length_ft) : undefined }))}
            onChange={id => nav(`${base}/road/${id}`)} />
        ) : <span className="hdr__road">{manifest?.county.name ?? 'ARIA'}</span>}
        {road?.length_ft && <span className="hdr__meta">{manifest?.county.name} · {miles(road.length_ft)}</span>}
      </div>
      <div className="hdr__centre">{context}</div>
      <div className="hdr__right">
        {manifest?.roads.some(r => r.datasets.ratings) && <Menu<RatingSystem> label="Condition rating system" value={system} onChange={setSystem}
          button={<><span className="hdr__muted">Rating</span> <strong>{system}</strong><Caret /></>}
          head="Pavement condition in each system"
          foot="Applies to every map, band and card."
          options={RATING_SYSTEMS.map(s => ({ value: s.value, title: s.title, note: `${s.scale} · ${s.note}`, detail: ratingValues?.[s.value] ?? '—' }))} />}
        {onSearch && (
          <form className="hdr__search" role="search" onSubmit={submit}>
            <Search size={14} strokeWidth={1.75} aria-hidden="true" />
            <input value={q} onChange={e => setQ(e.target.value)} aria-label="Go to station, route mile or asset" placeholder="Go to station, mile or asset" />
          </form>
        )}
        {onAbout && <Button variant="ghost" onClick={onAbout}>About this data</Button>}
        <Button onClick={share}><Share2 size={14} strokeWidth={1.75} aria-hidden="true" />Share</Button>
        <span className="visually-hidden" role="status" aria-live="polite">{msg}</span>
        {msg && <span className="hdr__toast" aria-hidden="true">{msg}</span>}
      </div>
    </header>
  )
}

const Caret = () => <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 L5 6.5 L8 3.5" stroke="currentColor" strokeWidth="1.4" fill="none" strokeLinecap="round" /></svg>
