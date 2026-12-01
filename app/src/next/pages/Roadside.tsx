// Roadside: edge drop-off, shoulders, foreslopes and ditches, and what an overlay would do to them.
import { useEffect, useMemo, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import { sta } from '../../data/format'
import { EngineerView } from '../../engineer/EngineerView'
import { EmptyState } from '../../ui/States'
import { checkSections, findings, simulateSide, simulateStretch, SLOPE_COLOR, slopeLabel, type Finding, type Method, type SectionCheck, type Side, type SideCheck, type SimSide } from '../roadside'
import { LineDiagram, NextHeader, PageLayout, PhotoButton, PhotoPeek, searchRoad, StationTrack, useStation, useStepKeys, type DiagramRow } from '../Shell'
import { useStandards, type Standards } from '../standards'
import { sideLabel, useRoad } from '../useRoad'

const DROP = '#7A2E8C'                 // edge drop-off over the limit: its own colour, apart from the slope ramp
const OK = '#D3E6C4'
const BLOCK_FT = 250, HALF_FT = 50

/** consecutive sections with the same colour joined into one segment */
function runs(checks: SectionCheck[], colour: (c: SectionCheck) => string | null, title: (c: SectionCheck) => string) {
  const out: { s0: number; s1: number; color: string; title?: string }[] = []
  for (const c of checks) {
    const col = colour(c)
    if (!col) continue
    const last = out[out.length - 1]
    if (last && last.color === col && c.s - 12.5 - last.s1 <= 26) last.s1 = c.s + 12.5
    else out.push({ s0: c.s - 12.5, s1: c.s + 12.5, color: col, title: title(c) })
  }
  return out
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(600)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setW(el.clientWidth))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, w] as const
}

