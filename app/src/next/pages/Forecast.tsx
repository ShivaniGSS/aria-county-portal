// Forecast and Cost Estimates: two pages in one frame. Left, the 360° photo over the LiDAR image, to say where you
// are; right, one graph or table; under both, the Explore footer with the PASER rating of every tenth-mile.
// Built to the canvas "ARIA forecast page". Every figure comes from the road's forecast dataset (`aria forecast`).
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import type { Forecast } from '../../contract'
import { average, classAt, classWords, firstYearAt, horizons, miles, rate, restoreAt, spentBy, stretches, usd, WORK, workMiles, type Money, type Year } from '../../data/forecast'
import { sta } from '../../data/format'
import { routeAt, routeLabel } from '../../data/route'
import { useDataset } from '../../data/source'
import { PhotoPane } from '../../pages/PhotoPane'
import { useView } from '../../state/view'
import { EmptyState } from '../../ui/States'
import { PASER_GREY } from '../layers/pavement'
import { LidarStrip } from '../LidarStrip'
import { NextHeader, searchRoad, useStepKeys } from '../Shell'
import { TRACK } from '../TrackChart'
import { surveyWords, useRoad } from '../useRoad'
import { ForecastBasis } from './ForecastBasis'
import '../../styles/forecast.css'

const BLOCKS = 'Each block is a tenth-mile with its PASER rating, darker = worse. Red: 4 or lower.'
const OVER = '#B42318'
/** a rating's block on the track: the portal's greys down to 5, reds from 4 (a standard is exceeded), darker = worse */
const blockFill = (c: number) => (c <= 2 ? '#5A0F0A' : c === 3 ? '#8C1A11' : c === 4 ? OVER : PASER_GREY[c] ?? TRACK.grey)

/** one choice kept in the URL, so a view can be shared; the default leaves the URL clean */
function useChoice<T extends string>(key: string, options: readonly T[], fallback: T): [T, (v: T) => void] {
  const [p, setP] = useSearchParams()
  const raw = p.get(key)
  const value = (options as readonly string[]).includes(raw ?? '') ? (raw as T) : fallback
  const set = (v: T) => setP(prev => { const n = new URLSearchParams(prev); if (v === fallback) n.delete(key); else n.set(key, v); return n }, { replace: true })
  return [value, set]
}

/** the year the forecast page shows: ?yr=survey, or one of the horizons (the 5-year one when not given) */
function useYear(f: Forecast | undefined): [Year, (y: Year) => void] {
  const hs = f ? horizons(f) : []
  const first = String(hs[0]?.year ?? '')
  const [v, set] = useChoice('yr', ['survey', ...hs.map(h => String(h.year))], first)
  return [v === 'survey' || !v ? null : Number(v), y => set(y === null ? 'survey' : String(y))]
}

function useSize() {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, size] as const
}

const when = (f: Forecast, fallback?: string) => (f.provenance.captured_on ? surveyWords(f.provenance.captured_on) : fallback ?? String(Math.floor(f.survey_year)))

