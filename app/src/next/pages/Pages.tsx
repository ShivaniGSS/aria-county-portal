// The other road pages of the multi-page portal: Overview, Explore, Pavement, Sight & curves, Signs & markings, Reports, and County standards.
import { useMemo, useState } from 'react'
import { plainNote } from '../layers/LayerCard'
import { useParams, useSearchParams } from 'react-router-dom'
import type { Asset, Marking, Roughness } from '../../contract'
import { ASSET_CLASS } from '../../data/assetClasses'
import { decisionWhere, type Decision } from '../../data/decisions'
import { sta } from '../../data/format'
import { NO_PAINT, noPaint } from '../../data/markings'
import { IRI_BANDS, IRI_UNRELIABLE } from '../../data/roughness'
import { routeAt } from '../../data/route'
import { dataUrl } from '../../data/source'
import { RutsDrawer } from '../../engineer/Drawers'
import { EngineerView } from '../../engineer/EngineerView'
import { EngineerCard } from '../../pages/EngineerCard'
import { RoadPage } from '../../pages/RoadPage'
import { AboutData } from '../../shell/AboutData'
import { EmptyState } from '../../ui/States'
import { overviewPlaces } from '../places'
import { TRACK, TrackChart } from '../TrackChart'
import { useDataset } from '../../data/source'
import { BASE, LineDiagram, NextHeader, PageLayout, pageHref, PhotoButton, PhotoPeek, searchRoad, StationTrack, useStation, useStepKeys, type DiagramRow, type PageKey } from '../Shell'
import { DEFAULTS, FIELDS, useStandards } from '../standards'
import { useRoad, type RoadData } from '../useRoad'

const hdr = (R: RoadData, page: PageKey, onSearch?: (q: string) => string | null) => <NextHeader manifest={R.manifest.status === 'ready' ? R.manifest.data : undefined} page={page} onSearch={onSearch} />
const loading = (R: RoadData, page: PageKey) => <PageLayout header={hdr(R, page)} main={R.missing ? <EmptyState title="This road has no survey data yet" /> : <div className="ev__empty">Loading…</div>} />

const iriColour = (r: Roughness) => {
  const fl = r.quality?.flags ?? []
  if (fl.some(x => x.startsWith('unpaved')) || fl.includes('near-noise-floor')) return IRI_UNRELIABLE
  const v = r.iri_corrected_in_mi?.value ?? r.iri_in_mi?.value
  return typeof v !== 'number' ? null : (v < 95 ? IRI_BANDS[0] : v <= 170 ? IRI_BANDS[1] : IRI_BANDS[2]).color
}
const iriRow = (rough: Roughness[] | undefined, lane: 'L' | 'R', label: string, onPick?: (s: number) => void): DiagramRow => ({
  key: `iri${lane}`, label, onPick,
  segs: (rough ?? []).filter(r => r.lane === lane && r.wheel_path === 'mean' && r.base_length_ft === 100).flatMap(r => {
    const c = iriColour(r)
    return c ? [{ s0: r.ref.station_ft, s1: r.ref.station_end_ft ?? r.ref.station_ft + 100, color: c, title: `IRI ${Math.round(r.iri_corrected_in_mi?.value ?? 0)} in/mi` }] : []
  }),
})
const surfaceRow = (R: RoadData): DiagramRow => ({ key: 'surface', label: 'Surface', segs: (R.surface ?? []).map(x => ({ s0: x.from_ft, s1: x.to_ft, color: x.type === 'gravel' ? '#C9BC9C' : '#8E8E88', title: x.type })) })
const CENTRE: [Marking['type'], string, string][] = [['centre_passing', '#7DB35A', 'Passing allowed both ways'], ['centre_one_way_passing', '#E3B341', 'Passing allowed one way'], ['centre_no_passing', '#E07A2E', 'No passing'], ['centre', '#B5B5AE', 'Centre line, type not confirmed']]
const assetDots = (assets: Asset[], cls: Asset['class'][], alert?: Set<string>) => assets.filter(a => cls.includes(a.class)).map(a => ({ s: a.ref.station_ft, color: alert?.has(a.id) ? '#D4580F' : ASSET_CLASS[a.class].color, big: alert?.has(a.id), title: `${a.subclass ?? ASSET_CLASS[a.class].label} · ${sta(a.ref.station_ft)}` }))

