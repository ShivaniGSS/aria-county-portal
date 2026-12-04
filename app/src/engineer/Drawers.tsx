import { useEffect, useMemo, useRef, useState } from 'react'
import type { Asset, ContourLine, Marking, ProfilePoint, Roughness, Section } from '../contract'
import type { StationTable } from '../map/along'
import type { SideNames } from './naming'
import { planLayers, useProjected, type PlanData } from './PlanView'
import { bearingAt, planNorth } from '../ui/NorthArrow'
import type { Decision } from '../data/decisions'
import { sta } from '../data/format'
import { IRI_BANDS } from '../data/roughness'

const fmt = (v: number | null | undefined, d = 1) => (v == null || !Number.isFinite(v) ? '–' : v.toFixed(d))
const iriColour = (v: number) => (v < 95 ? IRI_BANDS[0].color : v <= 170 ? IRI_BANDS[1].color : IRI_BANDS[2].color)

function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(860)
  useEffect(() => { const el = ref.current; if (!el) return; const ro = new ResizeObserver(() => setW(el.clientWidth || 860)); ro.observe(el); return () => ro.disconnect() }, [])
  return [ref, w] as const
}

/** Profile drawer (board 04): crown and both ditch bottoms, the same stations as the plan above it, 10x vertical. */
export function ProfileDrawer({ profile, station, onPick, onClose, before = 300, after = 500, ditchL = 'Left', ditchR = 'Right' }: { profile: ProfilePoint[]; station: number; onPick: (s: number) => void; onClose: () => void; before?: number; after?: number; ditchL?: string; ditchR?: string }) {
  const from = station - before, to = station + after
  const pts = profile.filter(p => p.station_ft >= from && p.station_ft <= to && typeof p.crown_z_ft === 'number')
  const [hover, setHover] = useState<number | null>(null)
  const [box, W] = useWidth()
  const H = 112, padL = 0, padB = 18
  const fx = (W - padL) / (to - from)
  const zs = pts.flatMap(p => [p.crown_z_ft, p.ditch_left_z_ft, p.ditch_right_z_ft]).filter((z): z is number => typeof z === 'number')
  const zMin = Math.floor(Math.min(...zs, 0 + (zs[0] ?? 0))), zMax = Math.ceil(Math.max(...zs))
  const fz = Math.min(fx * 10, (H - padB - 10) / Math.max(1, zMax - zMin))         // 10x vertical, unless it will not fit
  const X = (s: number) => padL + (s - from) * fx, Y = (z: number) => H - padB - (z - zMin) * fz
  const line = (k: 'crown_z_ft' | 'ditch_left_z_ft' | 'ditch_right_z_ft') => pts.filter(p => typeof p[k] === 'number').map((p, i) => `${i ? 'L' : 'M'}${X(p.station_ft).toFixed(1)},${Y(p[k] as number).toFixed(1)}`).join('')
  const low = pts.reduce<ProfilePoint | null>((b, p) => (!b || p.crown_z_ft! < b.crown_z_ft! ? p : b), null)
  const here = pts.length ? pts.reduce((b, p) => (Math.abs(p.station_ft - station) < Math.abs(b.station_ft - station) ? p : b), pts[0]!) : undefined
  const at = hover != null ? pts.reduce((b, p) => (Math.abs(p.station_ft - hover) < Math.abs(b.station_ft - hover) ? p : b), pts[0]!) : null
  const exag = (fz / fx).toFixed(0)
  return (
    <section className="drawer" aria-label="Profile" ref={box}>
      <div className="drawer__head"><strong>Profile</strong><span>Same stations as the plan above · {exag}× vertical</span>
        <span className="drawer__legend"><i className="lg-crown" />Road crown <i className="lg-ditch" />{ditchR} ditch <i className="lg-ditch lg-ditch--l" />{ditchL} ditch</span>
        <button type="button" className="drawer__x" aria-label="Close the profile" onClick={onClose}>×</button></div>
      <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="drawer__svg" role="img" aria-label={`Profile from ${sta(from)} to ${sta(to)}`}
        onMouseMove={e => { const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect(); setHover(from + ((e.clientX - r.left) * W / r.width - padL) / fx) }}
        onMouseLeave={() => setHover(null)} onClick={() => hover != null && onPick(Math.max(0, hover))}>
        {Array.from({ length: Math.floor((to - from) / 100) + 1 }, (_, i) => Math.ceil(from / 100) * 100 + i * 100).filter(s => s <= to).map(s => (
          <g key={s}><line x1={X(s)} x2={X(s)} y1={6} y2={H - padB} className="drawer__grid" /><text x={X(s)} y={H - 6} className="drawer__tick" textAnchor="middle">{sta(s)}</text></g>
        ))}
        {Array.from({ length: zMax - zMin + 1 }, (_, i) => zMin + i).filter((z, _i, a) => a.length < 12 || z % 2 === 0).map(z => (
          <g key={z}><line x1={padL} x2={W} y1={Y(z)} y2={Y(z)} className="drawer__grid" /><text x={6} y={Y(z) - 2} className="drawer__tick">{z}</text></g>
        ))}
        <path d={line('ditch_left_z_ft')} className="drawer__ditch drawer__ditch--l" />
        <path d={line('ditch_right_z_ft')} className="drawer__ditch drawer__ditch--r" />
        <path d={line('crown_z_ft')} className="drawer__crown" />
        {low && <g><circle cx={X(low.station_ft)} cy={Y(low.crown_z_ft!)} r={4} className="drawer__low" /><text x={X(low.station_ft) + 6} y={Y(low.crown_z_ft!) + 14} className="drawer__label">Low point {sta(low.station_ft)} · {low.crown_z_ft!.toFixed(2)}</text></g>}
        {here && <circle cx={X(station)} cy={Y(here.crown_z_ft!)} r={4.5} className="drawer__here"><title>{`You are at ${sta(station)}`}</title></circle>}
        {at && <g><line x1={X(at.station_ft)} x2={X(at.station_ft)} y1={4} y2={H - padB} className="drawer__cursor" />
          <text x={Math.min(W - 230, X(at.station_ft) + 6)} y={16} className="drawer__label">{sta(at.station_ft)} · crown {fmt(at.crown_z_ft, 2)} · grade {fmt(at.grade_pct, 2)}% · ditches L {fmt(at.ditch_left_z_ft, 2)} R {fmt(at.ditch_right_z_ft, 2)}</text></g>}
      </svg>

    </section>
  )
}

