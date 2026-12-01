// The Reports page: the downloads, every finding on the road in one table, the crash record, the field-check list,
// and the notes on the data and the county's standards.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useParams } from 'react-router-dom'
import type { Asset, Crash } from '../../../contract'
import { ASSET_CLASS } from '../../../data/assetClasses'
import { sta } from '../../../data/format'
import { dataUrl, useDataset } from '../../../data/source'
import { AboutData } from '../../../shell/AboutData'
import { EmptyState } from '../../../ui/States'
import type { SightRecord } from '../../places'
import { BASE, NextHeader, PageLayout, pageHref } from '../../Shell'
import { useStandards } from '../../standards'
import { useRoad } from '../../useRoad'
import { crashRates, sig, type Rate } from './reports/crashes'
import { allFindings, findingsCsv, stations, type Finding } from './reports/findings'
import './reports.css'

/* ---------- Downloads: what the pipeline's export writes (aria export) ---------- */
const DOWNLOADS: [string, string, string[]][] = [
  ['Assets', 'Signs, poles, culverts, driveways: position, size, MUTCD code', ['assets.csv', 'assets.geojson', 'assets.gpkg']],
  ['Cross-sections', 'Every 25 ft: edge drop-off, slopes, ditch, clear zone', ['sections.csv']],
  ['Profile', 'Centre line and ditch bottoms every 25 ft', ['profile.csv']],
  ['Roughness', 'IRI per lane, 100 ft and 0.1 mi', ['roughness.csv']],
  ['PASER ratings', 'Each 0.1 mi, rated from the survey photos', ['ratings.csv', 'ratings.geojson']],
  ['Distresses', 'Cracks, patches, potholes, bumps', ['distresses.csv', 'distresses.geojson']],
  ['Markings', 'Lines by type, with paint remaining', ['markings.geojson', 'markings.gpkg']],
  ['Sight and clearance', 'Every sight, clearance and sign-offset check', ['sight.csv', 'sight.geojson']],
  ['Crashes', 'IDOT crash records near the road', ['crashes.csv', 'crashes.geojson']],
  ['Drainage', 'Ditch grade, low points, flow paths', ['drainage.csv', 'drainage.geojson']],
  ['Terrain', '1-ft contours to 500 ft, USGS 3DEP', ['terrain_contours.geojson']],
]
const FMT: Record<string, string> = { csv: 'CSV', geojson: 'GeoJSON', gpkg: 'GeoPackage', txt: 'README' }