/* ---------- Overview: photo and the engineer's view, with the few places to look at first on the track ---------- */
export function OverviewPage() {
  const { roadId } = useParams()
  const R = useRoad(roadId)
  const crashDs = useDataset(R.manifest, roadId, 'crashes')
  // crashes from IDOT's public record: filled where it was on this road, ringed where the record can't say which road;
  // those on a cross street are left off (they are in Reports)
  const crashes = (crashDs.status === 'ready' ? crashDs.data.records ?? [] : []).filter(c => c.assigned_to !== 'cross_street')
  const chart = crashes.length ? ({ length, station, pick }: { length: number; station: number; pick: (s: number) => void }) => (
    <TrackChart length={length} station={station} label="Crashes on record" onPick={pick}>
      {crashes.map(c => <ellipse key={c.id} cx={c.ref.station_ft} cy={22} rx={length / 300} ry={5} fill={c.assigned_to === 'this_road' ? TRACK.ink : '#FFFFFF'}
        stroke={TRACK.ink} strokeWidth={1.5} vectorEffect="non-scaling-stroke"><title>{`${c.date} · ${c.at}${c.assigned_to === 'this_road' ? '' : ' · may be on the cross street'}`}</title></ellipse>)}
    </TrackChart>
  ) : undefined
  const years = crashDs.status === 'ready' ? (crashDs.data as { coverage?: { years?: number[] } }).coverage?.years : undefined
  return <RoadPage header={h => hdr(R, 'overview', h.onSearch)} items={overviewPlaces} noun="place" chart={chart}
    chartLabel={`Crashes${years?.length ? ` ${Math.min(...years)}–${Math.max(...years)}` : ''}: ● on this road, ○ may be the cross street`} />
}

