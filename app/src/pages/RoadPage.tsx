import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { ChevronDown, ChevronUp, Maximize2, Minimize2 } from 'lucide-react'
import type { Asset, Marking, Roughness, Section } from '../contract'
import type { SightRecord } from '../next/places'
import { ASSET_CLASS } from '../data/assetClasses'
import { decisionWhere, findDecisions, type Decision } from '../data/decisions'
import { parseSta, sta } from '../data/format'
import { parseRouteMile, routeAt, routeLabel } from '../data/route'
import { NO_PAINT, PAINT, noPaint } from '../data/markings'
import { IRI_BANDS, IRI_UNRELIABLE } from '../data/roughness'
import { dataUrl, useDataset, useManifest } from '../data/source'
import { measureSection, ProfileDrawer, RutsDrawer, SectionCard, StripSheet, useSheets } from '../engineer/Drawers'
import { EngineerView, type Measure, type Mode, type Overlay } from '../engineer/EngineerView'
import { sideNames } from '../engineer/naming'
import { useLidarTiles } from '../engineer/lidar'
import { PlanView } from '../engineer/PlanView'
import { EngineerCard } from './EngineerCard'
import type { StationTable } from '../map/along'
import { Header } from '../shell/Header'
import { AboutData } from '../shell/AboutData'
import { useView } from '../state/view'
import { isQA } from '../state/qa'
import { EmptyState } from '../ui/States'
import { PhotoPane } from './PhotoPane'
import { DistressList } from '../next/pages/v2/pavement/DistressList'
import { LayerCardView } from '../next/layers/LayerCard'
import { crackStretch, seenText, spotStretch } from '../next/layers/pavement'
import { Movable } from '../ui/Movable'
import { Popover } from '../ui/Popover'
import type { Draw, Layer, LayerCtx } from '../next/layers/types'
import { TrackChart } from '../next/TrackChart'

/** layer chips shown before the rest go under More */
const CHIPS = 4

type Cls = Asset['class']
const OVERLAY_FOR: Record<Decision['kind'], Overlay> = { 'sign-low': 'assets', 'check-measure': 'assets', 'faded-centre': 'assets', rough: 'pavement', 'ditch-low': 'plan', sight: 'plan', 'edge-step': 'section', overhead: 'assets',
  bump: 'pavement', distress: 'pavement', 'sign-offset': 'assets', crash: 'plan', 'clear-zone': 'section', paint: 'plan' }

type Items = (d: { decisions: Decision[]; roughness?: Roughness[]; sections?: Section[]; sight?: SightRecord[]; assets?: Asset[]; cross?: { name: string; station_ft: number }[]; names: ReturnType<typeof sideNames> }) => Decision[]

/** `header` and `overlays` let another shell host this page (the multi-page portal); `items` replaces the decision
 *  queue on the track with a short list (the Overview's places). Without them it is the road page as before. */
type Chart = (p: { length: number; station: number; pick: (s: number) => void }) => ReactNode
type Tools = (p: { overlay: Overlay; cut: number | null; station: number }) => ReactNode

/** A page of the multi-page portal can also open on its own tool (`start`) and draw its own measure along the station
 *  track (`chart`, in station units; see next/TrackChart), named under the station by `chartLabel`. */
