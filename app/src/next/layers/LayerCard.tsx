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
          {card.note && <p className="ecard__std">{card.note}</p>}
          {second?.card.note && <p className="ecard__std">{second.card.note}</p>}
        </>}
      </>}
    </article>
  )
}