/* ---------- Pavement ---------- */
export function PavementPage() {
  const { roadId } = useParams()
  const R = useRoad(roadId)
  const L = R.road?.length_ft ?? 0
  const { st, item, set } = useStation(L)
  const [mode, setMode] = useState<'3d' | '2d'>('3d')
  const [photo, setPhoto] = useState(false)
  const [points, setPoints] = useState(false)
  const rough = R.decisions.filter(d => d.kind === 'rough')
  const go = (s: number, id?: string | null) => set({ st: s, item: id === undefined ? item : id })
  useStepKeys(d => go(Math.max(0, Math.min(L, st + 25 * d)), null))
  if (!R.road) return loading(R, 'pavement')
  const sec = R.sections?.reduce<(typeof R.sections)[number] | undefined>((b, r) => (!b || Math.abs(r.ref.station_ft - st) < Math.abs(b.ref.station_ft - st) ? r : b), undefined)
  const main = (
    <div className="nx-view has-drawer">
      <div className="nx-view__3d">
        <EngineerView table={R.table} sections={R.sections} markings={R.markings} roughness={R.roughness} surface={R.surface} assets={[]} station={st} look="ahead" mode={mode}
          overlay="pavement" onSelect={() => {}} profile={R.profile} scale lidar={R.lidar} points={points} />
        <div className="ev__bar">
          <div className="seg seg--float seg--tabs" role="group" aria-label="View">
            <button type="button" className="seg__btn" aria-pressed={mode === '3d'} onClick={() => setMode('3d')}>3D</button>
            <button type="button" className="seg__btn" aria-pressed={mode === '2d'} onClick={() => setMode('2d')}>Plan</button>
          </div>
          <div className="seg seg--float seg--view" role="group" aria-label="Layers">
            {R.lidar.points && <button type="button" className="seg__btn" aria-pressed={points} disabled={mode !== '3d'} onClick={() => setPoints(v => !v)}>Point cloud</button>}
            <PhotoButton on={photo} onClick={() => setPhoto(v => !v)} />
          </div>
        </div>
        {photo && <PhotoPeek stations={R.stations} station={st} onClose={() => setPhoto(false)} />}
      </div>
      {R.roughness && <div className="nx-drawerbox"><RutsDrawer section={sec} roughness={R.roughness} station={st} onPick={s => go(s, null)} onClose={() => {}} /></div>}
    </div>
  )
  const side = (
    <>
      <section className="nx-card">
        <h2 className="nx-card__title">Roughness (IRI)</h2>
        <div className="legend__key nx-key">{IRI_BANDS.map(b => <span key={b.key}><i style={{ background: b.color }} />{b.label}, {b.range} in/mi</span>)}<span><i style={{ background: IRI_UNRELIABLE }} />Not rated (gravel)</span></div>
        <p className="nx-rule">Per lane, every 100 ft, from the LiDAR ground profile. Not yet checked against a profiler run on this road. Cracking, patching and PASER need the distress survey, which has not been run.</p>
      </section>
      <DecisionList title="Rough stretches" items={rough} current={item} onPick={d => go(d.station_ft, d.id)} />
    </>
  )
  return (
    <PageLayout header={hdr(R, 'pavement', searchRoad(R.road, R.assets, st, s => go(s, null)))}
      diagram={<LineDiagram rows={[surfaceRow(R), iriRow(R.roughness, 'L', `IRI ${R.names.laneL}`), iriRow(R.roughness, 'R', `IRI ${R.names.laneR}`)]} length={L} station={st} cross={R.road.cross_streets} onPick={s => go(s, null)} />}
      main={main} side={side}
      track={<StationTrack road={R.road} station={st} onPick={s => go(s, null)} marks={rough.map(d => ({ id: d.id, s: d.station_ft, title: d.title }))} current={item} onMark={id => { const d = rough.find(x => x.id === id); if (d) go(d.station_ft, d.id) }} label="rough stretch" />} />
  )
}

function DecisionList({ title, items, current, onPick, empty = 'Nothing found here.' }: { title: string; items: Decision[]; current?: string | null; onPick: (d: Decision) => void; empty?: string }) {
  return (
    <section className="nx-card nx-card--list">
      <h2 className="nx-card__title">{title} <span className="nx-muted">{items.length}</span></h2>
      <ul className="nx-list">
        {items.map(d => (
          <li key={d.id}><button type="button" className={`nx-item${d.id === current ? ' is-on' : ''}`} onClick={() => onPick(d)}>
            <span className="nx-item__t"><i style={{ background: '#D4580F' }} />{d.title}</span><span className="nx-item__s">{decisionWhere(d)}</span><span className="nx-item__d">{d.detail}</span>
          </button></li>
        ))}
        {!items.length && <li className="nx-muted nx-pad">{empty}</li>}
      </ul>
      {items[0] && <p className="nx-rule">{plainNote(items[0].rule)}</p>}
    </section>
  )
}

