// Edge, shoulder and ditch checks from the 25-ft LiDAR cross-sections, and the overlay simulator.
// Everything here is measured from the section points; nothing is assumed except the limits (county standards).
import type { Section } from '../contract'
import type { Standards } from './standards'

export type Side = 'L' | 'R'
/** slope classes, flattest first */
export type SlopeClass = 'recoverable' | 'traversable' | 'critical' | 'steep'
export const SLOPE_ORDER: SlopeClass[] = ['recoverable', 'traversable', 'critical', 'steep']

export interface Band {
  /** distance from the centre line, ft (always positive) */
  d0: number; d1: number
  cls: SlopeClass
  /** steepest 1V:nH in the band */
  ratio: number
  /** height the band falls or rises, ft */
  drop: number
  part: 'fore' | 'back'
}

export interface SideCheck {
  side: Side
  /** pavement edges were found here (photo masks or LiDAR); otherwise only the ground is shown */
  measured: boolean
  paved: boolean
  /** distance of the pavement edge and of the hinge (outer shoulder edge) from the centre line, ft */
  edge: number; hinge: number
  /** vertical step at the pavement edge, in (the pipeline's edge_dropoff_in) */
  dropoff_in?: number
  /** its measured uncertainty (max change when the edge is put at the other estimates there), in */
  dropoff_unc_in?: number
  /** how fast the ground falls away just outside the edge (0.5-2.5 ft), % */
  edge_fall_pct?: number
  shoulder_ft?: number
  /** cross slopes falling away from the road, % */
  lane_pct?: number; shoulder_pct?: number; rollover_pct?: number
  ditch?: { d: number; z: number; below_edge_ft: number }
  /** foreslope from the pavement edge to the ditch bottom, 1V:nH (absent: no ditch 0.3 ft deep within the LiDAR) */
  foreslope_ratio?: number
  /** 2-ft slope bands: a picture of where the slope is steepest, not a finding */
  bands: Band[]
  /** class of the edge-to-ditch foreslope */
  worst?: SlopeClass
  /** ground as [distance from centre line, z], outward */
  ground: [number, number][]
}

export interface SectionCheck { s: number; L: SideCheck; R: SideCheck }

const clsOf = (ratio: number, st: Standards): SlopeClass =>
  ratio < st.steep_ratio ? 'steep' : ratio < st.critical_ratio ? 'critical' : ratio < st.recoverable_ratio ? 'traversable' : 'recoverable'

const zAt = (g: [number, number][], d: number) => {
  if (!g.length) return NaN
  if (d <= g[0]![0]) return g[0]![1]
  for (let i = 1; i < g.length; i++) if (g[i]![0] >= d) { const [a, za] = g[i - 1]!, [b, zb] = g[i]!; return za + ((zb - za) * (d - a)) / (b - a || 1) }
  return g[g.length - 1]![1]
}