/** The frame both pages share. `pane` draws the right side from the forecast; `track` is the year whose ratings the footer shows. */
function Frame({ page, name, pane, forecastTrack }: { page: 'forecast' | 'costs'; name: string; pane: (f: Forecast, survey: string, about: () => void) => ReactNode; forecastTrack?: boolean }) {
  const { roadId } = useParams()
  const R = useRoad(roadId)
  const fc = useDataset(R.manifest, roadId, 'forecast')
  const f = fc.status === 'ready' ? fc.data : undefined
  const { st, look, set } = useView()
  const [shown] = useYear(f)
  const year = forecastTrack ? shown : null
  const [about, setAbout] = useState(false)
  const { road, stations } = R
  const here = useMemo(() => {
    const at = st ?? stations[0]?.ref.station_ft ?? 0
    return stations.length ? stations.reduce((b, p) => (Math.abs(p.ref.station_ft - at) < Math.abs(b.ref.station_ft - at) ? p : b)) : undefined
  }, [stations, st])
  const idx = here ? stations.indexOf(here) : -1
  const station = here?.ref.station_ft ?? st ?? 0
  const L = road?.length_ft ?? 1
  const go = (s: number) => set({ st: Math.max(0, Math.min(L, s)), sel: null })
  useStepKeys(d => { const n = stations[Math.max(0, Math.min(stations.length - 1, idx + d))]; if (n) set({ st: n.ref.station_ft, sel: null }) })
  const manifest = R.manifest.status === 'ready' ? R.manifest.data : undefined
  const header = <NextHeader manifest={manifest} page={page} onSearch={searchRoad(road, R.assets, station, go)} />
  if (R.missing) return <div className="app">{header}<main className="road"><EmptyState title="This road has no survey data yet" action={<a href="#/">See all roads</a>} /></main></div>

  const survey = f ? when(f, R.survey) : ''
  const runs = f ? stretches(f, year) : []
  const step = (d: 1 | -1) => {
    if (!runs.length) return
    const i = runs.findIndex(r => station >= r.from && station < r.to)
    const n = i >= 0 ? runs[(i + d + runs.length) % runs.length]
      : d > 0 ? runs.find(r => r.from > station) ?? runs[0] : [...runs].reverse().find(r => r.to <= station) ?? runs[runs.length - 1]
    if (n) go((n.from + n.to) / 2)
  }
  const pct = (s: number) => `${(100 * s) / L}%`
  return (
    <div className="app">
      {header}
      <main className="road fc-road">
        <div className="fc-left">
          <PhotoPane station={here} look={look} loading={!stations.length} />
          <div className="fc-lidar"><LidarStrip image={R.lidar.image} table={R.table} station={station} onPick={go} expected={!!manifest?.roads.find(r => r.id === roadId)?.datasets?.pointcloud} /></div>
        </div>
        <section className="engineer" aria-label={name}>
          {f ? pane(f, survey, () => setAbout(true))
            : fc.status === 'absent' ? <EmptyState title="No forecast for this road yet">A forecast starts from the road's PASER ratings and the year it was last paved.</EmptyState>
            : fc.status === 'error' ? <EmptyState title="The forecast could not be loaded">Reload the page to try again.</EmptyState>
            : null}
        </section>
        {stations.length > 1 && road && (
          <div className={`track${f ? ' track--chart track--layers' : ''}`} aria-label="Station">
            <span className="track__sta">{sta(station)}<em className="track__what">{name}</em></span>
            <span className="track__rt">{routeLabel(routeAt(road, station))}</span>
            <div className="track__rail">
              {f && (
                <div className="track__chart">
                  <div className="fc-blocks" role="img" aria-label={`PASER by tenth-mile, ${year === null ? `surveyed ${survey}` : `${year} with no work`}: ${classWords(f, year)}`}
                    onClick={e => { const r = e.currentTarget.getBoundingClientRect(); go(((e.clientX - r.left) / r.width) * L) }}>
                    {(R.surface ?? []).filter(s => s.type !== 'asphalt').map(s => <i key={s.from_ft} className="is-gravel" style={{ left: pct(s.from_ft), width: pct(s.to_ft - s.from_ft) }} title={`${s.type}, not rated`} />)}
                    {f.records.map(r => {
                      const c = classAt(f, r, year), a = r.ref.station_ft, b = r.ref.station_end_ft ?? a
                      return <i key={r.id} style={{ left: pct(a), width: `calc(${pct(b - a)} - 2px)`, background: blockFill(c), color: c >= 6 ? '#1F1F1F' : '#FFFFFF' }} title={`PASER ${c} · ${sta(a)} to ${sta(b)}`}>{c}</i>
                    })}
                    <span className="fc-blocks__here" style={{ left: pct(station) }} />
                  </div>
                </div>
              )}
              {f && <span className="track__desc">{year === null ? `Surveyed ${survey}` : `${year}, no work`}: {classWords(f, year)}. {BLOCKS}</span>}
              <span className="track__line" aria-hidden="true" />
              {(road.cross_streets ?? []).filter(c => c.station_ft > 50 && c.station_ft < L - 50).map(c => (
                <span key={c.name} className="track__x" style={{ left: pct(c.station_ft) }}>{c.name.replace(/ (Rd|Road|Trl|Trail)$/, '')}</span>
              ))}
              <label htmlFor="scrub" className="visually-hidden">Station</label>
              <input id="scrub" type="range" min={0} max={stations.length - 1} value={Math.max(0, idx)} aria-valuetext={`Station ${sta(station)}`}
                onChange={e => { const s = stations[Number(e.target.value)]; if (s) set({ st: s.ref.station_ft, sel: null }) }} />
              <span className="track__head" style={{ left: pct(station) }} aria-hidden="true" />
            </div>
            <div className="track__step">
              <button type="button" className="btn btn--icon" aria-label="Previous stretch rated 4 or lower" onClick={() => step(-1)} disabled={!runs.length}>‹</button>
              <button type="button" className="btn" onClick={() => step(1)} disabled={!runs.length} title={runs.length ? 'The next stretch rated 4 or lower' : 'No stretch is rated 4 or lower'}>Next stretch ›</button>
            </div>
          </div>
        )}
      </main>
      {about && f && <ForecastBasis f={f} title="Forecasting Details" road={road?.name ?? ''} survey={survey} onClose={() => setAbout(false)} />}
    </div>
  )
}