export interface SectionMeasure {
  s: number; pts: [number, number][]; eL: number; eR: number; dL: [number, number] | null; dR: [number, number] | null; crown: number
  zAt: (o: number) => number; foreL: number | null; foreR: number | null; laneL?: number; laneR?: number; rows: [string, string][]
  /** the compact 3D card: one column per side */
  table: { head: [string, string]; rows: [string, string, string][]; foot: string }
}

/** The numbers an engineer reads off a cross-section, measured from the LiDAR section and the painted lines. */
export function measureSection(section: Section, markings?: Marking[], names?: { ditchL: string; ditchR: string }): SectionMeasure {
  const s = section.ref.station_ft, c = section.ref.offset_ft ?? 0
  const pts = [...section.points].sort((a, b) => a[0]! - b[0]!).map(([o, z]) => [o! + c, z!] as [number, number])
  const eL = section.pavement_edge_ft?.L ?? -10, eR = section.pavement_edge_ft?.R ?? 10
  const zAt = (o: number) => { let j = 1; while (j < pts.length - 1 && pts[j]![0] < o) j++; const [a, za] = pts[j - 1]!, [b, zb] = pts[j]!; return za + (zb - za) * (o - a) / ((b - a) || 1) }
  const covering = (markings ?? []).filter(m => m.type === 'edge' && m.ref.station_ft <= s && (m.ref.station_end_ft ?? m.ref.station_ft) >= s)
  const laneL = covering.filter(m => (m.ref.offset_ft ?? 0) < 0).map(m => -m.ref.offset_ft!).sort((a, b) => a - b)[0]
  const laneR = covering.filter(m => (m.ref.offset_ft ?? 0) > 0).map(m => m.ref.offset_ft!).sort((a, b) => a - b)[0]
  // the published ditch and foreslope (the roadside ditch, not the lowest ground in the section, which can be a field
  // 60 ft out); the card's own reading of the points only where a section has none
  type Pub = { value?: number | null } | undefined
  const pub = (f: unknown, k: 'L' | 'R') => ((f as Record<string, Pub> | undefined)?.[k])?.value ?? null
  const dOff = section.ditch_offset_ft as { L?: number | null; R?: number | null } | undefined
  const ditch = (side: -1 | 1): [number, number] | null => {
    const o = dOff?.[side < 0 ? 'L' : 'R']
    if (typeof o === 'number') return [o, zAt(o)]
    const q = pts.filter(([x]) => side < 0 ? x < eL - 2 : x > eR + 2); return q.reduce<[number, number] | null>((b, p) => (!b || p[1] < b[1] ? p : b), null)
  }
  const dL = ditch(-1), dR = ditch(1), crown = zAt(0)
  const fore = (side: -1 | 1, d: [number, number] | null) => {
    const v = pub(section.foreslope_ratio, side < 0 ? 'L' : 'R'); if (v != null) return v
    if (!d) return null; const e = side < 0 ? eL : eR; const run = Math.abs(d[0] - e), rise = zAt(e) - d[1]; return rise > 0.2 ? run / rise : null
  }
  const foreL = fore(-1, dL), foreR = fore(1, dR)
  const cs = section.cross_slope_pct, dr = section.edge_dropoff_in
  const sh = section.shoulder_edge_ft
  const edgesFound = !section.quality?.flags?.includes('edges-assumed')
  const rows: [string, string][] = edgesFound ? [] : [['Pavement edges', 'not measured here']]
  const where = (k: 'L' | 'R', d: [number, number] | null) => {
    const o = dOff?.[k] ?? d?.[0]
    if (o == null) return '–'
    return `${fmt(Math.abs(o))} ft from centre, ${fmt(Math.abs(o - (k === 'L' ? eL : eR)))} ft past the edge`
  }
  const drop = (k: 'L' | 'R', d: [number, number] | null) => { const v = pub(section.ditch_depth_ft, k) ?? (d ? zAt(k === 'L' ? eL : eR) - d[1] : null); return v == null ? '–' : `${fmt(v, 2)} ft` }
  const fs = (k: 'L' | 'R', own: number | null) => { const v = pub(section.foreslope_ratio, k) ?? own; return v ? `1V:${fmt(v)}H` : '–' }
  const nL = names?.ditchL ?? 'Left', nR = names?.ditchR ?? 'Right'
  rows.push(...([
    ['Lane widths', laneL != null && laneR != null ? `${fmt(laneL, 2)}, ${fmt(laneR, 2)} ft` : 'no edge lines here'],
    ['Pavement width', `${fmt(eR - eL)} ft`],
    ['Cross slope', `${fmt(cs?.L?.value)}%, ${fmt(cs?.R?.value)}%`],
    ['Shoulders', sh ? `${sh.L != null ? fmt(eL - sh.L) : '–'}, ${sh.R != null ? fmt(sh.R - eR) : '–'} ft` : 'not measured (soil strip, no paved shoulder)'],
    ['Edge drop-off', `${fmt(dr?.L?.value)}, ${fmt(dr?.R?.value)} in`],
    ['Foreslopes', `${fs('L', foreL)}, ${fs('R', foreR)}`],
    [`${nL} ditch bottom`, where('L', dL)],
    [`${nL} drop, edge to ditch`, drop('L', dL)],
    [`${nR} ditch bottom`, where('R', dR)],
    [`${nR} drop, edge to ditch`, drop('R', dR)],
  ] as [string, string][]).filter(([k]) => edgesFound || !['Pavement width', 'Shoulders', 'Edge drop-off', 'Foreslopes'].includes(k) && !k.includes('edge to ditch')))
  // the compact card in 3D: one column per side, short labels, one footer line (the full list stays in the 2D drawing)
  const past = (k: 'L' | 'R', d: [number, number] | null) => { const o = dOff?.[k] ?? d?.[0]; return o == null ? '–' : fmt(Math.abs(o - (k === 'L' ? eL : eR))) }
  const ditchDrop = (k: 'L' | 'R', d: [number, number] | null) => drop(k, d).replace(' ft', '')
  const fsShort = (k: 'L' | 'R', own: number | null) => fs(k, own).replace('1V:', '1:').replace('H', '')
  const table = {
    head: [nL, nR] as [string, string],
    rows: (edgesFound ? [
      ['Edge drop-off, in', fmt(dr?.L?.value), fmt(dr?.R?.value)],
      ['Foreslope', fsShort('L', foreL), fsShort('R', foreR)],
      ['Ditch, ft past edge', past('L', dL), past('R', dR)],
      ['Edge to ditch, ft', ditchDrop('L', dL), ditchDrop('R', dR)],
    ] : [['Ditch, ft from centre', dOff?.L != null ? fmt(Math.abs(dOff.L)) : '–', dOff?.R != null ? fmt(Math.abs(dOff.R)) : '–']]) as [string, string, string][],
    foot: edgesFound ? `Pavement ${fmt(eR - eL)} ft · cross slope ${fmt(cs?.L?.value)}% / ${fmt(cs?.R?.value)}% · no paved shoulder` : 'Pavement edges not measured here',
  }
  return { s, pts, eL, eR, dL, dR, crown, zAt, foreL, foreR, laneL, laneR, rows, table }
}