export function RoadsidePage() {
  const { roadId } = useParams()
  const R = useRoad(roadId)
  const { s: std } = useStandards()
  const L = R.road?.length_ft ?? 0
  const { st, item, set } = useStation(L)
  const [mode, setMode] = useState<'block' | 'plan'>('block')
  const [exag, setExag] = useState(2)
  const [points, setPoints] = useState(false)
  const [photo, setPhoto] = useState(false)
  const [filter, setFilter] = useState<'all' | 'dropoff' | 'slopes'>('all')
  const [lift, setLift] = useState(std.lift_in)
  const [method, setMethod] = useState<Method>('none')
  const [showAfter, setShowAfter] = useState(true)
  const [scope, setScope] = useState<'finding' | 'road'>('finding')

  const checks = useMemo(() => (R.sections ? checkSections(R.sections, std) : []), [R.sections, std])
  const name = (s: Side) => sideLabel(R.names, s)
  const all = useMemo(() => findings(checks, std, name), [checks, std, R.names])   // eslint-disable-line react-hooks/exhaustive-deps
  const visible = all.filter(f => f.kind !== 'rollover' || R.qa)                                // rollover waits for validation (QA only)
  const shown = visible.filter(f => filter === 'all' || (filter === 'dropoff' ? f.kind === 'dropoff' : f.kind === 'steep' || f.kind === 'critical'))
  const cur = visible.find(f => f.id === item)
  const here = useMemo(() => (checks.length ? checks.reduce((b, c) => (Math.abs(c.s - st) < Math.abs(b.s - st) ? c : b)) : undefined), [checks, st])
  const hi = here ? checks.indexOf(here) : -1
  const go = (s: number, f?: Finding | null) => set({ st: s, item: f === undefined ? item : f ? f.id : null })
  useStepKeys(d => { const n = checks[hi + d]; if (n) go(n.s, null) })

  const sim = useMemo(() => here ? { L: simulateSide(here.L, lift, method, std), R: simulateSide(here.R, lift, method, std) } : undefined, [here, lift, method, std])
  const frontLine = useMemo<[number, number][] | undefined>(() => {
    if (!sim || !showAfter) return undefined
    return [...sim.L.after.map(([d, z]) => [-d, z] as [number, number]).reverse(), ...sim.R.after.filter(([d]) => d > 0)]
  }, [sim, showAfter])

  // slope bands and drop-off drawn on the ground around the view
  const zones = useMemo(() => {
    if (!here) return []
    const a = mode === 'block' ? here.s - 25 : here.s - 320, b = mode === 'block' ? here.s + BLOCK_FT + 25 : here.s + 720
    const out: { s0: number; s1: number; o0: number; o1: number; color: string }[] = []
    for (const c of checks) {
      if (c.s < a || c.s > b) continue
      for (const k of [c.L, c.R]) {
        const sg = k.side === 'L' ? -1 : 1
        for (const band of k.bands) {
          const o = [sg * band.d0, sg * band.d1].sort((x, y) => x - y) as [number, number]
          out.push({ s0: c.s - 12.5, s1: c.s + 12.5, o0: o[0], o1: o[1], color: SLOPE_COLOR[band.cls] })
        }
        if (k.dropoff_in != null && k.dropoff_in >= std.dropoff_in) {
          const o = [sg * (k.edge - 0.15), sg * (k.edge + 0.85)].sort((x, y) => x - y) as [number, number]
          out.push({ s0: c.s - 12.5, s1: c.s + 12.5, o0: o[0], o1: o[1], color: DROP })
        }
      }
    }
    return out
  }, [checks, here, mode, std.dropoff_in])

  const fixed = useMemo(() => R.assets.filter(x => x.class === 'utility_pole' || x.class === 'mailbox' || x.class === 'sign'), [R.assets])
  const header = <NextHeader manifest={R.manifest.status === 'ready' ? R.manifest.data : undefined} page="roadside"
    onSearch={searchRoad(R.road, R.assets, st, s => go(s, null))} />

  if (R.missing) return <PageLayout header={header} main={<EmptyState title="This road has no survey data yet" />} />
  if (!R.road || !R.sections) return <PageLayout header={header} main={<div className="ev__empty">Loading the cross-sections…</div>} />

  const sideRows = (label: string, f: (k: SideCheck) => string | null, t: (k: SideCheck, c: SectionCheck) => string): DiagramRow[] => (['L', 'R'] as const).map(sd => ({
    key: `${label}${sd}`, label: `${label} ${sd === 'L' ? 'LT' : 'RT'}`,
    segs: runs(checks, c => f(c[sd]), c => t(c[sd], c)),
  }))
  const rows: DiagramRow[] = [
    ...sideRows('Drop-off', k => (k.dropoff_in == null ? null : k.dropoff_in >= std.dropoff_in ? DROP : OK), k => `Drop-off ${k.dropoff_in?.toFixed(1)} in`),
    ...sideRows('Foreslope', k => (k.worst == null ? null : k.worst === 'recoverable' ? OK : SLOPE_COLOR[k.worst]), k => (k.foreslope_ratio != null ? `Edge to ditch 1V:${k.foreslope_ratio.toFixed(1)}H` : k.worst ? slopeLabel(k.worst, std) : '')),
    ...(R.qa ? sideRows('Rollover', k => (k.rollover_pct == null ? null : k.rollover_pct > std.rollover_pct ? '#C2410C' : OK), k => `QA: rollover ${k.rollover_pct}%`) : []),
  ]
  const legend = <>
    <span><i style={{ background: DROP }} />Drop-off ≥ {std.dropoff_in} in</span>
    {(['traversable', 'critical', 'steep'] as const).map(c => <span key={c}><i style={{ background: SLOPE_COLOR[c] }} />{slopeLabel(c, std)}</span>)}
    <span><i style={{ background: OK }} />Within the standard</span>
    <span className="nx-muted">Blank: not measured (gravel, or pavement edges not found)</span>
  </>

  const blockFrom = here?.s ?? st
  const main = (
    <div className={`nx-view${here ? ' has-drawer' : ''}`}>
      <div className="nx-view__3d">
        <EngineerView table={R.table} sections={R.sections} markings={R.markings} surface={R.surface} assets={fixed} station={blockFrom} look="ahead"
          mode={mode === 'block' ? '3d' : '2d'} overlay="roadside" onSelect={() => {}} profile={R.profile} scale lidar={R.lidar} points={points}
          block={mode === 'block' ? { from: blockFrom, to: blockFrom + BLOCK_FT, half: HALF_FT } : undefined} exag={mode === 'block' ? exag : 1}
          zones={zones} frontLine={mode === 'block' ? frontLine : undefined} />
        <div className="ev__bar">
          <div className="seg seg--float seg--tabs" role="group" aria-label="View">
            <button type="button" className="seg__btn" aria-pressed={mode === 'block'} onClick={() => setMode('block')}>3D block</button>
            <button type="button" className="seg__btn" aria-pressed={mode === 'plan'} onClick={() => setMode('plan')}>Plan</button>
          </div>
          <div className="ev__tools">
            {mode === 'block' && (
              <div className="seg seg--float seg--view" role="group" aria-label="Vertical exaggeration">
                {[1, 2, 5].map(x => <button key={x} type="button" className="seg__btn" aria-pressed={exag === x} onClick={() => setExag(x)}>{x === 1 ? 'True scale' : `Vertical ×${x}`}</button>)}
              </div>
            )}
            <div className="seg seg--float seg--view" role="group" aria-label="Layers">
              {R.lidar.points && <button type="button" className="seg__btn" aria-pressed={points} onClick={() => setPoints(v => !v)}>Point cloud</button>}
              <PhotoButton on={photo} onClick={() => setPhoto(v => !v)} />
            </div>
          </div>
        </div>
        {mode === 'block' && <p className="nx-hint">Front face = section {sta(blockFrom)} · elevation lines every 1 ft{exag > 1 ? ` · heights ×${exag}` : ''} · drag to turn, right-drag to move</p>}
        {photo && <PhotoPeek stations={R.stations} station={blockFrom} onClose={() => setPhoto(false)} />}
      </div>
      {here && <SectionStrip check={here} sim={showAfter ? sim : undefined} std={std} name={name} />}
    </div>
  )

  const side = (
    <>
      {here && <SectionCard check={here} std={std} name={name} />}
      {here && sim && (
        <section className="nx-card">
          <h2 className="nx-card__title">If we overlay here</h2>
          <div className="nx-field">
            <span>Lift</span>
            <div className="seg seg--sub" role="group" aria-label="Overlay lift">
              {[1.5, 2, 3, 4].map(x => <button key={x} type="button" className="seg__btn" aria-pressed={lift === x} onClick={() => setLift(x)}>{x} in</button>)}
            </div>
          </div>
          <div className="nx-field nx-field--col">
            <span>At the edge</span>
            <div className="seg seg--sub" role="group" aria-label="Edge treatment">
              {([['none', 'Nothing'], ['safety-edge', 'Safety Edge 30°'], ['shoulder', 'Bring shoulder up']] as const).map(([k, l]) => (
                <button key={k} type="button" className="seg__btn" aria-pressed={method === k} onClick={() => setMethod(k)}>{l}</button>
              ))}
            </div>
          </div>
          <SimTable sim={sim} check={here} std={std} />
          <label className="nx-check"><input type="checkbox" checked={showAfter} onChange={e => setShowAfter(e.target.checked)} />Draw the result on the section (dashed blue)</label>
          <StretchTotals checks={checks} cur={cur} scope={scope} setScope={setScope} lift={lift} method={method} std={std} road={R.surface} />
        </section>
      )}
      <section className="nx-card nx-card--list">
        <div className="nx-card__head">
          <h2 className="nx-card__title">Findings <span className="nx-muted">{shown.length}</span></h2>
          <div className="seg seg--sub" role="group" aria-label="Show">
            {([['all', 'All'], ['dropoff', 'Drop-off'], ['slopes', 'Slopes']] as const).map(([k, l]) => <button key={k} type="button" className="seg__btn" aria-pressed={filter === k} onClick={() => setFilter(k)}>{l}</button>)}
          </div>
        </div>
        <ul className="nx-list">
          {shown.map(f => (
            <li key={f.id}>
              <button type="button" className={`nx-item${f.id === item ? ' is-on' : ''}`} onClick={() => go(f.s0 + 12.5, f)}>
                <span className="nx-item__t"><i style={{ background: f.kind === 'dropoff' ? DROP : f.kind === 'steep' ? SLOPE_COLOR.steep : f.kind === 'critical' ? SLOPE_COLOR.critical : '#C2410C' }} />{f.title}</span>
                <span className="nx-item__s">{sta(f.s0)} to {sta(f.s1)}</span>
                <span className="nx-item__d">{f.detail}</span>
              </button>
            </li>
          ))}
          {!shown.length && <li className="nx-muted nx-pad">Nothing over the county standards here.</li>}
        </ul>
        <p className="nx-rule">Limits from <a href={`#/next/settings?road=${roadId}`}>County standards</a>. Measured on the 25-ft LiDAR sections; survey {R.survey ?? 'date not recorded'}{R.survey?.startsWith('March') ? ' (leaf-off, grass down)' : ''}.
          Pavement edge = the LiDAR edge-line paint plus the asphalt past it seen in the photos. Edge step = the gap at that edge between a line on the pavement (0.5–3 ft inside) and a line on the ground (0.5–2.5 ft outside); it moves about 0.7 in per 0.5 ft of edge, so each step shows its measured ± and is not field-checked.
          Foreslope = edge to ditch bottom (Roadside Design Guide); the coloured bands on the section are only a picture of where the ground is steepest. Shoulders are not measured: the strip past the asphalt is unpaved and its outer line is not reliable.</p>
      </section>
    </>
  )

  return (
    <PageLayout header={header}
      diagram={<LineDiagram rows={rows} length={L} station={here?.s ?? st} cross={R.road.cross_streets} onPick={s => go(s, null)} legend={legend} />}
      main={main} side={side}
      track={<StationTrack road={R.road} station={here?.s ?? st} onPick={s => go(s, null)} marks={shown.map(f => ({ id: f.id, s: f.s0, title: f.title }))} current={item}
        onMark={id => { const f = visible.find(x => x.id === id); if (f) go(f.s0 + 12.5, f) }} />} />
  )
}

