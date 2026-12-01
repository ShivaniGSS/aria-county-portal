// A layer's drawing in the 2D plan: the same station/offset shapes the 3D model drapes, as SVG over the LiDAR image.
import type { Section } from '../../contract'
import { RED, WHITE, type Draw } from './types'

const TONE = { ink: '#1F1F1F', red: RED, muted: '#6B6B66', onred: WHITE } as const

export function DrawSvg({ draw, sections, from, to, X, Y, w, focus, onPick }: { draw: Draw; sections: Section[]; from: number; to: number; X: (s: number) => number; Y: (o: number) => number; w: number
  focus?: number; onPick?: (s: number) => void }) {
  const inView = (s0: number, s1: number) => s1 >= from - 20 && s0 <= to + 20
  const path = (pts: [number, number][]) => pts.map(([s, o], i) => `${i ? 'L' : 'M'}${X(s).toFixed(1)},${Y(o).toFixed(1)}`).join('')
  // the band between two offsets that follow the road (drawn every 5 ft so curves and the edge wander stay true)
  const band = (s0: number, s1: number, o0: number, o1: number) => `M${X(s0)},${Y(o0)}L${X(s1)},${Y(o0)}L${X(s1)},${Y(o1)}L${X(s0)},${Y(o1)}Z`
  let veil: string | null = null
  if (draw.veil) {
    const secs = sections.filter(s => s.ref.station_ft >= from - 40 && s.ref.station_ft <= to + 40).sort((a, b) => a.ref.station_ft - b.ref.station_ft)
    if (secs.length > 1) {
      const eL = secs.map(s => [s.ref.station_ft, s.pavement_edge_ft?.L ?? -10] as [number, number])
      const eR = secs.map(s => [s.ref.station_ft, s.pavement_edge_ft?.R ?? 10] as [number, number])
      const a = secs[0]!.ref.station_ft, b = secs[secs.length - 1]!.ref.station_ft
      veil = `${path([[a, -400], ...eL, [b, -400]])}Z${path([[a, 400], ...eR, [b, 400]])}Z`
    }
  }
  return (
    <g className="lyr">
      {veil && <path d={veil} fill={WHITE} fillOpacity={0.5} />}
      {draw.bands?.filter(b => inView(b.s0, b.s1)).map((b, i) => (
        <path key={`b${i}`} d={band(b.s0, b.s1, b.o0, b.o1)} fill={b.fill} fillOpacity={b.opacity ?? 0.2} stroke={b.stroke} strokeDasharray={b.dash}
          strokeWidth={b.stroke ? (b.pick != null && Math.abs(b.pick - (focus ?? -1e9)) < 1 ? 3 : 1.5) : 0}
          className={b.pick != null && onPick ? 'lyr__pick' : undefined} onClick={b.pick != null && onPick ? e => { e.stopPropagation(); onPick(b.pick!) } : undefined}>
          {b.title && <title>{b.title}</title>}</path>
      ))}
      {draw.lines?.filter(l => l.pts.length > 1 && inView(l.pts[0]![0], l.pts[l.pts.length - 1]![0])).map((l, i) => (
        <g key={`l${i}`}>
          {l.halo && <path d={path(l.pts)} fill="none" stroke={WHITE} strokeOpacity={0.8} strokeWidth={l.px + 2} strokeLinecap="butt" />}
          <path d={path(l.pts)} fill="none" stroke={l.stroke} strokeWidth={l.px} strokeOpacity={l.opacity ?? 1} strokeDasharray={l.dash} strokeLinecap="butt">
            {l.title && <title>{l.title}</title>}</path>
        </g>
      ))}
      {draw.arrows?.filter(a => inView(a.s, a.s)).map((a, i) => {
        const x = X(a.s), y0 = Y(a.o0), y1 = Y(a.o1), d = y1 > y0 ? 1 : -1
        return <g key={`a${i}`}>
          <line x1={x} y1={y0} x2={x} y2={y1} stroke={WHITE} strokeWidth={4} />
          <line x1={x} y1={y0} x2={x} y2={y1 - 5 * d} stroke={a.stroke} strokeWidth={2} />
          <path d={`M${x - 5},${y1 - 7 * d}L${x + 5},${y1 - 7 * d}L${x},${y1}Z`} fill={a.stroke} />
        </g>
      })}
      {draw.dots?.filter(d => inView(d.s, d.s)).map((d, i) => {
        const x = X(d.s), y = Y(d.o)
        const t = d.title ? <title>{d.title}</title> : null
        if (d.shape === 'diamond') return <rect key={`d${i}`} x={x - d.r} y={y - d.r} width={2 * d.r} height={2 * d.r} transform={`rotate(45 ${x} ${y})`} fill={d.fill} stroke={WHITE} strokeWidth={2}>{t}</rect>
        if (d.shape === 'box') return <rect key={`d${i}`} x={x - d.r} y={y - d.r} width={2 * d.r} height={2 * d.r} fill="none" stroke={d.fill} strokeWidth={2}>{t}</rect>
        if (d.shape === 'ring') return <circle key={`d${i}`} cx={x} cy={y} r={d.r} fill="none" stroke={d.fill} strokeWidth={2.5}>{t}</circle>
        return <circle key={`d${i}`} cx={x} cy={y} r={d.r} fill={d.fill} stroke={WHITE} strokeWidth={1.5}>{t}</circle>
      })}
      {draw.labels?.filter(l => inView(l.s, l.s)).map((l, i) => {
        const tone = l.tone ?? 'ink'
        return <text key={`t${i}`} x={X(l.s)} y={Y(l.o) + 4} textAnchor={l.anchor ?? 'middle'} className={`lyr__t lyr__t--${tone}`} fill={TONE[tone]}>{l.text}</text>
      })}
      {draw.rail && (() => {
        const rows = draw.rail.rows, top = 128, L = 118, H = 16  // just under the layer chips, on the shoulder above the road
        return <g className="lyr__rail">
          <rect x={0} y={top - 26} width={w} height={rows.length * H + 32} fill={WHITE} fillOpacity={0.94} />
          <text x={10} y={top - 10} className="lyr__rt">{draw.rail.title}</text>
          {rows.map((r, i) => {
            const y = top + i * H
            return <g key={r.label}>
              <text x={10} y={y + 9} className="lyr__rl">{r.label}</text>
              <line x1={L} x2={w - 10} y1={y + 5} y2={y + 5} stroke="#ECECE8" />
              {r.spans.map(([a, b], j) => {
                const xa = Math.max(L, X(a)), xb = Math.min(w - 10, X(b))
                if (r.kind === 'dot') return xa >= L && X(a) <= w ? <circle key={j} cx={X(a)} cy={y + 5} r={5} fill="#1F1F1F" /> : null
                if (r.kind === 'box') return xa >= L && X(a) <= w ? <rect key={j} x={X(a) - 4} y={y} width={9} height={10} fill="none" stroke="#1F1F1F" strokeWidth={1.6} /> : null
                return xb > xa ? <rect key={j} x={xa} y={y + 1} width={xb - xa} height={8} rx={2} fill="#6B6B66" /> : null
              })}
              {!r.spans.some(([a, b]) => b >= from && a <= to) && <text x={L + 6} y={y + 9} className="lyr__rn">none here</text>}
            </g>
          })}
        </g>
      })()}
    </g>
  )
}