/** Slope bands outward from `from`: the ground resampled every 0.5 ft, lightly smoothed, slope over a 2-ft run. */
export function slopeBands(g: [number, number][], from: number, ditchD: number | undefined, st: Standards): Band[] {
  const end = g[g.length - 1]?.[0] ?? from
  if (end - from < 3) return []
  const D: number[] = [], Z: number[] = []
  for (let d = from; d <= end; d += 0.5) { D.push(d); Z.push(zAt(g, d)) }
  const sm = Z.map((_, i) => (Z[Math.max(0, i - 1)]! + Z[i]! + Z[Math.min(Z.length - 1, i + 1)]!) / 3)
  const raw: { d0: number; d1: number; cls: SlopeClass; ratio: number }[] = []
  for (let i = 0; i + 4 < D.length; i++) {
    const g2 = Math.abs(sm[i + 4]! - sm[i]!) / 2
    const ratio = g2 > 1e-4 ? 1 / g2 : 999
    const cls = clsOf(ratio, st)
    const d0 = D[i + 1]!, d1 = D[i + 3]!
    const last = raw[raw.length - 1]
    if (last && last.cls === cls && d0 - last.d1 <= 0.51) { last.d1 = d1; last.ratio = Math.min(last.ratio, ratio) } else raw.push({ d0, d1, cls, ratio })
  }
  const out: Band[] = []
  for (const b of raw) {
    if (b.cls === 'recoverable') continue
    const drop = Math.abs(zAt(g, b.d1) - zAt(g, b.d0))
    if (b.d1 - b.d0 < 1 || drop < (b.cls === 'traversable' ? 0.25 : 0.4)) continue
    const part = ditchD != null && b.d0 >= ditchD - 0.25 ? 'back' : 'fore'
    const prev = out[out.length - 1]
    if (prev && prev.cls === b.cls && prev.part === part && b.d0 - prev.d1 <= 1) { prev.d1 = b.d1; prev.ratio = Math.min(prev.ratio, b.ratio); prev.drop = Math.abs(zAt(g, prev.d1) - zAt(g, prev.d0)) }
    else out.push({ ...b, drop, part })
  }
  return out
}

const val = (m: { value?: number | null } | undefined) => (typeof m?.value === 'number' ? m.value : undefined)

/** a line fitted by least squares to the ground between lo and hi (distance from the centre line) */
function fitLine(g: [number, number][], lo: number, hi: number) {
  const p = g.filter(([d]) => d >= lo && d <= hi)
  if (p.length < 3) return null
  const n = p.length, sx = p.reduce((a, q) => a + q[0], 0), sy = p.reduce((a, q) => a + q[1], 0)
  const sxx = p.reduce((a, q) => a + q[0] * q[0], 0), sxy = p.reduce((a, q) => a + q[0] * q[1], 0)
  const m = (n * sxy - sx * sy) / (n * sxx - sx * sx || 1)
  return { m, b: (sy - m * sx) / n }
}

function checkSide(sec: Section, side: Side, st: Standards): SideCheck {
  const c = sec.ref.offset_ft ?? 0, sgn = side === 'L' ? -1 : 1
  const flags = sec.quality?.flags ?? []
  const measured = !flags.includes('edges-assumed')
  const paved = !flags.some(f => f.startsWith('unpaved'))
  // points are offsets from the section's reference point; edges and ditches are from the road centre line
  const ground = sec.points.map(([o, z]) => [sgn * (o! + c), z!] as [number, number]).filter(([d]) => d >= 0).sort((a, b) => a[0] - b[0])
  const edge = Math.abs(sec.pavement_edge_ft?.[side] ?? sgn * 10)
  // no measured shoulder on these roads (pipeline publishes shoulder_width_ft as null with the reason): the hinge is the edge
  const shW = val(sec.shoulder_width_ft?.[side])
  const hinge = shW != null ? edge + shW : edge
  const out: SideCheck = { side, measured, paved, edge, hinge, bands: [], ground }
  if (ground.length < 6) return out
  if (measured && paved) {
    // the pipeline's step and edge fall (roadside_edges.py); computed here the same way only for data without them
    const pub = val(sec.edge_dropoff_in?.[side]), fall = val(sec.edge_fall_pct?.[side])
    if (pub != null) {
      out.dropoff_in = pub
      const u = sec.edge_dropoff_in?.[side]?.uncertainty?.value
      if (typeof u === 'number') out.dropoff_unc_in = u
      if (fall != null) out.edge_fall_pct = fall
    } else {
      const pin = fitLine(ground, edge - 3, edge - 0.5), pout = fitLine(ground, edge + 0.5, edge + 2.5)
      if (pin && pout) {
        out.dropoff_in = Math.round((pin.m * edge + pin.b - (pout.m * edge + pout.b)) * 120) / 10
        out.edge_fall_pct = Math.round(-pout.m * 1000) / 10
      }
    }
  }
  if (measured && shW != null) out.shoulder_ft = shW
  const lv = sec.cross_slope_pct?.[side]?.value
  if (measured && typeof lv === 'number') out.lane_pct = lv
  // ditch: the pipeline's (lowest ground more than 2 ft beyond the edge, not where the ground is still falling at the
  // end of the LiDAR; checked against USGS 3DEP); the same rule here for data without it
  const dOff = sec.ditch_offset_ft?.[side], dDep = val(sec.ditch_depth_ft?.[side])
  if (typeof dOff === 'number' && dDep != null) {
    const d = Math.abs(dOff)
    out.ditch = { d, z: zAt(ground, edge) - dDep, below_edge_ft: dDep }
  } else if (!sec.ditch_depth_ft) {
    const beyond = ground.filter(([d]) => d > edge + 2)
    const low = beyond.reduce<[number, number] | null>((b, p) => (!b || p[1] < b[1] ? p : b), null)
    const outer = ground[ground.length - 1]![0]
    if (low && outer - low[0] > 1.5) out.ditch = { d: low[0], z: low[1], below_edge_ft: zAt(ground, edge) - low[1] }
  }
  // foreslope, edge to ditch bottom (Roadside Design Guide): this, not the bands, is the finding
  const fr = sec.foreslope_ratio?.[side]?.value
  if (measured && typeof fr === 'number') out.foreslope_ratio = fr
  else if (measured && !sec.foreslope_ratio && out.ditch && out.ditch.below_edge_ft >= 0.3) out.foreslope_ratio = Math.round(((out.ditch.d - edge) / out.ditch.below_edge_ft) * 10) / 10
  out.bands = measured ? slopeBands(ground, hinge, out.ditch?.d, st) : []
  out.worst = out.foreslope_ratio != null ? clsOf(out.foreslope_ratio, st) : measured ? 'recoverable' : undefined
  return out
}