/* ---------- Sight & curves ---------- */
export function SightPage() {
  const { roadId } = useParams()
  const R = useRoad(roadId)
  const L = R.road?.length_ft ?? 0
  const { st, set } = useStation(L)
  if (!R.road) return loading(R, 'sight')
  const rows: DiagramRow[] = [
    { key: 'pass', label: 'Painted passing zones', segs: (R.markings ?? []).flatMap(m => { const c = CENTRE.find(x => x[0] === m.type); return c ? [{ s0: m.ref.station_ft, s1: m.ref.station_end_ft ?? m.ref.station_ft, color: c[1], title: c[2] }] : [] }) },
    { key: 'psd', label: 'Passing sight distance', empty: 'being built' },
    { key: 'ssd', label: 'Stopping sight distance', empty: 'being built' },
    { key: 'curves', label: 'Curves', empty: 'being built' },
    { key: 'xings', label: 'Intersections', dots: (R.road.cross_streets ?? []).map(c => ({ s: c.station_ft, color: '#3D3D3A', title: c.name })) },
  ]
  const main = (
    <div className="nx-blank">
      <div>
        <EmptyState title="Sight distance and curve checks are being built">Next on this page, measured from the LiDAR ground and point cloud (March 2023, leaf-off and no crops):</EmptyState>
        <ul className="nx-todo">
          <li>Passing sight distance in each direction, against the painted zones (MUTCD 3B.02)</li>
          <li>Stopping sight distance over crests and around curves</li>
          <li>Curve radius and built superelevation, against posted speed and curve signs</li>
          <li>Intersection sight triangles at each stop approach, and what blocks them</li>
          <li>Overhead clearance: limbs and wires over the road</li>
        </ul>
      </div>
    </div>
  )
  return (
    <PageLayout header={hdr(R, 'sight')}
      diagram={<LineDiagram rows={rows} length={L} station={st} cross={R.road.cross_streets} onPick={s => set({ st: s })} legend={<>{CENTRE.map(c => <span key={c[0]}><i style={{ background: c[1] }} />{c[2]}</span>)}</>} />}
      main={main} track={<StationTrack road={R.road} station={st} onPick={s => set({ st: s })} marks={[]} onMark={() => {}} />} />
  )
}

