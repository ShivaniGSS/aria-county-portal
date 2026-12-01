import { useEffect, useRef } from 'react'
import * as maplibregl from 'maplibre-gl'
import type { GeoJSONSource, Map as MLMap, MapLayerMouseEvent, MapMouseEvent } from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import './worker'
import type { Asset, ContourLine, PhotoStation, RoadRecord } from '../contract'
import { ASSET_CLASS } from '../data/assetClasses'
import { trust } from '../data/format'

const BASEMAP = 'https://services.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}'
const EMPTY: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: [] }

interface Props {
  road?: RoadRecord
  stations?: PhotoStation[]
  assets?: Asset[]
  here?: [number, number]          // lon, lat of the current station
  selected?: string | null
  onSelect: (id: string | null) => void
  onPickStation: (stationFt: number) => void
  contours?: ContourLine[]                  // drawn when given
  roughness?: GeoJSON.FeatureCollection     // lane segments with properties lane, color, dashed
  markings?: GeoJSON.FeatureCollection      // painted lines with properties color, style (solid | dashed | none), tip
}

function assetFeatures(assets: Asset[]): GeoJSON.FeatureCollection {
  return {
    type: 'FeatureCollection',
    features: assets.filter(a => a.geometry?.type === 'Point').map(a => ({
      type: 'Feature', id: a.id,
      geometry: a.geometry as GeoJSON.Point,
      properties: { id: a.id, color: ASSET_CLASS[a.class].color, trust: trust(a.quality), unc: a.quality.position?.value ?? 0 },
    })),
  }
}

