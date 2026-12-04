import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Asset, ContourLine, Marking, ProfilePoint, Roughness, Section } from '../contract'
import { ASSET_CLASS } from '../data/assetClasses'
import { sta } from '../data/format'
import { IRI_BANDS, IRI_UNRELIABLE } from '../data/roughness'
import type { StationTable } from '../map/along'
import { makeFrame, RoadLine } from './frame'
import { loadImage, placer, type LidarTiles } from './lidar'
import type { SideNames } from './naming'
import { DrawSvg } from '../next/layers/DrawSvg'
import type { Draw } from '../next/layers/types'
import { bearingAt, NorthArrow } from '../ui/NorthArrow'

/** Everything a plan needs, in road coordinates (station, offset): shared by the 2D plan and the strip sheets. */
export interface PlanData {
  table: StationTable; sections: Section[]; markings?: Marking[]; contours?: ContourLine[]; profile?: ProfilePoint[]
  assets?: Asset[]; roughness?: Roughness[]
}

export interface Projected {
  contours: { z: number; index: boolean; pts: [number, number][] }[]
  marks: { m: Marking; pts: [number, number][] }[]
}

/** lon/lat geometry -> (station, offset) for a stretch of road */
export function useProjected(d: Partial<PlanData>, from: number, to: number): Projected {
  return useMemo(() => {
    const out: Projected = { contours: [], marks: [] }
    const t = d.table
    if (!t?.length) return out
    const mid = t.reduce((b, r) => (Math.abs(r[0] - (from + to) / 2) < Math.abs(b[0] - (from + to) / 2) ? r : b), t[0]!)
    const f = makeFrame(mid[1], mid[2])
    const road = new RoadLine(t, f, from - 120, to + 120)
    const span = (to - from) / 2 + 400
    const keep = (xy: [number, number]) => Math.hypot(xy[0], xy[1]) < span
    for (const c of d.contours ?? []) {
      const xy = ((c.geometry as GeoJSON.LineString).coordinates as [number, number][]).map(([lo, la]) => f.toLocal(lo, la))
      if (!xy.some(keep)) continue
      const pts = xy.map(([x, y]) => road.locate(x, y)).filter(([s, o]) => s >= from - 60 && s <= to + 60 && Math.abs(o) < 400)
      if (pts.length > 1) out.contours.push({ z: c.z_ft, index: !!c.index, pts })
    }
    for (const m of d.markings ?? []) {
      if ((m.ref.station_end_ft ?? m.ref.station_ft) < from - 20 || m.ref.station_ft > to + 20 || m.geometry?.type !== 'LineString') continue
      const pts = ((m.geometry as GeoJSON.LineString).coordinates as [number, number][]).map(([lo, la]) => road.locate(...f.toLocal(lo, la)))
      out.marks.push({ m, pts })
    }
    return out
  }, [d.table, d.contours, d.markings, from, to])
}

const iriColour = (v: number) => (v < 95 ? IRI_BANDS[0].color : v <= 170 ? IRI_BANDS[1].color : IRI_BANDS[2].color)
const PAINT: Record<string, string> = { yellow: '#D9A21B', white: '#FFFFFF' }

interface LayerOpts {
  from: number; to: number; X: (s: number) => number; Y: (o: number) => number; k: number
  overlay: 'plan' | 'assets' | 'section' | 'pavement' | 'strip'
  selected?: string | null; onSelect?: (id: string) => void; cut?: number; names: SideNames; labels?: boolean
  /** the LiDAR image is underneath: pavement and shoulders are outlined, not filled */
  base?: boolean
  /** draw the four wheel paths (Pavement); a layer that draws its own leaves them out */
  wheels?: boolean
}

