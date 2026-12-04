import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import * as maplibregl from 'maplibre-gl'
import type { GeoJSONSource } from 'maplibre-gl'
import '../map/worker'
import 'maplibre-gl/dist/maplibre-gl.css'
import type { ManifestRoad } from '../contract'
import { decisionWhere, findDecisions, type Decision } from '../data/decisions'
import { miles } from '../data/format'
import { dataUrl, useDataset, useManifest } from '../data/source'
import { northSvg } from '../ui/NorthArrow'
import { Header } from '../shell/Header'
import { isQA } from '../state/qa'
import { EmptyState, Skeleton } from '../ui/States'

const BASEMAP = 'https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}'
// IDOT Condition Rating Survey bands (1-9)
const CRS_BANDS = [
  { label: 'Excellent', range: '7.6–9', color: '#2F8F5B', min: 7.6 }, { label: 'Good', range: '6.1–7.5', color: '#7DB46C', min: 6.1 },
  { label: 'Fair', range: '4.6–6.0', color: '#E3B341', min: 4.6 }, { label: 'Poor', range: '1–4.5', color: '#E07A2E', min: 0 },
]

/** The decisions for one road: loads what the rules need. */
function useRoadDecisions(manifest: ReturnType<typeof useManifest>, id?: string): Decision[] | undefined {
  const a = useDataset(manifest, id, 'assets'), m = useDataset(manifest, id, 'markings'), r = useDataset(manifest, id, 'roughness'), p = useDataset(manifest, id, 'profile')
  return useMemo(() => {
    if ([a, m, r, p].some(x => x.status === 'loading')) return undefined
    const qa = isQA()
    return findDecisions({ assets: a.status === 'ready' ? a.data.records : [], markings: m.status === 'ready' ? m.data.records : [],
      roughness: r.status === 'ready' ? r.data.records : [], profile: p.status === 'ready' ? p.data.records : [] }).filter(d => qa || d.audience === 'portal')
  }, [a, m, r, p])
}

function CountyMap({ roads, onOpen }: { roads: ManifestRoad[]; onOpen: (id: string) => void }) {
  const el = useRef<HTMLDivElement>(null)
  const latest = useRef({ roads, onOpen })
  latest.current = { roads, onOpen }
  useEffect(() => {
    if (!el.current) return
    const m = new maplibregl.Map({
      container: el.current, attributionControl: { compact: true }, center: [-88.83, 42.32], zoom: 9.6,
      style: { version: 8, sources: { base: { type: 'raster', tiles: [BASEMAP], tileSize: 256, maxzoom: 16, attribution: 'Esri, HERE, Garmin, © OpenStreetMap contributors · roads: IDOT' } }, layers: [{ id: 'base', type: 'raster', source: 'base' }] },
    })
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right')
    // north stays up, so the arrow is always true
    m.dragRotate.disable(); m.touchZoomRotate.disableRotation(); m.keyboard.disableRotation()
    m.addControl({ onAdd: () => { const d = document.createElement('div'); d.className = 'maplibregl-ctrl north north--map'; d.innerHTML = northSvg(0, 36); d.setAttribute('role', 'img'); d.setAttribute('aria-label', 'North arrow: north is up'); return d }, onRemove: () => undefined }, 'bottom-right')
    m.on('load', async () => {
      const gj = await (await fetch(dataUrl('county_roads.geojson'))).json()
      m.addSource('county', { type: 'geojson', data: gj })
      const colour: maplibregl.ExpressionSpecification = ['case', ['==', ['get', 'crs'], null], '#B5B5AE',
        ...CRS_BANDS.slice(0, 3).flatMap(b => [['>=', ['get', 'crs'], b.min], b.color]) as never[], CRS_BANDS[3]!.color]
      m.addLayer({ id: 'county', type: 'line', source: 'county', filter: ['!', ['get', 'portal']], paint: { 'line-color': colour, 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1.2, 13, 3] } })
      m.addLayer({ id: 'portal-casing', type: 'line', source: 'county', filter: ['get', 'portal'], paint: { 'line-color': '#FFFFFF', 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 7, 13, 12] } })
      m.addLayer({ id: 'portal', type: 'line', source: 'county', filter: ['get', 'portal'], paint: { 'line-color': '#0A66FF', 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 3.5, 13, 7] } })
      m.on('click', 'portal', () => { const r = latest.current.roads[0]; if (r) latest.current.onOpen(r.id) })
      m.on('mouseenter', 'portal', () => { m.getCanvas().style.cursor = 'pointer' })
      m.on('mouseleave', 'portal', () => { m.getCanvas().style.cursor = '' })
      ;(m.getSource('county') as GeoJSONSource).setData(gj)
    })
    return () => m.remove()
  }, [])
  return <div ref={el} className="county__map" role="region" aria-label="Boone County roads coloured by IDOT condition rating" />
}

