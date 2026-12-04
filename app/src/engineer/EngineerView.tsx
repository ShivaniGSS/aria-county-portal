import { useEffect, useRef, useState } from 'react'
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { NorthArrow } from '../ui/NorthArrow'
import type { Asset, ContourLine, Marking, ProfilePoint, Roughness, Section } from '../contract'
import { ASSET_CLASS } from '../data/assetClasses'
import { sta } from '../data/format'
import { IRI_BANDS, IRI_UNRELIABLE } from '../data/roughness'
import type { StationTable } from '../map/along'
import type { Look } from '../state/view'
import { isQA } from '../state/qa'
import { Ground, makeFrame, RoadLine, type Frame } from './frame'
import { LidarLayer, type LidarTiles } from './lidar'
import type { Draw } from '../next/layers/types'

export type Overlay = 'plan' | 'section' | 'strip' | 'pavement' | 'assets' | 'roadside'
export type Mode = '2d' | '3d'
export type Measure = 'off' | 'distance' | 'height' | 'slope'

interface Props {
  table?: StationTable
  sections?: Section[]
  markings?: Marking[]
  roughness?: Roughness[]
  surface?: { from_ft: number; to_ft: number; type: string }[]
  assets: Asset[]
  station: number
  look: Look
  mode: Mode
  overlay: Overlay
  selected?: string | null
  onSelect: (id: string | null) => void
  contours?: ContourLine[]
  profile?: ProfilePoint[]
  /** station of the section cut (Section overlay) */
  cut?: number
  measure?: Measure
  /** lon, lat of the photo stop the photo pane shows: the camera stands there when an asset is selected */
  photo?: [number, number]
  /** station ruler, station labels and dimension lines (the wireframes' Scale switch) */
  scale?: boolean
  /** compass direction the photo is looking (degrees): the 3D camera looks the same way */
  heading?: number
  /** aerial imagery tiles under the model (orientation only) */
  imagery?: { base: string; tiles: { file: string; bbox: number[]; from_ft: number; to_ft: number }[] }
  /** the LiDAR image (draped on the ground) and point tiles, loaded near the view */
  lidar?: LidarTiles
  /** show the LiDAR points instead of the modelled ground */
  points?: boolean
  /** a solid block of ground cut at both ends and both sides, to turn and look at from the side or below (Roadside page) */
  block?: { from: number; to: number; half: number }
  /** vertical exaggeration of the ground (1 = true) */
  exag?: number
  /** coloured zones draped on the ground by station and offset (slope bands, drop-off) */
  zones?: { s0: number; s1: number; o0: number; o1: number; color: string }[]
  /** a section line drawn on the block's front face, e.g. the ground after an overlay: [offset_ft, z_ft] */
  frontLine?: [number, number][]
  /** a layer's drawing (layered tools), draped on the ground by station and offset */
  draw?: Draw
}

interface Chip { key: string; x: number; y: number; kind: 'asset' | 'station' | 'dim' | 'note'; text: string; id?: string; color?: string; sel?: boolean }

const AHEAD = 650, BEHIND = 250                      // ft of road built around the station
const DRAPE_FT = 650, POINTS_FT = 330                // LiDAR image / point tiles kept within this of where the camera looks
const WARM_MS = 1200                                 // 3D view still this long: fetch the point tiles nearby, so Point cloud opens at once
const clipTo = (o: THREE.Object3D, plane: THREE.Plane | null) => {
  const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined
  for (const x of Array.isArray(m) ? m : m ? [m] : []) { x.clippingPlanes = plane ? [plane] : null; x.needsUpdate = true }
}
const SECTION_HALF = 34                              // ft either side of the centre line the 3D section view keeps in frame
const LIFT = 0.2                                     // linework sits this far above the ground, clear of the LiDAR image (0.12)
const PAINT = { yellow: 0xe8b10e, white: 0xfafafa } as const
const BLUE = 0x0a66ff, RING = 0xe2652b

const num = (a: Asset, k: keyof NonNullable<Asset['dims']>) => { const v = a.dims?.[k]?.value; return typeof v === 'number' ? v : undefined }

function signColour(a: Asset) {
  const s = (a.subclass ?? '').toUpperCase(), l = (a.label ?? '').toLowerCase()
  if (s.startsWith('R1')) return 0xc8102e
  if (s.startsWith('W')) return 0xf2c200
  if (s.startsWith('D') || l.includes('street name')) return 0x1e7d3c
  if (l.includes('address')) return 0x1f5fa8
  return 0xf4f4f2
}

/** A flat ribbon along a polyline of [x, y, z] (local ft), `w` ft wide. */
function ribbon(pts: [number, number, number][], w: number): THREE.BufferGeometry {
  const pos: number[] = [], idx: number[] = []
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)]!, b = pts[Math.min(pts.length - 1, i + 1)]!
    let nx = -(b[1] - a[1]), ny = b[0] - a[0]
    const l = Math.hypot(nx, ny) || 1
    nx = (nx / l) * w / 2; ny = (ny / l) * w / 2
    const p = pts[i]!
    pos.push(p[0] + nx, p[2], -(p[1] + ny), p[0] - nx, p[2], -(p[1] - ny))
    if (i > 0) { const k = 2 * i; idx.push(k - 2, k - 1, k, k - 1, k + 1, k) }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setIndex(idx)
  g.computeVertexNormals()
  return g
}

// tile images are shared between rebuilds
const imgCache = new Map<string, Promise<HTMLImageElement>>()
const loadImg = (url: string) => {
  let p = imgCache.get(url)
  if (!p) { p = new Promise((ok, no) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => ok(i); i.onerror = no; i.src = url }); imgCache.set(url, p) }
  return p
}

const bandColour = (v: number) => (v < 95 ? IRI_BANDS[0] : v <= 170 ? IRI_BANDS[1] : IRI_BANDS[2]).color

