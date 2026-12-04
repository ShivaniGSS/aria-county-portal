import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { Maximize2, Minimize2, ScanSearch } from 'lucide-react'
import type { Asset, Marking, PhotoStation } from '../contract'
import { ASSET_CLASS } from '../data/assetClasses'
import { dataUrl } from '../data/source'
import { sta } from '../data/format'
import { NO_PAINT, PAINT, markingTip, noPaint } from '../data/markings'
import type { Look } from '../state/view'
import { EmptyState } from '../ui/States'

// cube faces: compass-fixed and levelled (forward, right in east-north); 4 = up, 5 = down
const FV: Record<number, [[number, number], [number, number]]> = { 0: [[-1, 0], [0, 1]], 1: [[0, 1], [1, 0]], 2: [[1, 0], [0, -1]], 3: [[0, -1], [-1, 0]] }
const LOOK_DEG: Record<Look, number> = { ahead: 0, right: 90, behind: 180, left: 270 }
const COMPASS = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest']

/** pixel (u, v) of face k (2048 px) -> direction in three.js axes (x east, y up, z south) */
function dirOf(k: number, u: number, v: number): THREE.Vector3 {
  const a = (u - 1024) / 1024, b = -(v - 1024) / 1024
  const [[fx, fy], [rx, ry]] = FV[k]!
  return new THREE.Vector3(fx + a * rx, b, -(fy + a * ry)).normalize()
}
const azOf = (d: THREE.Vector3) => ((Math.atan2(d.x, -d.z) * 180) / Math.PI + 360) % 360

interface Props {
  station?: PhotoStation
  look: Look
  /** compass direction the photo looks, reported as it settles (the engineer's view follows it) */
  onHeading?: (az: number) => void
  /** An asset whose detection is outlined on the photo; the view turns to it */
  asset?: Asset
  /** Pavement markings drawn where they fall in this photo (only while outlining) */
  markings?: Marking[]
  /** Assets whose detection boxes are drawn on this photo (only while outlining) */
  assets?: Asset[]
  outline?: boolean
  onOutline?: () => void
  full?: boolean
  onFull?: () => void
  loading?: boolean
  /** the stretch of road this photo was rated over (ft ahead of the camera) and what was seen there, outlined on the road */
  stretch?: { from: number; to: number; half: number; text: string }
}

interface Shape { key: string; pts: string; color: string; sel?: boolean; tip: string; closed: boolean; dash?: boolean; stretch?: boolean }
const CAM_H = 7.78                                     // camera above the road, ft (photo_stations provenance)