/** Step 1 of the journey: the county map and a short queue of what needs a decision; opening a road lands on its first item. */
export function RoadsPage({ base = '' }: { base?: string } = {}) {
  const m = useManifest()
  const nav = useNavigate()
  const roads = m.status === 'ready' ? m.data.roads : []
  const first = roads[0]
  const decisions = useRoadDecisions(m, first?.id)
  const [all, setAll] = useState(false)
  const open = (id: string, d?: Decision) => nav(`${base}/road/${id}${d ? `?st=${Math.round(d.station_ft)}${d.asset ? `&sel=${encodeURIComponent(d.asset)}` : ''}&dec=${encodeURIComponent(d.id)}` : ''}`)
  const groups = useMemo(() => {
    const g = new Map<string, number>()
    for (const d of decisions ?? []) g.set(d.title, (g.get(d.title) ?? 0) + 1)
    return [...g.entries()]
  }, [decisions])
  const shown = all ? decisions ?? [] : (decisions ?? []).slice(0, 8)
  return (
    <div className="app">
      <Header base={base} manifest={m.status === 'ready' ? m.data : undefined} context={m.status === 'ready' ? `${m.data.county.name} highways` : ''} />
      <main className="county">
        <section className="county__queue" aria-label="Needs a decision">
          <div>
            <h1 className="county__title">Needs a decision</h1>
            <p className="county__sub">{decisions ? `${decisions.length} items on ${roads.length} road${roads.length === 1 ? '' : 's'}` : ' '}</p>
            {groups.length > 0 && <p className="county__groups">{groups.map(([t, n]) => `${n} ${t.toLowerCase()}`).join(' · ')}</p>}
          </div>
          {m.status === 'loading' && <Skeleton h={18} />}
          {m.status === 'error' && <EmptyState title="The data index could not be loaded">{m.error}</EmptyState>}
          <ul className="county__list">
            {first && shown.map((d, i) => (
              <li key={d.id}>
                <button type="button" className={`county__item${i === 0 ? ' is-first' : ''}`} onClick={() => open(first.id, d)}>
                  <span className="county__item-t">{d.title}</span><span className="county__item-s">{decisionWhere(d)}</span>
                  <span className="county__item-d">{first.name} · {d.detail}</span>
                </button>
              </li>
            ))}
          </ul>
          {decisions && decisions.length > 8 && <button type="button" className="linkish" onClick={() => setAll(a => !a)}>{all ? 'Show fewer' : `Show all ${decisions.length}`}</button>}
        </section>
        <section className="county__right" aria-label="County map">
          {roads.length > 0 && <CountyMap roads={roads} onOpen={id => open(id, decisions?.[0])} />}
          <div className="county__head card">
            <strong>{m.status === 'ready' ? m.data.county.name : ''} roads</strong>
            <span>Coloured by IDOT condition rating (CRS) where rated.</span>
          </div>
          {first && (
            <div className="county__road card">
              <strong>{first.name}</strong>
              <span>{first.length_ft ? miles(first.length_ft) : ''} · surveyed · {decisions ? `${decisions.length} items need a decision` : '…'}</span>
              <div className="county__road-acts">
                <button type="button" className="btn btn--primary" onClick={() => open(first.id, decisions?.[0])}>Open at first item</button>
                <Link to={`/road/${first.id}`}>Open at 0+00</Link>
              </div>
            </div>
          )}
          <div className="county__legend card">
            {CRS_BANDS.map(b => <span key={b.label}><i style={{ background: b.color }} />{b.label} {b.range}</span>)}
            <span><i style={{ background: '#B5B5AE' }} />Not rated</span>
            <span><i style={{ background: '#0A66FF' }} />Surveyed</span>
          </div>
        </section>
      </main>
    </div>
  )
}