export function checkSections(sections: Section[], st: Standards): SectionCheck[] {
  return sections
    .filter(r => r.points.length > 6)
    .map(r => ({ s: r.ref.station_ft, L: checkSide(r, 'L', st), R: checkSide(r, 'R', st) }))
    .sort((a, b) => a.s - b.s)
}

export interface Finding {
  id: string
  kind: 'dropoff' | 'steep' | 'critical' | 'rollover' | 'shoulder'
  side: Side
  s0: number; s1: number
  title: string
  detail: string
  rule: string
  /** worst value, for ranking */
  worst: number
  /** distance range from the pavement edge, ft (slope findings) */
  from_edge?: [number, number]
}

const KIND_TITLE: Record<Finding['kind'], string> = {
  dropoff: 'Edge drop-off', steep: 'Slope steeper than 1:1', critical: 'Critical foreslope', rollover: 'Shoulder rollover', shoulder: 'Narrow shoulder',
}

/** Runs of consecutive sections with the same problem on the same side (a gap of one missing section is bridged). */
export function findings(checks: SectionCheck[], st: Standards, sideName: (s: Side) => string): Finding[] {
  type Hit = { s: number; v: number; e0?: number; e1?: number; h?: number }
  /** v = steepness (rise over run) for ranking; e0-e1 = edge to ditch bottom; h = ditch depth below the edge */
  const slopeHit = (c: SideCheck): Hit => ({ s: 0, v: 1 / c.foreslope_ratio!, e0: 0, e1: c.ditch ? c.ditch.d - c.edge : 0, h: c.ditch?.below_edge_ft ?? 0 })
  const test: Record<Finding['kind'], (c: SideCheck) => Hit | null> = {
    dropoff: c => (c.dropoff_in != null && c.dropoff_in >= st.dropoff_in ? { s: 0, v: c.dropoff_in } : null),
    // foreslopes: edge to ditch bottom (the bands overstate: they catch short steep pieces inside gentle slopes)
    steep: c => (c.foreslope_ratio != null && c.worst === 'steep' ? slopeHit(c) : null),
    critical: c => (c.foreslope_ratio != null && c.worst === 'critical' ? slopeHit(c) : null),
    rollover: c => (c.rollover_pct != null && c.rollover_pct > st.rollover_pct ? { s: 0, v: c.rollover_pct } : null),
    shoulder: c => (st.shoulder_min_ft > 0 && c.shoulder_ft != null && c.shoulder_ft < st.shoulder_min_ft ? { s: 0, v: st.shoulder_min_ft - c.shoulder_ft } : null),
  }
  const out: Finding[] = []
  for (const kind of Object.keys(test) as Finding['kind'][]) {
    for (const side of ['L', 'R'] as const) {
      let run: Hit[] = []
      const flush = () => {
        if (!run.length) return
        const s0 = run[0]!.s, s1 = run[run.length - 1]!.s + 25
        const worst = Math.max(...run.map(h => h.v))
        const e0 = Math.min(...run.map(h => h.e0 ?? Infinity)), e1 = Math.max(...run.map(h => h.e1 ?? -Infinity))
        const len = Math.round(s1 - s0)
        const where = `${sideName(side)} · ${len.toLocaleString()} ft`
        const detail = kind === 'dropoff' ? `${where} · up to ${worst.toFixed(1)} in`
          : kind === 'rollover' ? `${where} · up to ${worst.toFixed(1)}% difference`
          : kind === 'shoulder' ? `${where} · up to ${worst.toFixed(1)} ft short`
          : `${where} · up to 1V:${(1 / worst).toFixed(1)}H from the pavement edge to the ditch, ${Math.max(...run.map(h => h.h ?? 0)).toFixed(1)} ft deep, up to ${e1.toFixed(1)} ft out`
        const rule = kind === 'dropoff' ? `At or over ${st.dropoff_in} in (county standard)`
          : kind === 'steep' ? `Edge-to-ditch foreslope steeper than 1V:${st.steep_ratio}H`
          : kind === 'critical' ? `Edge-to-ditch foreslope steeper than 1V:${st.critical_ratio}H: not traversable (AASHTO RDG)`
          : kind === 'rollover' ? `Lane-to-shoulder slope difference over ${st.rollover_pct}%`
          : `Narrower than ${st.shoulder_min_ft} ft`
        out.push({ id: `${kind}-${side}-${Math.round(s0)}`, kind, side, s0, s1, title: KIND_TITLE[kind], detail, rule, worst, from_edge: kind === 'steep' || kind === 'critical' ? [e0, e1] : undefined })
        run = []
      }
      for (const c of checks) {
        const h = test[kind](c[side])
        if (!h) continue
        if (run.length && c.s - run[run.length - 1]!.s > 50) flush()
        run.push({ ...h, s: c.s })
      }
      flush()
    }
  }
  return out.sort((a, b) => a.s0 - b.s0)
}

