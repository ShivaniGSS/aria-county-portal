// The LiDAR web tiles (pointcloud dataset): the top-down intensity image and the coloured points, in 250-ft tiles along
// the drive. Formats: pipeline/colab/aria_lidar/web_export.py. Placement uses each tile's path rows (EPSG:3435 + lon/lat),
// so curves are right: a pixel sits at its row's point + offset x the row's right-normal.
import { useEffect, useState } from 'react'
import * as THREE from 'three'
import type { Load } from '../data/source'
import { dataUrl, fetchJson } from '../data/source'
import type { PointCloud, Section } from '../contract'
import type { StationTable } from '../map/along'
import { Ground, makeFrame, RoadLine, type Frame } from './frame'

/** [chain, x, y, nx, ny, lon, lat]: a path row every 5 ft (x, y EPSG:3435 ft; nx, ny the unit right-normal) */
export type PathRow = [number, number, number, number, number, number, number]
export interface ImageTile { file: string; chain_from: number; chain_to: number; offset_min: number; offset_max: number; px_ft: number; width: number; height: number; rows: PathRow[] }
export interface PointTile { file: string; chain_from: number; chain_to: number; origin: [number, number, number]; count: number; bytes: number; flags: number; bbox_lonlat: number[] }
export interface LidarTiles { image?: { base: string; tiles: ImageTile[] }; points?: { base: string; tiles: PointTile[] } }

/** the two tile indexes the road's pointcloud dataset lists (either may be missing) */
export function useLidarTiles(ds: Load<PointCloud>): LidarTiles {
  const [out, setOut] = useState<LidarTiles>({})
  const recs = ds.status === 'ready' ? ds.data.records : undefined
  useEffect(() => {
    setOut({})
    if (!recs) return
    let live = true
    const dir = (u: string) => dataUrl(u.slice(0, u.lastIndexOf('/') + 1))
    const im = recs.find(r => r.format === 'intensity-png-tiles'), pt = recs.find(r => r.format === 'ariapt1-tiles')
    Promise.all([
      im ? fetchJson<{ tiles: ImageTile[] }>(im.url).then(d => ({ base: dir(im.url), tiles: d.tiles })).catch(() => undefined) : undefined,
      pt ? fetchJson<{ tiles: PointTile[] }>(pt.url).then(d => ({ base: dir(pt.url), tiles: d.tiles })).catch(() => undefined) : undefined,
    ]).then(([image, points]) => { if (live) setOut({ image, points }) })
    return () => { live = false }
  }, [recs])
  return out
}

/** Grid (EPSG:3435) -> a local frame near one path row: the frame's own point for the row, then rotation (grid
 * convergence) and scale taken from the tile's chord, the same in every direction (the projection is conformal). */
export function placer(rows: PathRow[], f: Frame) {
  const a = rows[0]!, b = rows[rows.length - 1]!
  const [ax, ay] = f.toLocal(a[5], a[6]), [bx, by] = f.toLocal(b[5], b[6])
  const gx = b[1] - a[1], gy = b[2] - a[2], lx = bx - ax, ly = by - ay
  const g = Math.hypot(gx, gy) || 1
  const rot = Math.atan2(ly, lx) - Math.atan2(gy, gx), k = Math.hypot(lx, ly) / g || 1
  const c = Math.cos(rot) * k, s = Math.sin(rot) * k
  /** local x, y of the grid vector (dx, dy) from row i */
  const at = (i: number, dx: number, dy: number): [number, number] => {
    const r = rows[i]!
    const [x, y] = f.toLocal(r[5], r[6])
    return [x + c * dx - s * dy, y + s * dx + c * dy]
  }
  return { at, row: (i: number, off: number) => at(i, rows[i]![3] * off, rows[i]![4] * off) }
}

const imgCache = new Map<string, Promise<HTMLImageElement>>()
export function loadImage(url: string): Promise<HTMLImageElement> {
  let p = imgCache.get(url)
  if (!p) {
    p = new Promise((ok, no) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => ok(i); i.onerror = no; i.src = url })
    p.catch(() => imgCache.delete(url))
    imgCache.set(url, p)
    if (imgCache.size > 24) imgCache.delete(imgCache.keys().next().value!)     // a corridor's worth, not the road
  }
  return p
}

interface Tile3D { k: number; lon: number; lat: number; zRef: number; obj?: THREE.Object3D; busy?: boolean; dead?: boolean; failed?: boolean }

/** Tiles near the view in the engineer's 3D scene, loaded lazily and dropped when far. Each tile's geometry is built
 * once around its own anchor (a path row) and only moved when the scene's frame moves, so stepping along the road
 * costs nothing until a new tile comes into range. */
export class LidarLayer {
  readonly group = new THREE.Group()
  private image = new Map<number, Tile3D>()
  private points = new Map<number, Tile3D>()
  private f?: Frame
  private z0 = 0
  private clip: THREE.Plane[] | null = null
  private vis: [boolean, boolean] = [true, true]
  /** points and bytes on the GPU now, for QA */
  stats = { imageTiles: 0, pointTiles: 0, points: 0, bytes: 0 }