/** The engineer's map: road, photo stations and assets. Unreviewed assets are hollow rings; confirmed ones are filled. */
export function RoadMap({ road, stations, assets, here, selected, onSelect, onPickStation, contours, roughness, markings }: Props) {
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<MLMap | null>(null)
  const ready = useRef(false)
  const queue = useRef<(() => void)[]>([])
  const whenReady = (f: () => void) => { if (ready.current) f(); else queue.current.push(f) }
  const latest = useRef({ onSelect, onPickStation, stations, assets })
  latest.current = { onSelect, onPickStation, stations, assets }

  useEffect(() => {
    if (!el.current) return
    const m = new maplibregl.Map({
      container: el.current,
      style: {
        version: 8,
        sources: { base: { type: 'raster', tiles: [BASEMAP], tileSize: 256, maxzoom: 16, attribution: 'Esri, HERE, Garmin, © OpenStreetMap contributors' } },
        layers: [{ id: 'base', type: 'raster', source: 'base' }],
      },
      center: [-88.8, 42.47], zoom: 12, attributionControl: { compact: true },
    })
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right')
    m.addControl(new maplibregl.ScaleControl({ unit: 'imperial' }), 'bottom-left')
    m.on('load', () => {
      m.addSource('road', { type: 'geojson', data: EMPTY })
      m.addSource('stations', { type: 'geojson', data: EMPTY })
      m.addSource('assets', { type: 'geojson', data: EMPTY })
      m.addSource('here', { type: 'geojson', data: EMPTY })
      m.addSource('contours', { type: 'geojson', data: EMPTY })
      m.addSource('iri', { type: 'geojson', data: EMPTY })
      m.addSource('markings', { type: 'geojson', data: EMPTY })
      // contours sit under the road: 1 ft lines, every 5th heavier (index); the elevation shows on hover
      m.addLayer({ id: 'contours', type: 'line', source: 'contours', minzoom: 14,
        paint: { 'line-color': '#8A6F47', 'line-opacity': ['case', ['get', 'index'], 0.75, 0.35], 'line-width': ['case', ['get', 'index'], 1.2, 0.6] } })
      m.addLayer({ id: 'road-casing', type: 'line', source: 'road', paint: { 'line-color': '#FFFFFF', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 5, 18, 22] }, layout: { 'line-cap': 'round', 'line-join': 'round' } })
      m.addLayer({ id: 'road', type: 'line', source: 'road', paint: { 'line-color': '#9A9A94', 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 2, 18, 14] }, layout: { 'line-cap': 'round', 'line-join': 'round' } })
      // roughness: each lane drawn on its own side of the centre line (the line runs up-station, so right = positive offset)
      const laneOffset = (sign: number) => ['interpolate', ['exponential', 2], ['zoom'], 14, sign * 2, 18, sign * 6, 20, sign * 24]
      for (const lane of ['L', 'R'] as const) {
        m.addLayer({ id: `iri-${lane}`, type: 'line', source: 'iri', filter: ['==', ['get', 'lane'], lane],
          layout: { 'line-cap': 'butt' },
          paint: { 'line-color': ['get', 'color'], 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 2, 18, 6], 'line-offset': laneOffset(lane === 'R' ? 1 : -1) as never,
            'line-opacity': ['case', ['get', 'dashed'], 0.55, 1] } })
      }
      // pavement markings at their measured positions (they sit about 10 ft apart, so they separate from zoom 17)
      const paintWidth = ['interpolate', ['linear'], ['zoom'], 15, 1, 18, 2, 20, 4]
      m.addLayer({ id: 'markings-casing', type: 'line', source: 'markings', minzoom: 15, filter: ['!=', ['get', 'style'], 'none'],
        paint: { 'line-color': '#3D3D3A', 'line-width': ['interpolate', ['linear'], ['zoom'], 15, 2, 18, 3.5, 20, 6] as never, 'line-opacity': 0.55 } })
      m.addLayer({ id: 'markings-solid', type: 'line', source: 'markings', minzoom: 15, filter: ['==', ['get', 'style'], 'solid'],
        paint: { 'line-color': ['get', 'color'], 'line-width': paintWidth as never } })
      m.addLayer({ id: 'markings-dashed', type: 'line', source: 'markings', minzoom: 15, filter: ['==', ['get', 'style'], 'dashed'],
        paint: { 'line-color': ['get', 'color'], 'line-width': paintWidth as never, 'line-dasharray': [2, 2] } })
      m.addLayer({ id: 'markings-none', type: 'line', source: 'markings', minzoom: 15, filter: ['==', ['get', 'style'], 'none'],
        layout: { 'line-cap': 'round' },
        paint: { 'line-color': ['get', 'color'], 'line-width': paintWidth as never, 'line-dasharray': [0.2, 2] } })
      m.addLayer({ id: 'stations', type: 'circle', source: 'stations', minzoom: 15, paint: { 'circle-radius': 2.5, 'circle-color': '#737373' } })
      m.addLayer({ id: 'asset-unc', type: 'circle', source: 'assets', minzoom: 17,
        paint: { 'circle-radius': ['interpolate', ['exponential', 2], ['zoom'], 17, ['*', ['get', 'unc'], 0.42], 20, ['*', ['get', 'unc'], 3.4]], 'circle-color': ['get', 'color'], 'circle-opacity': 0.08, 'circle-stroke-width': 0 } })
      m.addLayer({ id: 'assets', type: 'circle', source: 'assets',
        paint: {
          'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 2.5, 16, 5, 19, 8],
          'circle-color': ['case', ['==', ['get', 'trust'], 'confirmed'], ['get', 'color'], '#FFFFFF'],
          'circle-stroke-color': ['get', 'color'],
          'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 12, 1.2, 16, 2],
        } })
      m.addLayer({ id: 'asset-sel', type: 'circle', source: 'assets', filter: ['==', ['get', 'id'], ''],
        paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 7, 16, 10, 19, 14], 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': '#0A66FF', 'circle-stroke-width': 2.5 } })
      m.addLayer({ id: 'here', type: 'circle', source: 'here', paint: { 'circle-radius': 7, 'circle-color': '#0A66FF', 'circle-stroke-color': '#FFFFFF', 'circle-stroke-width': 2.5 } })
      m.on('click', 'assets', (e: MapLayerMouseEvent) => { const id = e.features?.[0]?.properties?.id; if (id) latest.current.onSelect(String(id)) })
      m.on('click', (e: MapMouseEvent) => {
        if (m.queryRenderedFeatures(e.point, { layers: ['assets'] }).length) return
        const near = m.queryRenderedFeatures([[e.point.x - 6, e.point.y - 6], [e.point.x + 6, e.point.y + 6]], { layers: ['road'] })
        if (!near.length) { latest.current.onSelect(null); return }
        const s = latest.current.stations
        if (!s?.length) return
        let best = s[0]!, bd = Infinity
        for (const p of s) {
          const c = (p.geometry as GeoJSON.Point).coordinates as [number, number]
          const d = (c[0] - e.lngLat.lng) ** 2 + (c[1] - e.lngLat.lat) ** 2
          if (d < bd) { bd = d; best = p }
        }
        latest.current.onPickStation(best.ref.station_ft)
      })
      const tip = new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: 'maptip' })
      m.on('mousemove', 'contours', e => { const z = e.features?.[0]?.properties?.z_ft; if (z != null) tip.setLngLat(e.lngLat).setText(`${z} ft`).addTo(m) })
      m.on('mouseleave', 'contours', () => tip.remove())
      for (const l of ['iri-L', 'iri-R', 'markings-solid', 'markings-dashed', 'markings-none']) {
        m.on('mousemove', l, e => { const t = e.features?.[0]?.properties?.tip; if (t) tip.setLngLat(e.lngLat).setText(String(t)).addTo(m) })
        m.on('mouseleave', l, () => tip.remove())
      }
      for (const l of ['assets', 'road']) {
        m.on('mouseenter', l, () => { m.getCanvas().style.cursor = 'pointer' })
        m.on('mouseleave', l, () => { m.getCanvas().style.cursor = '' })
      }
      ready.current = true
      queue.current.splice(0).forEach(f => f())
    })
    map.current = m
    return () => { m.remove(); map.current = null; ready.current = false; queue.current = [] }
  }, [])

  // data → sources (waits for the style to load)
  useEffect(() => {
    const m = map.current
    if (!m) return
    const apply = () => {
      if (road) {
        ;(m.getSource('road') as GeoJSONSource).setData({ type: 'Feature', geometry: road.geometry as GeoJSON.LineString, properties: {} })
        const c = (road.geometry as GeoJSON.LineString).coordinates as [number, number][]
        const b = c.reduce((bb, p) => bb.extend(p), new maplibregl.LngLatBounds(c[0], c[0]))
        if (!here) m.fitBounds(b, { padding: 40, duration: 0 })
      }
      if (stations) (m.getSource('stations') as GeoJSONSource).setData({ type: 'FeatureCollection', features: stations.map(s => ({ type: 'Feature', geometry: s.geometry as GeoJSON.Point, properties: {} })) })
      ;(m.getSource('assets') as GeoJSONSource).setData(assets ? assetFeatures(assets) : EMPTY)
    }
    whenReady(apply)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [road, stations, assets])

  useEffect(() => {
    const m = map.current
    if (!m) return
    whenReady(() => {
      ;(m.getSource('contours') as GeoJSONSource).setData(contours
        ? { type: 'FeatureCollection', features: contours.map(c => ({ type: 'Feature', geometry: c.geometry as GeoJSON.LineString, properties: { z_ft: c.z_ft, index: !!c.index } })) }
        : EMPTY)
      ;(m.getSource('iri') as GeoJSONSource).setData(roughness ?? EMPTY)
      ;(m.getSource('markings') as GeoJSONSource).setData(markings ?? EMPTY)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contours, roughness, markings])

  useEffect(() => {
    const m = map.current
    if (!m) return
    const apply = () => {
      ;(m.getSource('here') as GeoJSONSource).setData(here ? { type: 'Feature', geometry: { type: 'Point', coordinates: here }, properties: {} } : EMPTY)
      m.setFilter('asset-sel', ['==', ['get', 'id'], selected ?? ''])
      const a = selected ? latest.current.assets?.find(x => x.id === selected) : undefined
      const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
      if (a?.geometry?.type === 'Point') m.easeTo({ center: a.geometry.coordinates as [number, number], zoom: Math.max(m.getZoom(), 17.5), duration: reduce ? 0 : 500 })
      else if (here && !m.getBounds().contains(here)) m.easeTo({ center: here, zoom: Math.max(m.getZoom(), 16), duration: reduce ? 0 : 400 })
    }
    whenReady(apply)
  }, [here, selected])

  return <div ref={el} className="roadmap" role="region" aria-label="Map of the road and its assets" />
}