export type Method = 'none' | 'safety-edge' | 'shoulder'
export interface SimSide {
  side: Side
  after: [number, number][]
  dropoff_in?: number
  edge_shape: string
  bands: Band[]
  /** edge-to-ditch foreslope after the work, and its class */
  worst?: SlopeClass
  foreslope_ratio?: number
  /** new material outside the pavement, ft² of section (aggregate when the shoulder is brought up) */
  fill_ft2: number
  /** where the new fill meets the ground, ft from the centre line */
  toe?: number
  reaches_ditch: boolean
}

/** One side of one section after an overlay of `lift_in`, with nothing done to the edge, a 30° Safety Edge, or the shoulder brought up. */
export function simulateSide(c: SideCheck, lift_in: number, method: Method, st: Standards): SimSide {
  const L = lift_in / 12
  const g = c.ground
  const zEdgeOld = zAt(g, c.edge - 0.25)
  const zEdgeNew = zEdgeOld + L
  // the surface added outside the pavement edge, as z(d) (null where it is under the ground)
  let add: (d: number) => number | null = () => null
  let shape = 'vertical step'
  if (method === 'safety-edge') {
    const k = Math.tan(Math.PI / 6)                                   // 30° wedge
    add = d => zEdgeNew - (d - c.edge) * k
    shape = '30° sloped edge'
  } else if (method === 'shoulder') {
    const fall = Math.max(0, (c.shoulder_pct ?? c.lane_pct ?? 4) / 100)
    const top = (d: number) => zEdgeNew - (d - c.edge) * fall
    const h = Math.max(c.hinge, c.edge + 2)
    add = d => (d <= h ? top(d) : top(h) - (d - h) / st.fill_ratio)
    shape = 'flush with the new edge'
  }
  const after: [number, number][] = []
  let fill = 0, toe: number | undefined
  for (let d = 0; d <= (g[g.length - 1]?.[0] ?? 0); d += 0.25) {
    const z0 = zAt(g, d)
    let z = d <= c.edge ? z0 + L : z0
    if (d > c.edge) {
      const a = add(d)
      if (a != null && a > z0) { z = a; fill += (a - z0) * 0.25; toe = d }
    }
    after.push([d, z])
  }
  const dropOld = c.dropoff_in ?? 0
  const dropoff_in = method === 'none' ? dropOld + lift_in : 0
  const from = method === 'shoulder' ? Math.max(c.hinge, c.edge + 2) : c.edge
  const bands = slopeBands(after, from, c.ditch?.d, st)
  // edge-to-ditch foreslope after the work, as for the findings (the bands are only a picture)
  let foreslope_ratio: number | undefined
  if (c.ditch && c.ditch.d > from) {
    const rise = zAt(after, from) - zAt(after, c.ditch.d)
    if (rise >= 0.3) foreslope_ratio = Math.round(((c.ditch.d - from) / rise) * 10) / 10
  }
  const worst = foreslope_ratio != null ? clsOf(foreslope_ratio, st) : c.worst
  return { side: c.side, after, dropoff_in, edge_shape: method === 'none' ? (dropoff_in > 0.25 ? shape : 'flush') : shape, bands, worst, foreslope_ratio,
    fill_ft2: method === 'none' ? 0 : fill, toe, reaches_ditch: toe != null && c.ditch != null && toe >= c.ditch.d - 0.5 }
}