  constructor(private tiles: LidarTiles, private table: StationTable, private sections: Section[], private redraw: () => void) {}

  /** the scene's frame and height origin (they change when the road model is rebuilt) */
  setFrame(f: Frame, z0: number) {
    this.f = f; this.z0 = z0
    for (const t of [...this.image.values(), ...this.points.values()]) this.place(t)
  }

  setClip(planes: THREE.Plane[] | null) {
    this.clip = planes
    this.group.traverse(o => { const m = (o as THREE.Mesh).material as THREE.Material | undefined; if (m) { m.clippingPlanes = planes; m.needsUpdate = true } })
  }

  /** point tiles still downloading (a failed tile is a gap, not a wait) */
  get loadingPoints() { let n = 0; for (const t of this.points.values()) if (!t.obj && !t.failed) n++; return n }

  /** keep the tiles within `rImage` / `rPoints` ft of (x, y) in the scene's frame; 0 turns that kind off.
   * `fetchPoints` false keeps the point tiles already in range but starts no new download (the view is moving). */
  update(x: number, y: number, rImage: number, rPoints: number, fetchPoints = true) {
    const f = this.f
    if (!f) return
    const near = (lon: number, lat: number) => { const [a, b] = f.toLocal(lon, lat); return Math.hypot(a - x, b - y) }
    this.tiles.image?.tiles.forEach((t, k) => {
      const m = t.rows[Math.floor(t.rows.length / 2)]!
      const d = rImage ? near(m[5], m[6]) : Infinity
      if (d < rImage + 125 && !this.image.has(k)) this.addImage(k, t)
      else if (d > rImage + 300 && this.image.has(k)) this.drop(this.image, k)
    })
    this.tiles.points?.tiles.forEach((t, k) => {
      const b = t.bbox_lonlat, lon = (b[0]! + b[2]!) / 2, lat = (b[1]! + b[3]!) / 2
      const d = rPoints ? near(lon, lat) : Infinity
      if (d < rPoints + 125 && !this.points.has(k)) { if (fetchPoints) this.addPoints(k, t, lon, lat) }
      else if (d > rPoints + 300 && this.points.has(k)) this.drop(this.points, k)
    })
  }

  /** the image hides in point-cloud mode (kept loaded, so switching back is instant) */
  setVisible(image: boolean, points: boolean) {
    for (const t of this.image.values()) if (t.obj) t.obj.visible = image
    for (const t of this.points.values()) if (t.obj) t.obj.visible = points
    this.vis = [image, points]
  }

  dispose() {
    for (const m of [this.image, this.points]) for (const k of [...m.keys()]) this.drop(m, k)
    this.group.removeFromParent()
  }

  private place(t: Tile3D) {
    if (!t.obj || !this.f) return
    const [x, y] = this.f.toLocal(t.lon, t.lat)
    t.obj.position.set(x, t.zRef - this.z0, -y)
  }

  private drop(m: Map<number, Tile3D>, k: number) {
    const t = m.get(k)!
    t.dead = true
    m.delete(k)
    if (!t.obj) return
    this.group.remove(t.obj)
    t.obj.traverse(o => {
      const g = o as THREE.Mesh
      g.geometry?.dispose()
      const mat = g.material as THREE.MeshStandardMaterial | undefined
      mat?.map?.dispose(); mat?.dispose()
    })
    this.count()
    this.redraw()
  }

  private count() {
    let pts = 0, bytes = 0, it = 0, pt = 0
    for (const t of this.image.values()) if (t.obj) { it++; bytes += 1000 * 640 * 4 * 1.33 }
    for (const t of this.points.values()) if (t.obj) { pt++; const n = ((t.obj as THREE.Points).geometry.getAttribute('position')?.count ?? 0); pts += n; bytes += n * 15 }
    this.stats = { imageTiles: it, pointTiles: pt, points: pts, bytes: Math.round(bytes) }
  }

  private show(m: Map<number, Tile3D>, t: Tile3D, obj: THREE.Object3D) {
    if (t.dead || m.get(t.k) !== t) {           // dropped while loading
      obj.traverse(o => { const g = o as THREE.Mesh; g.geometry?.dispose(); (g.material as THREE.Material | undefined)?.dispose() })
      return
    }
    t.obj = obj
    obj.visible = m === this.image ? this.vis[0] : this.vis[1]
    this.place(t)
    this.group.add(obj)
    this.count()
    this.redraw()
  }