const fmt = (v: number | undefined, d = 1) => (v == null ? '–' : v.toFixed(d))

function SectionCard({ check, std, name }: { check: SectionCheck; std: Standards; name: (s: Side) => string }) {
  const fore = (k: SideCheck) => {
    if (!k.measured) return 'not measured'
    if (k.foreslope_ratio == null) return k.ditch ? 'no ditch 0.3 ft deep' : 'ditch beyond the LiDAR'
    return `1V:${fmt(k.foreslope_ratio)}H edge to ditch`
  }
  const rows: [string, (k: SideCheck) => string, (k: SideCheck) => boolean][] = [
    ['Edge step', k => (k.dropoff_in == null ? '–' : `${fmt(k.dropoff_in)} in${k.dropoff_unc_in != null ? ` (±${fmt(k.dropoff_unc_in)} with the edge)` : ''}`), k => (k.dropoff_in ?? 0) >= std.dropoff_in],
    ['Ground beside edge', k => (k.edge_fall_pct == null ? '–' : `falls ${fmt(k.edge_fall_pct, 0)}%`), () => false],
    ['Shoulder', k => (k.shoulder_ft == null ? 'not measured (unpaved strip)' : `${fmt(k.shoulder_ft)} ft`), k => std.shoulder_min_ft > 0 && k.shoulder_ft != null && k.shoulder_ft < std.shoulder_min_ft],
    ['Foreslope', fore, k => k.worst === 'critical' || k.worst === 'steep'],
    ['Ditch below edge', k => (k.ditch ? `${fmt(k.ditch.below_edge_ft)} ft, ${fmt(k.ditch.d - k.edge)} ft out` : 'beyond the LiDAR'), () => false],
  ]
  return (
    <section className="nx-card">
      <h2 className="nx-card__title">Section {sta(check.s)}</h2>
      <table className="nx-kv2">
        <thead><tr><th /><th>{name('L')}</th><th>{name('R')}</th></tr></thead>
        <tbody>
          {rows.map(([k, f, bad]) => <tr key={k}><th scope="row">{k}</th>{(['L', 'R'] as const).map(sd => <td key={sd} className={bad(check[sd]) ? 'is-alert' : ''}>{f(check[sd])}</td>)}</tr>)}
        </tbody>
      </table>
    </section>
  )
}