/** The right side: what the page says, its toggles, one graph or table, how to read it. */
function Pane({ eyebrow, title, sub, view, onView, tools, children, how, about, onAbout }: {
  eyebrow: string; title: string; sub: ReactNode; view: 'graph' | 'table'; onView: (v: 'graph' | 'table') => void; tools: ReactNode
  children: ReactNode; how: string; about: string; onAbout: () => void
}) {
  return (
    <div className="fc">
      <header className="fc__head">
        <div>
          {eyebrow && <span className="fc__eyebrow">{eyebrow}</span>}
          <h1 className="fc__title">{title}</h1>
          <p className="fc__sub">{sub}</p>
        </div>
        <div className="seg seg--tabs fc__seg" role="group" aria-label="Show as">
          <button type="button" className="seg__btn" aria-pressed={view === 'graph'} onClick={() => onView('graph')}>Graph</button>
          <button type="button" className="seg__btn" aria-pressed={view === 'table'} onClick={() => onView('table')}>Table</button>
        </div>
      </header>
      {tools}
      <div className="fc__body">{children}</div>
      <footer className="fc__foot">
        <p className="fc__how">How to read: {how}</p>
        <button type="button" className="lcard__how" onClick={onAbout}>{about}</button>
      </footer>
    </div>
  )
}

/* ---------- Forecast: the rating by year if no work is done ---------- */

const groupWords = (f: Forecast) => `${miles(f, 'cracked').toFixed(1)} mi with alligator cracking`