/** Section card (board 06): the measured cross-section at the cut, 4x vertical, filled ground, every width and slope labelled. */
export function SectionCard({ section, markings, assets, onStep, onClose, cut }: { section?: Section; markings?: Marking[]; assets?: Asset[]; onStep: (d: -1 | 1) => void; onClose: () => void; cut?: number }) {
  const [folded, setFolded] = useState(false)
  const btns = <><button type="button" className="drawer__x" aria-label={folded ? 'Show the section' : 'Fold to the title'} aria-expanded={!folded} onClick={() => setFolded(f => !f)}>{folded ? '+' : '–'}</button>
    <button type="button" className="drawer__x" aria-label="Close the section" onClick={onClose}>×</button></>
  if (!section) return <section className="seccard"><div className="drawer__head"><strong>Section</strong><span>No cross-section here</span><span className="drawer__step">{btns}</span></div></section>
  const m = measureSection(section, markings)
  const W = 500, H = 240, fx = W / 132, fz = fx * 4
  const X = (o: number) => W / 2 + o * fx, Y = (z: number) => 110 - (z - m.crown) * fz
  const vis = m.pts.filter(([o]) => Math.abs(o) <= 66)
  const outline = vis.map(([o, z], i) => `${i ? 'L' : 'M'}${X(o).toFixed(1)},${Y(z).toFixed(1)}`).join('')
  const fill = `${outline}L${X(vis[vis.length - 1]![0])},${H}L${X(vis[0]![0])},${H}Z`
  const cs = section.cross_slope_pct, dr = section.edge_dropoff_in
  const near = (assets ?? []).filter(a => (a.class === 'utility_pole' || a.class === 'sign') && Math.abs(a.ref.station_ft - m.s) <= 15 && Math.abs(a.ref.offset_ft ?? 99) < 64)
  const big = (v?: number | null) => typeof v === 'number' && v >= 2
  return (
    <section className="seccard" aria-label={`Section at ${sta(m.s)}`}>
      <div className="drawer__head"><strong>Section A · {sta(m.s)}</strong><span title="Looking up station, drawn 4× vertical">{cut != null && Math.abs(cut - m.s) >= 1 ? `nearest to ${sta(cut)}` : 'looking up station'} · 4× vertical</span>
        <span className="drawer__step"><button type="button" aria-label="Cut 25 ft back" onClick={() => onStep(-1)}>‹</button><button type="button" aria-label="Cut 25 ft forward" onClick={() => onStep(1)}>›</button>{btns}</span></div>
      {!folded && <svg viewBox={`0 0 ${W} ${H}`} className="drawer__svg sec__svg" role="img" aria-label={`Cross-section at ${sta(m.s)}`}>
        {[-60, -40, -20, 0, 20, 40, 60].map(o => <line key={o} x1={X(o)} x2={X(o)} y1={0} y2={H} className="sec__grid" />)}
        <path d={fill} className="sec__fill" />
        <line x1={X(m.eL)} x2={X(m.eR)} y1={Y(m.zAt(m.eL)) + 2} y2={Y(m.zAt(m.eR)) + 2} className="sec__pave" />
        <path d={outline} className="sec__ground" />
        <text x={X(m.eL / 2)} y={Y(m.zAt(m.eL / 2)) - 10} textAnchor="middle" className="sec__t">{fmt(cs?.L?.value)}%</text>
        <text x={X(m.eR / 2)} y={Y(m.zAt(m.eR / 2)) - 10} textAnchor="middle" className="sec__t">{fmt(cs?.R?.value)}%</text>
        {big(dr?.R?.value) && <g className="sec__alert"><circle cx={X(m.eR)} cy={Y(m.zAt(m.eR))} r={8} /><text x={X(m.eR / 2)} y={Y(m.zAt(m.eR)) + 44} textAnchor="middle">Drop-off {fmt(dr?.R?.value)} in</text></g>}
        {big(dr?.L?.value) && <g className="sec__alert"><circle cx={X(m.eL)} cy={Y(m.zAt(m.eL))} r={8} /><text x={X(m.eL / 2)} y={Y(m.zAt(m.eL)) + 44} textAnchor="middle">Drop-off {fmt(dr?.L?.value)} in</text></g>}
        {m.foreL && m.dL && <text x={X((m.dL[0] + m.eL) / 2)} y={Y((m.dL[1] + m.zAt(m.eL)) / 2) + 18} textAnchor="middle" className="sec__t">1V:{fmt(m.foreL)}H</text>}
        {m.foreR && m.dR && <text x={X((m.dR[0] + m.eR) / 2)} y={Y((m.dR[1] + m.zAt(m.eR)) / 2) + 18} textAnchor="middle" className="sec__t">1V:{fmt(m.foreR)}H</text>}
        {near.map(a => { const o = a.ref.offset_ft ?? 0, e = a.dims?.offset_from_edge_ft?.value; return (
          <g key={a.id} className="sec__alert"><line x1={X(o)} x2={X(o)} y1={Y(m.zAt(o))} y2={Y(m.zAt(o)) - 70} strokeWidth={4} />
            <text x={X(o) + (o > 0 ? -8 : 8)} y={Y(m.zAt(o)) - 58} textAnchor={o > 0 ? 'end' : 'start'}>{a.class === 'sign' ? 'Sign' : 'Pole'}{typeof e === 'number' ? ` ${e} ft from edge` : ''}</text></g>) })}
      </svg>}
    </section>
  )
}