export function RoadPage({ header, overlays, items, noun = 'decision', start, chart, chartLabel, tools, layers }: {
  header?: (h: { onSearch: (q: string) => string | null }) => ReactNode; overlays?: Overlay[]; items?: Items; noun?: string
  start?: { overlay?: Overlay; mode?: Mode }; chart?: Chart; chartLabel?: string
  /** a page's own small action inside the engineer's view (the Roadside overlay simulator), told the tool and the cut */
  tools?: Tools
  /** layered tools (Explore): each tool's layer chips and the data they read. The layers on then draw on the view,
   *  fill the station track, give the places Next steps through and the card; ?tool= and ?layer= keep the choice. */
  layers?: { tools: Partial<Record<Overlay, Layer[]>>; ctx?: LayerCtx }
} = {}) {
  const { roadId } = useParams()
  const manifest = useManifest()
  const roadDs = useDataset(manifest, roadId, 'road')
  const photoDs = useDataset(manifest, roadId, 'photo_stations')
  const assetDs = useDataset(manifest, roadId, 'assets')
  const sectionDs = useDataset(manifest, roadId, 'sections')
  const markDs = useDataset(manifest, roadId, 'markings')
  const roughDs = useDataset(manifest, roadId, 'roughness')
  const profileDs = useDataset(manifest, roadId, 'profile')
  const sightDs = useDataset(manifest, roadId, 'sight')
  const distressDs = useDataset(manifest, roadId, 'distresses')
  const { st, sel, look, set } = useView()
  const [params, setParams] = useSearchParams()
  const [hidden, setHidden] = useState<Set<Cls>>(new Set())
  const toolParam = params.get('tool') as Overlay | null
  const [overlay, setOverlay] = useState<Overlay>((layers && toolParam && layers.tools[toolParam] ? toolParam : null) ?? start?.overlay ?? 'assets')
  const [mode, setMode] = useState<Mode>(start?.mode ?? '3d')
  const [focus, setFocus] = useState<'photo' | 'eng' | null>(null)
  const [outline, setOutline] = useState(false)
  const [keyOpen, setKeyOpen] = useState(false)
  const [measure, setMeasure] = useState<Measure>('off')
  // the Profile panel under the plan: closed unless the engineer opens it, and remembered (per browser)
  const [drawer, setDrawerState] = useState(() => { try { return localStorage.getItem('aria.profile') === 'open' } catch { return false } })
  const setDrawer = (v: boolean) => { setDrawerState(v); try { localStorage.setItem('aria.profile', v ? 'open' : 'closed') } catch { /* private window */ } }
  const [pave, setPave] = useState<'ruts' | 'distresses'>('ruts')   // Distresses appears once a distress survey exists
  const [cut, setCut] = useState<number | null>(null)
  const [secOpen, setSecOpen] = useState(true)
  const [sheet, setSheet] = useState<number | null>(null)
  const [dec, setDec] = useState<string | null>(null)
  const [picked, setPicked] = useState<Decision | undefined>()
  const [scale, setScale] = useState(true)
  const [secCard, setSecCard] = useState<'open' | 'min' | 'closed'>('open')   // the 3D section numbers: open, folded to its title, or put away
  const [about, setAbout] = useState(false)
  const contourDs = useDataset(manifest, roadId, 'contours')
  const lidar = useLidarTiles(useDataset(manifest, roadId, 'pointcloud'))
  const [points, setPoints] = useState(false)
  // vertical scale of the 3D view: true scale unless chosen, and back to true scale whenever the 3D view is left
  const [exag, setExag] = useState(1)
  useEffect(() => { if (mode !== '3d') setExag(1) }, [mode])
  const available = manifest.status === 'ready' ? manifest.data.roads.find(r => r.id === roadId)?.datasets : undefined

  const road = roadDs.status === 'ready' ? roadDs.data.records?.[0] : undefined
  const stations = useMemo(() => (photoDs.status === 'ready' ? [...(photoDs.data.records ?? [])].sort((a, b) => a.ref.station_ft - b.ref.station_ft) : []), [photoDs])
  const records = useMemo(() => (assetDs.status === 'ready' ? assetDs.data.records ?? [] : []), [assetDs])
  // rejected records stay in the data (with the reason) but are not drawn or counted
  const allAssets = useMemo(() => records.filter(a => a.quality.review !== 'rejected'), [records])
  const rejected = records.length - allAssets.length
  const assets = useMemo(() => allAssets.filter(a => !hidden.has(a.class)), [allAssets, hidden])
  const selected = records.find(a => a.id === sel)
  const sections = sectionDs.status === 'ready' ? sectionDs.data.records : undefined
  const roughness = roughDs.status === 'ready' ? roughDs.data.records : undefined
  const markings = markDs.status === 'ready' ? markDs.data.records : undefined
  const profile = profileDs.status === 'ready' ? profileDs.data.records : undefined
  const contours = contourDs.status === 'ready' ? contourDs.data.records : undefined
  const qa = useMemo(() => isQA(), [])
  const allDecisions = useMemo(() => findDecisions({ assets: allAssets, markings, roughness, profile }).filter(d => qa || d.audience === 'portal'), [allAssets, markings, roughness, profile, qa])
  const names = useMemo(() => sideNames(road?.stations as StationTable | undefined), [road])
  // what the track numbers and steps through: every decision, or the host's short list
  const sight = sightDs.status === 'ready' ? (sightDs.data.records as unknown as SightRecord[]) : undefined
  const decisions = useMemo(() => (items ? items({ decisions: allDecisions, roughness, sections, sight, assets: allAssets, cross: road?.cross_streets, names }) : allDecisions), [items, allDecisions, roughness, sections, sight, allAssets, road, names])
  const sheets = useSheets(road?.length_ft)

  // layered tools: the chips of the tool that's on, the one or two layers picked (the first is the default)
  const lctx = layers?.ctx
  // the ditch low spots of Safety › Low spots, as the strip sheet's marks (its own ditch-low rule is QA only)
  const lowSpots = useMemo<Decision[]>(() => (lctx?.drainage ?? []).filter(d => d.kind === 'low_point').map(d => {
    const left = (d.ref.offset_ft ?? 0) < 0, dep = (d.depth_ft as { value?: number } | undefined)?.value
    return { id: `ditch-${left ? 'left' : 'right'}-${Math.round(d.ref.station_ft)}`, kind: 'ditch-low', audience: 'portal', station_ft: d.ref.station_ft,
      title: `Low spot${typeof dep === 'number' ? `, ${dep.toFixed(1)} ft deep` : ''}`, detail: `${left ? names.ditchL : names.ditchR} ditch · transverse flow`,
      rule: 'how much water the ditch holds before it spills either way (LiDAR ditch bottoms every 25 ft)' }
  }), [lctx?.drainage, names])
  const toolLayers = useMemo(() => layers?.tools[overlay] ?? [], [layers, overlay])
  const layerParam = params.get('layer')
  const activeKeys = useMemo(() => {
    const want = (layerParam ?? '').split(',').filter(k => toolLayers.some(l => l.key === k && !l.missing))
    return want.length ? want.slice(0, 2) : toolLayers[0] ? [toolLayers[0].key] : []
  }, [layerParam, toolLayers])
  const active = useMemo(() => activeKeys.map(k => toolLayers.find(l => l.key === k)!).filter(Boolean), [activeKeys, toolLayers])
  const heads = useMemo(() => (lctx ? new Map(toolLayers.map(l => [l.key, l.headline?.(lctx) ?? null])) : new Map()), [lctx, toolLayers])
  const layerDraw = useMemo<Draw | undefined>(() => {
    if (!lctx || !active.length) return undefined
    const ds = active.map(l => l.draw?.(lctx)).filter((d): d is Draw => !!d)
    if (!ds.length) return undefined
    return { veil: ds.some(d => d.veil), bands: ds.flatMap(d => d.bands ?? []), lines: ds.flatMap(d => d.lines ?? []), dots: ds.flatMap(d => d.dots ?? []),
      arrows: ds.flatMap(d => d.arrows ?? []), labels: ds.flatMap(d => d.labels ?? []), rail: ds.find(d => d.rail)?.rail }
  }, [lctx, active])
  const layerPlaces = useMemo(() => {
    if (!lctx) return []
    const seen = new Set<string>()
    return active.flatMap(l => l.places(lctx)).filter(d => (seen.has(d.id) ? false : (seen.add(d.id), true))).sort((a, b) => a.station_ft - b.station_ft)
  }, [lctx, active])
  const [layerCard, setLayerCard] = useState(true)
  useEffect(() => setLayerCard(true), [activeKeys.join(), overlay])
  const pickTool = (o: Overlay) => {
    setOverlay(o)
    if (layers) { setDec(null); setParams(prev => { const n = new URLSearchParams(prev); n.set('tool', o); n.delete('layer'); n.delete('dec'); n.delete('list'); return n }, { replace: true }) }
  }
  const pickLayer = (k: string, add: boolean) => {
    const next = add ? (activeKeys.includes(k) ? (activeKeys.length > 1 ? activeKeys.filter(x => x !== k) : activeKeys) : [activeKeys[0]!, k].filter(Boolean).slice(0, 2)) : [k]
    setDec(null)
    setParams(prev => { const n = new URLSearchParams(prev); n.set('tool', overlay); n.set('layer', next.join(',')); n.delete('dec'); n.delete('list'); return n }, { replace: true })
  }
  const layerClasses = layers && overlay === 'assets' && active.length ? active.flatMap(l => l.classes ?? []) : null
  const queue = layers ? layerPlaces : decisions
  const current = queue.find(d => d.id === dec) ?? (layers ? allDecisions.find(d => d.id === dec) : undefined)
  // what the view draws: the Assets tool shows its layers' kinds of asset; with layers on, the other tools show none
  const shown = useMemo(() => (layerClasses ? allAssets.filter(a => layerClasses.includes(a.class)) : layers && overlay !== 'assets' ? [] : assets), [layerClasses?.join(), allAssets, assets, layers, overlay])
  // opening a tool from the Road page (no station in the link): its first layer's own starting place
  useEffect(() => {
    if (!lctx || st != null || params.get('dec') || params.get('sel')) return
    const s0 = active[0] ? active[0].start?.(lctx) ?? active[0].places(lctx)[0]?.station_ft : undefined
    if (s0 != null) set({ st: s0 })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lctx, overlay])

  const markSummary = useMemo(() => {
    if (!markings) return undefined
    // road length covered (a double line is two records over the same stations, so ranges are merged, not summed)
    const len = (f: (m: Marking) => boolean) => {
      const r = markings.filter(f).map(m => [m.ref.station_ft, m.ref.station_end_ft ?? m.ref.station_ft] as const).sort((a, b) => a[0] - b[0])
      if (!r.length) return 0
      let total = 0, [a, b] = r[0]!
      for (const [s, e] of r.slice(1)) { if (s > b) { total += b - a; a = s; b = e } else b = Math.max(b, e) }
      return Math.round(total + b - a)
    }
    return { worn: len(noPaint), typed: len(m => m.type.startsWith('centre_')) }
  }, [markings])
  const counts = useMemo(() => {
    const m = new Map<Cls, number>()
    for (const a of allAssets) m.set(a.class, (m.get(a.class) ?? 0) + 1)
    return [...m.entries()].sort((a, b) => b[1] - a[1])
  }, [allAssets])
  const reviewed = allAssets.filter(a => a.quality.review !== 'unreviewed').length

  // the photo stop: with an asset selected, the stop that saw it nearest to where you are; else the one nearest the station
  const here = useMemo(() => {
    if (!stations.length) return undefined
    const target = st ?? selected?.ref.station_ft ?? stations[0]!.ref.station_ft
    if (selected?.seen_in?.length) {
      const seen = selected.seen_in.map(v => stations.find(p => p.id === v.photo_station)).filter((p): p is NonNullable<typeof p> => !!p)
      const near = seen.filter(p => Math.abs(p.ref.station_ft - selected.ref.station_ft) < 160)
      const pool = near.length ? near : seen
      if (pool.length) return pool.reduce((b, p) => (Math.abs(p.ref.station_ft - target) < Math.abs(b.ref.station_ft - target) ? p : b))
    }
    return stations.reduce((b, p) => (Math.abs(p.ref.station_ft - target) < Math.abs(b.ref.station_ft - target) ? p : b))
  }, [stations, st, selected])
  // with Cracks on, the photo outlines the stretch it was rated over (24-78 ft ahead) and says what was seen there
  const photoStretch = useMemo(() => {
    if (!lctx || !here) return undefined
    if (active.some(l => l.key === 'cracks')) { const w = crackStretch(lctx, here.id); return { from: 24, to: 78, half: 10.5, text: w ? seenText(w) : 'no cracks recorded' } }
    if (active.some(l => l.key === 'potholes')) { const sp = spotStretch(lctx, here.id); return sp ? { ...sp, half: 10.5 } : undefined }
    return undefined
  }, [lctx, here, active])
  const idx = here ? stations.indexOf(here) : -1
  const station = here?.ref.station_ft ?? st ?? 0
  // the engineer's view stands where the photo was taken; with an asset selected it looks toward it
  const evLook = selected && here ? (selected.ref.station_ft >= here.ref.station_ft ? 'ahead' : 'behind') : look

  // wait for a station (from the link, or the layer's starting place): cutting at 0+00 first left the view there
  useEffect(() => { if (overlay === 'section' && cut == null && (st != null || !layers)) setCut(Math.round((layers && st != null ? st : station) / 25) * 25) }, [overlay, cut, station, st, layers])
  // the strip sheet holding the station, once the photo stops (and so the station) are in
  useEffect(() => { if (overlay === 'strip' && stations.length && road) setSheet(s => s ?? Math.min(sheets - 1, Math.floor(station / 1000))) }, [overlay, station, sheets, stations.length, road])
  useEffect(() => { if (mode !== '3d' || overlay === 'strip') setMeasure('off') }, [overlay, mode])
  // arriving from the queue (?dec=...): open that item
  const wanted = params.get('dec')
  useEffect(() => {
    if (!wanted || dec === wanted) return
    const d = queue.find(x => x.id === wanted) ?? (layers ? allDecisions.find(x => x.id === wanted) : undefined)
    if (d) { setDec(d.id); if (!layers) setOverlay(OVERLAY_FOR[d.kind]) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, queue])

  const go = (d: Decision) => {
    setDec(d.id)
    if (!layers) setOverlay(OVERLAY_FOR[d.kind])     // with layers, a place belongs to the tool that's on
    setCut(null); setSheet(null)
    set({ st: d.station_ft, sel: d.asset ?? null })
  }
  const nextDecision = (dir: 1 | -1) => {
    if (!queue.length) return
    const i = current ? queue.indexOf(current) : -1
    const n = i >= 0 ? queue[(i + dir + queue.length) % queue.length]
      : dir > 0 ? queue.find(d => d.station_ft > station + 1) ?? queue[0] : [...queue].reverse().find(d => d.station_ft < station - 1) ?? queue[queue.length - 1]
    if (n) go(n)
  }
  const stepPhoto = (d: -1 | 1) => {
    const n = stations[Math.min(stations.length - 1, Math.max(0, idx + d))]
    if (n) { setDec(null); set({ st: n.ref.station_ft, sel: null }) }
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('input, textarea, select')) return
      if (e.key === '[' || e.key === ',') stepPhoto(-1)
      if (e.key === ']' || e.key === '.') stepPhoto(1)
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const stepAsset = (d: -1 | 1) => {
    if (!selected) return
    const same = assets.filter(a => a.class === selected.class)
    const i = same.indexOf(selected)
    const n = same[(i + d + same.length) % same.length]
    if (n) set({ sel: n.id, st: n.ref.station_ft })
  }
  const search = (q: string) => {
    const rm = parseRouteMile(road, q, station)
    if (typeof rm === 'string') return rm
    if (typeof rm === 'number') { set({ st: rm, sel: null }); return null }
    const s = parseSta(q)
    if (s !== null) {
      if (road && (s < 0 || s > road.length_ft)) return `Stations run 0+00 to ${sta(road.length_ft)}`
      set({ st: s, sel: null }); return null
    }
    const a = allAssets.find(x => x.id === q.trim() || x.subclass?.toLowerCase() === q.trim().toLowerCase())
    if (a) { set({ sel: a.id, st: a.ref.station_ft }); return null }
    return 'No station or asset matches'
  }
  const pick = (s: number) => { setDec(null); set({ st: Math.max(0, Math.min(road?.length_ft ?? s, s)), sel: null }) }
  // the cross-section follows the station: a pick on the track or a step along the road moves the cut (and its card)
  useEffect(() => { if (overlay === 'section' && st != null && cut != null && Math.abs(st - cut) > 12.5) setCut(Math.round(st / 25) * 25) }, [st]) // eslint-disable-line react-hooks/exhaustive-deps

  const context = current ? `Item ${queue.indexOf(current) + 1} of ${queue.length} · ${current.title}`
    : selected ? `${ASSET_CLASS[selected.class].label} at ${sta(selected.ref.station_ft)}` : here ? `Station ${sta(here.ref.station_ft)}${routeAt(road, here.ref.station_ft) ? ` · ${routeLabel(routeAt(road, here.ref.station_ft))}` : ''}` : ''

  if (manifest.status === 'ready' && !manifest.data.roads.some(r => r.id === roadId)) {
    return <div className="app"><Header manifest={manifest.data} /><EmptyState title="This road has no survey data yet" action={<a href="#/">See all roads</a>} /></div>
  }

  const OVERLAYS: { key: Overlay; label: string; ready: boolean }[] = [
    { key: 'plan', label: 'Safety', ready: !!available?.profile },
    { key: 'section', label: 'Roadside', ready: !!available?.sections },
    { key: 'strip', label: 'Alignment', ready: !!available?.profile },
    { key: 'pavement', label: 'Pavement', ready: !!available?.roughness },
    { key: 'assets', label: 'Assets', ready: true },
  ]
  const cross = road?.cross_streets ?? []
  const cutSection = cut != null ? sections?.reduce<(typeof sections)[number] | undefined>((b, r) => (!b || Math.abs(r.ref.station_ft - cut) < Math.abs(b.ref.station_ft - cut) ? r : b), undefined) : undefined
  const hasDrawer = drawer && ((overlay === 'plan' && profile) || (!layers && overlay === 'pavement' && pave === 'ruts' && roughness))
  const showView = overlay !== 'strip' && !(!layers && overlay === 'pavement' && pave === 'distresses')
  const noun1 = layers ? active[0]?.noun ?? 'place' : noun
  /** where the layer card reads: the cut on the Section tool, else the station */
  const at = overlay === 'section' && cut != null ? cut : station
  const route = routeAt(road, station)
  const planOverlay = (overlay === 'strip' ? 'plan' : overlay) as 'plan' | 'assets' | 'section' | 'pavement'
  const chartFn: Chart | undefined = layers && lctx && active.length ? ({ length, station: s, pick: pk }) => (
    <TrackChart length={length} station={s} label={active.map(l => l.trackLabel).join(' ')} onPick={pk}>
      {active.map((l, i) => <g key={l.key}>{l.track(lctx, active.length === 2 ? i * 23 : 0, active.length === 2 ? 21 : 44)}</g>)}
    </TrackChart>) : chart

  return (
    <div className="app">
      <a className="skip-link" href="#engineer">Skip to the engineer's view</a>
      {header ? header({ onSearch: search }) : <Header manifest={manifest.status === 'ready' ? manifest.data : undefined} roadId={roadId} context={context} onSearch={search} onAbout={() => setAbout(true)} />}
      <main className={`road${focus ? ` is-${focus}-full` : ''}`}>
        <PhotoPane station={here} look={look} asset={selected}
          markings={outline ? markings : undefined} assets={outline ? assets : undefined} outline={outline} onOutline={() => setOutline(o => !o)}
          full={focus === 'photo'} onFull={() => setFocus(f => (f === 'photo' ? null : 'photo'))}
          loading={photoDs.status === 'loading'} stretch={photoStretch} />
        <section className={`engineer${hasDrawer ? ' has-drawer' : ''}`} id="engineer" aria-label="Engineer's view">
          {showView && mode === '2d' && (
            <PlanView table={road?.stations as StationTable | undefined} sections={sections} markings={markings} contours={contours} profile={profile}
              assets={layers ? shown : overlay === 'section' ? [] : assets} roughness={overlay === 'pavement' && !layers ? roughness : undefined} station={station} overlay={planOverlay} names={names}
              selected={sel} onSelect={id => { setDec(null); set({ sel: id }) }} onPick={pick} cut={overlay === 'section' ? cut ?? undefined : undefined}
              image={lidar.image} before={active[0]?.window?.[0] ?? (overlay === 'pavement' ? 60 : undefined)} after={active[0]?.window?.[1] ?? (overlay === 'pavement' ? 140 : undefined)}
              draw={layerDraw} ky={active[0]?.ky} focus={here?.ref.station_ft} />
          )}
          {showView && mode === '3d' && (
            <EngineerView table={road?.stations as StationTable | undefined} sections={sections} markings={markings} roughness={overlay === 'pavement' && !layers ? roughness : undefined}
              surface={road?.surface as { from_ft: number; to_ft: number; type: string }[] | undefined}
              assets={layers ? shown : overlay === 'assets' || overlay === 'pavement' || overlay === 'plan' ? assets : []} station={station} look={evLook} mode={mode} overlay={overlay}
              selected={sel} onSelect={id => { setDec(null); set({ sel: id }) }} contours={contours} profile={profile}
              cut={cut ?? undefined} measure={measure} scale={scale} photo={here ? ((here.geometry as GeoJSON.Point).coordinates as [number, number]) : undefined}
              lidar={lidar} points={points} draw={layerDraw} exag={exag} />
          )}
          {overlay === 'strip' && profile && sections && markings && sheet != null && (
            <StripSheet sheet={sheet} sheets={sheets} onSheet={n => setSheet(Math.max(0, Math.min(sheets - 1, n)))} profile={profile} sections={sections}
              table={road?.stations as StationTable} contours={contours} names={names}
              markings={markings} assets={allAssets} roughness={roughness} decisions={allDecisions} lowSpots={lowSpots} surface={road?.surface as { from_ft: number; to_ft: number; type: string }[] | undefined}
              station={station} onPick={pick} onDecision={d => { setPicked(d); setDec(d.id); set({ st: d.station_ft, sel: null }) }} picked={picked} />
          )}
          {!layers && overlay === 'pavement' && pave === 'distresses' && (
            <div className="ev__blank"><DistressList distresses={distressDs.status === 'ready' ? distressDs.data.records : undefined} station={station}
              surface={road?.surface as { from_ft: number; to_ft: number; type: string }[] | undefined} /></div>
          )}
          <div className="ev__bar">
            <div className="ev__left">
              <div className="seg seg--float seg--tabs" role="group" aria-label="Overlays">
                {OVERLAYS.filter(o => !overlays || overlays.includes(o.key)).map(o => (
                  <button key={o.key} type="button" className="seg__btn" aria-pressed={overlay === o.key} disabled={!o.ready}
                    onClick={() => pickTool(o.key)}>{o.label}</button>
                ))}
              </div>
              {!layers && overlay === 'pavement' && available?.distresses && (
                <div className="seg seg--float seg--sub" role="group" aria-label="Pavement layer">
                  <button type="button" className="seg__btn" aria-pressed={pave === 'distresses'} onClick={() => setPave('distresses')}>Distresses</button>
                  <button type="button" className="seg__btn" aria-pressed={pave === 'ruts'} onClick={() => setPave('ruts')}>Ruts and IRI</button>
                </div>
              )}
              {measure !== 'off' && (
                <div className="ev__measure">
                  <span>Measuring {measure} · click two points, snaps to lidar</span>
                  <div className="seg seg--sub" role="group" aria-label="Measure what">
                    {(['distance', 'height', 'slope'] as const).map(m => <button key={m} type="button" className="seg__btn" aria-pressed={measure === m} onClick={() => setMeasure(m)}>{m[0]!.toUpperCase() + m.slice(1)}</button>)}
                  </div>
                </div>
              )}
              {overlay === 'section' && cut != null && (
                <div className="ev__cut">
                  <span>Cut at <strong>{sta(cut)}</strong> · steps of 25 ft</span>
                  <button type="button" aria-label="Cut 25 ft back" onClick={() => { const c = cut - 25; setCut(c); set({ st: c, sel: null }) }}>‹</button>
                  <button type="button" aria-label="Cut 25 ft forward" onClick={() => { const c = cut + 25; setCut(c); set({ st: c, sel: null }) }}>›</button>
                </div>
              )}
              {/* the answer, one line under the layer chips; Details opens the rest (the view keeps its full width) */}
              {layers && (current || selected) && (
                <div className="ansbar">
                  <EngineerCard bar qa={qa} asset={selected ?? records.find(a => a.id === current?.asset)} decision={current} index={current && queue.includes(current) ? queue.indexOf(current) : undefined} count={queue.length} noun={noun1} names={names}
                    route={routeAt(road, current?.station_ft ?? selected?.ref.station_ft ?? station)}
                    onClose={() => { setDec(null); set({ sel: null }) }} onStepAsset={stepAsset} onStepDecision={nextDecision} />
                </div>
              )}
              {layers && lctx && active[0] && !current && !selected && layerCard && (
                <div className="ansbar">
                  <LayerCardView bar card={active[0].card(lctx, at)} second={active[1] ? { label: active[1].label, card: active[1].card(lctx, at) } : undefined} onClose={() => setLayerCard(false)}
                    items={active[0].items?.(lctx)} at={st ?? undefined} open={params.get('list') === '1'} onItem={s => { setDec(null); setCut(null); setSheet(null); set({ st: s, sel: null }) }} />
                </div>
              )}
            </div>
            <div className="ev__tools">
              {showView && (
                <div className="seg seg--float seg--view" role="group" aria-label="View">
                  {(['2d', '3d'] as const).map(m => <button key={m} type="button" className="seg__btn" aria-pressed={mode === m} onClick={() => setMode(m)}>{m.toUpperCase()}</button>)}
                </div>
              )}
              {showView && mode === '3d' && (
                <div className="seg seg--float seg--view">
                  <Popover label="Vertical scale of the 3D view" className="seg__btn tools__btn" panelClass="tools" align="right"
                    button={<>{exag}:1<ChevronDown size={14} aria-hidden="true" /></>}>
                    {close => <div role="group" aria-label="Vertical scale">
                      {[1, 2, 5, 10].map(x => (
                        <label key={x} className="tools__row"><input type="radio" name="exag" checked={exag === x} onChange={() => { setExag(x); close() }} />
                          <span>{x}:1<small>{x === 1 ? 'True scale' : `Heights drawn ${x} times`}</small></span></label>
                      ))}
                    </div>}
                  </Popover>
                </div>
              )}
              <div className="seg seg--float seg--view">
                <Popover label="Tools" className="seg__btn tools__btn" panelClass="tools" align="right"
                  button={<>Tools<ChevronDown size={14} aria-hidden="true" /></>}>
                  {close => <>
                    <label className="tools__row"><input type="checkbox" checked={scale} onChange={() => setScale(v => !v)} /><span>Scale bar</span></label>
                    <label className={`tools__row${showView && mode === '3d' ? '' : ' is-off'}`}>
                      <input type="checkbox" checked={measure !== 'off'} disabled={!(showView && mode === '3d')} onChange={() => { setMeasure(m => (m === 'off' ? 'height' : 'off')); close() }} />
                      <span>Measure<small>{showView && mode === '3d' ? 'Click two points on the model' : '3D view only'}</small></span></label>
                    {lidar.points && <label className={`tools__row${showView && mode === '3d' ? '' : ' is-off'}`}>
                      <input type="checkbox" checked={points && mode === '3d'} disabled={!(showView && mode === '3d')} onChange={() => setPoints(v => !v)} />
                      <span>Point cloud<small>{showView && mode === '3d' ? 'The LiDAR points in their true colours' : '3D view only'}</small></span></label>}
                  </>}
                </Popover>
              </div>
              {!layers && overlay === 'pavement' && pave === 'ruts' && !drawer && (
                <button type="button" className="btn" onClick={() => setDrawer(true)}>Ruts and IRI</button>
              )}
              <button type="button" className="ev__full" aria-label={focus === 'eng' ? 'Back to both panes' : "Show the engineer's view full size"}
                onClick={() => setFocus(f => (f === 'eng' ? null : 'eng'))}>{focus === 'eng' ? <Minimize2 size={15} aria-hidden="true" /> : <Maximize2 size={15} aria-hidden="true" />}</button>
            </div>
          </div>

          {layers && toolLayers.length > 0 && (
            <div key={overlay} className="seg seg--float seg--sub lchips ev__layers" role="group" aria-label={`${OVERLAYS.find(o => o.key === overlay)?.label} layers. Shift-click adds a second.`}>
              {(() => {
                // the first few layers of the tool (and any that's on) as chips; the rest under More, which carries a red dot
                // when a layer hidden there is past its standard
                const ready = toolLayers.filter(l => !l.missing)
                const front = ready.filter((l, i) => i < CHIPS || activeKeys.includes(l.key))
                const rest = toolLayers.filter(l => !front.includes(l))
                const chip = (l: Layer, close?: () => void) => {
                  const h = heads.get(l.key), on = activeKeys.includes(l.key)
                  return <button key={l.key} type="button" className="seg__btn lchip" aria-pressed={on} title={on ? undefined : 'Shift-click to add it as a second layer'}
                    onClick={e => { pickLayer(l.key, e.shiftKey); close?.() }}>{l.label}{h && <b className={h.over ? 'is-over' : undefined}>{h.text}</b>}</button>
                }
                return <>
                  {front.map(l => chip(l))}
                  {rest.length > 0 && <Popover label={`More ${OVERLAYS.find(o => o.key === overlay)?.label.toLowerCase()} layers`} className="seg__btn lchip lchip--more" panelClass="lmore"
                    button={<>More<b>{rest.length}</b>{rest.some(l => heads.get(l.key)?.over) && <i className="lchip__dot" title="One of these is past its standard" />}</>}>
                    {close => rest.map(l => l.missing ? <span key={l.key} className="lchip is-missing">{l.missing}</span> : chip(l, close))}
                  </Popover>}
                </>
              })()}
            </div>
          )}
          {!layers && overlay === 'assets' && !keyOpen && !selected && !current && (
            <button type="button" className="ev__key btn" onClick={() => setKeyOpen(true)}>Key · {allAssets.length} assets</button>
          )}
          {!layers && overlay === 'assets' && keyOpen && (
            <div className="legend card" role="group" aria-label="Assets shown">
              <button type="button" className="legend__close" aria-label="Hide the key" onClick={() => setKeyOpen(false)}>×</button>
              {counts.map(([c, n]) => (
                <label key={c} className="legend__row">
                  <input type="checkbox" checked={!hidden.has(c)} onChange={() => setHidden(h => { const x = new Set(h); if (x.has(c)) x.delete(c); else x.add(c); return x })} />
                  <span className="legend__swatch" style={{ borderColor: ASSET_CLASS[c].color }} aria-hidden="true" />
                  <span>{ASSET_CLASS[c].plural}</span><span className="legend__n">{n}</span>
                </label>
              ))}
              {qa && <p className="legend__note">QA: {reviewed} of {allAssets.length} reviewed (AI photo check){rejected > 0 && `, ${rejected} rejected`}</p>}
              {markSummary && (
                <div className="legend__key">
                  <span><i style={{ background: PAINT.yellow }} aria-hidden="true" />Centre line · <i style={{ background: PAINT.white, outline: '1px solid #3D3D3A' }} aria-hidden="true" />Edge line, measured from the paint</span>
                  <span><i style={{ background: NO_PAINT }} aria-hidden="true" />Faded centre line ({markSummary.worn.toLocaleString()} ft)</span>
                </div>
              )}
            </div>
          )}
          {!layers && overlay === 'pavement' && pave === 'ruts' && !hasDrawer && (
            <div className="legend card legend--small" role="group" aria-label="Roughness key">
              <div className="legend__key">
                {IRI_BANDS.map(b => <span key={b.key}><i style={{ background: b.color }} aria-hidden="true" />{b.label}, {b.range} in/mi</span>)}
                <span><i style={{ background: IRI_UNRELIABLE }} aria-hidden="true" />Not rated (gravel)</span>
              </div>
            </div>
          )}
          {overlay === 'plan' && profile && !drawer && (
            <button type="button" className="proftab" aria-expanded={false} onClick={() => setDrawer(true)}>Profile <ChevronUp size={14} aria-hidden="true" /></button>
          )}
          {overlay === 'plan' && hasDrawer && profile && <ProfileDrawer profile={profile} station={station} onPick={pick} onClose={() => setDrawer(false)} ditchL={names.ditchL} ditchR={names.ditchR} />}
          {overlay === 'pavement' && pave === 'ruts' && hasDrawer && roughness && (
            <RutsDrawer section={sections?.reduce<(typeof sections)[number] | undefined>((b, r) => (!b || Math.abs(r.ref.station_ft - station) < Math.abs(b.ref.station_ft - station) ? r : b), undefined)}
              roughness={roughness} station={station} onPick={pick} onClose={() => setDrawer(false)} />
          )}
          {overlay === 'section' && mode === '2d' && <Movable className="seccard__wrap">{secOpen
            ? <SectionCard section={cutSection} markings={markings} assets={assets} onStep={d => { const c = (cut ?? station) + d * 25; setCut(c); set({ st: c, sel: null }) }} onClose={() => setSecOpen(false)} cut={cut ?? station} />
            : <button type="button" className="btn seccard__open" onClick={() => setSecOpen(true)}>Section A{cutSection ? ` · ${sta(cutSection.ref.station_ft)}` : ''}</button>}</Movable>}
          {!layers && overlay === 'section' && mode === '3d' && cutSection && !selected && !current && secCard === 'closed' && (
            <button type="button" className="btn ecard__reopen" onClick={() => setSecCard('open')}>Section numbers</button>
          )}
          {!layers && overlay === 'section' && mode === '3d' && cutSection && !selected && !current && secCard !== 'closed' && (
            <Movable className="engineer__card is-top">
              <article className="ecard">
                <div className="ecard__head"><span className="ecard__sub">Measured from the LiDAR</span><h2 className="ecard__title">Section · {sta(cutSection.ref.station_ft)}</h2>
                  <span className="ecard__btns">
                    <button type="button" aria-label={secCard === 'min' ? 'Show the numbers' : 'Fold to the title'} aria-expanded={secCard === 'open'} onClick={() => setSecCard(c => (c === 'min' ? 'open' : 'min'))}>{secCard === 'min' ? '+' : '–'}</button>
                    <button type="button" aria-label="Close" onClick={() => setSecCard('closed')}>×</button>
                  </span></div>
                {secCard === 'open' && (() => { const t = measureSection(cutSection, markings, names).table; return (<>
                  <table className="ecard__table"><thead><tr><th /><th>{t.head[0]}</th><th>{t.head[1]}</th></tr></thead>
                    <tbody>{t.rows.map(([k, l, r]) => <tr key={k}><th scope="row">{k}</th><td>{l}</td><td>{r}</td></tr>)}</tbody></table>
                  <p className="ecard__std">{t.foot}</p></>) })()}
              </article>
            </Movable>
          )}

          {!layers && (current || selected) && overlay !== 'strip' && (
            <Movable className={`engineer__card${hasDrawer ? ' is-raised' : ''}${overlay === 'plan' || overlay === 'section' ? ' is-top' : ''}`}>
              <EngineerCard qa={qa} asset={selected ?? records.find(a => a.id === current?.asset)} decision={current} index={current && queue.includes(current) ? queue.indexOf(current) : undefined} count={queue.length} noun={items ? noun1 : undefined} names={names}
                route={routeAt(road, current?.station_ft ?? selected?.ref.station_ft ?? station)}
                onClose={() => { setDec(null); set({ sel: null }) }} onStepAsset={stepAsset} onStepDecision={nextDecision} />
            </Movable>
          )}
          {tools?.({ overlay, cut, station })}
        </section>
        {stations.length > 1 && road && (
          <div className={`track${chartFn ? ' track--chart' : ''}${layers ? ' track--layers' : ''}`} aria-label="Station">
            <span className="track__sta">{sta(station)}{chartFn && !layers && chartLabel && <em className="track__what">{chartLabel}</em>}{layers && <em className="track__what">{active.map(l => l.label).join(' · ')}</em>}</span>
            <span className="track__rt">{routeLabel(route)}</span>
            <div className="track__rail">
              {chartFn && <div className="track__chart">{chartFn({ length: road.length_ft, station, pick })}</div>}
              {layers && <span className="track__desc">{active.map(l => l.trackLabel).join(' ')}</span>}
              <span className="track__line" aria-hidden="true" />
              {cross.filter(c => c.station_ft > 50 && c.station_ft < road.length_ft - 50).map(c => (
                <span key={c.name} className="track__x" style={{ left: `${(100 * c.station_ft) / road.length_ft}%` }}>{c.name.replace(/ (Rd|Road|Trl|Trail)$/, '')}</span>
              ))}
              <label htmlFor="scrub" className="visually-hidden">Station</label>
              <input id="scrub" type="range" min={0} max={stations.length - 1} value={Math.max(0, idx)}
                aria-valuetext={`Station ${sta(station)}`}
                onChange={e => { const s = stations[Number(e.target.value)]; if (s) { setDec(null); set({ st: s.ref.station_ft, sel: null }) } }} />
              {!layers && decisions.map((d, i) => (
                <button key={d.id} type="button" className={`track__dec${items ? ' track__dec--num' : ''}${d.id === dec ? ' is-on' : ''}`} style={{ left: `${(100 * d.station_ft) / road.length_ft}%` }}
                  title={`${d.title} · ${decisionWhere(d)}`} aria-label={`${items ? `${noun[0]!.toUpperCase()}${noun.slice(1)} ${i + 1}: ` : ''}${d.title} at ${decisionWhere(d)}`} onClick={() => go(d)}>{items ? i + 1 : null}</button>
              ))}
              <span className="track__head" style={{ left: `${(100 * station) / road.length_ft}%` }} aria-hidden="true" />
            </div>
            <div className="track__step">
              <button type="button" className="btn btn--icon" aria-label={`Previous ${noun1}`} onClick={() => nextDecision(-1)} disabled={!queue.length}>‹</button>
              <button type="button" className="btn" onClick={() => nextDecision(1)} disabled={!queue.length} title={queue.length ? undefined : 'Nothing on this layer to step through'}>Next {noun1} ›</button>
            </div>
          </div>
        )}
      </main>
      {about && road && <AboutData road={{ name: road.name, length_ft: road.length_ft, county: manifest.status === 'ready' ? manifest.data.county.name : undefined, origin: (road.station_origin as string | undefined)?.replace(/ \(.*\)$/, ''), routes: road.agency_segments }}
        stops={stations.length} assets={allAssets.length} markingsCheck={markDs.status === 'ready' ? markDs.data.validation : undefined}
        download={dataUrl(`roads/${roadId}/exports/${roadId}_data.zip`)} lidar={{ image: !!lidar.image, points: !!lidar.points }} datum={profileDs.status === 'ready' ? profileDs.data.vertical_datum : undefined} onClose={() => setAbout(false)} />}
    </div>
  )
}