/* ---------- Signs & markings ---------- */
export function SignsPage() {
  const { roadId } = useParams()
  const R = useRoad(roadId)
  const L = R.road?.length_ft ?? 0
  const { st, sel, item, set } = useStation(L)
  const [mode, setMode] = useState<'3d' | '2d'>('3d')
  const [photo, setPhoto] = useState(false)
  const [cls, setCls] = useState<Asset['class'] | 'all'>('all')
  const items = R.decisions.filter(d => d.kind === 'sign-low' || d.kind === 'faded-centre' || d.kind === 'check-measure')
  const selected = R.assets.find(a => a.id === sel)
  const current = items.find(d => d.id === item)
  const go = (s: number, patch: Record<string, string | null> = {}) => set({ st: s, ...patch })
  useStepKeys(d => go(Math.max(0, Math.min(L, st + 25 * d))))
  const counts = useMemo(() => { const m = new Map<Asset['class'], number>(); for (const a of R.assets) m.set(a.class, (m.get(a.class) ?? 0) + 1); return [...m.entries()].sort((a, b) => b[1] - a[1]) }, [R.assets])
  if (!R.road) return loading(R, 'signs')
  const low = new Set(items.filter(d => d.kind === 'sign-low').map(d => d.asset!))
  const shownAssets = cls === 'all' ? R.assets : R.assets.filter(a => a.class === cls)
  const rows: DiagramRow[] = [
    { key: 'signs', label: 'Signs', dots: assetDots(R.assets, ['sign'], low) },
    { key: 'poles', label: 'Utility poles', dots: assetDots(R.assets, ['utility_pole']) },
    { key: 'mail', label: 'Mailboxes', dots: assetDots(R.assets, ['mailbox']) },
    { key: 'drive', label: 'Driveways, turnouts', dots: assetDots(R.assets, ['driveway', 'turnout']) },
    { key: 'paint', label: 'Centre-line paint', segs: (R.markings ?? []).filter(m => m.type.startsWith('centre')).map(m => ({ s0: m.ref.station_ft, s1: m.ref.station_end_ft ?? m.ref.station_ft, color: noPaint(m) ? NO_PAINT : '#E8B10E', title: noPaint(m) ? 'Faded' : 'Paint found' })) },
  ]
  const main = (
    <div className="nx-view">
      <div className="nx-view__3d">
        <EngineerView table={R.table} sections={R.sections} markings={R.markings} surface={R.surface} assets={shownAssets} station={selected?.ref.station_ft ?? st} look="ahead" mode={mode}
          overlay="assets" selected={sel} onSelect={id => go(id ? R.assets.find(a => a.id === id)?.ref.station_ft ?? st : st, { sel: id, item: null })} profile={R.profile} scale lidar={R.lidar} />
        <div className="ev__bar">
          <div className="seg seg--float seg--tabs" role="group" aria-label="View">
            <button type="button" className="seg__btn" aria-pressed={mode === '3d'} onClick={() => setMode('3d')}>3D</button>
            <button type="button" className="seg__btn" aria-pressed={mode === '2d'} onClick={() => setMode('2d')}>Plan</button>
          </div>
          <div className="seg seg--float seg--view" role="group" aria-label="Layers"><PhotoButton on={photo} onClick={() => setPhoto(v => !v)} /></div>
        </div>
        {(selected || current) && (
          <div className="engineer__card nx-ecard">
            <EngineerCard qa={R.qa} asset={selected} decision={current} index={current ? items.indexOf(current) : undefined} count={items.length} names={R.names}
              route={routeAt(R.road, current?.station_ft ?? selected?.ref.station_ft ?? st)} onClose={() => set({ sel: null, item: null })}
              onStepAsset={d => { if (!selected) return; const same = shownAssets.filter(a => a.class === selected.class); const n = same[(same.indexOf(selected) + d + same.length) % same.length]; if (n) go(n.ref.station_ft, { sel: n.id }) }}
              onStepDecision={d => { const i = current ? items.indexOf(current) : -1; const n = items[(i + d + items.length) % items.length]; if (n) go(n.station_ft, { item: n.id, sel: n.asset ?? null }) }} />
          </div>
        )}
        {photo && <PhotoPeek stations={R.stations} station={selected?.ref.station_ft ?? st} asset={selected} onClose={() => setPhoto(false)} />}
      </div>
    </div>
  )
  const side = (
    <>
      <DecisionList title="Needs a look" items={items} current={item} onPick={d => go(d.station_ft, { item: d.id, sel: d.asset ?? null })} />
      <section className="nx-card nx-card--list">
        <div className="nx-card__head">
          <h2 className="nx-card__title">Inventory <span className="nx-muted">{shownAssets.length}</span></h2>
          <select className="nx-select" value={cls} onChange={e => setCls(e.target.value as Asset['class'] | 'all')} aria-label="Asset type">
            <option value="all">All types</option>
            {counts.map(([c, n]) => <option key={c} value={c}>{ASSET_CLASS[c].plural} ({n})</option>)}
          </select>
        </div>
        <ul className="nx-list">
          {[...shownAssets].sort((a, b) => a.ref.station_ft - b.ref.station_ft).map(a => (
            <li key={a.id}><button type="button" className={`nx-item nx-item--row${a.id === sel ? ' is-on' : ''}`} onClick={() => go(a.ref.station_ft, { sel: a.id, item: null })}>
              <span className="nx-item__t"><i style={{ background: ASSET_CLASS[a.class].color }} />{a.subclass ?? ASSET_CLASS[a.class].label}</span>
              <span className="nx-item__s">{sta(a.ref.station_ft)} {(a.ref.offset_ft ?? 0) < 0 ? 'LT' : 'RT'}</span>
            </button></li>
          ))}
        </ul>
      </section>
    </>
  )
  return (
    <PageLayout header={hdr(R, 'signs', searchRoad(R.road, R.assets, st, (s, id) => go(s, { sel: id ?? null })))}
      diagram={<LineDiagram rows={rows} length={L} station={selected?.ref.station_ft ?? st} cross={R.road.cross_streets} onPick={s => go(s, { sel: null, item: null })} />}
      main={main} side={side}
      track={<StationTrack road={R.road} station={selected?.ref.station_ft ?? st} onPick={s => go(s, { sel: null, item: null })} marks={items.map(d => ({ id: d.id, s: d.station_ft, title: d.title }))} current={item}
        onMark={id => { const d = items.find(x => x.id === id); if (d) go(d.station_ft, { item: d.id, sel: d.asset ?? null }) }} label="item" />} />
  )
}