/** Ruts and roughness drawer: the cross-profile across both lanes at the station, and IRI per wheel path along the road. */
export function RutsDrawer({ section, roughness, station, onPick, onClose }: { section?: Section; roughness: Roughness[]; station: number; onPick: (s: number) => void; onClose: () => void }) {
  const from = station - 300, to = station + 700
  const W = 420, H = 160
  const unpaved = (r: Roughness) => (r.quality?.flags ?? []).some(f => f.startsWith('unpaved'))
  const recs = roughness.filter(r => r.base_length_ft === 100 && r.ref.station_ft >= from - 100 && r.ref.station_ft <= to && !unpaved(r))
  const here = (lane: 'L' | 'R') => roughness.find(r => r.lane === lane && r.wheel_path === 'mean' && r.base_length_ft === 528 && station >= r.ref.station_ft && station < (r.ref.station_end_ft ?? 0))
  const onGravel = [here('L'), here('R')].some(r => r && unpaved(r))
  const ruts = [here('L')?.rut_in?.value, here('R')?.rut_in?.value].filter((v): v is number => typeof v === 'number')
  // under the LiDAR's detection limit the pipeline publishes no number and flags the record instead
  const noRut = (lane: 'L' | 'R') => !!here(lane)?.quality?.flags?.includes('no-measurable-rutting')
  const rutText = (lane: 'L' | 'R') => (noRut(lane) ? 'no measurable rut' : `rut ${fmt(here(lane)?.rut_in?.value, 2)} in`)
  // cross-profile, 20x vertical, pavement only
  let prof: JSX.Element | null = null
  if (section) {
    const c = section.ref.offset_ft ?? 0
    const eL = section.pavement_edge_ft?.L ?? -10, eR = section.pavement_edge_ft?.R ?? 10
    const pts = section.points.map(([o, z]) => [o! + c, z!] as [number, number]).filter(([o]) => o >= eL - 1 && o <= eR + 1).sort((a, b) => a[0] - b[0])
    if (pts.length > 3) {
      const z0 = Math.max(...pts.map(p => p[1])), fx = (W - 20) / (eR - eL + 2), fz = fx * 20
      const X = (o: number) => 10 + (o - eL + 1) * fx, Y = (z: number) => 30 + (z0 - z) * fz
      prof = (
        <svg viewBox={`0 0 ${W} ${H}`} className="drawer__svg" role="img" aria-label="Cross-profile across both lanes">
          <path d={pts.map(([o, z], i) => `${i ? 'L' : 'M'}${X(o).toFixed(1)},${Y(z).toFixed(1)}`).join('')} className="drawer__crown" />
          {[-7.65, -2.05, 2.05, 7.65].map(o => <line key={o} x1={X(o)} x2={X(o)} y1={20} y2={H - 26} className="drawer__wp" />)}
          <line x1={X(0)} x2={X(0)} y1={14} y2={H - 26} className="sec__cl" />
          <text x={X(-4.85)} y={H - 10} textAnchor="middle" className="drawer__tick">Left lane · {rutText('L')}</text>
          <text x={X(4.85)} y={H - 10} textAnchor="middle" className="drawer__tick">Right lane · {rutText('R')}</text>
        </svg>
      )
    }
  }
  const fx = (W - 40) / (to - from), maxV = Math.max(250, ...recs.map(r => (r.iri_corrected_in_mi?.value as number) ?? 0))
  const X = (s: number) => 34 + (s - from) * fx, Y = (v: number) => H - 22 - (v / maxV) * (H - 36)
  const series = (lane: 'L' | 'R', wp: 'outer' | 'inner' | 'mean') => recs.filter(r => r.lane === lane && r.wheel_path === wp).sort((a, b) => a.ref.station_ft - b.ref.station_ft)
  const lane: 'L' | 'R' = 'R'
  return (
    <section className="drawer drawer--split" aria-label="Ruts and roughness">
      <div className="drawer__head"><strong>Ruts and roughness · {sta(station)}</strong><span>6-ft straightedge · IRI per 100 ft</span>
        <button type="button" className="drawer__x" aria-label="Close" onClick={onClose}>×</button></div>
      <div className="drawer__cols">
        <figure><figcaption>Across both lanes · 20× vertical · wheel paths dashed</figcaption>{prof ?? <p className="drawer__note">No cross-section here.</p>}
          <p className="drawer__note">{onGravel ? 'Gravel surface: not rated.' : (noRut('L') && noRut('R')) || (ruts.length && Math.max(...ruts) < 0.1) ? 'No measurable rutting: under what the LiDAR can detect.' : 'Rut depth from a 6-ft straightedge.'}</p></figure>
        <figure><figcaption>Right lane (direction of survey) · outer, inner, and their mean (MRI)</figcaption>
          <svg viewBox={`0 0 ${W} ${H}`} className="drawer__svg" role="img" aria-label="IRI per 100 ft for the right lane" onClick={e => { const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect(); onPick(from + ((e.clientX - r.left) * W / r.width - 34) / fx) }}>
            {[95, 170].map(v => <g key={v}><line x1={34} x2={W - 6} y1={Y(v)} y2={Y(v)} className="drawer__band" /><text x={30} y={Y(v) + 3} textAnchor="end" className="drawer__tick">{v}</text></g>)}
            {series(lane, 'mean').map(r => { const v = (r.iri_corrected_in_mi?.value as number) ?? 0; return <rect key={r.ref.station_ft} x={X(r.ref.station_ft)} width={Math.max(1, 100 * fx - 1)} y={Y(v)} height={Y(0) - Y(v)} fill={iriColour(v)} opacity={0.35} /> })}
            {(['outer', 'inner'] as const).map(wp => <path key={wp} className={`drawer__iri drawer__iri--${wp}`}
              d={series(lane, wp).map((r, i) => `${i ? 'L' : 'M'}${(X(r.ref.station_ft) + 50 * fx).toFixed(1)},${Y((r.iri_corrected_in_mi?.value as number) ?? 0).toFixed(1)}`).join('')} />)}
            <line x1={X(station)} x2={X(station)} y1={8} y2={H - 22} className="drawer__here" />
            {[0, 500, 1000].map(d => <text key={d} x={X(from + d)} y={H - 6} textAnchor="middle" className="drawer__tick">{sta(from + d)}</text>)}
          </svg></figure>
      </div>
    </section>
  )
}

