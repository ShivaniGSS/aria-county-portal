// One small chart along the station track, shared by every page so they read alike: x is the station (0 to the road's
// length, stretched to the rail), y is the page's own measure. Grey for measured, red only past a standard, the dashed
// line is the standard; gravel and unmeasured stretches are a pale band. Children draw in station units on x and
// 0-44 px on y (0 at the top).
import type { ReactNode } from 'react'

export const TRACK = { ink: '#3D3D3A', grey: '#8A8A84', pale: '#ECECE8', over: '#B42318', paint: '#C99A06', here: '#0A66FF', h: 44 }

export function TrackChart({ length, station, label, children, onPick }: { length: number; station: number; label: string; children: ReactNode; onPick?: (s: number) => void }) {
  return (
    <svg viewBox={`0 0 ${length} ${TRACK.h}`} preserveAspectRatio="none" role="img" aria-label={label}
      onClick={onPick ? e => { const r = e.currentTarget.getBoundingClientRect(); onPick(((e.clientX - r.left) / r.width) * length) } : undefined}
      style={onPick ? { cursor: 'pointer' } : undefined}>
      {children}
      {station >= 0 && <line x1={station} x2={station} y1={0} y2={TRACK.h} stroke={TRACK.here} strokeWidth={2} vectorEffect="non-scaling-stroke" />}
    </svg>
  )
}

/** A horizontal standard (dashed), y in px. */
export const Limit = ({ length, y }: { length: number; y: number }) =>
  <line x1={0} x2={length} y1={y} y2={y} stroke={TRACK.grey} strokeDasharray="3 3" strokeWidth={1} vectorEffect="non-scaling-stroke" />

/** A pale band over stations not measured (gravel, gaps). */
export const Unmeasured = ({ s0, s1 }: { s0: number; s1: number }) => <rect x={s0} width={Math.max(0, s1 - s0)} y={0} height={TRACK.h} fill={TRACK.pale} />