function ForecastPane({ f, survey, onAbout }: { f: Forecast; survey: string; onAbout: () => void }) {
  const [view, setView] = useChoice('view', ['graph', 'table'] as const, 'graph')
  const [year, setYear] = useYear(f)
  const hs = horizons(f)
  const near = hs[0]?.year, far = hs[hs.length - 1]?.year
  const avg = (y: Year) => (average(f, y) ?? 0).toFixed(1)
  const worst = f.treatments.reduce((a, b) => (b.rating_min < a.rating_min ? b : a))
  const failing = firstYearAt(f, worst.rating_max, 'cracked')
  const chips: { y: Year; label: string; sub: string }[] = [{ y: null, label: String(Math.floor(f.survey_year)), sub: 'surveyed' }, ...hs.map(h => ({ y: h.year, label: String(h.year), sub: `${h.n} yr` }))]
  return (
    <Pane eyebrow=""
      title={near && far && far !== near ? `With no work the road averages PASER ${avg(near)} in ${near} and ${avg(far)} in ${far}.` : `With no work the road averages PASER ${avg(far ?? null)} in ${far ?? ''}.`}
      sub={<>It averaged {avg(null)} when surveyed in {survey}.{failing ? ` The ${groupWords(f)} needs ${worst.label} from ${failing}.` : ''}</>}
      view={view} onView={setView} about="Forecasting Details" onAbout={onAbout}
      how={view === 'graph'
        ? 'each line is the PASER rating by year if no work is done. The labels on the right give the work a stretch needs at that rating.'
        : `miles of the ${miles(f).toFixed(2)} mi of asphalt that need each kind of work in that year, if nothing is done before then.`}
      tools={(
        <div className="seg fc__chips" role="group" aria-label="Year shown">
          {chips.map(c => <button key={c.label} type="button" className="seg__btn" aria-pressed={c.y === year} onClick={() => setYear(c.y)}>{c.label}<small>{c.sub}</small></button>)}
        </div>
      )}>
      {view === 'graph' ? <AgeGraph f={f} year={year} survey={survey} /> : (
        <table className="fc-table">
          <thead>
            <tr><th scope="col">Year</th><th scope="col">Average PASER</th>{WORK.map(w => <th key={w.label} scope="col">{w.label}<small>{w.range}</small></th>)}</tr>
          </thead>
          <tbody>
            {chips.map(c => (
              <tr key={c.label} className={c.y === year ? 'is-on' : undefined}>
                <th scope="row"><button type="button" className="fc-table__pick" aria-pressed={c.y === year} onClick={() => setYear(c.y)}>{c.label}<small>{c.sub}</small></button></th>
                <td>{avg(c.y)}</td>
                {workMiles(f, c.y).map((v, i) => <td key={i} className={v < 0.05 ? 'is-none' : undefined}>{v < 0.05 ? '0' : `${v.toFixed(1)} mi`}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Pane>
  )
}

/** PASER by year with no work: the road's average and the cracked group, over the bands of work each rating needs. On the
 * right axis, the cost to restore the whole road in that year if nothing is done before then (inflation adjusted). */
function AgeGraph({ f, year, survey }: { f: Forecast; year: Year; survey: string }) {
  const [host, { w, h }] = useSize()
  const m = { l: 34, r: 272, t: 34, b: 30 }
  const x0 = Math.floor(f.survey_year), x1 = f.years[f.years.length - 1] ?? x0 + 1
  const X = (y: number) => m.l + ((y - x0) / (x1 - x0)) * (w - m.l - m.r), Y = (r: number) => m.t + ((10 - r) / 9) * (h - m.t - m.b)
  const series = (group?: 'cracked') => [[f.survey_year, average(f, null, group)], ...f.years.map(y => [y, average(f, y, group)])].filter((p): p is [number, number] => p[1] !== undefined)
  const road = series(), cracked = series('cracked')
  const path = (pts: [number, number][]) => pts.map(([y, r], i) => `${i ? 'L' : 'M'}${X(y).toFixed(1)} ${Y(r).toFixed(1)}`).join(' ')
  // the work each rating needs, best to worst: a band per treatment, and "none" above the best of them
  const ts = [...f.treatments].sort((a, b) => b.rating_max - a.rating_max)
  const top = (ts[0]?.rating_max ?? 9) + 1
  const span = (a: number, b: number) => (a === b ? String(a) : `${a} to ${b}`)
  const bands = [{ key: 'none', lo: top, hi: 10, text: `${span(top, 10)} · none`, over: false },
    ...ts.map(t => ({ key: t.key, lo: t.rating_min, hi: t.rating_max, text: `${span(t.rating_min, t.rating_max)} · ${t.label}`, over: t.rating_max <= 4 }))]
  const ticks = [x0, ...horizons(f).map(x => x.year)]
  const at = year === null ? f.survey_year : year, here = average(f, year) ?? 0
  const flip = X(at) > w - m.r - 150
  // each line's name sits where the line leaves room: above the average mid-way, above the cracked group once it is flat
  const mid = road[Math.floor(road.length / 2)]
  const flat = cracked.find(p => p[1] <= cracked[cracked.length - 1]![1] + 0.005)
  // right axis: dollars to restore the road in a year, as a step (the bill changes only in the years work changes)
  const cost = f.restore.map(r => [r.year, restoreAt(f, 'inflated', r.year) ?? 0] as [number, number]).filter(([y]) => y >= x0 && y <= x1)
  const cMax = Math.max(1, ...cost.map(c => c[1]))
  const step = [0.5e6, 1e6, 2e6, 2.5e6, 5e6, 1e7].find(s => cMax / s <= 5) ?? 1e7
  const cTop = Math.ceil(cMax / step) * step
  const C = (v: number) => Y(1) - (v / cTop) * (Y(1) - Y(10))
  const cTicks = Array.from({ length: Math.round(cTop / step) + 1 }, (_, i) => i * step)
  const cPath = cost.map(([y, v], i) => `${i ? `H${X(y).toFixed(1)}V` : `M${X(y).toFixed(1)} `}${C(v).toFixed(1)}`).join(' ') + (cost.length ? ` H${X(x1).toFixed(1)}` : '')
  const cHere = year !== null ? restoreAt(f, 'inflated', year) : undefined
  const bx = w - m.r + 74
  const money = (v: number) => (v === 0 ? '$0' : `$${+(v / 1e6).toFixed(1)}M`)
  return (
    <div className="fc__graph" ref={host}>
      {w > 0 && (
        <svg width={w} height={h} role="img" aria-label={`PASER by year with no work, ${x0} to ${x1}. Road average ${road.length ? road[0]![1].toFixed(1) : ''} at the survey, ${here.toFixed(1)} in ${year ?? 'the survey year'}, ${road.length ? road[road.length - 1]![1].toFixed(1) : ''} in ${x1}.`}>
          <text x={4} y={m.t - 14} className="fc-ax">PASER</text>
          <text x={w - m.r + 8} y={m.t - 14} className="fc-ax fc-ax--cost">Restore $</text>
          <text x={bx} y={m.t - 14} className="fc-ax">Work needed at that rating</text>
          {cTicks.map(v => <text key={v} x={w - m.r + 8} y={C(v) + 4} className="fc-ax fc-ax--cost">{money(v)}</text>)}
          <line x1={w - m.r} x2={w - m.r} y1={Y(10)} y2={Y(1)} className="fc-cost-axis" />
          {Array.from({ length: 10 }, (_, i) => i + 1).map(r => <text key={r} x={m.l - 10} y={Y(r) + 4} textAnchor="end" className="fc-ax">{r}</text>)}
          {bands.map(b => (
            <g key={b.key}>
              {b.hi < 10 && <line x1={m.l} x2={w - m.r} y1={Y(b.hi + 0.5)} y2={Y(b.hi + 0.5)} className="fc-rule" />}
              <text x={bx} y={Y((Math.max(1, b.lo - 0.5) + Math.min(10, b.hi + 0.5)) / 2) + 4} className={`fc-band${b.over ? ' is-over' : ''}`}>{b.text}</text>
            </g>
          ))}
          <line x1={m.l} x2={w - m.r} y1={Y(1)} y2={Y(1)} className="fc-base" />
          {ticks.map(t => <g key={t}><line x1={X(t)} x2={X(t)} y1={Y(1)} y2={Y(1) + 5} className="fc-base" /><text x={X(t)} y={Y(1) + 20} textAnchor="middle" className="fc-ax">{t}</text></g>)}
          <line x1={X(at)} x2={X(at)} y1={m.t} y2={Y(1)} className="fc-at" />
          {cracked.length > 0 && <path d={path(cracked)} className="fc-line fc-line--dash" />}
          <path d={path(road)} className="fc-line" />
          {cost.length > 0 && <path d={cPath} className="fc-cost" />}
          {cost.length > 0 && <text x={X(x1) - 6} y={C(cost[cost.length - 1]![1]) - 10} textAnchor="end" className="fc-lbl fc-lbl--cost">Cost to restore if no work is done (inflation adjusted)</text>}
          {flat && <text x={X(flat[0]) + 8} y={Y(flat[1]) - 9} className="fc-lbl">{groupWords(f)}</text>}
          {mid && <text x={X(mid[0]) + 8} y={Y(mid[1]) + 18} className="fc-lbl">Road average</text>}
          <circle cx={X(at)} cy={Y(here)} r={4.5} className="fc-dot" />
          <text x={X(at) + (flip ? -8 : 8)} y={m.t + 12} textAnchor={flip ? 'end' : 'start'} className="fc-lbl">{year === null ? `Surveyed ${survey}` : year}: average {here.toFixed(1)}{cHere != null ? ` · ${usd(cHere)} to restore` : ''}</text>
        </svg>
      )}
    </div>
  )
}

/* ---------- Cost Estimates: what each plan has spent by a year ---------- */

const MONEY: { key: Money; label: string }[] = [{ key: 'inflated', label: 'Inflation adjusted' }, { key: 'plain', label: 'Not adjusted' }, { key: 'npv', label: 'NPV' }]
const PLAN_LINE = [{ stroke: '#1F1F1F', width: 3 }, { stroke: '#8A8A85', width: 3 }, { stroke: '#1F1F1F', width: 2, dash: '6 5' }]

function CostsPane({ f, onAbout }: { f: Forecast; onAbout: () => void }) {
  const [view, setView] = useChoice('view', ['graph', 'table'] as const, 'graph')
  const [mode, setMode] = useChoice('money', ['inflated', 'plain', 'npv'] as const, 'inflated')
  const hs = horizons(f)
  const last = f.years[f.years.length - 1] ?? f.start_year, n = last - f.start_year + 1
  const first = f.plans[0], final = f.plans[f.plans.length - 1]
  const total = (p: Forecast['plans'][number], high = false) => usd(spentBy(f, p, mode, last, high))
  const { inflation, inflation_high, discount } = f.rates
  const note = mode === 'inflated'
    ? `Dollars of the year the work is done: ${f.price_year} prices raised ${rate(inflation)} a year.${first && final ? ` At ${rate(inflation_high)} a year the two totals are ${total(first, true)} and ${total(final, true)}.` : ''}`
    : mode === 'plain' ? `${f.price_year} prices, as if every job were bid in ${f.price_year}. No inflation, no discounting.`
    : `Present value in ${f.start_year}: the inflated cost of each job (${rate(inflation)} a year), discounted back to ${f.start_year} at ${rate(discount)} a year.`
  return (
    <Pane eyebrow={`Cost Estimates · ${f.start_year} to ${last}`}
      title={first && final ? `${first.label} costs ${total(first)} over ${n} years. ${final.label} costs ${total(final)}.` : 'No work plans for this road yet'}
      sub={note} view={view} onView={setView} about="Forecasting Details" onAbout={onAbout}
      how={view === 'graph'
        ? 'each line is the total a plan has spent by that year. A step up is a year with paving work.'
        : 'the first rows are running totals. The last row is the bill for a single year, if nothing was done before it.'}
      tools={(
        <div className="seg fc__chips" role="group" aria-label="Dollars">
          {MONEY.map(o => <button key={o.key} type="button" className="seg__btn" aria-pressed={o.key === mode} onClick={() => setMode(o.key)}>{o.label}</button>)}
        </div>
      )}>
      {view === 'graph' ? (
        <div className="fc__stack">
          <ul className="fc-legend">
            {f.plans.map((p, i) => {
              const s = PLAN_LINE[i % PLAN_LINE.length]!
              return <li key={p.key}><svg width="28" height="8" aria-hidden="true"><line x1="0" x2="28" y1="4" y2="4" stroke={s.stroke} strokeWidth={s.width} strokeDasharray={s.dash} /></svg>{p.label}<b>{total(p)} by {last}</b></li>
            })}
          </ul>
          <SpendGraph f={f} mode={mode} />
        </div>
      ) : (
        <table className="fc-table">
          <thead>
            <tr><th scope="col">Plan, total spent</th>{hs.map(x => <th key={x.year} scope="col">By {x.year}<small>{x.n} yr</small></th>)}</tr>
          </thead>
          <tbody>
            {f.plans.map(p => (
              <tr key={p.key}><th scope="row">{p.label}{p.detail && <small>{p.detail}</small>}</th>{hs.map(x => <td key={x.year}>{usd(spentBy(f, p, mode, x.year))}</td>)}</tr>
            ))}
          </tbody>
          <tbody className="fc-table__apart">
            <tr><th scope="row">No work until that year<small>Cost to restore the whole road in that year</small></th>
              {hs.map(x => { const v = restoreAt(f, mode, x.year); return <td key={x.year}>{v === undefined ? 'Not estimated' : usd(v)}</td> })}</tr>
          </tbody>
        </table>
      )}
    </Pane>
  )
}

/** Running total of each plan, as steps: flat between jobs, up in a year with work. The axis is the same in all three kinds of dollars. */
function SpendGraph({ f, mode }: { f: Forecast; mode: Money }) {
  const [host, { w, h }] = useSize()
  const m = { l: 46, r: 16, t: 12, b: 30 }
  const x0 = f.start_year, x1 = f.years[f.years.length - 1] ?? x0 + 1
  const years = Array.from({ length: x1 - x0 + 1 }, (_, i) => x0 + i)
  const peak = Math.max(...MONEY.flatMap(o => f.plans.map(p => spentBy(f, p, o.key, x1))), 1)
  const top = Math.ceil(peak / 2e6) * 2e6
  const X = (y: number) => m.l + ((y - x0) / (x1 - x0)) * (w - m.l - m.r), Y = (v: number) => m.t + (1 - v / top) * (h - m.t - m.b)
  const steps = (p: Forecast['plans'][number]) => `M${X(x0).toFixed(1)} ${Y(0).toFixed(1)}` + years.map(y => ` V${Y(spentBy(f, p, mode, y)).toFixed(1)}${y < x1 ? ` H${X(y + 1).toFixed(1)}` : ''}`).join('')
  const ticks = [{ year: x0, text: String(x0) }, ...horizons(f).map(x => ({ year: x.year, text: `${x.year} · ${x.n} yr` }))]
  return (
    <div className="fc__graph" ref={host}>
      {w > 0 && (
        <svg width={w} height={h} role="img" aria-label={`Total spent by year, ${x0} to ${x1}: ${f.plans.map(p => `${p.label} ${usd(spentBy(f, p, mode, x1))}`).join(', ')}.`}>
          {Array.from({ length: 5 }, (_, i) => (top * i) / 4).map(v => (
            <g key={v}><line x1={m.l} x2={w - m.r} y1={Y(v)} y2={Y(v)} className={v ? 'fc-rule' : 'fc-base'} /><text x={m.l - 10} y={Y(v) + 4} textAnchor="end" className="fc-ax">{v ? `$${+(v / 1e6).toFixed(1)}M` : '$0'}</text></g>
          ))}
          {ticks.map((t, i) => (
            <g key={t.year}><line x1={X(t.year)} x2={X(t.year)} y1={Y(0)} y2={Y(0) + 5} className="fc-base" />
              <text x={X(t.year)} y={Y(0) + 20} textAnchor={i === 0 ? 'start' : i === ticks.length - 1 ? 'end' : 'middle'} className="fc-ax">{t.text}</text></g>
          ))}
          {f.plans.map((p, i) => { const s = PLAN_LINE[i % PLAN_LINE.length]!; return <path key={p.key} d={steps(p)} fill="none" stroke={s.stroke} strokeWidth={s.width} strokeDasharray={s.dash} strokeLinejoin="round" /> })}
        </svg>
      )}
    </div>
  )
}

export function ForecastPage() {
  return <Frame page="forecast" name="Forecast" forecastTrack pane={(f, survey, about) => <ForecastPane f={f} survey={survey} onAbout={about} />} />
}

export function CostsPage() {
  return <Frame page="costs" name="Cost Estimates" pane={(f, _survey, about) => <CostsPane f={f} onAbout={about} />} />
}