/** Over a stretch: road length still over the drop-off limit after the lift, and shoulder material, per side. */
export function simulateStretch(checks: SectionCheck[], s0: number, s1: number, lift_in: number, method: Method, st: Standards) {
  const tot = { L: { over_ft: 0, fill_cy: 0, ditch_ft: 0, n: 0 }, R: { over_ft: 0, fill_cy: 0, ditch_ft: 0, n: 0 } }
  for (const c of checks) {
    if (c.s < s0 || c.s >= s1) continue
    for (const side of ['L', 'R'] as const) {
      const k = c[side]
      if (!k.measured || !k.paved) continue
      const r = simulateSide(k, lift_in, method, st)
      const t = tot[side]
      t.n++
      if ((r.dropoff_in ?? 0) >= st.dropoff_in) t.over_ft += 25
      if (r.reaches_ditch) t.ditch_ft += 25
      t.fill_cy += (r.fill_ft2 * 25) / 27
    }
  }
  return tot
}

export const SLOPE_COLOR: Record<SlopeClass, string> = { recoverable: '#7DB35A', traversable: '#E3B341', critical: '#E07A2E', steep: '#B42318' }
export const slopeLabel = (c: SlopeClass, st: Standards) =>
  c === 'steep' ? `Steeper than 1:${st.steep_ratio}` : c === 'critical' ? `1:${st.steep_ratio} to 1:${st.critical_ratio} (critical)` : c === 'traversable' ? `1:${st.critical_ratio} to 1:${st.recoverable_ratio}` : `1:${st.recoverable_ratio} or flatter`