function SimTable({ sim, check, std }: { sim: { L: SimSide; R: SimSide }; check: SectionCheck; std: Standards }) {
  const rows: [string, (s: Side) => string, (s: Side) => boolean][] = [
    ['Drop-off', s => (check[s].dropoff_in == null ? '–' : `${fmt(check[s].dropoff_in)} → ${fmt(sim[s].dropoff_in)} in`), s => (sim[s].dropoff_in ?? 0) >= std.dropoff_in],
    ['Edge', s => sim[s].edge_shape, () => false],
    ['Steepest foreslope', s => (sim[s].worst ? slopeLabel(sim[s].worst!, std) : '–'), s => sim[s].worst === 'critical' || sim[s].worst === 'steep'],
    ['Shoulder material', s => (sim[s].fill_ft2 ? `${fmt((sim[s].fill_ft2 * 100) / 27)} yd³ per 100 ft` : '–'), () => false],
    ['Fill reaches ditch', s => (sim[s].reaches_ditch ? 'yes' : 'no'), s => sim[s].reaches_ditch],
  ]
  return (
    <table className="nx-kv2">
      <thead><tr><th /><th>LT</th><th>RT</th></tr></thead>
      <tbody>{rows.map(([k, f, bad]) => <tr key={k}><th scope="row">{k}</th>{(['L', 'R'] as const).map(s => <td key={s} className={bad(s) ? 'is-alert' : ''}>{check[s].measured && check[s].paved ? f(s) : 'not measured'}</td>)}</tr>)}</tbody>
    </table>
  )
}