/** The engineer's view: the road rebuilt from the LiDAR at the photo's station, every asset at its measured size. */
export function EngineerView(p: Props) {
  const host = useRef<HTMLDivElement>(null)
  const three = useRef<{ renderer: THREE.WebGLRenderer; scene: THREE.Scene } | null>(null)
  const view = useRef<{ camera: THREE.PerspectiveCamera | THREE.OrthographicCamera; controls: OrbitControls } | null>(null)
  const world = useRef<{ group: THREE.Group; pick: THREE.Object3D[]; anchors: Map<string, THREE.Vector3>; stations: [string, THREE.Vector3][];
    toV: (x: number, y: number, z: number) => THREE.Vector3; road: RoadLine; ground: Ground; z0: number; f: Frame; notes: [string, THREE.Vector3][]; ex: number; blockPlanes: THREE.Plane[] | null; blockAt?: { s: number; zTop: number } } | null>(null)
  const cutDeco = useRef<{ group: THREE.Group; notes: [string, THREE.Vector3][]; plane?: THREE.Plane | null } | null>(null)
  const drawDeco = useRef<{ group: THREE.Group; notes: [string, THREE.Vector3][] } | null>(null)
  const meas = useRef<{ pts: THREE.Vector3[]; group: THREE.Group; text?: string; at?: THREE.Vector3 }>({ pts: [], group: new THREE.Group() })
  const deco = useRef<{ group: THREE.Group; dim?: { text: string; at: THREE.Vector3 } } | null>(null)
  const [chips, setChips] = useState<Chip[]>([])
  const [scale, setScale] = useState<{ ft: number; px: number } | null>(null)
  const [north, setNorth] = useState(0)          // where north points on screen, degrees clockwise from up
  const [ver, setVer] = useState(0)            // bumps when the road model is rebuilt
  const [viewW, setViewW] = useState(0)        // view width (40-px steps): the section camera refits when it changes
  const prevVer = useRef(-1)
  const latest = useRef(p)
  latest.current = p
  const frame = useRef(0)
  const lidar = useRef<LidarLayer | null>(null)
  const warmT = useRef(0)
  const [loadingPts, setLoadingPts] = useState(false)

  // labels follow the camera: project anchors after every render
  const relabel = () => {
    const t = three.current, v = view.current, w = world.current, el = host.current
    if (!t || !v || !w || !el) return
    const W = el.clientWidth, H = el.clientHeight, cam = v.camera
    const out: Chip[] = []
    const scr = (q: THREE.Vector3) => { const s = q.clone().project(cam); return s.z < 1 && Math.abs(s.x) < 1.05 && Math.abs(s.y) < 1.05 ? { x: (s.x + 1) / 2 * W, y: (1 - s.y) / 2 * H } : null }
    const sel = latest.current.selected
    const near = latest.current.assets
      .filter(a => w.anchors.has(a.id))
      .map(a => ({ a, d: w.anchors.get(a.id)!.distanceTo(cam.position) }))
      .sort((x, y) => x.d - y.d)
    const limit = cam instanceof THREE.OrthographicCamera ? 40 : 14
    const placed: [number, number, number][] = []          // x, y, half width of chips already placed
    const free = (x: number, y: number, hw: number) => placed.every(([px, py, ph]) => Math.abs(py - y) > 26 || Math.abs(px - x) > ph + hw + 6)
    const ordered = near.filter(n => n.a.id === sel || n.d < (cam instanceof THREE.OrthographicCamera ? 1e9 : 420))
    ordered.sort((x, y) => Number(y.a.id === sel) - Number(x.a.id === sel))
    for (const { a } of ordered.slice(0, limit)) {
      const s = scr(w.anchors.get(a.id)!)
      if (!s) continue
      const h = num(a, 'height_ft') ?? num(a, 'mount_height_ft'), e = num(a, 'offset_from_edge_ft')
      const name = a.class === 'other' && a.label ? a.label : `${a.subclass ? `${a.subclass} ` : ''}${ASSET_CLASS[a.class].label}`
      const bits = [name]
      if (a.class === 'utility_pole' || a.class === 'light_pole') { if (h) bits.push(`${h.toFixed(0)} ft`) }
      if (e != null) bits.push(`${e.toFixed(1)} ft from edge`)
      const text = bits.join(' · '), hw = text.length * 3.2 + 14
      if (a.id !== sel && !free(s.x, s.y, hw)) continue
      placed.push([s.x, s.y, hw])
      out.push({ key: a.id, x: s.x, y: s.y, kind: 'asset', text, id: a.id, color: ASSET_CLASS[a.class].color, sel: a.id === sel })
    }
    const ortho = cam instanceof THREE.OrthographicCamera
    const clip = cutDeco.current?.plane
    for (const [label, q] of latest.current.scale === false ? [] : w.stations) {
      if (!ortho && q.distanceTo(cam.position) > 380) continue
      if (clip && clip.distanceToPoint(q) < 0) continue          // cut away with the ground before the section
      const s = scr(q)
      if (s && free(s.x, s.y, 26)) { placed.push([s.x, s.y, 26]); out.push({ key: `st${label}`, x: s.x, y: s.y, kind: 'station', text: label }) }
    }
    if (deco.current?.dim) { const s = scr(deco.current.dim.at); if (s) out.push({ key: 'dim', x: s.x, y: s.y, kind: 'dim', text: deco.current.dim.text }) }
    // notes (the section's figures among them) are all shown: one that would sit on another moves up until it is clear
    for (const [i, [text, q]] of [...w.notes, ...(cutDeco.current?.notes ?? [])].entries()) {
      const s = scr(q)
      if (!s) continue
      const hw = text.length * 3.3 + 10
      let y = s.y
      for (let k = 0; k < 6 && !free(s.x, y, hw); k++) y -= 24
      placed.push([s.x, y, hw]); out.push({ key: `n${i}`, x: s.x, y, kind: 'note', text })
    }
    // a layer's labels: near ones first, none far off in 3D, none on top of another
    const lnotes = [...(drawDeco.current?.notes ?? [])].map(([text, q]) => ({ text, q, d: q.distanceTo(cam.position) })).sort((a, b) => a.d - b.d)
    for (const [i, n] of lnotes.entries()) {
      if (!(cam instanceof THREE.OrthographicCamera) && n.d > 330) break
      const s = scr(n.q), hw = n.text.length * 3.3 + 10
      if (s && free(s.x, s.y, hw)) { placed.push([s.x, s.y, hw]); out.push({ key: `l${i}`, x: s.x, y: s.y, kind: 'note', text: n.text }) }
    }
    if (meas.current.text && meas.current.at) { const s = scr(meas.current.at); if (s) out.push({ key: 'meas', x: s.x, y: s.y, kind: 'dim', text: meas.current.text }) }
    setChips(out)
    // north is -z in the model (x east, y up, z south): project a short step north from the view's centre
    {
      const a = v.controls.target.clone().project(cam), b = v.controls.target.clone().add(new THREE.Vector3(0, 0, -40)).project(cam)
      const dx = (b.x - a.x) * W / 2, dy = -(b.y - a.y) * H / 2
      if (Math.hypot(dx, dy) > 0.5) { const d = Math.round((Math.atan2(dx, -dy) * 180) / Math.PI); setNorth(n => (n === d ? n : d)) }
    }
    if (cam instanceof THREE.OrthographicCamera) {
      const ftPerPx = (cam.top - cam.bottom) / cam.zoom / H
      const ft = [10, 20, 25, 50, 100, 200, 250, 500].find(f => f / ftPerPx >= 80) ?? 500
      setScale({ ft, px: ft / ftPerPx })
    } else setScale(null)
  }

  const render = (warm?: unknown) => {
    cancelAnimationFrame(frame.current)
    const idle = warm === true                 // also an event listener, so anything but true is a normal render
    if (!idle) { clearTimeout(warmT.current); warmT.current = window.setTimeout(() => render(true), WARM_MS) }
    frame.current = requestAnimationFrame(() => {
      const t = three.current, v = view.current
      if (!t || !v) return
      const l = lidar.current
      if (l) {
        const q = v.controls.target, pts = !!latest.current.points, d3 = latest.current.mode === '3d'
        // points shown: fetch at once. 3D without them: fetch quietly once the view is still, and keep what is loaded
        l.update(q.x, -q.z, DRAPE_FT, pts || d3 ? POINTS_FT : 0, pts || idle)
        setLoadingPts(pts && l.loadingPoints > 0)
      }
      t.renderer.render(t.scene, v.camera)
      relabel()
    })
  }

  // renderer, once
  useEffect(() => {
    const el = host.current
    if (!el) return
    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFShadowMap
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio))
    renderer.setSize(el.clientWidth, el.clientHeight)
    el.prepend(renderer.domElement)
    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0xecece8)
    scene.fog = new THREE.Fog(0xecece8, 420, 1050)
    scene.add(new THREE.HemisphereLight(0xf4f8ff, 0x8a8678, 1.55))
    const sun = new THREE.DirectionalLight(0xfff6ea, 2.1)
    sun.position.set(-220, 420, 160)
    sun.castShadow = true
    sun.shadow.mapSize.set(2048, 2048)
    sun.shadow.camera.left = -260; sun.shadow.camera.right = 260; sun.shadow.camera.top = 260; sun.shadow.camera.bottom = -260
    sun.shadow.camera.near = 50; sun.shadow.camera.far = 1200
    sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.6
    sun.shadow.radius = 3
    sun.shadow.camera.updateProjectionMatrix()
    scene.add(sun)
    three.current = { renderer, scene }
    const ro = new ResizeObserver(() => {
      renderer.setSize(el.clientWidth, el.clientHeight)
      setViewW(Math.round(el.clientWidth / 40) * 40)
      const v = view.current
      if (v) {
        const a = el.clientWidth / Math.max(1, el.clientHeight)
        if (v.camera instanceof THREE.PerspectiveCamera) v.camera.aspect = a
        else { v.camera.left = -v.camera.top * a; v.camera.right = v.camera.top * a }
        v.camera.updateProjectionMatrix()
      }
      render()
    })
    ro.observe(el)
    let down: [number, number] | null = null
    const onDown = (e: PointerEvent) => { down = [e.clientX, e.clientY] }
    const onUp = (e: PointerEvent) => {
      if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return
      const v = view.current, w = world.current
      if (!v || !w) return
      const r = renderer.domElement.getBoundingClientRect()
      const ray = new THREE.Raycaster()
      ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), v.camera)
      const mode = latest.current.measure ?? 'off'
      if (mode !== 'off') {
        ray.params.Points.threshold = 0.3
        const h = ray.intersectObjects(lidar.current ? [...w.group.children, lidar.current.group] : w.group.children, true)[0]
        if (!h) return
        const m = meas.current
        if (m.pts.length >= 2) { m.pts = []; m.text = undefined }
        m.pts.push(h.point.clone())
        m.group.clear()
        for (const q of m.pts) { const dot = new THREE.Mesh(new THREE.SphereGeometry(0.45, 12, 8), new THREE.MeshBasicMaterial({ color: BLUE })); dot.position.copy(q); m.group.add(dot) }
        if (m.pts.length === 2) {
          const [a, b] = m.pts as [THREE.Vector3, THREE.Vector3]
          const g = new THREE.BufferGeometry().setFromPoints([a, b])
          m.group.add(new THREE.Line(g, new THREE.LineBasicMaterial({ color: BLUE, depthTest: false })))
          const hz = Math.hypot(b.x - a.x, b.z - a.z), dz = (b.y - a.y) / (world.current?.ex ?? 1)
          m.text = mode === 'height' ? `${Math.abs(dz).toFixed(2)} ft height` : mode === 'slope'
            ? `${hz > 0 ? ((100 * dz) / hz).toFixed(1) : '–'}% (1V:${dz !== 0 ? Math.abs(hz / dz).toFixed(1) : '∞'}H) over ${hz.toFixed(1)} ft`
            : `${Math.hypot(hz, dz).toFixed(2)} ft · horizontal ${hz.toFixed(2)}, rise ${dz.toFixed(2)}`
          m.at = a.clone().add(b).multiplyScalar(0.5)
        }
        if (!m.group.parent) scene.add(m.group)
        render()
        return
      }
      const hit = ray.intersectObjects(w.pick, false)[0]
      latest.current.onSelect(hit ? (hit.object.userData.id as string) : null)
    }
    renderer.domElement.addEventListener('pointerdown', onDown)
    renderer.domElement.addEventListener('pointerup', onUp)
    return () => {
      ro.disconnect()
      renderer.domElement.removeEventListener('pointerdown', onDown)
      renderer.domElement.removeEventListener('pointerup', onUp)
      view.current?.controls.dispose()
      renderer.dispose()
      renderer.domElement.remove()
      clearTimeout(warmT.current)
      three.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // the road model around the station
  const { table, sections, markings, roughness, surface, assets, station, overlay, contours, profile } = p
  useEffect(() => {
    const t = three.current
    if (!t || !table?.length || !sections?.length) return
    if (world.current) { t.scene.remove(world.current.group); world.current.group.traverse(o => { if (o instanceof THREE.Mesh) o.geometry.dispose() }) }
    const from = Math.max(table[0]![0], station - BEHIND - 200), to = Math.min(table[table.length - 1]![0], station + AHEAD + 200)
    const o = (() => { let i = 1; while (i < table.length - 1 && table[i]![0] < station) i++; return table[i]! })()
    const f = makeFrame(o[1], o[2])
    const road = new RoadLine(table, f, from - 20, to + 20)
    const ground = new Ground(sections, from, to)
    const z0 = ground.z(station, 0)
    const ex = p.exag ?? 1
    const zz = (z: number) => (z - z0) * ex
    const toV = (x: number, y: number, z: number) => new THREE.Vector3(x, zz(z), -y)
    const B = p.block ? { a: Math.max(table[0]![0], p.block.from), b: Math.min(table[table.length - 1]![0], p.block.to), h: p.block.half } : null
    const group = new THREE.Group()
    const pick: THREE.Object3D[] = []
    const anchors = new Map<string, THREE.Vector3>()
    const s0 = Math.max(road.first, from), s1 = Math.min(road.last, to)

    // ground: a grid every 10 ft along, 2.5 ft across within the LiDAR (70 ft), coarser out to 150 ft
    {
      const S: number[] = [], O: number[] = []
      if (B) {
        for (let s = Math.max(s0, B.a); s < Math.min(s1, B.b); s += 5) S.push(s)
        S.push(Math.min(s1, B.b))
        for (let q = -B.h; q < B.h; q += 1) O.push(q)
        O.push(B.h)
      } else {
        for (let s = s0; s <= s1; s += 10) S.push(s)
        for (let q = -150; q <= 150; q += q > -70 && q < 70 ? 2.5 : 10) O.push(q)
      }
      const pos: number[] = [], idx: number[] = [], ll: [number, number][] = []
      S.forEach((s, i) => O.forEach((q, j) => {
        const pt = road.at(s, q); const v = toV(pt.x, pt.y, ground.z(s, q) - 0.3); pos.push(v.x, v.y, v.z); ll.push(f.toLonLat(pt.x, pt.y))
        if (i && j) { const a = (i - 1) * O.length + j - 1, b = a + 1, c = i * O.length + j - 1, d = c + 1; idx.push(a, b, c, b, d, c) }   // wound to face up
      }))
      const W = Math.min(...ll.map(q => q[0])), E = Math.max(...ll.map(q => q[0])), Sx = Math.min(...ll.map(q => q[1])), N = Math.max(...ll.map(q => q[1]))
      const uv = ll.flatMap(([lo, la]) => [(lo - W) / (E - W), (la - Sx) / (N - Sx)])
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); g.computeVertexNormals()
      const mat = new THREE.MeshStandardMaterial({ color: 0xc9c9c3, roughness: 1, metalness: 0 })
      const mesh = new THREE.Mesh(g, mat); mesh.receiveShadow = true; mesh.userData.surface = true
      group.add(mesh)
      // aerial imagery composed for this stretch, drawn into one texture by each tile's lon/lat box
      const im = latest.current.imagery
      const tiles = im?.tiles.filter(t => t.to_ft >= s0 - 50 && t.from_ft <= s1 + 50) ?? []
      if (im && tiles.length) {
        const cw = 2048, ch = Math.min(4096, Math.round(cw * ((N - Sx) * 111133) / ((E - W) * 111413 * Math.cos(Sx * Math.PI / 180))))
        Promise.all(tiles.map(t => loadImg(im.base + t.file).then(img => ({ t, img })).catch(() => null))).then(list => {
          if (world.current?.group !== group) return
          const c = document.createElement('canvas'); c.width = cw; c.height = ch
          const g2 = c.getContext('2d')!
          g2.fillStyle = '#DCDED9'; g2.fillRect(0, 0, cw, ch)
          for (const it of list) {
            if (!it) continue
            const [tw, ts, te, tn] = it.t.bbox as [number, number, number, number]
            g2.drawImage(it.img, (tw - W) / (E - W) * cw, (1 - (tn - Sx) / (N - Sx)) * ch, (te - tw) / (E - W) * cw, (tn - ts) / (N - Sx) * ch)
          }
          const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8
          mat.map = tex; mat.color.set(0xffffff); mat.needsUpdate = true
          render()
        })
      }
    }

    // pavement between the measured edges; on the Pavement overlay each lane takes its 100-ft IRI colour
    {
      const surf = (s: number) => surface?.find(x => s >= x.from_ft && s <= x.to_ft)?.type ?? 'asphalt'
      const iri = (s: number, lane: 'L' | 'R') => {
        const r = roughness?.find(x => x.lane === lane && x.wheel_path === 'mean' && x.base_length_ft === 100 && s >= x.ref.station_ft && s < (x.ref.station_end_ft ?? x.ref.station_ft))
        if (!r) return null
        const fl = r.quality?.flags ?? []
        if (fl.some(x => x.startsWith('unpaved')) || fl.includes('near-noise-floor')) return IRI_UNRELIABLE
        const v = r.iri_corrected_in_mi?.value ?? r.iri_in_mi?.value
        return typeof v === 'number' ? bandColour(v) : null
      }
      const pos: number[] = [], col: number[] = [], idx: number[] = []
      const c = new THREE.Color()
      const tint = overlay === 'pavement' && !!latest.current.lidar?.image          // IRI colours over the LiDAR image
      let n = 0
      const p0 = B ? Math.max(s0, B.a) : s0, p1 = B ? Math.min(s1, B.b) : s1
      for (let s = p0; s <= p1; s += 5) {
        const [eL, eR] = ground.edges(s)
        const base = surf(s) === 'gravel' ? 0xb9b09c : 0xa0a09c
        const cols = overlay === 'pavement' ? [iri(s, 'L') ?? base, iri(s, 'L') ?? base, iri(s, 'R') ?? base, iri(s, 'R') ?? base] : [base, base, base, base]
        ;[eL, 0, 0, eR].forEach((q, k) => {
          const pt = road.at(s, q); const v = toV(pt.x, pt.y, ground.z(s, q) + (tint ? LIFT - 0.04 : 0.06)); pos.push(v.x, v.y, v.z)
          c.set(cols[k] as THREE.ColorRepresentation); col.push(c.r, c.g, c.b)
        })
        if (n) { const a = (n - 1) * 4; for (const [u, w] of [[0, 1], [2, 3]] as const) idx.push(a + u, a + w, a + 4 + u, a + w, a + 4 + w, a + 4 + u) }
        n++
      }
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx); g.computeVertexNormals()
      const pm = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: tint ? -2 : -1,
        transparent: tint || (!!latest.current.imagery && overlay !== 'pavement'), opacity: tint ? 0.5 : latest.current.imagery && overlay !== 'pavement' ? 0.82 : 1 }))
      pm.receiveShadow = true; pm.userData.surface = !tint
      group.add(pm)
      // shoulders: from the pavement edge to the shoulder edge drawn on the photo masks
      const shp: number[] = [], shi: number[] = []
      let m2 = 0
      for (let s = p0; s <= p1; s += 5) {
        const [eL, eR] = ground.edges(s), [sL, sR] = ground.shoulders(s)
        ;[sL, eL, eR, sR].forEach(q => { const pt = road.at(s, q); const v = toV(pt.x, pt.y, ground.z(s, q) + 0.04); shp.push(v.x, v.y, v.z) })
        if (m2) { const a = (m2 - 1) * 4; for (const [u, w] of [[0, 1], [2, 3]] as const) shi.push(a + u, a + w, a + 4 + u, a + w, a + 4 + w, a + 4 + u) }
        m2++
      }
      const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.Float32BufferAttribute(shp, 3)); sg.setIndex(shi); sg.computeVertexNormals()
      const sm = new THREE.Mesh(sg, new THREE.MeshStandardMaterial({ color: 0xbcb5a6, roughness: 1, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1 }))
      sm.receiveShadow = true; sm.userData.surface = true
      group.add(sm)
    }

    // pavement markings at their measured positions
    for (const m of markings ?? []) {
      if (m.geometry?.type !== 'LineString' || (m.ref.station_end_ft ?? m.ref.station_ft) < s0 || m.ref.station_ft > s1) continue
      const inBlock = (s: number) => !B || (s >= B.a && s <= B.b)
      const ll = (m.geometry as GeoJSON.LineString).coordinates as [number, number][]
      const xy = ll.map(([lo, la]) => f.toLocal(lo, la))
      const dense: [number, number, number][] = []
      for (let i = 1; i < xy.length; i++) {
        const [ax, ay] = xy[i - 1]!, [bx, by] = xy[i]!, n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 2))
        for (let k = i === 1 ? 0 : 1; k <= n; k++) {
          const x = ax + (bx - ax) * k / n, y = ay + (by - ay) * k / n
          const [s, q] = road.locate(x, y)
          if (s >= s0 && s <= s1 && inBlock(s)) dense.push([x, y, ground.z(s, q) + LIFT])
        }
      }
      if (dense.length < 2) continue
      const worn = !!m.quality.flags?.includes('no-lidar-paint')
      const dash = worn ? [1.5, 4.5] : m.pattern === 'dashed' ? [10, 30] : null
      const pieces: [number, number, number][][] = []
      let arc = 0, cur: [number, number, number][] = []
      dense.forEach((pt, i) => {
        if (i) arc += Math.hypot(pt[0] - dense[i - 1]![0], pt[1] - dense[i - 1]![1])
        const on = !dash || arc % (dash[0]! + dash[1]!) < dash[0]!
        if (on) cur.push(pt); else if (cur.length) { pieces.push(cur); cur = [] }
      })
      if (cur.length) pieces.push(cur)
      const mat = new THREE.MeshBasicMaterial({ color: worn ? 0xb42318 : PAINT[m.colour ?? 'white'], side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3 })
      for (const pc of pieces) if (pc.length > 1) {
        const g = ribbon(pc.map(([x, y, z]) => [x, y, zz(z - LIFT) + LIFT] as [number, number, number]), 0.5)
        group.add(new THREE.Mesh(g, mat))
      }
    }

    // assets at their measured positions and sizes
    const brown = new THREE.MeshStandardMaterial({ color: 0x67675f, roughness: 0.8 })          // poles: the wireframes' dark grey; rust when selected
    const grey = new THREE.MeshStandardMaterial({ color: 0x8c8c86, roughness: 0.5, metalness: 0.4 })
    for (const a of assets) {
      const s = a.ref.station_ft, q = a.ref.offset_ft ?? 0
      if (s < s0 || s > s1 || (B && (s < B.a || s > B.b || Math.abs(q) > B.h))) continue
      const pt = road.at(s, q), zb = ground.z(s, q)
      const base = toV(pt.x, pt.y, zb)
      const tangent = new THREE.Vector3(pt.tx, 0, -pt.ty)
      const add = (mesh: THREE.Mesh) => { mesh.userData.id = a.id; mesh.castShadow = a.class !== 'driveway' && a.class !== 'turnout'; pick.push(mesh); group.add(mesh) }
      let top = 4
      if (a.class === 'utility_pole' || a.class === 'light_pole') {
        const h = num(a, 'height_ft') ?? 30, r = (num(a, 'diameter_in') ?? 10) / 24
        const m = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.85, r, h, 14), brown); m.position.copy(base).add(new THREE.Vector3(0, h / 2, 0)); add(m); top = h
      } else if (a.class === 'sign') {
        const mh = num(a, 'mount_height_ft') ?? 5, si = num(a, 'sign_size_in'), w = Math.min(4, Math.max(0.6, si ? si / 12 : num(a, 'width_ft') ?? 2.5))
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.2, mh + w, 0.2), grey); post.position.copy(base).add(new THREE.Vector3(0, (mh + w) / 2, 0)); add(post)
        const stop = /^R1-1/i.test(a.subclass ?? '') || /stop/i.test(a.label ?? '')
        const geo = stop ? new THREE.CylinderGeometry(w / 2, w / 2, 0.1, 8).rotateX(Math.PI / 2).rotateZ(Math.PI / 8) : new THREE.BoxGeometry(w, w, 0.1)
        const panel = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: stop ? 0x9b2a1a : signColour(a), roughness: 0.5, metalness: 0.1 }))
        panel.position.copy(base).add(new THREE.Vector3(0, mh + w / 2, 0)).add(tangent.clone().multiplyScalar(0.15))
        panel.rotation.y = Math.atan2(tangent.x, tangent.z); add(panel); top = mh + w
      } else if (a.class === 'mailbox') {
        const h = num(a, 'height_ft') ?? 4
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.3, h, 0.3), grey); post.position.copy(base).add(new THREE.Vector3(0, h / 2, 0)); add(post)
        const box = new THREE.Mesh(new THREE.BoxGeometry(0.7, 0.7, 1.6), new THREE.MeshLambertMaterial({ color: 0x3d3d3a })); box.position.copy(base).add(new THREE.Vector3(0, h + 0.35, 0))
        box.rotation.y = Math.atan2(tangent.x, tangent.z) + Math.PI / 2; add(box); top = h + 0.7
      } else if (a.class === 'driveway' || a.class === 'turnout') {
        const w = Math.min(60, Math.max(8, num(a, 'throat_width_ft') ?? num(a, 'width_ft') ?? 16)), sign = q >= 0 ? 1 : -1
        const [eL, eR] = ground.edges(s), e = sign > 0 ? eR : -eL
        const pts: [number, number, number][] = []
        for (let k = 0; k <= 8; k++) { const qq = sign * (e + (Math.abs(q) + 12 - e) * k / 8); const pp = road.at(s, qq); pts.push([pp.x, pp.y, zz(ground.z(s, qq)) + LIFT - 0.04]) }
        const m = new THREE.Mesh(ribbon(pts, w), new THREE.MeshStandardMaterial({ color: a.class === 'driveway' ? 0xb9ab8a : 0xc4b593, roughness: 1, transparent: true, opacity: 0.6, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -1 }))
        add(m); top = 1
      } else {
        const h = 4
        const m = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, h, 8), new THREE.MeshLambertMaterial({ color: 0xe0782e })); m.position.copy(base).add(new THREE.Vector3(0, h / 2, 0)); add(m); top = h
      }
      if (a.class !== 'driveway' && a.class !== 'turnout') {
        const disc = new THREE.Mesh(new THREE.CircleGeometry(1.6, 24), new THREE.MeshBasicMaterial({ color: ASSET_CLASS[a.class].color, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -3 }))
        disc.rotation.x = -Math.PI / 2; disc.position.copy(base).add(new THREE.Vector3(0, LIFT, 0)); add(disc)
      }
      anchors.set(a.id, base.clone().add(new THREE.Vector3(0, top + 2, 0)))
    }

    // station ruler along the left edge: ticks every 25 ft, labels every 100 ft
    const stations: [string, THREE.Vector3][] = []
    if (latest.current.scale !== false) {
      const dark = new THREE.MeshBasicMaterial({ color: 0x2a2a28, side: THREE.DoubleSide })
      const line: [number, number, number][] = []
      const r0 = B ? Math.max(s0, B.a) : s0, r1 = B ? Math.min(s1, B.b) : s1
      for (let s = r0; s <= r1; s += 5) { const q = ground.edges(s)[0] - 4; const pp = road.at(s, q); line.push([pp.x, pp.y, zz(ground.z(s, q)) + LIFT]) }
      group.add(new THREE.Mesh(ribbon(line, 0.25), dark))
      for (let s = Math.ceil(r0 / 25) * 25; s <= r1; s += 25) {
        const big = s % 100 === 0, q0 = ground.edges(s)[0] - 4
        const tick: [number, number, number][] = [q0, q0 - (big ? 3 : 1.5)].map(q => { const pp = road.at(s, q); return [pp.x, pp.y, zz(ground.z(s, q)) + LIFT] })
        group.add(new THREE.Mesh(ribbon(tick, 0.25), dark))
        if (big) { const pp = road.at(s, q0 - 6); stations.push([sta(s), toV(pp.x, pp.y, ground.z(s, q0 - 6) + 0.5)]) }
      }
    }

    // Plan overlay: 1-ft contours, both ditch flow lines with arrows downhill, and in 3D the profile curtain
    const notes: [string, THREE.Vector3][] = []
    {
      const faint = overlay !== 'plan'
      const brown = new THREE.LineBasicMaterial({ color: 0x8f8b80, transparent: true, opacity: faint ? 0.22 : 0.5 })
      const brownIdx = new THREE.LineBasicMaterial({ color: 0x77736a, transparent: true, opacity: faint ? 0.35 : 0.85 })
      for (const c of B ? [] : contours ?? []) {
        const ll = (c.geometry as GeoJSON.LineString).coordinates as [number, number][]
        const xy = ll.map(([lo, la]) => f.toLocal(lo, la))
        if (!xy.some(([x, y]) => Math.hypot(x, y) < 1100)) continue
        const pts = xy.map(([x, y]) => toV(x, y, c.z_ft + LIFT))
        group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), c.index ? brownIdx : brown))
      }
    }
    if (overlay === 'plan' || overlay === 'roadside') {
      const blueDitch = new THREE.MeshBasicMaterial({ color: 0x2b7bb9, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2 })
      const prof = (profile ?? []).filter((q): q is ProfilePoint & { crown_z_ft: number } => q.station_ft >= s0 && q.station_ft <= s1 && typeof q.crown_z_ft === 'number')
      for (const k of ['left', 'right'] as const) {
        const pts = prof.filter(q => typeof q[`ditch_${k}_offset_ft`] === 'number' && typeof q[`ditch_${k}_z_ft`] === 'number' && (!B || (q.station_ft >= B.a && q.station_ft <= B.b && Math.abs(q[`ditch_${k}_offset_ft`] as number) <= B.h)))
        if (pts.length < 2) continue
        const line = pts.map(q => { const pp = road.at(q.station_ft, q[`ditch_${k}_offset_ft`] as number); return [pp.x, pp.y, zz(q[`ditch_${k}_z_ft`] as number) + 0.2] as [number, number, number] })
        group.add(new THREE.Mesh(ribbon(line, 0.8), blueDitch))
        for (let i = 4; i < pts.length - 1; i += 4) {             // an arrow every 100 ft, pointing the way water runs
          const a = pts[i]!, b = pts[i + 1]!
          const down = (b[`ditch_${k}_z_ft`] as number) < (a[`ditch_${k}_z_ft`] as number) ? 1 : -1
          const pp = road.at(a.station_ft, a[`ditch_${k}_offset_ft`] as number)
          const cone = new THREE.Mesh(new THREE.ConeGeometry(0.9, 3, 10), blueDitch)
          cone.position.copy(toV(pp.x, pp.y, (a[`ditch_${k}_z_ft`] as number) + 0.6))
          cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(pp.tx * down, 0, -pp.ty * down))
          group.add(cone)
        }
      }
      if (overlay === 'plan' && latest.current.mode === '3d' && prof.length > 2) {
        const zb = Math.min(...prof.map(q => q.crown_z_ft)) - 0.5
        const pos: number[] = [], top: THREE.Vector3[] = [], idx: number[] = []
        prof.forEach((q, i) => {
          const off = ground.edges(q.station_ft)[0] - 40
          const pp = road.at(q.station_ft, off), zg = ground.z(q.station_ft, off)
          const a = toV(pp.x, pp.y, zg + 2), b = toV(pp.x, pp.y, zg + 2 + (q.crown_z_ft - zb) * 5)
          pos.push(a.x, a.y, a.z, b.x, b.y, b.z); top.push(b)
          if (i) { const k2 = 2 * i; idx.push(k2 - 2, k2 - 1, k2, k2 - 1, k2 + 1, k2) }
        })
        const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx)
        group.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.75, side: THREE.DoubleSide })))
        group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(top), new THREE.LineBasicMaterial({ color: 0x1f1f1f })))
        const low = prof.reduce((m, q) => (q.crown_z_ft < m.crown_z_ft ? q : m), prof[0]!)
        const li = prof.indexOf(low)
        notes.push([`Low point ${sta(low.station_ft)} · ${low.crown_z_ft.toFixed(2)} · curtain 5× vertical`, top[li]!.clone().add(new THREE.Vector3(0, 2, 0))])
      }
    }

    // coloured zones draped on the ground (slope bands, drop-off), by station and offset
    for (const zn of p.zones ?? []) {
      const a = Math.max(zn.s0, s0, B?.a ?? -Infinity), b = Math.min(zn.s1, s1, B?.b ?? Infinity)
      if (b - a < 1) continue
      const o0 = B ? Math.max(zn.o0, -B.h) : zn.o0, o1 = B ? Math.min(zn.o1, B.h) : zn.o1
      if (o1 - o0 < 0.2) continue
      const S: number[] = []; for (let s = a; s < b; s += 5) S.push(s); S.push(b)
      const Q: number[] = []; for (let q = o0; q < o1; q += 0.5) Q.push(q); Q.push(o1)
      const pos: number[] = [], idx: number[] = []
      S.forEach((s, i) => Q.forEach((q, j) => {
        const pp = road.at(s, q); const v = toV(pp.x, pp.y, ground.z(s, q)); v.y += LIFT * 0.6; pos.push(v.x, v.y, v.z)
        if (i && j) { const k0 = (i - 1) * Q.length + j - 1, k1 = k0 + 1, k2 = i * Q.length + j - 1, k3 = k2 + 1; idx.push(k0, k1, k2, k1, k3, k2) }
      }))
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx)
      group.add(new THREE.Mesh(g, new THREE.MeshBasicMaterial({ color: zn.color, side: THREE.DoubleSide, transparent: true, opacity: 0.78, polygonOffset: true, polygonOffsetFactor: -2 })))
    }

    // the block: earth walls under the ground on all four sides and a floor, elevation lines every foot, labels every 2 ft
    let blockPlanes: THREE.Plane[] | null = null
    let blockAt: { s: number; zTop: number } | undefined
    if (B) {
      const a = Math.max(s0, B.a), b = Math.min(s1, B.b), H = B.h
      let zmin = Infinity, zmax = -Infinity
      for (let s = a; s <= b; s += 5) for (let q = -H; q <= H; q += 1) { const z = ground.z(s, q); zmin = Math.min(zmin, z); zmax = Math.max(zmax, z) }
      const zb = Math.floor(zmin) - 4
      const blockGroup = new THREE.Group(); blockGroup.userData.block = true
      const soil = new THREE.MeshLambertMaterial({ color: 0xe9e0cc, emissive: 0x3a3428, side: THREE.DoubleSide })
      const floor = new THREE.MeshLambertMaterial({ color: 0xcfc3a8, emissive: 0x2a251c, side: THREE.DoubleSide })
      const wall = (line: [number, number][], mat: THREE.Material) => {       // [station, offset] along the wall's top edge
        const pos: number[] = [], idx: number[] = []
        line.forEach(([s, q], i) => {
          const pp = road.at(s, q), t = toV(pp.x, pp.y, ground.z(s, q)), u = toV(pp.x, pp.y, zb)
          pos.push(t.x, t.y, t.z, u.x, u.y, u.z)
          if (i) { const k = 2 * i; idx.push(k - 2, k - 1, k, k - 1, k + 1, k) }
        })
        const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals()
        const m = new THREE.Mesh(g, mat); m.userData.block = true; m.receiveShadow = true; blockGroup.add(m)
      }
      const along = (q: number) => { const l: [number, number][] = []; for (let s = a; s < b; s += 2.5) l.push([s, q]); l.push([b, q]); return l }
      const across = (s: number) => { const l: [number, number][] = []; for (let q = -H; q < H; q += 0.5) l.push([s, q]); l.push([s, H]); return l }
      wall(along(-H), soil); wall(along(H), soil); wall(across(a), soil); wall(across(b), soil)
      {
        const pos: number[] = [], idx: number[] = []
        const S: number[] = []; for (let s = a; s < b; s += 10) S.push(s); S.push(b)
        S.forEach((s, i) => { for (const q of [-H, H]) { const pp = road.at(s, q), v = toV(pp.x, pp.y, zb); pos.push(v.x, v.y, v.z) } if (i) { const k = 2 * i; idx.push(k - 2, k, k - 1, k - 1, k, k + 1) } })
        const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals()
        const m = new THREE.Mesh(g, floor); m.userData.block = true; blockGroup.add(m)
      }
      // elevation lines on the walls, drawn only below the ground
      const minor = new THREE.LineBasicMaterial({ color: 0xb9ab88, transparent: true, opacity: 0.32 })
      const major = new THREE.LineBasicMaterial({ color: 0x7d6f50 })
      for (const line of [along(-H), along(H), across(a), across(b)]) {
        for (let z = zb + 1; z < zmax; z += 1) {
          let cur: THREE.Vector3[] = []
          const flush = () => { if (cur.length > 1) { const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints(cur), z % 5 === 0 ? major : minor); l.userData.block = true; blockGroup.add(l) } cur = [] }
          for (const [s, q] of line) { if (ground.z(s, q) > z + 0.05) { const pp = road.at(s, q); const v = toV(pp.x, pp.y, z); cur.push(v) } else flush() }
          flush()
        }
      }
      // the front face: the measured section drawn hard, and the line given (e.g. after an overlay) dashed blue
      const n = road.at(a, 0), nv = new THREE.Vector3(n.tx, 0, -n.ty).normalize().multiplyScalar(-0.08)
      const front = across(a).map(([s, q]) => { const pp = road.at(s, q); return toV(pp.x, pp.y, ground.z(s, q)).add(nv) })
      const fl = new THREE.Line(new THREE.BufferGeometry().setFromPoints(front), new THREE.LineBasicMaterial({ color: 0x1f1f1f })); fl.userData.block = true; blockGroup.add(fl)
      if (p.frontLine?.length) {
        const pts = p.frontLine.filter(([q]) => Math.abs(q) <= H).map(([q, z]) => { const pp = road.at(a, q); return toV(pp.x, pp.y, z).add(nv.clone().multiplyScalar(2)) })
        const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineDashedMaterial({ color: BLUE, dashSize: 0.8, gapSize: 0.5 }))
        l.computeLineDistances(); l.userData.block = true; blockGroup.add(l)
      }
      for (let z = Math.ceil((zb + 1) / 2) * 2; z < zmax; z += 2) {
        if (ground.z(a, -H) <= z) continue
        const pp = road.at(a, -H - 1.5)
        notes.push([`${z} ft`, toV(pp.x, pp.y, z)])
      }
      group.add(blockGroup)
      // the LiDAR image and points reach wider than the block: cut them at its four faces (sides square to the middle of the block)
      const ta = road.at(a, 0), tb = road.at(b, 0), tm = road.at((a + b) / 2, 0)
      const dir = (t: { tx: number; ty: number }) => new THREE.Vector3(t.tx, 0, -t.ty).normalize()
      const right = new THREE.Vector3(tm.ty, 0, tm.tx).normalize()
      const at = (s: number, q: number) => { const pp = road.at(s, q); return toV(pp.x, pp.y, 0) }
      const plane = (nrm: THREE.Vector3, p0: THREE.Vector3) => new THREE.Plane(nrm, -nrm.dot(p0))
      blockPlanes = [plane(dir(ta), at(a, 0)), plane(dir(tb).negate(), at(b, 0)), plane(right.clone().negate(), at((a + b) / 2, H)), plane(right, at((a + b) / 2, -H))]
      blockAt = { s: a, zTop: ground.z(a, 0) }
    }

    t.scene.add(group)
    world.current = { group, pick, anchors, stations, toV, road, ground, z0, f, notes, ex, blockPlanes, blockAt }
    setVer(v => v + 1)
    render()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [table, sections, markings, roughness, surface, assets, Math.round(station / 25), overlay, contours, profile, p.mode, p.imagery, p.scale, !!p.lidar?.image, p.exag, p.block?.from, p.block?.to, p.block?.half, p.zones, p.frontLine])

  // camera: placed at the station, looking the same way as the photo
  const { look, mode } = p
  useEffect(() => {
    const t = three.current, w = world.current, el = host.current
    if (!t || !w || !el) return
    view.current?.controls.dispose()
    const pt = w.road.at(station, 0)
    const dir = look === 'ahead' ? [pt.tx, pt.ty] : look === 'behind' ? [-pt.tx, -pt.ty] : look === 'right' ? [pt.ty, -pt.tx] : [-pt.ty, pt.tx]
    const zg = w.ground.z(station, 0)
    const aspect = el.clientWidth / Math.max(1, el.clientHeight)
    let camera: THREE.PerspectiveCamera | THREE.OrthographicCamera
    let target: THREE.Vector3
    const focus = latest.current.assets.find(a => a.id === latest.current.selected)
    const cut = latest.current.cut
    const ph = latest.current.photo
    if (mode === '3d' && focus) {
      // stand where the photo was taken, a little behind and above it, and look at the asset: the same view as the photo
      const s = focus.ref.station_ft, q = focus.ref.offset_ft ?? 0
      const ap = w.road.at(s, q), za = w.ground.z(s, q)
      const [px, py] = ph ? w.f.toLocal(ph[0], ph[1]) : [w.road.at(station, 0).x, w.road.at(station, 0).y]
      let dx = ap.x - px, dy = ap.y - py
      const d = Math.hypot(dx, dy) || 1
      dx /= d; dy /= d
      const back = Math.max(45, 90 - d)
      const top = w.anchors.get(focus.id)
      camera = new THREE.PerspectiveCamera(45, aspect, 1, 4000)
      camera.position.copy(w.toV(px - dx * back, py - dy * back, zg + 20))
      target = w.toV(ap.x, ap.y, za + 5)
      if (top) target.y = Math.max(target.y, (top.y + w.toV(ap.x, ap.y, za).y) * 0.42)   // aim at the object's middle, so tall poles fit
    } else if (mode === '3d' && w.blockAt) {
      // in front of the block and to the left, above it, looking at the cut face and along the road
      const s = w.blockAt.s, zc = w.blockAt.zTop
      camera = new THREE.PerspectiveCamera(40, aspect, 1, 4000)
      const pos = w.road.at(s - 95, -75)
      camera.position.copy(w.toV(pos.x, pos.y, zc)).add(new THREE.Vector3(0, 48, 0))
      const tg = w.road.at(s + 55, 0)
      target = w.toV(tg.x, tg.y, zc).add(new THREE.Vector3(0, -4 * w.ex, 0))
    } else if (mode === '3d' && overlay === 'section' && cut != null) {
      // just before the cut, looking up station at the cut face (board 07). Far enough back that SECTION_HALF ft either
      // side of the centre line fits the view's width: a narrow view (the card docked beside it) otherwise cut off the
      // ditches and the edge labels
      const c = w.road.at(cut, 0), zc = w.ground.z(cut, 0)
      const back = Math.max(42, SECTION_HALF / (Math.tan((45 / 2) * Math.PI / 180) * aspect))
      camera = new THREE.PerspectiveCamera(45, aspect, 1, 4000)
      camera.position.copy(w.toV(c.x - c.tx * back, c.y - c.ty * back, zc + 13 * back / 42))
      target = w.toV(c.x + c.tx * 40, c.y + c.ty * 40, zc - 2)
    } else if (mode === '3d' && latest.current.heading != null && overlay !== 'section') {
      const az = (latest.current.heading * Math.PI) / 180, hx = Math.sin(az), hy = Math.cos(az)
      camera = new THREE.PerspectiveCamera(45, aspect, 1, 4000)
      camera.position.copy(w.toV(pt.x - hx * 55, pt.y - hy * 55, zg + 30))
      target = w.toV(pt.x + hx * 95, pt.y + hy * 95, zg)
    } else if (mode === '3d') {
      const side = look === 'right' || look === 'left'
      camera = new THREE.PerspectiveCamera(45, aspect, 1, 4000)
      const back = side ? 30 : 55, up = side ? 20 : 30, fwd = side ? 30 : 95
      camera.position.copy(w.toV(pt.x - dir[0]! * back, pt.y - dir[1]! * back, zg + up))
      target = w.toV(pt.x + dir[0]! * fwd, pt.y + dir[1]! * fwd, zg)
    } else {
      const half = 170
      camera = new THREE.OrthographicCamera(-half * aspect, half * aspect, half, -half, 1, 4000)
      const a = w.road.at(overlay === 'section' && cut != null ? cut : station + 80, 0)
      target = w.toV(a.x, a.y, zg)
      camera.position.copy(target.clone().add(new THREE.Vector3(0, 600, 0)))
      camera.up.set(dir[0]!, 0, -dir[1]!)
    }
    // glide from the previous view when the model has not been rebuilt (same frame, same kind of camera)
    const prev = view.current && prevVer.current === ver && view.current.camera.type === camera.type ? { pos: view.current.camera.position.clone(), tgt: view.current.controls.target.clone() } : null
    prevVer.current = ver
    const toPos = camera.position.clone(), toTgt = target.clone()
    camera.lookAt(target)
    const controls = new OrbitControls(camera, t.renderer.domElement)
    controls.target.copy(target)
    controls.enableDamping = false
    if (mode === '2d') { controls.enableRotate = false; controls.screenSpacePanning = true }
    else controls.maxPolarAngle = w.blockAt ? Math.PI * 0.98 : Math.PI * 0.47     // the block can be turned to look at its sides and underside
    controls.addEventListener('change', render)
    controls.update()
    view.current = { camera, controls }
    if (prev && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const t0 = performance.now()
      const step = (now: number) => {
        if (view.current?.controls !== controls) return
        const k = Math.min(1, (now - t0) / 650), e = 1 - Math.pow(1 - k, 3)
        camera.position.lerpVectors(prev.pos, toPos, e); controls.target.lerpVectors(prev.tgt, toTgt, e); controls.update()
        render()
        if (k < 1) requestAnimationFrame(step)
      }
      camera.position.copy(prev.pos); controls.target.copy(prev.tgt); controls.update()
      requestAnimationFrame(step)
    }
    // 10-ft grid in plan
    t.scene.getObjectByName('grid')?.removeFromParent()
    if (mode === '2d') {
      const g = new THREE.GridHelper(1400, 140, 0x9a9a92, 0xbdbdb5)
      g.name = 'grid'; g.position.copy(target).add(new THREE.Vector3(0, 40, 0)); g.rotation.y = Math.atan2(pt.tx, -pt.ty)
      ;(g.material as THREE.Material).transparent = true; (g.material as THREE.Material).opacity = 0.35
      t.scene.add(g)
    }
    render()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ver, station, look, mode, p.selected, overlay === 'section' ? p.cut : null, overlay === 'section' && mode === '3d' ? viewW : null, p.selected ? null : Math.round((p.heading ?? 0) / 15)])

  // the selection: a ring at its base and its key dimension
  const { selected } = p
  useEffect(() => {
    const t = three.current, w = world.current
    if (!t || !w) return
    if (deco.current) t.scene.remove(deco.current.group)
    const group = new THREE.Group()
    let dim: { text: string; at: THREE.Vector3 } | undefined
    w.pick.forEach(m => {
      const mesh = m as THREE.Mesh
      if (!mesh.userData.base) mesh.userData.base = mesh.material
      mesh.material = mesh.userData.base as THREE.Material
      if (mesh.userData.id === selected && (mesh.geometry as THREE.BufferGeometry).type === 'CylinderGeometry' && !(mesh.material as THREE.MeshStandardMaterial).color?.equals(new THREE.Color(0x9b2a1a))) {
        mesh.material = new THREE.MeshStandardMaterial({ color: 0x8b3a1a, roughness: 0.8 })
      }
    })
    const a = assets.find(x => x.id === selected)
    if (a && w.anchors.has(a.id)) {
      const s = a.ref.station_ft, q = a.ref.offset_ft ?? 0
      const pt = w.road.at(s, q), zb = w.ground.z(s, q)
      const ring = new THREE.Mesh(new THREE.TorusGeometry(a.class === 'driveway' || a.class === 'turnout' ? 6 : 2.2, 0.28, 8, 40), new THREE.MeshBasicMaterial({ color: RING }))
      ring.rotation.x = Math.PI / 2; ring.position.copy(w.toV(pt.x, pt.y, zb + LIFT + 0.05)); group.add(ring)
      const blue = new THREE.MeshBasicMaterial({ color: BLUE, side: THREE.DoubleSide })
      const mh = num(a, 'mount_height_ft'), e = num(a, 'offset_from_edge_ft')
      if (latest.current.scale === false) { /* dimensions follow the Scale switch */ }
      else if (a.class === 'sign' && mh != null) {
        const tan = new THREE.Vector3(pt.ty, 0, pt.tx).multiplyScalar(0.7)
        const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, mh, 6), blue)
        bar.position.copy(w.toV(pt.x, pt.y, zb + mh / 2)).add(tan); group.add(bar)
        dim = { text: `${mh.toFixed(1)} ft to the bottom of the sign`, at: w.toV(pt.x, pt.y, zb + mh / 2).add(tan) }
      } else if (e != null) {
        const sign = q >= 0 ? 1 : -1, qe = sign * (Math.abs(q) - e)
        const pts: [number, number, number][] = [0, 1, 2, 3, 4].map(k => { const qq = qe + (q - qe) * k / 4; const pp = w.road.at(s, qq); return [pp.x, pp.y, (w.ground.z(s, qq) - w.z0) * w.ex + LIFT + 0.05] })
        group.add(new THREE.Mesh(ribbon(pts, 0.35), blue))
        const mid = w.road.at(s, (qe + q) / 2)
        dim = { text: `${e.toFixed(1)} ft from the pavement edge`, at: w.toV(mid.x, mid.y, w.ground.z(s, (qe + q) / 2) + 0.5) }
      }
    }
    t.scene.add(group)
    deco.current = { group, dim }
    render()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, ver, assets, p.scale])

  // Section overlay: a plane through the model at the cut, the measured section drawn on it
  const { cut } = p
  useEffect(() => {
    const t = three.current, w = world.current
    if (!t || !w) return
    if (cutDeco.current) t.scene.remove(cutDeco.current.group)
    const group = new THREE.Group(), notes: [string, THREE.Vector3][] = []
    const sec = overlay === 'section' && cut != null ? (sections ?? []).reduce<Section | undefined>((b, r) => (!b || Math.abs(r.ref.station_ft - cut) < Math.abs(b.ref.station_ft - cut) ? r : b), undefined) : undefined
    // the slice: everything before the cut is clipped away, so the cut face shows the ground in section (board 07)
    let plane: THREE.Plane | null = null
    if (sec) {
      const s = sec.ref.station_ft, c = sec.ref.offset_ft ?? 0
      const p0 = w.road.at(s, 0), n = new THREE.Vector3(p0.tx, 0, -p0.ty).normalize()
      plane = new THREE.Plane(n, -n.dot(w.toV(p0.x, p0.y, 0)))
      const sp = [...sec.points].sort((a, b) => a[0]! - b[0]!).filter(([o]) => Math.abs(o! + c) <= 64)
      const zs = sp.map(q => q[1]!), zb = Math.min(...zs) - 6
      const top = sp.map(([o, z]) => { const pp = w.road.at(s, o! + c); return w.toV(pp.x, pp.y, z!) })
      const bot = sp.map(([o]) => { const pp = w.road.at(s, o! + c); return w.toV(pp.x, pp.y, zb) })
      const pos: number[] = [], idx: number[] = []
      top.forEach((q, i) => { pos.push(q.x, q.y, q.z, bot[i]!.x, bot[i]!.y, bot[i]!.z); if (i) { const k2 = 2 * i; idx.push(k2 - 2, k2 - 1, k2, k2 - 1, k2 + 1, k2) } })
      const face = new THREE.BufferGeometry(); face.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); face.setIndex(idx)
      group.add(new THREE.Mesh(face, new THREE.MeshBasicMaterial({ color: 0xf7f6f2, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4 })))
      const edge = new THREE.Line(new THREE.BufferGeometry().setFromPoints(top.map(q => q.clone().add(n.clone().multiplyScalar(-0.05)))), new THREE.LineBasicMaterial({ color: 0x1f1f1f }))
      group.add(edge)
      const eL = sec.pavement_edge_ft?.L ?? -10, eR = sec.pavement_edge_ft?.R ?? 10
      const zAt = (o: number) => { let j = 1; while (j < sp.length - 1 && sp[j]![0]! + c < o) j++; const a2 = sp[j - 1]!, b2 = sp[j]!; return a2[1]! + (b2[1]! - a2[1]!) * (o - a2[0]! - c) / ((b2[0]! - a2[0]!) || 1) }
      const lab = (o: number, dz: number, text: string) => { const pp = w.road.at(s, o); notes.push([text, w.toV(pp.x, pp.y, zAt(o) + dz)]) }
      const cs = sec.cross_slope_pct, dr = sec.edge_dropoff_in
      lab(0, 3, `${cs?.L?.value ?? '–'}% · ${(-eL).toFixed(1)} ft | ${eR.toFixed(1)} ft · ${cs?.R?.value ?? '–'}%`)
      if (dr?.R?.value != null) lab(eR, 2, `Drop-off ${dr.R.value} in`)
      if (dr?.L?.value != null) lab(eL, 2, `Drop-off ${dr.L.value} in`)
      // the ditch and foreslope as published (the roadside ditch, not the lowest ground in the section, which can be a
      // field 60 ft out)
      for (const k of ['L', 'R'] as const) {
        const off = (sec.ditch_offset_ft as Record<string, number | undefined> | undefined)?.[k]
        const dep = (sec.ditch_depth_ft?.[k] as { value?: number } | undefined)?.value, fo = (sec.foreslope_ratio?.[k] as { value?: number } | undefined)?.value
        if (typeof off !== 'number' || typeof dep !== 'number') continue
        const e = k === 'L' ? eL : eR
        lab(off, 1, `Ditch ${dep.toFixed(1)} ft deep`)
        if (typeof fo === 'number') lab((off + e) / 2, 3.5, `1V:${fo.toFixed(1)}H`)   // above the ditch label, clear of it
      }
    }
    w.group.traverse(o => { const m = (o as THREE.Mesh).material as THREE.Material | undefined; if (m && 'clippingPlanes' in m && !o.userData.block) { m.clippingPlanes = plane ? [plane] : null; m.needsUpdate = true } })
    drawDeco.current?.group.traverse(o => clipTo(o, plane))       // the layer's bands go with the ground in front of the cut
    const lidarClip = plane ? [plane] : w.blockPlanes
    lidar.current?.setClip(lidarClip)
    t.renderer.localClippingEnabled = !!lidarClip
    t.scene.add(group)
    cutDeco.current = { group, notes, plane }
    render()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ver, overlay, cut, sections])

  // a layer's drawing, draped on the ground: bands, lines, marks and arrows by station and offset; labels as notes
  const { draw } = p
  useEffect(() => {
    const t = three.current, w = world.current
    if (!t || !w) return
    if (drawDeco.current) { t.scene.remove(drawDeco.current.group); drawDeco.current.group.traverse(o => { if (o instanceof THREE.Mesh) o.geometry.dispose() }) }
    const group = new THREE.Group(), notes: [string, THREE.Vector3][] = []
    const s0 = w.road.first, s1 = w.road.last
    const zAt = (s: number, q: number) => (w.ground.z(s, q) - w.z0) * w.ex + LIFT + 0.06
    const at = (s: number, q: number) => { const pp = w.road.at(s, q); return new THREE.Vector3(pp.x, zAt(s, q), -pp.y) }
    const mat = (color: string, opacity = 1) => new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, depthWrite: opacity >= 1 })
    const strip = (pts: [number, number][], wft: number) => {
      const dense: [number, number, number][] = []
      for (let i = 0; i < pts.length; i++) {
        const [sa, qa] = pts[i]!
        if (i) { const [sp, qp] = pts[i - 1]!; const n = Math.max(1, Math.ceil(Math.abs(sa - sp) / 5)); for (let k = 1; k < n; k++) { const s = sp + (sa - sp) * k / n, q = qp + (qa - qp) * k / n; const pp = w.road.at(s, q); dense.push([pp.x, pp.y, zAt(s, q)]) } }
        const pp = w.road.at(sa, qa); dense.push([pp.x, pp.y, zAt(sa, qa)])
      }
      return ribbon(dense, wft)
    }
    const d = draw
    if (d) {
      for (const b of d.bands ?? []) {
        const a = Math.max(b.s0, s0), e = Math.min(b.s1, s1)
        if (e - a < 0.5) continue
        const S: number[] = []; for (let s = a; s < e; s += 5) S.push(s); S.push(e)
        const Q: number[] = []; for (let q = Math.min(b.o0, b.o1); q < Math.max(b.o0, b.o1); q += 1) Q.push(q); Q.push(Math.max(b.o0, b.o1))
        const pos: number[] = [], idx: number[] = []
        S.forEach((s, i) => Q.forEach((q, j) => { const v = at(s, q); pos.push(v.x, v.y, v.z); if (i && j) { const k0 = (i - 1) * Q.length + j - 1, k1 = k0 + 1, k2 = i * Q.length + j - 1, k3 = k2 + 1; idx.push(k0, k1, k2, k1, k3, k2) } }))
        const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx)
        group.add(new THREE.Mesh(g, mat(b.fill, Math.min(0.85, (b.opacity ?? 0.2) * 1.6))))
      }
      for (const l of d.lines ?? []) {
        const pts = l.pts.filter(([s]) => s >= s0 && s <= s1)
        if (pts.length < 2) continue
        group.add(new THREE.Mesh(strip(pts, Math.max(0.3, l.px / 5)), mat(l.stroke, l.opacity ?? 1)))
      }
      for (const a of d.arrows ?? []) {
        if (a.s < s0 || a.s > s1) continue
        group.add(new THREE.Mesh(strip([[a.s, a.o0], [a.s, a.o1 - Math.sign(a.o1 - a.o0) * 1.2]], 0.4), mat(a.stroke)))
        const tip = at(a.s, a.o1), base = at(a.s, a.o1 - Math.sign(a.o1 - a.o0) * 1.5)
        const cone = new THREE.Mesh(new THREE.ConeGeometry(0.7, 1.6, 10), mat(a.stroke))
        cone.position.copy(base.clone().add(tip).multiplyScalar(0.5)); cone.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), tip.clone().sub(base).normalize())
        group.add(cone)
      }
      for (const m of d.dots ?? []) {
        if (m.s < s0 || m.s > s1) continue
        const r = Math.max(0.8, m.r / 3)
        const geo = m.shape === 'ring' || m.shape === 'box' ? new THREE.RingGeometry(r * 0.7, r, m.shape === 'box' ? 4 : 28) : new THREE.CircleGeometry(r, m.shape === 'diamond' ? 4 : 24)
        const disc = new THREE.Mesh(geo, mat(m.fill)); disc.rotation.x = -Math.PI / 2; disc.position.copy(at(m.s, m.o)).add(new THREE.Vector3(0, 0.05, 0)); group.add(disc)
      }
      for (const l of d.labels ?? []) if (l.s >= s0 && l.s <= s1) notes.push([l.text, at(l.s, l.o).add(new THREE.Vector3(0, 1, 0))])
      // the rail (seen in a photo window): one strip of marks per row on the ground beside the west edge
      d.rail?.rows.forEach((r, i) => {
        const o = 16 + i * 3
        for (const [a2, b2] of r.spans) {
          const a3 = Math.max(a2, s0), b3 = Math.min(r.kind === 'bar' || !r.kind ? b2 : a2 + 3, s1)
          if (b3 - a3 < 0.5) continue
          group.add(new THREE.Mesh(strip([[a3, o], [b3, o]], 1.6), mat('#3D3D3A')))
        }
        notes.push([r.label, at(Math.min(s1, Math.max(s0, latest.current.station - 30)), o).add(new THREE.Vector3(0, 0.5, 0))])
      })
    }
    group.traverse(o => clipTo(o, cutDeco.current?.plane ?? null))
    t.scene.add(group)
    drawDeco.current = { group, notes }
    render()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ver, draw])

  // the LiDAR tiles: one layer per road, moved into each rebuilt model's frame
  const { lidar: tiles } = p
  useEffect(() => {
    const t = three.current
    if (!t || !table?.length || !sections?.length || !(tiles?.image || tiles?.points)) return
    const l = new LidarLayer(tiles, table, sections, render)
    t.scene.add(l.group)
    lidar.current = l
    if (isQA()) (window as unknown as { ariaLidar?: LidarLayer }).ariaLidar = l
    if (world.current) { l.setFrame(world.current.f, world.current.z0); l.group.scale.y = world.current.ex; if (world.current.blockPlanes) l.setClip(world.current.blockPlanes) }
    render()
    return () => { l.dispose(); if (lidar.current === l) lidar.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tiles, table, sections])
  useEffect(() => {
    const w = world.current
    if (w) { lidar.current?.setFrame(w.f, w.z0); if (lidar.current) lidar.current.group.scale.y = w.ex }
    render()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ver])

  // point-cloud mode: the points replace the modelled ground and the image; linework and assets stay
  useEffect(() => {
    const w = world.current
    const on = !!p.points && !!lidar.current
    w?.group.traverse(o => { if (o.userData.surface) o.visible = !on })
    lidar.current?.setVisible(!on, on)
    render()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.points, ver, tiles])

  // leaving the measure tool clears its line
  useEffect(() => {
    if ((p.measure ?? 'off') !== 'off') return
    meas.current.pts = []; meas.current.text = undefined; meas.current.group.clear(); render()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.measure])

  return (
    <div className={`ev${(p.measure ?? 'off') !== 'off' ? ' is-measuring' : ''}`} ref={host}>
      <div className="ev__chips" aria-hidden={false}>
        {chips.map(c => c.kind === 'asset' ? (
          <button key={c.key} type="button" className={`ev__chip${c.sel ? ' is-sel' : ''}`} style={{ left: c.x, top: c.y }} onClick={() => latest.current.onSelect(c.id ?? null)}>
            <i style={{ background: c.color }} aria-hidden="true" />{c.text}
          </button>
        ) : (
          <span key={c.key} className={c.kind === 'dim' ? 'ev__dim' : c.kind === 'note' ? 'ev__note' : 'ev__sta'} style={{ left: c.x, top: c.y }}>{c.text}</span>
        ))}
      </div>
      {scale && (
        <div className="ev__scale" aria-label={`Scale bar, ${scale.ft} ft`}>
          <span style={{ width: scale.px }} /><em>{scale.ft} ft</em>
        </div>
      )}
      <NorthArrow deg={north} className="ev__compass" />
      {loadingPts && <div className="ev__loading" role="status">Loading points…</div>}
      {(!table?.length || !sections?.length) && <div className="ev__empty">Loading the LiDAR model…</div>}
    </div>
  )
}
