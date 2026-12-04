// The card on the view for the layer that's on, at the station you are at (a place picked on the track opens the
// place card instead). It says the answer in one sentence with the colour key; how it was measured opens under
// "How measured". With two layers on, the second one's answer rides under the first.
import { useCallback, useEffect, useState } from 'react'
import type { Item, LayerCard } from './types'
import { useFoldOutside } from '../../ui/useFoldOutside'

/** the first sentence, and the rest (a full stop followed by a capital or a digit ends a sentence) */
export function lead(text: string): [string, string] {
  const m = /^(.+?[.!?])\s+(?=[A-Z0-9])/.exec(text)
  return m ? [m[1]!, text.slice(m[0].length)] : [text, '']
}

/** **key figures** in a note, set in bold so the eye finds them first */
function Marked({ text }: { text: string }) {
  return <>{text.split(/\*\*(.+?)\*\*/).map((s, i) => (i % 2 ? <strong key={i}>{s}</strong> : s))}</>
}
/** a note in labelled lines ("Standard: …", "Measured: …"), so method, standard and limits read apart */
export function NoteLines({ text }: { text: string }) {
  return <dl className="lcard__note">{text.split('\n').map((line, i) => {
    const m = /^([^:]{2,28}):\s+(.*)$/.exec(line)
    const body = m ? m[2]!.replace(/^(\*\*)?(.)/, (_, b: string | undefined, c: string) => (b ?? '') + c.toUpperCase()) : line
    return <div key={i}>{m && <dt>{m[1]}</dt>}<dd><Marked text={body} /></dd></div>
  })}</dl>
}
/** a note as plain text (for the assistant and one-line places) */
export const plainNote = (text: string) => text.replace(/\*\*/g, '').replace(/\n/g, ' ')

/** bar: one line under the layer chips (title, Details, close); Details opens the rest under it */
/** items: the layer's numbered list (open: the card starts open on it); onItem moves to an item's station, `at` is the station shown */
export function LayerCardView({ card, second, onClose, bar, items, onItem, at, open }: { card: LayerCard; second?: { label: string; card: LayerCard }; onClose: () => void; bar?: boolean; items?: Item[]; onItem?: (s: number) => void; at?: number; open?: boolean }) {
  const [folded, setFolded] = useState(!!bar && !open)
  const [how, setHow] = useState(false)
  useEffect(() => setFolded(!!bar && !open), [card.title, bar, open])
  const fold = useCallback(() => setFolded(true), [])
  const ref = useFoldOutside(!folded, fold, !!bar)
  const [first, rest] = lead(card.body)
  const more = !!(rest || card.note || second)
  return (
    <article ref={ref} className={`ecard lcard${folded ? ' is-folded' : ''}${bar ? ' ecard--bar' : ''}`} aria-labelledby="lcard-title">
      <div className="ecard__head">
        <span className="ecard__sub">{card.where}</span>
        <h2 className={`ecard__title${card.over ? ' is-over' : ''}`} id="lcard-title">{card.title}</h2>
        <span className="ecard__btns">
          {bar ? <button type="button" className="ecard__more" aria-expanded={!folded} onClick={() => setFolded(f => !f)}>{folded ? 'Details ▾' : 'Less ▴'}</button>
            : <button type="button" aria-label={folded ? 'Show the card' : 'Fold to the title'} aria-expanded={!folded} onClick={() => setFolded(f => !f)}>{folded ? '+' : '–'}</button>}
          <button type="button" aria-label="Close" onClick={onClose}>×</button>
        </span>
      </div>
      {!folded && <>
        <p className="ecard__lead">{first}</p>
        {card.legend && <ul className="lcard__legend">{card.legend.map(l => <li key={l.label}><span style={{ background: l.color }} aria-hidden="true" />{l.label}</li>)}</ul>}
        {!!items?.length && <ol className="lcard__items">{items.map(it => (
          <li key={it.station_ft}><button type="button" className={at != null && Math.abs(at - it.station_ft) < 1 ? 'is-here' : undefined} onClick={() => onItem?.(it.station_ft)}>{it.text}</button></li>))}</ol>}
        {second && <p className="ecard__lead lcard__second"><strong className={second.card.over ? 'is-over' : undefined}>{second.label}: {second.card.title}.</strong> {lead(second.card.body)[0]}</p>}
        {more && <button type="button" className="lcard__how" aria-expanded={how} onClick={() => setHow(h => !h)}>{how ? 'Hide how measured' : 'How measured'}</button>}
        {how && <>
          {rest && <p className="ecard__std">{rest}</p>}
          {second && lead(second.card.body)[1] && <p className="ecard__std"><strong>{second.label}:</strong> {lead(second.card.body)[1]}</p>}
          {card.note && <NoteLines text={card.note} />}
          {second?.card.note && <><p className="ecard__std"><strong>{second.label}</strong></p><NoteLines text={second.card.note} /></>}
        </>}
      </>}
    </article>
  )
}