function StretchTotals({ checks, cur, scope, setScope, lift, method, std, road }: { checks: SectionCheck[]; cur?: Finding; scope: 'finding' | 'road'; setScope: (s: 'finding' | 'road') => void; lift: number; method: Method; std: Standards; road?: { from_ft: number; to_ft: number; type: string }[] }) {
  const paved = (road ?? []).filter(x => x.type !== 'gravel')
  const a = scope === 'finding' && cur ? cur.s0 : Math.min(...paved.map(x => x.from_ft)), b = scope === 'finding' && cur ? cur.s1 : Math.max(...paved.map(x => x.to_ft))
  const t = useMemo(() => (Number.isFinite(a) && Number.isFinite(b) ? simulateStretch(checks, a, b, lift, method, std) : null), [checks, a, b, lift, method, std])
  if (!t) return null
  const cy = t.L.fill_cy + t.R.fill_cy
  return (
    <div className="nx-stretch">
      <div className="nx-field">
        <span>Over</span>
        <div className="seg seg--sub" role="group" aria-label="Stretch">
          <button type="button" className="seg__btn" aria-pressed={scope === 'finding'} disabled={!cur} title={cur ? undefined : 'Pick a finding first'} onClick={() => setScope('finding')}>This finding</button>
          <button type="button" className="seg__btn" aria-pressed={scope === 'road' || !cur} onClick={() => setScope('road')}>Whole paved road</button>
        </div>
      </div>
      <p className="nx-muted nx-small">{sta(a)} to {sta(b)} · {Math.round(b - a).toLocaleString()} ft</p>
      <dl className="nx-kv">
        <dt>Over {std.dropoff_in} in after the lift</dt><dd className={t.L.over_ft + t.R.over_ft ? 'is-alert' : ''}>LT {t.L.over_ft.toLocaleString()} ft · RT {t.R.over_ft.toLocaleString()} ft</dd>
        {method === 'shoulder' && <><dt>Shoulder aggregate</dt><dd>{Math.round(cy).toLocaleString()} yd³ · {Math.round(cy * std.aggregate_t_per_cy).toLocaleString()} t</dd></>}
        {method !== 'none' && <><dt>New fill reaches the ditch</dt><dd className={t.L.ditch_ft + t.R.ditch_ft ? 'is-alert' : ''}>LT {t.L.ditch_ft.toLocaleString()} ft · RT {t.R.ditch_ft.toLocaleString()} ft</dd></>}
      </dl>
      {method === 'shoulder' && <p className="nx-rule">Shoulder built at the lane's cross slope to the new edge (no shoulder slope is measured), then 1V:{std.fill_ratio}H down to the ground; {std.aggregate_t_per_cy} t/yd³. Both are county settings.</p>}
    </div>
  )
}

/** the section across the whole road: ground, slope bands, drop-offs, ditches, and the overlay result dashed */
function SectionStrip({ check, sim, std, name }: { check: SectionCheck; sim?: { L: SimSide; R: SimSide }; std: Standards; name: (s: Side) => string }) {
  const [ref, W] = useWidth()
  const H = 200, padX = 34, padT = 26, padB = 26
  const pts = [...check.L.ground.map(([d, z]) => [-d, z] as [number, number]).reverse(), ...check.R.ground.filter(([d]) => d > 0)].filter(([o]) => Math.abs(o) <= 55)
  const after = sim ? [...sim.L.after.map(([d, z]) => [-d, z] as [number, number]).reverse(), ...sim.R.after.filter(([d]) => d > 0)].filter(([o]) => Math.abs(o) <= 55) : []
  if (pts.length < 4) return null
  const zs = [...pts, ...after].map(p => p[1])
  const z0 = Math.min(...zs) - 0.4, z1 = Math.max(...zs) + 0.6
  const X = (o: number) => padX + ((o + 55) / 110) * (W - 2 * padX)
  const Y = (z: number) => padT + (1 - (z - z0) / (z1 - z0)) * (H - padT - padB)
  const ve = ((H - padT - padB) / (z1 - z0)) / ((W - 2 * padX) / 110)
  const line = (p: [number, number][]) => p.map(([o, z]) => `${X(o).toFixed(1)},${Y(z).toFixed(1)}`).join(' ')
  const zAt = (o: number) => { let j = 1; while (j < pts.length - 1 && pts[j]![0] < o) j++; const [a, za] = pts[j - 1]!, [b, zb] = pts[j]!; return za + ((zb - za) * (o - a)) / ((b - a) || 1) }
  const bandPts = (sg: number, d0: number, d1: number) => pts.filter(([o]) => sg * o >= d0 && sg * o <= d1)
  return (
    <div className="nx-strip" ref={ref}>
      <svg width={W} height={H} role="img" aria-label={`Cross-section at ${sta(check.s)}`}>
        {[-50, -25, 0, 25, 50].map(o => <g key={o}><line className="drawer__grid" x1={X(o)} x2={X(o)} y1={padT - 6} y2={H - padB} /><text className="drawer__tick" x={X(o)} y={H - 8} textAnchor="middle">{o === 0 ? 'CL' : `${Math.abs(o)} ft`}</text></g>)}
        <text className="drawer__label" x={padX} y={14}>{name('L')}</text>
        <text className="drawer__label" x={W - padX} y={14} textAnchor="end">{name('R')}</text>
        <text className="drawer__tick" x={W / 2} y={14} textAnchor="middle">Section {sta(check.s)} · vertical ×{ve.toFixed(0)}</text>
        <polyline className="sec__ground" points={line(pts)} />
        {(['L', 'R'] as const).map(sd => {
          const k = check[sd], sg = sd === 'L' ? -1 : 1
          return (
            <g key={sd}>
              {k.bands.map((b, i) => <polyline key={i} points={line(bandPts(sg, b.d0, b.d1))} fill="none" stroke={SLOPE_COLOR[b.cls]} strokeWidth={4} strokeLinecap="round" />)}
              {k.measured && <line className="sec__pave" x1={X(0)} x2={X(sg * k.edge)} y1={Y(zAt(0))} y2={Y(zAt(sg * k.edge * 0.98))} />}
              {k.dropoff_in != null && <text className="sec__t" x={X(sg * k.edge)} y={Y(zAt(sg * k.edge)) - 8} textAnchor="middle" fill={k.dropoff_in >= std.dropoff_in ? DROP : undefined}>{k.dropoff_in.toFixed(1)} in</text>}
              {k.ditch && <text className="sec__t" x={X(sg * k.ditch.d)} y={Y(k.ditch.z) + 14} textAnchor="middle">{k.ditch.below_edge_ft.toFixed(1)} ft below edge</text>}
              {k.bands.filter(b => b.cls !== 'traversable').map((b, i) => <text key={`t${i}`} className="sec__t" x={X(sg * (b.d0 + b.d1) / 2)} y={Y(zAt(sg * (b.d0 + b.d1) / 2)) - 6} textAnchor="middle" fill={SLOPE_COLOR[b.cls]}>1:{b.ratio.toFixed(1)}</text>)}
            </g>
          )
        })}
        {after.length > 0 && <polyline points={line(after)} fill="none" stroke="#0A66FF" strokeWidth={1.5} strokeDasharray="5 3" />}
      </svg>
    </div>
  )
}