/* ---------- Reports ---------- */
export function ReportsPage() {
  const { roadId } = useParams()
  const R = useRoad(roadId)
  const [about, setAbout] = useState(false)
  if (!R.road) return loading(R, 'reports')
  const road = R.road
  const files: [string, string][] = [
    [`${roadId}_data.zip`, 'Everything below, with a README'], ['assets.csv', 'Assets: position, size, IDOT route mile'], ['assets.geojson', 'Assets for GIS'], ['assets.gpkg', 'Assets, GeoPackage'],
    ['markings.geojson', 'Pavement markings for GIS'], ['profile.csv', 'Centre-line and ditch profile every 25 ft'], ['roughness.csv', 'IRI per lane, 100 ft and 0.1 mi'],
  ]
  return (
    <div className="app">
      {hdr(R, 'reports')}
      <main className="nx-over">
        <div className="nx-cards nx-cards--2">
          <section className="nx-card">
            <h2 className="nx-card__title">Download the data</h2>
            <ul className="nx-files">{files.map(([f, d]) => <li key={f}><a href={dataUrl(`roads/${roadId}/exports/${f}`)} download>{f}</a><span>{d}</span></li>)}</ul>
          </section>
          <section className="nx-card">
            <h2 className="nx-card__title">About this data</h2>
            <p className="nx-line">What was measured, how, and how far to trust it: survey {R.survey ?? 'date not recorded'}, stations, IDOT routes, markings check, LiDAR image and points.</p>
            <button type="button" className="btn" onClick={() => setAbout(true)}>Open</button>
            <h2 className="nx-card__title nx-gap">County standards</h2>
            <p className="nx-line">The limits every check uses (drop-off, slopes, overlay simulator).</p>
            <a className="btn" href={`#${BASE}/settings?road=${roadId}`}>Open settings</a>
          </section>
        </div>
      </main>
      {about && <AboutData road={{ name: road.name, length_ft: road.length_ft, county: R.manifest.status === 'ready' ? R.manifest.data.county.name : undefined, origin: (road.station_origin as string | undefined)?.replace(/ \(.*\)$/, ''), routes: road.agency_segments }}
        stops={R.stations.length} assets={R.assets.length} markingsCheck={R.markingsCheck} download={dataUrl(`roads/${roadId}/exports/${roadId}_data.zip`)}
        lidar={{ image: !!R.lidar.image, points: !!R.lidar.points }} datum={R.datum} onClose={() => setAbout(false)} />}
    </div>
  )
}

/* ---------- County standards ---------- */
export function SettingsPage() {
  const [p] = useSearchParams()
  const R = useRoad(p.get('road') ?? undefined)
  const { s, set, changed } = useStandards()
  const groups = [...new Set(FIELDS.map(f => f.group))]
  return (
    <div className="app">
      <NextHeader manifest={R.manifest.status === 'ready' ? R.manifest.data : undefined} page="settings" />
      <main className="nx-over">
        <div className="nx-settings">
          <div className="nx-card__head"><h1 className="county__title">County standards</h1>
            <div style={{ display: 'flex', gap: 8 }}>{p.get('road') && <a className="btn" href={pageHref(p.get('road')!, 'explore')}>Back to the road</a>}<button type="button" className="btn" onClick={() => set(null)}>Reset to typical values</button></div></div>
          <p className="nx-line">Every check reads its limit from here. Until Boone County's values are entered, these are typical national values, and each says where it comes from. Saved in this browser for now.</p>
          {groups.map(g => (
            <section key={g} className="nx-card">
              <h2 className="nx-card__title">{g}</h2>
              <div className="nx-form">
                {FIELDS.filter(f => f.group === g).map(f => (
                  <label key={f.key} className="nx-row">
                    <span className="nx-row__l">{f.label}<em>{changed(f.key) ? `County value (typical: ${DEFAULTS[f.key]})` : f.source}</em></span>
                    <span className="nx-row__v"><input type="number" step={f.step} min={0} value={s[f.key]} onChange={e => { const v = Number(e.target.value); if (Number.isFinite(v)) set({ [f.key]: v }) }} />{f.unit}</span>
                  </label>
                ))}
              </div>
            </section>
          ))}
        </div>
      </main>
    </div>
  )
}