/** The plan drawing itself (SVG), so the 2D view and the strip sheet draw the road the same way. */
export function planLayers(d: PlanData, pr: Projected, o: LayerOpts): ReactNode {
  const { from, to, X, Y, k } = o
  const secs = d.sections.filter(s => s.ref.station_ft >= from - 30 && s.ref.station_ft <= to + 30).sort((a, b) => a.ref.station_ft - b.ref.station_ft)
  const band = (a: (s: Section) => number, b: (s: Section) => number) => secs.length
    ? `M${secs.map(s => `${X(s.ref.station_ft).toFixed(1)},${Y(a(s)).toFixed(1)}`).join('L')}L${[...secs].reverse().map(s => `${X(s.ref.station_ft).toFixed(1)},${Y(b(s)).toFixed(1)}`).join('L')}Z` : ''
  const eL = (s: Section) => s.pavement_edge_ft?.L ?? -10, eR = (s: Section) => s.pavement_edge_ft?.R ?? 10
  const prof = (d.profile ?? []).filter(q => q.station_ft >= from - 30 && q.station_ft <= to + 30)
  const ditch = (side: 'left' | 'right') => prof.filter(q => typeof q[`ditch_${side}_offset_ft`] === 'number')
  const line = (pts: [number, number][]) => pts.map(([s, off], i) => `${i ? 'L' : 'M'}${X(s).toFixed(1)},${Y(off).toFixed(1)}`).join('')
  const arrows: ReactNode[] = []
  for (const side of ['left', 'right'] as const) {
    const q = ditch(side)
    for (let i = 2; i < q.length - 1; i += 4) {
      const a = q[i]!, b = q[i + 1]!
      const za = a[`ditch_${side}_z_ft`] as number | null | undefined, zb = b[`ditch_${side}_z_ft`] as number | null | undefined
      if (typeof za !== 'number' || typeof zb !== 'number') continue
      const dir = zb < za ? 1 : -1, x = X(a.station_ft), y = Y(a[`ditch_${side}_offset_ft`] as number)
      arrows.push(<path key={`${side}${i}`} d={`M${x - 4 * dir},${y - 4}L${x + 2 * dir},${y}L${x - 4 * dir},${y + 4}`} className="plan__flow" />)
    }
  }
  const ticks = Array.from({ length: Math.floor((to - from) / 100) + 2 }, (_, i) => Math.ceil(from / 100) * 100 + i * 100).filter(s => s <= to)
  const cs = (d.assets ?? []).filter(a => a.ref.station_ft >= from - 10 && a.ref.station_ft <= to + 10 && Math.abs(a.ref.offset_ft ?? 0) < 400)
  const rough = o.overlay === 'pavement' ? (d.roughness ?? []).filter(r => r.base_length_ft === 100 && r.wheel_path === 'mean' && (r.ref.station_end_ft ?? 0) >= from && r.ref.station_ft <= to) : []
  return (
    <g>
      {pr.contours.map((c, i) => <path key={i} d={line(c.pts)} className={c.index ? 'plan__cont plan__cont--index' : 'plan__cont'} />)}
      {o.labels !== false && (() => {
        // one label per index contour value, on its longest piece, kept apart from the others
        const best = new Map<number, { x: number; y: number; n: number }>()
        for (const c of pr.contours) {
          if (!c.index || c.pts.length < 8) continue
          const q = c.pts[Math.floor(c.pts.length / 2)]!
          const cur = best.get(c.z)
          if (Math.abs(q[1]) > 35 && (!cur || c.pts.length > cur.n)) best.set(c.z, { x: X(q[0]), y: Y(q[1]), n: c.pts.length })
        }
        const placed: { x: number; y: number }[] = []
        return [...best.entries()].filter(([, v]) => { const ok = placed.every(q => Math.hypot(q.x - v.x, q.y - v.y) > 70); if (ok) placed.push(v); return ok })
          .map(([z, v]) => <text key={`l${z}`} x={v.x} y={v.y} className="plan__clabel" textAnchor="middle">{Math.round(z)}</text>)
      })()}
      {!o.base && <>
        <path d={band(s => s.shoulder_edge_ft?.L ?? eL(s), eL)} className="plan__shoulder" />
        <path d={band(eR, s => s.shoulder_edge_ft?.R ?? eR(s))} className="plan__shoulder" />
        <path d={band(eL, eR)} className="plan__pave" /></>}
      {rough.map(r => {
        const v = r.iri_corrected_in_mi?.value, bad = (r.quality?.flags ?? []).some(f => f.startsWith('unpaved') || f === 'near-noise-floor')
        const s = secs.find(x => Math.abs(x.ref.station_ft - (r.ref.station_ft + 50)) < 30)
        const lo = r.lane === 'R' ? 0 : s ? eL(s) : -10, hi = r.lane === 'R' ? (s ? eR(s) : 10) : 0
        return <rect key={`${r.lane}${r.ref.station_ft}`} x={X(r.ref.station_ft)} width={Math.max(1, X(r.ref.station_end_ft ?? r.ref.station_ft + 100) - X(r.ref.station_ft) - 1)}
          y={Y(lo)} height={Y(hi) - Y(lo)} fill={bad || typeof v !== 'number' ? IRI_UNRELIABLE : iriColour(v)} opacity={o.base ? 0.32 : 0.62}><title>{`${r.lane === 'R' ? o.names.laneR : o.names.laneL} lane ${sta(r.ref.station_ft)}: IRI ${v ?? '–'} in/mi`}</title></rect>
      })}
      {o.overlay === 'pavement' && o.wheels !== false && [-7.65, -2.05, 2.05, 7.65].map(w => <line key={w} x1={X(from)} x2={X(to)} y1={Y(w)} y2={Y(w)} className="plan__wheel" />)}
      {/* on the Pavement view the LiDAR image underneath shows the paint itself, so the traced lines are left off */}
      {!(o.overlay === 'pavement' && o.base) && pr.marks.map(({ m, pts }) => {
        const gone = m.quality.flags?.includes('no-lidar-paint'), stroke = gone ? '#B42318' : PAINT[m.colour ?? 'white'], w = Math.max(1.2, 0.5 * k)
        const dash = `${10 * k} ${30 * k}`
        // "mixed": the LiDAR read no single pattern along the line, which says nothing about how many lines there are
        // (numcheck 2026-11-30: of 61, 22 were solid beside dashed, 14 double solid, 12 dashes only, 9 white edge lines).
        // Drawn from the passing-zone type the photos give: one way -> solid + dashed, no passing -> double solid,
        // passing -> dashed; edge lines and unconfirmed centre lines as one solid line.
        if (m.pattern === 'mixed' && !gone) {
          const pair = m.type === 'centre_one_way_passing' ? 'one' : m.type === 'centre_no_passing' ? 'double' : null
          if (pair) {
            const gap = Math.max(w * 1.6, 3) / 2, shift = (d: number) => pts.map(([s, off]) => [s, off + d * (Y(1) - Y(0) > 0 ? 1 : -1) * gap / Math.abs(Y(1) - Y(0))] as [number, number])
            return <g key={m.id}><title>{pair === 'one' ? 'Solid beside dashed: passing one way (which side is solid is not recorded)' : 'Double solid: no passing either way'}</title>
              <path d={line(shift(-1))} stroke={stroke} strokeWidth={w} fill="none" />
              <path d={line(shift(1))} stroke={stroke} strokeWidth={w} strokeDasharray={pair === 'one' ? dash : undefined} fill="none" /></g>
          }
          return <path key={m.id} d={line(pts)} stroke={stroke} strokeWidth={w} strokeDasharray={m.type === 'centre_passing' ? dash : undefined} fill="none" />
        }
        return <path key={m.id} d={line(pts)} stroke={stroke} strokeWidth={w} strokeDasharray={m.pattern === 'dashed' ? dash : gone ? '1.5 4' : undefined} fill="none" />
      })}
      {(['left', 'right'] as const).map(side => <path key={side} d={line(ditch(side).map(q => [q.station_ft, q[`ditch_${side}_offset_ft`] as number]))} className="plan__ditch" />)}
      {arrows}
      {o.overlay === 'pavement' && <>
        <text x={X(from) + 8} y={Y(-5) + 4} className="plan__lane">{o.names.laneLWord}</text>
        <text x={X(from) + 8} y={Y(5) + 4} className="plan__lane">{o.names.laneRWord}</text></>}
      {o.labels !== false && ticks.map(s => <g key={s}><line x1={X(s)} x2={X(s)} y1={Y(0) - 4} y2={Y(0) + 4} className="plan__tick" /><text x={X(s) + 4} y={Y(0) - 6} className="plan__sta">{sta(s)}</text></g>)}
      {cs.filter(a => a.class === 'driveway' || a.class === 'turnout').map(a => {
        const off = a.ref.offset_ft ?? 0, sg = off >= 0 ? 1 : -1, w = Math.min(60, Math.max(10, a.dims?.throat_width_ft?.value as number ?? 16))
        const s0 = secs.find(x => Math.abs(x.ref.station_ft - a.ref.station_ft) < 15), e = s0 ? Math.abs(sg > 0 ? eR(s0) : eL(s0)) : 10
        return <path key={a.id} className="plan__drive" onClick={() => o.onSelect?.(a.id)}
          d={`M${X(a.ref.station_ft - w / 2 - 4)},${Y(sg * e)}L${X(a.ref.station_ft + w / 2 + 4)},${Y(sg * e)}L${X(a.ref.station_ft + w / 2)},${Y(sg * (e + 6))}L${X(a.ref.station_ft + w / 3)},${Y(off + sg * 18)}L${X(a.ref.station_ft - w / 3)},${Y(off + sg * 18)}L${X(a.ref.station_ft - w / 2)},${Y(sg * (e + 6))}Z`} />
      })}
      {o.cut != null && o.cut >= from && o.cut <= to && <g className="plan__cut">
        <line x1={X(o.cut)} x2={X(o.cut)} y1={Y(-62)} y2={Y(62)} /><circle cx={X(o.cut)} cy={Y(-62)} r={4} /><circle cx={X(o.cut)} cy={Y(62)} r={4} />
        <text x={X(o.cut) + 8} y={Y(-62) + 4}>A</text></g>}
      {cs.filter(a => a.class !== 'driveway' && a.class !== 'turnout').map(a => {
        const sel = a.id === o.selected
        return <g key={a.id} className="plan__asset" onClick={e => { e.stopPropagation(); o.onSelect?.(a.id) }}>
          {sel && <circle cx={X(a.ref.station_ft)} cy={Y(a.ref.offset_ft ?? 0)} r={10} className="plan__halo" />}
          <circle cx={X(a.ref.station_ft)} cy={Y(a.ref.offset_ft ?? 0)} r={sel ? 5 : 4} fill={sel ? '#D4580F' : a.class === 'utility_pole' ? '#4A4A45' : ASSET_CLASS[a.class].color} stroke="#fff" strokeWidth={1.4}>
            <title>{`${ASSET_CLASS[a.class].label} · ${sta(a.ref.station_ft)}`}</title></circle></g>
      })}
    </g>
  )
}