/** The 360° photo: drag to look around, scroll to zoom; detections and markings pinned where they were seen. */
export function PhotoPane({ station, look, onHeading, asset, markings, assets, outline, onOutline, full, onFull, loading, stretch }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const gl = useRef<{ renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; faces: THREE.Mesh[] } | null>(null)
  const yaw = useRef(0), pitch = useRef(-0.08)
  const [shapes, setShapes] = useState<Shape[]>([])
  const [az, setAz] = useState(0)
  const [ready, setReady] = useState(false)
  const latest = useRef({ asset, markings, assets, station, stretch })
  latest.current = { asset, markings, assets, station, stretch }
  const report = useRef(onHeading)
  report.current = onHeading
  const raf = useRef(0)

  const det = asset?.seen_in?.find(s => s.photo_station === station?.id)

  // project the outlines after every view change
  const draw = () => {
    cancelAnimationFrame(raf.current)
    raf.current = requestAnimationFrame(() => {
      const g = gl.current, el = host.current, st = latest.current.station
      if (!g || !el || !st) return
      g.camera.rotation.set(pitch.current, -yaw.current * Math.PI / 180, 0, 'YXZ')
      g.renderer.render(g.scene, g.camera)
      setAz(yaw.current)
      const W = el.clientWidth, H = el.clientHeight
      const scr = (d: THREE.Vector3) => { const p = d.clone().project(g.camera); return p.z < 1 && Math.abs(p.x) < 3 && Math.abs(p.y) < 3 ? `${((p.x + 1) / 2 * W).toFixed(1)},${((1 - p.y) / 2 * H).toFixed(1)}` : null }
      const front = (d: THREE.Vector3) => d.clone().applyQuaternion(g.camera.quaternion.clone().invert()).z < -0.05
      const out: Shape[] = []
      const { asset: sel, assets: all, markings: mk, stretch: sw } = latest.current
      if (sw && st.heading_deg != null) {
        // the rated stretch on the road: d ft ahead, x ft right of the camera, on the ground CAM_H below it
        const h = (st.heading_deg * Math.PI) / 180
        const at = (d: number, x: number) => new THREE.Vector3(d * Math.sin(h) + x * Math.cos(h), -CAM_H, -(d * Math.cos(h) - x * Math.sin(h))).normalize()
        const ring = [[sw.from, -sw.half], [sw.to, -sw.half], [sw.to, sw.half], [sw.from, sw.half]].map(([d, x]) => at(d!, x!))
        if (ring.every(front)) { const pts = ring.map(scr); if (pts.every(Boolean)) out.push({ key: 'stretch', pts: pts.join(' '), color: '#FFFFFF', tip: `Rated stretch, ${sw.from}–${sw.to} ft ahead: ${sw.text}`, closed: true, stretch: true }) }
      }
      const list = [...(all ?? []), ...(sel && !(all ?? []).some(a => a.id === sel.id) ? [sel] : [])]
      for (const a of list) {
        for (const [j, v] of (a.seen_in ?? []).entries()) {
          if (v.photo_station !== st.id || !v.bbox || v.face > 3) continue
          const [x, y, w, h] = v.bbox
          const corners = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]].map(([u, vv]) => dirOf(v.face, u!, vv!))
          if (!corners.every(front)) continue
          const pts = corners.map(scr)
          if (pts.some(p => !p)) continue
          out.push({ key: `${a.id}-${v.face}-${j}`, pts: pts.join(' '), color: ASSET_CLASS[a.class].color, sel: a.id === sel?.id, tip: `${ASSET_CLASS[a.class].label} · ${sta(a.ref.station_ft)}`, closed: true })
        }
      }
      for (const m of mk ?? []) {
        for (const [i, v] of (m.seen_in ?? []).entries()) {
          if (v.photo_station !== st.id) continue
          const ds = v.line.map(([u, vv]) => dirOf(v.face, u!, vv!)).filter(front)
          if (ds.length < 2) continue
          const pts = ds.map(scr).filter(Boolean)
          out.push({ key: `${m.id}-${i}`, pts: pts.join(' '), color: noPaint(m) ? NO_PAINT : PAINT[m.colour ?? 'white'], tip: markingTip(m), closed: false, dash: noPaint(m) })
        }
      }
      setShapes(out)
    })
  }

  // renderer and controls, once
  useEffect(() => {
    const el = host.current
    if (!el) return
    const renderer = new THREE.WebGLRenderer({ antialias: true })
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio))
    renderer.setSize(el.clientWidth, el.clientHeight)
    renderer.domElement.className = 'photo__canvas'
    el.prepend(renderer.domElement)
    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0x12161c)
    const camera = new THREE.PerspectiveCamera(80, el.clientWidth / Math.max(1, el.clientHeight), 0.01, 10)
    // an inside-out cube: each face a plane at distance 1, laid out from the compass vectors
    const faces: THREE.Mesh[] = []
    const basis = (r: THREE.Vector3, u: THREE.Vector3, f: THREE.Vector3) => new THREE.Matrix4().makeBasis(r, u, f.clone().negate())
    for (let k = 0; k < 6; k++) {
      let f: THREE.Vector3, r: THREE.Vector3, u: THREE.Vector3
      if (k < 4) { const [[fx, fy], [rx, ry]] = FV[k]!; f = new THREE.Vector3(fx, 0, -fy); r = new THREE.Vector3(rx, 0, -ry); u = new THREE.Vector3(0, 1, 0) }
      else if (k === 4) { f = new THREE.Vector3(0, 1, 0); r = new THREE.Vector3(1, 0, 0); u = new THREE.Vector3(0, 0, 1) }      // up: image top = south
      else { f = new THREE.Vector3(0, -1, 0); r = new THREE.Vector3(1, 0, 0); u = new THREE.Vector3(0, 0, -1) }                 // down: image top = north
      const m = new THREE.Mesh(new THREE.PlaneGeometry(2.002, 2.002), new THREE.MeshBasicMaterial({ color: 0x222222, depthTest: false }))
      m.applyMatrix4(basis(r, u, f)); m.position.copy(f)
      faces.push(m); scene.add(m)
    }
    gl.current = { renderer, scene, camera, faces }
    let drag: { x: number; y: number; yaw: number; pitch: number } | null = null
    const down = (e: PointerEvent) => { if ((e.target as Element).closest('button')) return; drag = { x: e.clientX, y: e.clientY, yaw: yaw.current, pitch: pitch.current }; el.setPointerCapture(e.pointerId); el.classList.add('is-dragging') }
    const move = (e: PointerEvent) => {
      if (!drag) return
      const k = camera.fov / el.clientHeight
      yaw.current = ((drag.yaw - (e.clientX - drag.x) * k) % 360 + 360) % 360
      pitch.current = Math.max(-1.4, Math.min(1.4, drag.pitch + (e.clientY - drag.y) * k * Math.PI / 180))
      draw()
    }
    const up = () => { if (drag) report.current?.(yaw.current); drag = null; el.classList.remove('is-dragging') }
    const wheel = (e: WheelEvent) => { e.preventDefault(); camera.fov = Math.max(30, Math.min(100, camera.fov + e.deltaY * 0.04)); camera.updateProjectionMatrix(); draw() }
    el.addEventListener('pointerdown', down); el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up)
    el.addEventListener('wheel', wheel, { passive: false })
    const ro = new ResizeObserver(() => { renderer.setSize(el.clientWidth, el.clientHeight); camera.aspect = el.clientWidth / Math.max(1, el.clientHeight); camera.updateProjectionMatrix(); draw() })
    ro.observe(el)
    return () => {
      ro.disconnect(); el.removeEventListener('pointerdown', down); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up)
      el.removeEventListener('pointercancel', up); el.removeEventListener('wheel', wheel)
      renderer.dispose(); renderer.domElement.remove(); gl.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [station == null])

  // the six faces of this photo stop
  const url = station?.images.url
  useEffect(() => {
    const g = gl.current
    if (!g || !url) return
    let live = true
    setReady(false)
    const loader = new THREE.TextureLoader()
    let left = 6
    g.faces.forEach((m, k) => loader.load(dataUrl(url.replace('{face}', String(k))), tex => {
      if (!live) { tex.dispose(); return }
      tex.colorSpace = THREE.SRGBColorSpace
      tex.anisotropy = g.renderer.capabilities.getMaxAnisotropy()
      const mat = m.material as THREE.MeshBasicMaterial
      mat.map?.dispose(); mat.map = tex; mat.color.set(0xffffff); mat.needsUpdate = true
      if (--left === 0) setReady(true)
      draw()
    }))
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url])

  // where to look: at the selected asset's detection, else the chosen direction relative to the road
  const target = useMemo(() => {
    if (det?.bbox && det.face < 4) { const [x, y, w, h] = det.bbox; return azOf(dirOf(det.face, x + w / 2, y + h / 2)) }
    return ((station?.heading_deg ?? 0) + LOOK_DEG[look]) % 360
  }, [det, station?.heading_deg, look])
  // Moving to another stop keeps the direction you were looking, relative to the road: looking down the road stays
  // looking down the road around a bend, looking at the right-hand ditch stays on that ditch. The 3D view follows this
  // heading, so it stays on the road too. The view turns to the Look choice only for the first photo, a new Look choice
  // or a selected asset.
  const aimed = useRef<{ look: Look; det: string; road: number } | null>(null)
  useEffect(() => {
    if (!station) return
    const road = station.heading_deg ?? 0
    const why = { look, det: det?.bbox ? `${det.face}:${det.bbox.join(',')}` : '', road }
    const prev = aimed.current
    aimed.current = why
    const keep = !!prev && prev.look === why.look && prev.det === why.det
    const goal = keep ? ((yaw.current - prev!.road + road) % 360 + 360) % 360 : target
    const from = yaw.current, d = ((goal - from + 540) % 360) - 180
    const t0 = performance.now(), reduce = matchMedia('(prefers-reduced-motion: reduce)').matches
    let id = 0
    const step = (t: number) => {
      const k = reduce ? 1 : Math.min(1, (t - t0) / 420), e = 1 - Math.pow(1 - k, 3)
      yaw.current = (from + d * e + 360) % 360
      draw()
      if (k < 1) id = requestAnimationFrame(step)
      else report.current?.(yaw.current)
    }
    id = requestAnimationFrame(step)
    return () => cancelAnimationFrame(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [target, station?.id])
  useEffect(() => { draw() }, [outline, assets, markings, asset, stretch?.text]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!station) {
    return <section className="photo" aria-label="360° photo">{loading ? <div className="photo__img skeleton" /> : <EmptyState title="No photos on this road yet" />}</section>
  }
  const heading = COMPASS[Math.round(az / 45) % 8]
  const name = asset ? ASSET_CLASS[asset.class].label.toLowerCase() : ''

  return (
    <section className="photo" aria-label="360° photo">
      <div className="photo__frame photo__frame--360" ref={host}
        aria-label={`360° photo at ${sta(station.ref.station_ft)} looking ${heading}${det ? `, with the ${name} outlined` : ''}. Drag to look around.`} role="img">
        <svg className="photo__overlay" aria-hidden="true">
          {shapes.map(s => s.stretch
            ? <polygon key={s.key} points={s.pts} className="photo__stretch"><title>{s.tip}</title></polygon>
            : s.closed
            ? <polygon key={s.key} points={s.pts} className={`photo__det${s.sel ? ' is-sel' : ''}`} style={{ stroke: s.sel ? undefined : s.color }}><title>{s.tip}</title></polygon>
            : <polyline key={s.key} points={s.pts} className="photo__mark" style={{ stroke: s.color }} strokeDasharray={s.dash ? '3 7' : undefined}><title>{s.tip}</title></polyline>)}
        </svg>
        {!ready && <div className="photo__loading" />}
        <span className="photo__sta">360° · {sta(station.ref.station_ft)} · looking {heading}</span>
        <div className="photo__tools">
          {onOutline && <button type="button" className="photo__tool" aria-pressed={!!outline} aria-label={outline ? 'Hide what the model found' : 'Outline what the model found'} title={outline ? 'Hide outlines' : 'Outline what the model found'} onClick={onOutline}><ScanSearch size={15} aria-hidden="true" /></button>}
          {onFull && <button type="button" className="photo__tool" aria-label={full ? 'Back to both panes' : 'Show the photo full size'} onClick={onFull}>{full ? <Minimize2 size={14} aria-hidden="true" /> : <Maximize2 size={14} aria-hidden="true" />}</button>}
        </div>
        {stretch && <span className="photo__seen"><b>{stretch.from}–{stretch.to} ft ahead</b> {stretch.text}</span>}
        {!stretch && <span className="photo__hint">Drag to look around</span>}
      </div>
    </section>
  )
}
