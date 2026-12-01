import type { Section } from '../contract'
import type { StationTable } from '../map/along'

/** A local, flat frame in feet around one point of the road: x east, y north. Good to well under 0.1 ft within 1,000 ft. */
export interface Frame {
  lon0: number
  lat0: number
  toLocal: (lon: number, lat: number) => [number, number]
  toLonLat: (x: number, y: number) => [number, number]
}

const M_TO_FT = 3937 / 1200

export function makeFrame(lon0: number, lat0: number): Frame {
  const phi = (lat0 * Math.PI) / 180
  const fx = 111412.84 * Math.cos(phi) * M_TO_FT
  const fy = (111132.954 - 559.822 * Math.cos(2 * phi)) * M_TO_FT
  return { lon0, lat0, toLocal: (lon, lat) => [(lon - lon0) * fx, (lat - lat0) * fy], toLonLat: (x, y) => [lon0 + x / fx, lat0 + y / fy] }
}

interface Node { s: number; x: number; y: number }

/** The road's station line in the local frame: station + offset <-> x, y (offset positive = right looking up-station). */
export class RoadLine {
  private n: Node[]
  constructor(table: StationTable, f: Frame, from: number, to: number) {
    this.n = table.filter(([s]) => s >= from && s <= to).map(([s, lon, lat]) => { const [x, y] = f.toLocal(lon, lat); return { s, x, y } })
  }

  get first() { return this.n[0]?.s ?? 0 }
  get last() { return this.n[this.n.length - 1]?.s ?? 0 }

  private seg(s: number) {
    let i = 1
    while (i < this.n.length - 1 && this.n[i]!.s < s) i++
    return i
  }

  /** Point and unit tangent (up-station) at a station, shifted `off` ft to the right. */
  at(s: number, off = 0): { x: number; y: number; tx: number; ty: number } {
    const i = this.seg(s)
    const a = this.n[i - 1]!, b = this.n[i]!
    const k = b.s === a.s ? 0 : (s - a.s) / (b.s - a.s)
    let tx = b.x - a.x, ty = b.y - a.y
    const l = Math.hypot(tx, ty) || 1
    tx /= l; ty /= l
    const x = a.x + k * (b.x - a.x), y = a.y + k * (b.y - a.y)
    return { x: x + off * ty, y: y - off * tx, tx, ty }
  }

  /** Station and offset of a local point (nearest point on the line). */
  locate(x: number, y: number): [number, number] {
    let best = Infinity, bs = 0, bo = 0
    for (let i = 1; i < this.n.length; i++) {
      const a = this.n[i - 1]!, b = this.n[i]!
      const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1
      const k = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / l2))
      const px = a.x + k * dx, py = a.y + k * dy
      const d = (x - px) ** 2 + (y - py) ** 2
      if (d < best) {
        best = d; bs = a.s + k * (b.s - a.s)
        const l = Math.sqrt(l2)
        bo = ((x - px) * dy - (y - py) * dx) / l
      }
    }
    return [bs, bo]
  }
}

/** The LiDAR ground from the 25-ft cross-sections: height at any station and offset, and the measured pavement edges. */
export class Ground {
  private rows: { s: number; off: number[]; z: number[]; eL: number; eR: number; sL: number; sR: number }[]
  constructor(sections: Section[], from: number, to: number) {
    this.rows = sections
      .filter(r => r.ref.station_ft >= from - 30 && r.ref.station_ft <= to + 30 && r.points.length > 2)
      .map(r => {
        const c = r.ref.offset_ft ?? 0
        const pts = [...r.points].sort((a, b) => a[0]! - b[0]!)
        const eL = r.pavement_edge_ft?.L ?? -10, eR = r.pavement_edge_ft?.R ?? 10
        return { s: r.ref.station_ft, off: pts.map(p => p[0]! + c), z: pts.map(p => p[1]!), eL, eR, sL: r.shoulder_edge_ft?.L ?? eL, sR: r.shoulder_edge_ft?.R ?? eR }
      })
      .sort((a, b) => a.s - b.s)
  }

  get empty() { return this.rows.length === 0 }

  private bracket(s: number) {
    const r = this.rows
    let i = 1
    while (i < r.length - 1 && r[i]!.s < s) i++
    const a = r[Math.max(0, i - 1)]!, b = r[Math.min(r.length - 1, i)]!
    const k = b.s === a.s ? 0 : Math.max(0, Math.min(1, (s - a.s) / (b.s - a.s)))
    return { a, b, k }
  }

  z(s: number, off: number): number {
    if (this.empty) return 0
    const interp = (row: { off: number[]; z: number[] }) => {
      const o = row.off
      if (off <= o[0]!) return row.z[0]!
      if (off >= o[o.length - 1]!) return row.z[o.length - 1]!
      let j = 1
      while (o[j]! < off) j++
      const t = (off - o[j - 1]!) / (o[j]! - o[j - 1]!)
      return row.z[j - 1]! + t * (row.z[j]! - row.z[j - 1]!)
    }
    const { a, b, k } = this.bracket(s)
    return interp(a) * (1 - k) + interp(b) * k
  }

  /** outer shoulder edges (measured on the photo masks; the pavement edge where none was drawn) */
  shoulders(s: number): [number, number] {
    if (this.empty) return [-10, 10]
    const { a, b, k } = this.bracket(s)
    return [a.sL * (1 - k) + b.sL * k, a.sR * (1 - k) + b.sR * k]
  }

  edges(s: number): [number, number] {
    if (this.empty) return [-10, 10]
    const { a, b, k } = this.bracket(s)
    return [a.eL * (1 - k) + b.eL * k, a.eR * (1 - k) + b.eR * k]
  }
}