interface Props extends Partial<PlanData> {
  station: number
  overlay: 'plan' | 'assets' | 'section' | 'pavement'
  names: SideNames
  selected?: string | null
  onSelect: (id: string | null) => void
  onPick: (s: number) => void
  cut?: number
  /** feet shown either side of the station (matches the profile drawer) */
  before?: number; after?: number
  /** the LiDAR intensity image, drawn under the linework where it exists */
  image?: LidarTiles['image']
  /** a layer's drawing (layered tools), over the plan */
  draw?: Draw
  /** station of the photo on show (a layer band rated from it is outlined harder) */
  focus?: number
  /** offsets drawn this many times wider than stations (1 = true scale) */
  ky?: number
}

/** The LiDAR image under the plan: each 5-ft row of a tile is cut into 20-ft cells across, and every cell is drawn
 * with its own affine map from image pixels to (station, offset) on screen, so curves and the drive's wander stay true. */
export function ImageBase({ image, table, from, to, X, Y, w, h }: { image: NonNullable<LidarTiles['image']>; table: StationTable; from: number; to: number
  X: (s: number) => number; Y: (o: number) => number; w: number; h: number }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [have, setHave] = useState(0)                     // bumps as tiles arrive
  const geo = useMemo(() => {
    const mid = table.reduce((b, r) => (Math.abs(r[0] - (from + to) / 2) < Math.abs(b[0] - (from + to) / 2) ? r : b), table[0]!)
    const f = makeFrame(mid[1], mid[2])
    const road = new RoadLine(table, f, from - 300, to + 300)
    const span = (to - from) / 2 + 300
    return image.tiles.map(t => {
      const m = t.rows[Math.floor(t.rows.length / 2)]!
      const [mx, my] = f.toLocal(m[5], m[6])
      if (Math.hypot(mx, my) > span) return null
      const pl = placer(t.rows, f)
      const O: number[] = []
      for (let q = t.offset_min; q <= t.offset_max + 1e-6; q += 20) O.push(q)
      // screen point of every row x offset node
      const pts = t.rows.map((_, i) => O.map(q => { const [s, o] = road.locate(...pl.row(i, q)); return [X(s), Y(o)] as [number, number] }))
      if (pts.every(r => r.every(([x]) => x < -50 || x > w + 50))) return null
      return { t, O, pts }
    })
    // X and Y follow from, to and the size
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [image, table, from, to, w, h])
  useEffect(() => {
    let live = true
    for (const g of geo) if (g) loadImage(image.base + g.t.file).then(() => live && setHave(n => n + 1)).catch(() => undefined)
    return () => { live = false }
  }, [geo, image])
  useEffect(() => {
    const c = ref.current
    if (!c) return
    let live = true
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    c.width = Math.round(w * dpr); c.height = Math.round(h * dpr)
    const ctx = c.getContext('2d')!
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    ctx.imageSmoothingQuality = 'high'
    for (const g of geo) {
      if (!g) continue
      loadImage(image.base + g.t.file).then(img => {
        if (!live) return
        const { t, O, pts } = g
        const pu = (r: number) => (t.rows[r]![0] - t.chain_from) / t.px_ft, pv = (q: number) => (q - t.offset_min) / t.px_ft
        for (let i = 1; i < pts.length; i++) for (let j = 1; j < O.length; j++) {
          const p00 = pts[i - 1]![j - 1]!, p01 = pts[i - 1]![j]!, p10 = pts[i]![j - 1]!, p11 = pts[i]![j]!
          if (Math.max(p00[0], p11[0]) < 0 || Math.min(p00[0], p11[0]) > w) continue
          // image (u along, v across) -> screen, from three corners of the cell
          const u0 = pu(i - 1), u1 = pu(i), v0 = pv(O[j - 1]!), v1 = pv(O[j]!)
          const a = (p10[0] - p00[0]) / (u1 - u0), b = (p10[1] - p00[1]) / (u1 - u0)
          const cc = (p01[0] - p00[0]) / (v1 - v0), d = (p01[1] - p00[1]) / (v1 - v0)
          ctx.save()
          // the cell, grown half a pixel so neighbours meet without hairlines
          const cx = (p00[0] + p11[0]) / 2, cy = (p00[1] + p11[1]) / 2
          ctx.beginPath()
          for (const [k, q] of [p00, p10, p11, p01].entries()) { const dx = q[0] - cx, dy = q[1] - cy, l = Math.hypot(dx, dy) || 1; ctx[k ? 'lineTo' : 'moveTo'](q[0] + dx / l * 0.6, q[1] + dy / l * 0.6) }
          ctx.clip()
          ctx.setTransform(dpr * a, dpr * b, dpr * cc, dpr * d, dpr * (p00[0] - a * u0 - cc * v0), dpr * (p00[1] - b * u0 - d * v0))
          ctx.drawImage(img, 0, 0)
          ctx.restore()
        }
      }).catch(() => undefined)
    }
    return () => { live = false }
  }, [geo, image, have, w, h])
  return <canvas ref={ref} className="plan__image" style={{ width: w, height: h }} aria-hidden="true" />
}

/** The 2D plan: true scale, the road running left to right by station, as an engineer's plan sheet reads. */
const HERE_FT = 13                      // the you-are-here tick spans the road: this far either side of the centre line

export function PlanView(p: Props) {
  const host = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 860, h: 540 })
  useEffect(() => {
    const el = host.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  // pan and zoom, as on a web map: drag moves the plan, the wheel zooms about the cursor. Moving to another station
  // re-centres on it and keeps the zoom.
  const [zoom, setZoom] = useState(1)
  const [shift, setShift] = useState({ s: 0, o: 0 })
  useEffect(() => { setShift({ s: 0, o: 0 }) }, [p.station])
  const before = (p.before ?? 300) * zoom, after = (p.after ?? 500) * zoom
  const from = p.station + shift.s - before, to = p.station + shift.s + after
  const k = size.w / (to - from)
  const ky = p.ky ?? 1
  const X = (s: number) => (s - from) * k, Y = (o: number) => size.h * 0.5 + (o - shift.o) * k * ky
  const view = useRef({ from, k, ky, zoom, shift, span: (p.before ?? 300) + (p.after ?? 500), w: size.w, h: size.h, station: p.station, before: p.before ?? 300 })
  view.current = { from, k, ky, zoom, shift, span: (p.before ?? 300) + (p.after ?? 500), w: size.w, h: size.h, station: p.station, before: p.before ?? 300 }
  const drag = useRef<{ x: number; y: number; s: number; o: number; moved: boolean } | null>(null)
  const dragged = useRef(false)
  useEffect(() => {
    const el = host.current
    if (!el) return
    const wheel = (e: WheelEvent) => {
      e.preventDefault()
      const v = view.current, r = el.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top
      const z = Math.min(6, Math.max(0.12, v.zoom * Math.exp(e.deltaY * 0.0015)))
      if (z === v.zoom) return
      const sAt = v.from + x / v.k, oAt = (y - v.h / 2) / (v.k * v.ky) + v.shift.o
      const k2 = v.w / (v.span * z)
      setZoom(z)
      setShift({ s: sAt - x / k2 - (v.station - v.before * z), o: oAt - (y - v.h / 2) / (k2 * v.ky) })
    }
    el.addEventListener('wheel', wheel, { passive: false })
    return () => el.removeEventListener('wheel', wheel)
  }, [])
  const panned = zoom !== 1 || shift.s !== 0 || shift.o !== 0
  const pr = useProjected(p, from, to)
  const [hover, setHover] = useState<number | null>(null)
  if (!p.table?.length || !p.sections?.length) return <div className="plan" ref={host}><div className="ev__empty">Loading the plan…</div></div>
  const d: PlanData = { table: p.table, sections: p.sections, markings: p.markings, contours: p.contours, profile: p.profile, assets: p.assets, roughness: p.roughness }
  const grid = 50 * k
  // north on the straightened plan: up-station runs right, right of travel runs down (stretched by ky)
  const b = ((bearingAt(p.table, (from + to) / 2) ?? p.names.az) * Math.PI) / 180
  const northDeg = (Math.atan2(Math.cos(b), Math.sin(b) * ky) * 180) / Math.PI
  const sel = p.assets?.find(a => a.id === p.selected)
  const scaleFt = [50, 100, 200].find(f => f * k >= 90) ?? 200
  return (
    <div className="plan" ref={host} style={{ backgroundSize: `${grid}px ${grid * ky}px`, backgroundPosition: `${-X(Math.floor(from / 50) * 50)}px ${Y(0)}px` }}>
      {p.image && <ImageBase image={p.image} table={p.table} from={from} to={to} X={X} Y={Y} w={size.w} h={size.h} />}
      <svg width={size.w} height={size.h} className="plan__svg" role="img" aria-label={`Plan from ${sta(from)} to ${sta(to)} at true scale`}
        onMouseMove={e => { const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect(); setHover(from + (e.clientX - r.left) / k) }}
        onMouseLeave={() => setHover(null)} onClick={() => { if (dragged.current) { dragged.current = false; return } if (hover != null) { p.onSelect(null); p.onPick(hover) } }}
        onPointerDown={e => { if (e.button !== 0) return; drag.current = { x: e.clientX, y: e.clientY, s: shift.s, o: shift.o, moved: false } }}
        onPointerMove={e => {
          const d = drag.current
          if (!d) return
          const dx = e.clientX - d.x, dy = e.clientY - d.y
          if (!d.moved && Math.hypot(dx, dy) < 4) return
          if (!d.moved) { d.moved = true; (e.currentTarget as SVGSVGElement).setPointerCapture(e.pointerId) }
          setShift({ s: d.s - dx / k, o: d.o - dy / (k * ky) })
        }}
        onPointerUp={() => { dragged.current = !!drag.current?.moved; drag.current = null }}
        style={{ cursor: drag.current?.moved ? 'grabbing' : undefined }}>
        {planLayers(d, pr, { from, to, X, Y, k, overlay: p.overlay, selected: p.selected, onSelect: id => p.onSelect(id), cut: p.cut, names: p.names, base: !!p.image, wheels: !p.draw })}
        {p.draw && <DrawSvg draw={p.draw} sections={p.sections} from={from} to={to} X={X} Y={Y} w={size.w} focus={p.focus} onPick={p.onPick} />}
        {/* where you are: a short tick across the road with its station, not a line through the whole view */}
        <g className="plan__here" aria-label={`You are at ${sta(p.station)}`}>
          <line x1={X(p.station)} x2={X(p.station)} y1={Math.min(Y(-HERE_FT), Y(HERE_FT))} y2={Math.max(Y(-HERE_FT), Y(HERE_FT))} />
          <text x={X(p.station)} y={Math.min(Y(-HERE_FT), Y(HERE_FT)) - 6} textAnchor="middle">{sta(p.station)}</text>
        </g>
        {hover != null && <line x1={X(hover)} x2={X(hover)} y1={Math.min(Y(-HERE_FT), Y(HERE_FT))} y2={Math.max(Y(-HERE_FT), Y(HERE_FT))} className="plan__cursor" />}
      </svg>
      {sel && p.overlay !== 'pavement' && (
        <span className="ev__chip is-sel plan__chip" style={{ left: X(sel.ref.station_ft), top: Y(sel.ref.offset_ft ?? 0) - 10 }}>
          <i aria-hidden="true" />{ASSET_CLASS[sel.class].label} · {typeof sel.dims?.offset_from_edge_ft?.value === 'number' ? `${sel.dims.offset_from_edge_ft.value} ft from edge` : sta(sel.ref.station_ft)}
        </span>
      )}
      <NorthArrow deg={northDeg} className="plan__compass" />
      {panned && <button type="button" className="btn plan__reset" onClick={() => { setZoom(1); setShift({ s: 0, o: 0 }) }}>Reset view</button>}
      <div className="ev__scale">
        <span className="plan__bar"><span>{scaleFt} ft</span><i style={{ width: scaleFt * k }} /></span>
        <span>Grid 50 ft · 1 ft contours{p.image ? ' · on the LiDAR image' : ''}{ky !== 1 ? ` · widths × ${ky}` : ''}</span>
      </div>
    </div>
  )
}