  /** the image draped on the LiDAR ground: a strip mesh from the path rows +- offsets, heights from the cross-sections */
  private addImage(k: number, tile: ImageTile) {
    const mid = tile.rows[Math.floor(tile.rows.length / 2)]!
    const t: Tile3D = { k, lon: mid[5], lat: mid[6], zRef: 0 }
    this.image.set(k, t)
    const base = this.tiles.image!.base
    loadImage(base + tile.file).then(img => {
      if (t.dead) return
      const f = makeFrame(t.lon, t.lat)                       // the tile's own frame, anchored at its middle row
      const pl = placer(tile.rows, f)
      // the road and its ground around this tile, from the stations nearest the anchor
      const near = this.table.filter(([, lo, la]) => { const [x, y] = f.toLocal(lo, la); return Math.hypot(x, y) < 260 })
      if (near.length < 2) return
      const s0 = near[0]![0], s1 = near[near.length - 1]![0]
      const road = new RoadLine(this.table, f, s0 - 60, s1 + 60), ground = new Ground(this.sections, s0 - 60, s1 + 60)
      t.zRef = ground.z((s0 + s1) / 2, 0)
      const O: number[] = []
      for (let q = tile.offset_min; q <= tile.offset_max + 1e-6; q += 2) O.push(q)
      const pos: number[] = [], uv: number[] = [], idx: number[] = []
      tile.rows.forEach((r, i) => {
        O.forEach((q, j) => {
          const [x, y] = pl.row(i, q)
          const [s, o] = road.locate(x, y)
          pos.push(x, ground.z(s, o) + 0.12 - t.zRef, -y)
          uv.push((r[0] - tile.chain_from) / (tile.chain_to - tile.chain_from), 1 - (q - tile.offset_min) / (tile.offset_max - tile.offset_min))
          if (i && j) { const a = (i - 1) * O.length + j - 1, b = a + 1, c = i * O.length + j - 1, d = c + 1; idx.push(a, c, b, b, c, d) }
        })
      })
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx)
      g.computeVertexNormals()
      if ((g.getAttribute('normal') as THREE.BufferAttribute).getY(0) < 0) { const ix = g.getIndex()!; for (let n = 0; n < ix.count; n += 3) { const a = ix.getX(n + 1); ix.setX(n + 1, ix.getX(n + 2)); ix.setX(n + 2, a) } g.computeVertexNormals() }
      const tex = new THREE.Texture(img)
      tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8; tex.needsUpdate = true
      const mat = new THREE.MeshStandardMaterial({ map: tex, alphaTest: 0.5, roughness: 0.95, metalness: 0, color: 0xf4f2ee, polygonOffset: true, polygonOffsetFactor: -1, clippingPlanes: this.clip ?? undefined })
      const mesh = new THREE.Mesh(g, mat)
      mesh.receiveShadow = true
      mesh.userData.lidar = 'image'
      this.show(this.image, t, mesh)
    }).catch(() => { /* a missing tile leaves the modelled ground showing */ })
  }

  /** the coloured points: int16 centi-ft offsets from the tile origin (x east, y north, z up), LAS RGB */
  private addPoints(k: number, tile: PointTile, lon: number, lat: number) {
    const t: Tile3D = { k, lon, lat, zRef: tile.origin[2] }
    this.points.set(k, t)
    const im = this.tiles.image?.tiles.find(x => x.chain_from === tile.chain_from)
    fetch(this.tiles.points!.base + tile.file).then(r => { if (!r.ok) throw new Error(String(r.status)); return r.arrayBuffer() }).then(buf => {
      if (t.dead) return
      if (!im) { t.failed = true; this.redraw(); return }
      const n = new DataView(buf).getUint32(8, true)
      const xyz = new Int16Array(buf, 40, 3 * n), rgb = new Uint8Array(buf, 40 + 6 * n, 3 * n)
      // anchor on the image tile's middle row (same chain range): grid -> the tile's frame
      const mid = Math.floor(im.rows.length / 2), r = im.rows[mid]!
      t.lon = r[5]; t.lat = r[6]
      const f = makeFrame(t.lon, t.lat), pl = placer(im.rows, f)
      const [ox, oy] = pl.at(mid, tile.origin[0] - r[1], tile.origin[1] - r[2])
      const [ex, ey] = pl.at(mid, 1, 0), [bx, by] = pl.at(mid, 0, 0)
      const c = ex - bx, s = ey - by                                // rotation x scale, grid -> local
      const pos = new Float32Array(3 * n)
      for (let i = 0; i < n; i++) {
        const dx = xyz[3 * i]! / 100, dy = xyz[3 * i + 1]! / 100
        pos[3 * i] = ox + c * dx - s * dy
        pos[3 * i + 1] = xyz[3 * i + 2]! / 100
        pos[3 * i + 2] = -(oy + s * dx + c * dy)
      }
      const g = new THREE.BufferGeometry()
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
      g.setAttribute('color', new THREE.BufferAttribute(new Uint8Array(rgb), 3, true))
      g.computeBoundingSphere()
      const mat = new THREE.PointsMaterial({ size: 0.5, sizeAttenuation: true, vertexColors: true, clippingPlanes: this.clip ?? undefined })
      const pts = new THREE.Points(g, mat)
      pts.userData.lidar = 'points'
      this.show(this.points, t, pts)
    }).catch(() => { t.failed = true; this.redraw() /* a missing tile leaves a gap */ })
  }
}