interface SheetProps {
  sheet: number; sheets: number; onSheet: (n: number) => void
  table: StationTable; contours?: ContourLine[]
  profile: ProfilePoint[]; sections: Section[]; markings: Marking[]; assets: Asset[]; roughness?: Roughness[]; decisions: Decision[]; lowSpots?: Decision[]
  surface?: { from_ft: number; to_ft: number; type: string }[]
  names: SideNames
  station: number; onPick: (s: number) => void; onDecision: (d: Decision) => void; picked?: Decision
}

/** Strip (board 08): one 1,000-ft plan-and-profile sheet as a Civil 3D sheet reads, numbers banded every 100 ft. */
export function StripSheet(p: SheetProps) {
  const from = p.sheet * 1000, to = from + 1000
  const W = 1760, L = 225, R = 1728, fx = (R - L) / 1000
  const X = (s: number) => L + (s - from) * fx
  const [hover, setHover] = useState<number | null>(null)
  const PT = 60, PH = 350, Yo = (o: number) => PT + PH / 2 + o * fx
  const pr = useProjected({ table: p.table, contours: p.contours, markings: p.markings }, from, to)
  const prof = p.profile.filter(q => q.station_ft >= from - 25 && q.station_ft <= to + 25)
  const zs = prof.flatMap(q => [q.crown_z_ft, q.ditch_left_z_ft, q.ditch_right_z_ft]).filter((z): z is number => typeof z === 'number')
  const zMin = Math.floor(Math.min(...zs)), zMax = Math.max(zMin + 8, Math.ceil(Math.max(...zs)))
  const VT = 440, VH = 250, fz = Math.min(fx * 10, (VH - 50) / Math.max(1, zMax - zMin)), zBase = zMin - 1
  const Yz = (z: number) => VT + VH - 8 - (z - zBase) * fz
  const pline = (k: 'crown_z_ft' | 'ditch_left_z_ft' | 'ditch_right_z_ft') => prof.filter(q => typeof q[k] === 'number').map((q, i) => `${i ? 'L' : 'M'}${X(q.station_ft).toFixed(1)},${Yz(q[k] as number).toFixed(1)}`).join('')
  const cols = Array.from({ length: 10 }, (_, i) => from + i * 100)
  const near = (s: number) => prof.reduce<ProfilePoint | undefined>((b, q) => (!b || Math.abs(q.station_ft - s) < Math.abs(b.station_ft - s) ? q : b), undefined)
  // the segment holding the column's middle (segments start 20 ft off the 100-ft grid)
  const iri = (s: number, lane: 'L' | 'R') => p.roughness?.find(r => r.lane === lane && r.wheel_path === 'mean' && r.base_length_ft === 100
    && r.ref.station_ft <= s + 50 && s + 50 < (r.ref.station_end_ft ?? r.ref.station_ft + 100))
  const lows = (p.lowSpots ?? p.decisions.filter(d => d.kind === 'ditch-low')).filter(d => d.station_ft >= from && d.station_ft < to)
  const BT = 720, BH = 50
  const iriCell = (lane: 'L' | 'R') => (s: number): [string, string | undefined] => {
    const r = iri(s, lane), v = r?.iri_corrected_in_mi?.value
    if (r?.quality?.flags?.some(f => f.startsWith('unpaved'))) return ['gravel', undefined]
    if (r?.quality?.flags?.includes('near-noise-floor')) return ['not rated', undefined]          // as the Ride layer: too smooth to rate
    return typeof v === 'number' ? [String(v), v > 170 ? '#F7D9C9' : v >= 95 ? '#E6DFF7' : '#E3F0E6'] : ['–', undefined]
  }
  const rutCell = (s: number): [string, string | undefined] => {
    const rs = (['L', 'R'] as const).map(l => iri(s, l)).filter(r => r?.rut_in && !r.quality?.flags?.some(f => f.startsWith('unpaved')))
    if (!rs.length) return ['–', undefined]
    const d = rs.map(r => r!.rut_in!.value).filter((v): v is number => typeof v === 'number')
    return [d.length ? Math.max(...d).toFixed(2) : 'none', undefined]
  }
  // grade over 100 ft of the profile, as the Grades layer reads it
  const grade100 = (s: number) => { const a = near(s), b = near(s + 100); return a && b && b.station_ft > a.station_ft && typeof a.crown_z_ft === 'number' && typeof b.crown_z_ft === 'number' ? (100 * (b.crown_z_ft - a.crown_z_ft)) / (b.station_ft - a.station_ft) : undefined }
  const bands: [string, (s: number) => [string, string | undefined]][] = [
    ['Crown elev. ft', s => [fmt(near(s)?.crown_z_ft, 1), undefined]],
    ['Grade % (100 ft)', s => { const g = grade100(s); return [typeof g === 'number' ? `${g >= 0 ? '+' : ''}${g.toFixed(1)}` : '–', undefined] }],
    [`IRI, ${p.names.laneL} lane`, iriCell('L')],
    [`IRI, ${p.names.laneR} lane`, iriCell('R')],
    ['Rut, in', rutCell],
  ]
  const dr = BT + bands.length * BH
  const flow = (side: 'left' | 'right', y: number) => cols.map(s => {
    const a = near(s + 25), b = near(s + 75)
    const za = a?.[`ditch_${side}_z_ft`], zb = b?.[`ditch_${side}_z_ft`]
    if (typeof za !== 'number' || typeof zb !== 'number') return null
    const dir = zb < za ? 1 : -1, x = X(s + 50)
    return <path key={`${side}${s}`} d={`M${x - 6 * dir},${y - 6}L${x + 3 * dir},${y}L${x - 6 * dir},${y + 6}`} className="strip__flow" />
  })
  const H = dr + BH + 110
  const d: PlanData = { table: p.table, sections: p.sections, markings: p.markings, contours: p.contours, profile: p.profile, assets: p.assets }
  return (
    <div className="strip">
      <svg viewBox={`0 0 ${W} ${H}`} className="strip__svg" role="img" aria-label={`Plan and profile sheet ${sta(from)} to ${sta(to)}`}
        onMouseMove={e => { const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect(); const s = from + ((e.clientX - r.left) * W / r.width - L) / fx; setHover(s >= from && s <= to ? s : null) }}
        onMouseLeave={() => setHover(null)} onClick={() => hover != null && p.onPick(hover)}>
        <defs><clipPath id="strip-plan"><rect x={L} y={PT} width={R - L} height={PH} /></clipPath></defs>
        {Array.from({ length: 21 }, (_, i) => from + i * 50).map(s => (
          <g key={s}><line x1={X(s)} x2={X(s)} y1={s % 100 === 0 ? 38 : 44} y2={52} className="strip__axis" />{s % 100 === 0 && <text x={X(s)} y={30} textAnchor="middle" className="strip__st">{sta(s)}</text>}</g>
        ))}
        <line x1={L} x2={R} y1={58} y2={58} className="strip__sel" />
        <text x={32} y={90} className="strip__h">Plan</text><text x={32} y={122} className="strip__hs">True scale</text><text x={32} y={150} className="strip__hs">Contours 1 ft</text>
        <g transform={`translate(64 300) rotate(${planNorth(bearingAt(p.table, (from + to) / 2) ?? p.names.az)}) scale(2.4)`} aria-label="North arrow">
          <path d="M0 -12 L-6 10 L0 6 Z" fill="#1F1F1F" /><path d="M0 -12 L6 10 L0 6 Z" fill="#FFFFFF" stroke="#1F1F1F" strokeWidth={1.2} strokeLinejoin="round" />
          <text x={0} y={-14.5} textAnchor="middle" fontSize={9} className="strip__n">N</text></g>
        <rect x={L} y={PT} width={R - L} height={PH} className="strip__planbg" />
        <g clipPath="url(#strip-plan)">{planLayers(d, pr, { from, to, X, Y: Yo, k: fx, overlay: 'strip', names: p.names, labels: false })}</g>
        <text x={L + 12} y={PT + PH - 12} className="strip__match">Match line {sta(from)}</text>
        <text x={R - 12} y={PT + PH - 12} textAnchor="end" className="strip__match">Match line {sta(to)}</text>
        {lows.map(dd => <circle key={dd.id} cx={X(dd.station_ft)} cy={Yo(dd.id.includes('-left-') ? -32 : 32)} r={9} className="strip__low" onClick={e => { e.stopPropagation(); p.onDecision(dd) }}><title>{dd.title}</title></circle>)}

        <text x={32} y={VT + 30} className="strip__h">Profile</text><text x={32} y={VT + 60} className="strip__hs">Elevation, ft</text>
        <rect x={L} y={VT} width={R - L} height={VH} className="strip__box" />
        {cols.map(s => <line key={s} x1={X(s)} x2={X(s)} y1={VT} y2={VT + VH} className="strip__grid" />)}
        {Array.from({ length: zMax - zBase + 1 }, (_, i) => zBase + i).filter(z => Yz(z) > VT + 6 && (zMax - zBase < 12 || z % 2 === 0)).map(z => <g key={z}><line x1={L} x2={R} y1={Yz(z)} y2={Yz(z)} className="strip__grid" /><text x={L - 12} y={Yz(z) + 6} textAnchor="end" className="strip__v">{z}</text></g>)}
        <path d={pline('ditch_left_z_ft')} className="strip__ditch strip__ditch--l" /><path d={pline('ditch_right_z_ft')} className="strip__ditch strip__ditch--r" /><path d={pline('crown_z_ft')} className="strip__crown" />
        {lows.map(dd => { const q = near(dd.station_ft); const z = q?.[dd.id.includes('-left-') ? 'ditch_left_z_ft' : 'ditch_right_z_ft']; return typeof z === 'number' ? <circle key={`p${dd.id}`} cx={X(dd.station_ft)} cy={Yz(z)} r={8} className="strip__low" /> : null })}
        <g className="strip__legend"><line x1={245} x2={285} y1={VT + 28} y2={VT + 28} className="strip__crown" /><text x={294} y={VT + 35}>Road crown</text>
          <line x1={437} x2={477} y1={VT + 28} y2={VT + 28} className="strip__ditch strip__ditch--r" /><text x={486} y={VT + 35}>{p.names.ditchR} ditch</text>
          <line x1={628} x2={668} y1={VT + 28} y2={VT + 28} className="strip__ditch strip__ditch--l" /><text x={678} y={VT + 35}>{p.names.ditchL} ditch</text>
          <text x={R - 16} y={VT + 35} textAnchor="end">Vertical exaggeration {(fz / fx).toFixed(0)}×</text></g>

        {bands.map(([name, f], i) => (
          <g key={name}>
            <text x={32} y={BT + i * BH + 32} className="strip__band">{name}</text>
            {cols.map(s => { const [v, c] = f(s); return <g key={s}>{c && <rect x={X(s) + 2} y={BT + i * BH + 6} width={100 * fx - 4} height={BH - 12} rx={4} fill={c} />}<text x={X(s) + 50 * fx} y={BT + i * BH + 32} textAnchor="middle" className="strip__val">{v}</text></g> })}
          </g>
        ))}
        <text x={32} y={dr + 32} className="strip__band">Drainage</text>
        <text x={L - 12} y={dr + 18} textAnchor="end" className="strip__ew">{p.names.ditchL[0]}</text><text x={L - 12} y={dr + 40} textAnchor="end" className="strip__ew">{p.names.ditchR[0]}</text>
        <line x1={L + 8} x2={R - 8} y1={dr + 14} y2={dr + 14} className="strip__dline" /><line x1={L + 8} x2={R - 8} y1={dr + 36} y2={dr + 36} className="strip__dline" />
        {flow('left', dr + 14)}{flow('right', dr + 36)}
        {lows.map(dd => <circle key={`d${dd.id}`} cx={X(dd.station_ft)} cy={dr + (dd.id.includes('-left-') ? 14 : 36)} r={8} className="strip__low" />)}
        <rect x={L} y={BT} width={R - L} height={dr + BH - BT} className="strip__box" />
        <line x1={X(p.station)} x2={X(p.station)} y1={PT} y2={dr + BH} className="strip__here" />
        {hover != null && <g><line x1={X(hover)} x2={X(hover)} y1={PT} y2={dr + BH} className="strip__cursor" />
          <g transform={`translate(${Math.min(R - 330, X(hover) - 40)} ${PT + 10})`}><rect width={330} height={34} rx={17} className="strip__tipbg" />
            <text x={16} y={23} className="strip__tip"><tspan fontWeight={600}>{sta(hover)}</tspan>{`  IRI ${p.names.laneL} ${iriCell('L')(Math.floor(hover / 100) * 100)[0]} · ${p.names.laneR} ${iriCell('R')(Math.floor(hover / 100) * 100)[0]}`}</text></g></g>}
        <g transform={`translate(${L} ${dr + BH + 40})`}><rect width={75} height={12} fill="#1F1F1F" /><rect x={75} width={75} height={12} className="strip__scalew" />
          <text y={42} className="strip__v">0</text><text x={66} y={42} className="strip__v">50</text><text x={124} y={42} className="strip__v">100 ft</text></g>
        <text x={L + 210} y={dr + BH + 56} className="strip__foot">IRI and rut per 100 ft · profile drawn {(fz / fx).toFixed(0)}× vertical</text>
      </svg>
      <div className="strip__nav"><span>Sheet {p.sheet + 1} of {p.sheets}</span>
        <button type="button" aria-label="Previous sheet" disabled={p.sheet === 0} onClick={() => p.onSheet(p.sheet - 1)}>‹</button>
        <button type="button" aria-label="Next sheet" disabled={p.sheet >= p.sheets - 1} onClick={() => p.onSheet(p.sheet + 1)}>›</button></div>
      <div className="strip__bar">
        {p.picked ? <><span className="strip__drop" aria-hidden="true" /><strong>{p.picked.title} · {sta(p.picked.station_ft)}</strong><span className="strip__muted">{p.picked.detail}</span></>
          : <><strong>{sta(from)} to {sta(to)}</strong><span className="strip__muted">1,000 ft · orange marks are ditch low spots (Safety › Low spots); click one for its finding</span></>}
      </div>
    </div>
  )
}

export function useSheets(length?: number) { return useMemo(() => Math.max(1, Math.ceil((length ?? 0) / 1000)), [length]) }
