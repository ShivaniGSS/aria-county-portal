// Road: a greeting and the assistant (bot/Ask.tsx), then what the survey shows, one line per tool of Explore, each with
// its answer and its row along the whole road. A line opens its tool; a red figure opens the place it is about. Red
// appears only where a standard is exceeded. While a conversation is open the table folds to one line.
// Built to the canvas board "Main".
import { useEffect, useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import { Ask } from '../../bot/Ask'
import { chatFor, useTurns } from '../../bot/client'
import type { BotData } from '../../bot/facts'
import { sta } from '../../data/format'
import { settled, useDataset } from '../../data/source'
import { EmptyState } from '../../ui/States'
import { LINES, layerHref, layerOf, linePieces } from '../roadLines'
import { BASE, NextHeader, pageHref } from '../Shell'
import { TrackChart } from '../TrackChart'
import { useLayerCtx } from './Explore'

export function RoadSummaryPage() {
  const { roadId } = useParams()
  const { R, ctx, loaded } = useLayerCtx(roadId)
  const fc = useDataset(R.manifest, roadId, 'forecast')
  const all = settled({ status: loaded }, fc)
  const manifest = R.manifest.status === 'ready' ? R.manifest.data : undefined
  // what the assistant reads: the same data this page draws, once all of it is in
  const data = useMemo<BotData | undefined>(() => (roadId && ctx && manifest && all === 'ready' ? {
    roadId, ctx, forecast: fc.status === 'ready' ? fc.data : undefined, survey: R.survey, county: manifest.county.name, roads: manifest.roads.map(r => ({ id: r.id, name: r.name })),
  } : undefined), [roadId, ctx, manifest, all, fc, R.survey])
  const talking = useTurns(chatFor(roadId ?? '')).length > 0
  const [open, setOpen] = useState(false)
  useEffect(() => { if (!talking) setOpen(false) }, [talking])
  const header = <NextHeader manifest={R.manifest.status === 'ready' ? R.manifest.data : undefined} page="road" />
  if (R.missing) return <div className="app">{header}<EmptyState title="This road has no survey data yet" action={<a href={`#${BASE}/`}>See all roads</a>} /></div>
  if (!ctx) return <div className="app">{header}<main className="sum"><div className="ev__empty">Loading…</div></main></div>
  const L = ctx.length, cross = (ctx.road.cross_streets ?? [])
  const pct = (s: number) => `${(100 * s) / L}%`
  const miles = (L / 5280).toFixed(2), about = `${ctx.road.name} · ${miles} mi${R.survey ? ` · surveyed ${R.survey}` : ''}`
  const how = 'A row opens its tool in Explore; a red figure opens the place it is about. Red appears only where a standard is exceeded.'
  const shown = !talking || open
  return (
    <div className="app">
      {header}
      <main className="sum">
        <Ask roadId={roadId!} name={ctx.road.name} data={data} loaded={all} />
        <div className={talking ? 'sum__fold' : undefined}>
        {talking ? (
          <h2 className="sum__bar-h">
            <button type="button" className="sum__bar" aria-expanded={open} aria-controls="sum-body" onClick={() => setOpen(o => !o)}>
              <span className="sum__bar-title">What the survey shows</span>
              <span className="sum__bar-sub">{about}</span>
              <span className="sum__bar-act">{open ? 'Hide' : 'Show'}<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg></span>
            </button>
          </h2>
        ) : (
          <div className="sum__head">
            <h2 className="sum__title">What the survey shows</h2>
            <p className="sum__sub">{about}. {how}</p>
          </div>
        )}
        <div id="sum-body" className={`sum__body${shown ? ' is-open' : ''}`}><div>
        {talking && <p className="sum__how">{how}</p>}
        <section className="sum__card" aria-label="Along the road">
          <div className="sum__row sum__row--axis"><span /><span />
            <div className="sum__axis">
              <span style={{ left: 0 }}>{sta(0)}</span>
              {cross.filter(x => x.station_ft > 40 && x.station_ft < L - 40).map(x => <span key={x.name} style={{ left: pct(x.station_ft) }} className="is-mid">{x.name.replace(/ (Rd|Road|Trl|Trail)$/, '')}</span>)}
              {!cross.some(x => x.station_ft > L - 1500) && <span style={{ right: 0 }}>{sta(L)}</span>}
            </div>
          </div>
          {LINES.map(l => {
            const pieces = linePieces(ctx, l)
            return (
              <div key={l.tool} className="sum__row sum__row--tool">
                <a className="sum__tool" href={pageHref(roadId!, 'explore', null, l.tool)}>{l.label}</a>
                <span className="sum__text">{pieces.map((p, i) => {
                  if (typeof p === 'string') return <span key={i}>{p}</span>
                  const at = p.at ? layerOf(p.at) : undefined
                  return at ? <a key={i} className="is-over" href={layerHref(ctx, roadId!, at)}>{p.red}</a> : <span key={i} className="is-over">{p.red}</span>
                })}</span>
                <span className="sum__strip"><TrackChart length={L} station={-L} label={l.layer.trackLabel}>{l.layer.track(ctx, 0, 44)}</TrackChart></span>
              </div>
            )
          })}
        </section>
        </div></div>
        </div>
      </main>
    </div>
  )
}