function Downloads({ roadId }: { roadId: string }) {
  const url = (f: string) => dataUrl(`roads/${roadId}/exports/${f}`)
  return (
    <section className="nx-card">
      <div className="nx-card__head">
        <h2 className="nx-card__title">Download the data</h2>
        <a className="btn btn--primary" href={url(`${roadId}_data.zip`)} download>Everything (.zip)</a>
      </div>
      <p className="nx-line">Stations, side, IDOT route and mile, and the method or standard on every row. Each file is described in the <a href={url('README.txt')} download>README</a>.</p>
      <ul className="rp-dl">
        {DOWNLOADS.map(([name, what, files]) => (
          <li key={name}>
            <span className="rp-dl__name">{name}</span>
            <span className="rp-dl__what">{what}</span>
            <span className="rp-dl__files">{files.map(f => <a key={f} href={url(f)} download>{FMT[f.split('.').pop()!]}</a>)}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/* ---------- Every finding, sortable ---------- */
type Key = 'kind' | 'station' | 'side' | 'measured' | 'standard' | 'sure'
const COLS: [Key, string][] = [['kind', 'Finding'], ['station', 'Station'], ['side', 'Side'], ['measured', 'Measured'], ['standard', 'Standard'], ['sure', 'How sure']]
const cmp = (k: Key) => (a: Finding, b: Finding) => {
  if (k === 'station') return a.s0 - b.s0
  if (k === 'measured') return (b.ratio ?? -1) - (a.ratio ?? -1)   // furthest past its standard first; ratings last
  return a[k].localeCompare(b[k]) || a.s0 - b.s0
}

function save(name: string, text: string) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }))
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

function FindingsTable({ rows, roadId, onCsv }: { rows: Finding[]; roadId: string; onCsv: () => void }) {
  const [sort, setSort] = useState<{ k: Key; up: boolean }>({ k: 'station', up: true })
  const sorted = useMemo(() => { const s = [...rows].sort(cmp(sort.k)); return sort.up ? s : s.reverse() }, [rows, sort])
  const kinds = new Set(rows.map(r => r.kind.replace(/^Short view at .*/, 'Short view')))
  return (
    <section className="nx-card">
      <div className="nx-card__head">
        <h2 className="nx-card__title">Every finding on the road</h2>
        <button type="button" className="btn" onClick={onCsv}>Download CSV</button>
      </div>
      <p className="nx-line">{rows.length} places over a standard, of {kinds.size} kinds, from every page. Select a heading to sort; select a station to open it.</p>
      <div className="rp-scroll">
        <table className="rp-table">
          <thead>
            <tr>{COLS.map(([k, label]) => (
              <th key={k} aria-sort={sort.k === k ? (sort.up ? 'ascending' : 'descending') : 'none'}>
                <button type="button" onClick={() => setSort(s => ({ k, up: s.k === k ? !s.up : true }))}>{label}<span className="rp-sort">{sort.k === k ? (sort.up ? '▲' : '▼') : ''}</span></button>
              </th>
            ))}</tr>
          </thead>
          <tbody>
            {sorted.map(f => (
              <tr key={f.id}>
                <td>{f.kind}</td>
                <td className="rp-num"><a href={pageHref(roadId, f.page, f.s0)}>{stations(f)}</a></td>
                <td className="rp-nw">{f.side}</td>
                <td>{f.measured}</td>
                <td className="rp-dim">{f.standard}</td>
                <td className="rp-dim">{f.sure}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

/* ---------- Crashes ---------- */
const SEV: Record<string, string> = { K: 'Fatal', A: 'Serious injury', B: 'Minor injury', C: 'Possible injury', O: 'Property damage only' }
const cross = (c: Crash) => (c.street ?? '').replace(/^Beaverton Rd or /, '')
function whichRoad(c: Crash, road: string) {
  if (c.assigned_to === 'this_road') return <><strong>{road}</strong>, certain</>
  if (c.assigned_to === 'unknown') return <>Possibly {road}, or {cross(c)}: the record does not say</>
  return <>{c.street ?? 'Cross street'} (cross street)</>
}
const ci = (r: [number, number] | undefined) => (r ? `${sig(r[0])} to ${sig(r[1])}` : 'not computed')

function CrashCard({ ds, lengthFt, roadName }: { ds: NonNullable<Parameters<typeof crashRates>[0]>; lengthFt: number; roadName: string }) {
  const recs = [...((ds.records ?? []) as Crash[])].sort((a, b) => a.date.localeCompare(b.date))
  const R = crashRates(ds, lengthFt)
  const undecidedIds = recs.filter(c => c.assigned_to === 'unknown')
  const row = (label: string, r: Rate) => (
    <tr><td>{label}</td><td className="rp-num">{r.n}</td><td className="rp-num">{sig(r.perMileYear)} <span className="rp-dim">({ci(r.perMileYearCi)})</span></td>
      <td className="rp-num">{r.perMvm != null ? sig(r.perMvm) : '—'} <span className="rp-dim">({ci(r.perMvmCi)})</span></td></tr>
  )
  return (
    <section className="nx-card">
      <h2 className="nx-card__title">Crashes, {R.first}–{R.last}</h2>
      <p className="nx-line">Police-reported crashes within 250 ft of the road in IDOT's public records. {recs.length === 0 ? 'None were found.' : `${recs.length} were found near the road.`}</p>
      {recs.length > 0 && (
        <table className="rp-table rp-table--plain">
          <thead><tr><th>Date</th><th>Severity</th><th>Type</th><th>Location</th><th>Road</th></tr></thead>
          <tbody>{recs.map(c => (
            <tr key={c.id}>
              <td className="rp-num">{c.date}</td>
              <td>{c.severity} · {SEV[c.severity] ?? ''}</td>
              <td>{c.type}</td>
              <td><span className="rp-num">{sta(c.ref.station_ft)}</span> · {c.at ?? ''}</td>
              <td>{whichRoad(c, roadName)}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
      <h3 className="rp-h3">Rates over {R.years} years</h3>
      <table className="rp-table rp-table--plain rp-table--rates">
        <thead><tr><th /><th>Crashes</th><th>Per mile per year (95% interval)</th><th>Per million vehicle-miles (95% interval)</th></tr></thead>
        <tbody>
          {row(`On ${roadName}`, R.on)}
          {R.undecided > 0 && row(`With the ${R.undecided} undecided`, R.withUndecided)}
        </tbody>
      </table>
      <p className="nx-line">
        Traffic used: {(ds.exposure ?? []).map(e => `AADT ${e.aadt} from ${sta(e.from_ft)} to ${sta(e.to_ft)} (${e.aadt_year} count)`).join('; ')}.
        Applied to every year, that is {R.mvm.toFixed(2)} million vehicle-miles, so these rates are approximate.
      </p>
      <p className="rp-note"><strong>{R.withUndecided.n <= 3 ? `${R.on.n === R.withUndecided.n ? R.on.n : `${R.on.n} to ${R.withUndecided.n}`} crash${R.withUndecided.n === 1 ? '' : 'es'} in ${R.years} years ${R.withUndecided.n === 1 ? 'is' : 'are'} too few for a pattern.` : 'Read these rates with their intervals.'}</strong>{' '}
        {R.withUndecided.n <= 3 && 'They cannot show a trend, a problem spot, or whether this road is safer than similar roads; the intervals are wide enough to include rates far below and far above typical rural two-lane roads. They do show that no part of the road has a cluster of reported crashes. Crashes under the reporting threshold, and unreported ones, are not in the records.'}</p>
      <p className="nx-line">
        <strong>Exact locations.</strong> Before 2025 the public records do not give the street or the distance from the intersection. Ask IDOT's Crash Information
        Section (<a href="mailto:DOT.DTS.DataRequests@illinois.gov">DOT.DTS.DataRequests@illinois.gov</a>, 217-782-7820) for Boone County crashes on {roadName} with
        street name, intersecting street, distance and direction from the reference point, and route and milestation; no personal data is needed.
        {undecidedIds.length > 0 && ` To settle the undecided crashes, give their IDOT crash IDs: ${undecidedIds.map(c => c.source_id).filter(Boolean).join(' and ')}.`} The County
        Engineer can also request access to IDOT's Safety Portal for individual reports.
      </p>
    </section>
  )
}

/* ---------- Field-check list: reviews the place cards store in this browser ---------- */
type Review = { state: 'field' | 'accepted'; on: string }
const KEY = 'aria.review.'
function readReviews(): [string, Review][] {
  try {
    const out: [string, Review][] = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (!k?.startsWith(KEY)) continue
      try { const r = JSON.parse(localStorage.getItem(k) ?? '') as Review; if (r?.state) out.push([k.slice(KEY.length), r]) } catch { /* not a review */ }
    }
    return out
  } catch { return [] }
}
function useReviews() {
  const [list, setList] = useState<[string, Review][]>(() => readReviews())
  const refresh = useCallback(() => setList(readReviews()), [])
  useEffect(() => {
    window.addEventListener('storage', refresh); window.addEventListener('focus', refresh)
    return () => { window.removeEventListener('storage', refresh); window.removeEventListener('focus', refresh) }
  }, [refresh])
  return list
}

interface Check { id: string; what: string; where: string; detail: string; on: string; s: number }
function describe(id: string, on: string, rows: Finding[], assets: Asset[]): Check {
  const bare = (x: string) => x.replace(/^(place-)?[a-z0-9-]+:/, '$1')   // ids with or without the road prefix
  const f = rows.find(r => [r.id, ...(r.alt ?? [])].some(x => x === id || bare(x) === bare(id)))
  if (f) return { id, what: f.kind, where: `${stations(f)}${f.side ? ` · ${f.side}` : ''}`, detail: f.measured, on, s: f.s0 }
  const a = assets.find(x => x.id === id)
  if (a) return { id, what: a.subclass ? `${a.subclass} ${ASSET_CLASS[a.class].label.toLowerCase()}` : ASSET_CLASS[a.class].label, where: sta(a.ref.station_ft), detail: '', on, s: a.ref.station_ft }
  // a place another page names in its own way: its station is the number in its id
  const m = /^place-([a-z]+)[a-z-]*?-(\d{2,6})(?:-|$)/.exec(id)
  const word = m?.[1] ? `${m[1][0]!.toUpperCase()}${m[1].slice(1)}` : 'Place'
  return { id, what: word, where: m ? sta(Number(m[2])) : 'station not recorded', detail: '', on, s: m ? Number(m[2]) : Infinity }
}

function FieldChecks({ rows, assets, roadName }: { rows: Finding[]; assets: Asset[]; roadName: string }) {
  const reviews = useReviews()
  const list = reviews.filter(([, r]) => r.state === 'field').map(([id, r]) => describe(id, r.on, rows, assets)).sort((a, b) => a.s - b.s)
  const accepted = reviews.filter(([, r]) => r.state === 'accepted').length
  const print = () => {
    const done = () => { document.body.classList.remove('rp-printing'); window.removeEventListener('afterprint', done) }
    document.body.classList.add('rp-printing'); window.addEventListener('afterprint', done); window.print()
  }
  return (
    <section className="nx-card rp-checks">
      <div className="nx-card__head">
        <h2 className="nx-card__title">Field-check list</h2>
        {list.length > 0 && <button type="button" className="btn" onClick={print}>Print</button>}
      </div>
      <p className="rp-print-title">{roadName}: places to check in the field</p>
      {list.length === 0
        ? <p className="nx-line">No places sent yet. On any page, open a place and choose “Send for field check”.</p>
        : <ol className="rp-checklist">{list.map(c => (
          <li key={c.id}><span className="rp-checklist__what">{c.what}</span><span className="rp-num">{c.where}</span>
            {c.detail && <span className="rp-dim">{c.detail}</span>}<span className="rp-dim">sent {c.on}</span></li>
        ))}</ol>}
      <p className="rp-note">This list is kept in this browser only. Another computer or browser will not show it, and clearing the browser's site data removes it.{accepted > 0 && ` ${accepted} place${accepted > 1 ? 's' : ''} marked accepted ${accepted > 1 ? 'are' : 'is'} kept the same way.`}</p>
    </section>
  )
}

/* ---------- The page ---------- */
export function ReportsPage() {
  const { roadId } = useParams()
  const R = useRoad(roadId)
  const sightDs = useDataset(R.manifest, roadId, 'sight')
  const crashDs = useDataset(R.manifest, roadId, 'crashes')
  const ratingDs = useDataset(R.manifest, roadId, 'ratings')
  const { s: standards } = useStandards()
  const [about, setAbout] = useState(false)
  const sight = sightDs.status === 'ready' ? (sightDs.data.records as unknown as SightRecord[]) : undefined
  const ratings = ratingDs.status === 'ready' ? ratingDs.data.records : undefined
  const rows = useMemo(() => allFindings({ decisions: R.decisions, assets: R.assets, sections: R.sections, sight, ratings,
    cross: R.road?.cross_streets ?? [], names: R.names, dropoffIn: standards.dropoff_in }), [R.decisions, R.assets, R.sections, sight, ratings, R.road, R.names, standards.dropoff_in])
  const header = <NextHeader manifest={R.manifest.status === 'ready' ? R.manifest.data : undefined} page="reports" />
  if (!R.road || !roadId) return <PageLayout header={header} main={R.missing ? <EmptyState title="This road has no survey data yet" /> : <div className="ev__empty">Loading…</div>} />
  const road = R.road
  const name = road.name ?? roadId
  return (
    <div className="app">
      {header}
      <main className="nx-over rp">
        <div className="rp-grid">
          <Downloads roadId={roadId} />
          <section className="nx-card">
            <h2 className="nx-card__title">About this data</h2>
            <p className="nx-line">What was measured, how, and how far to trust it: survey {R.survey ?? 'date not recorded'}, stations, IDOT routes, markings check, LiDAR image and points.</p>
            <button type="button" className="btn rp-start" onClick={() => setAbout(true)}>Open</button>
            <h2 className="nx-card__title nx-gap">County standards</h2>
            <p className="nx-line">The limits every check uses. Edge drop-off is {standards.dropoff_in} in until the county sets its own.</p>
            <a className="btn rp-start" href={`#${BASE}/settings?road=${roadId}`}>Open settings</a>
          </section>
        </div>
        {sight && ratings && R.sections
          ? <FindingsTable rows={rows} roadId={roadId} onCsv={() => save(`${roadId}_findings.csv`, findingsCsv(rows, road))} />
          : <section className="nx-card"><h2 className="nx-card__title">Every finding on the road</h2><p className="nx-line">Loading…</p></section>}
        <div className="rp-grid">
          {crashDs.status === 'ready' && crashDs.data
            ? <CrashCard ds={crashDs.data} lengthFt={road.length_ft} roadName={name} />
            : <section className="nx-card"><h2 className="nx-card__title">Crashes</h2><p className="nx-line">{crashDs.status === 'loading' ? 'Loading…' : 'No crash records for this road yet.'}</p></section>}
          <FieldChecks rows={rows} assets={R.assets} roadName={name} />
        </div>
      </main>
      {about && <AboutData road={{ name, length_ft: road.length_ft, county: R.manifest.status === 'ready' ? R.manifest.data.county.name : undefined, origin: (road.station_origin as string | undefined)?.replace(/ \(.*\)$/, ''), routes: road.agency_segments }}
        stops={R.stations.length} assets={R.assets.length} markingsCheck={R.markingsCheck} download={dataUrl(`roads/${roadId}/exports/${roadId}_data.zip`)}
        lidar={{ image: !!R.lidar.image, points: !!R.lidar.points }} datum={R.datum} onClose={() => setAbout(false)} />}
    </div>
  )
}
