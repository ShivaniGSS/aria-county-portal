// The Roadside chart along the station track: one tick per 25-ft section side where the foreslope (edge to ditch
// bottom) is steeper than the recoverable slope, the upper side above the centre line and the other below. Grey is
// measured; red only past a standard (an edge step at or over the limit where the edge is from the paint, or a foreslope
// steeper than the critical slope). Gravel and sections without measured edges are a pale band.
import { useMemo } from 'react'
import type { Section } from '../../../../contract'
import type { SideNames } from '../../../../engineer/naming'
import { TRACK, TrackChart, Unmeasured } from '../../../TrackChart'
import type { Standards } from '../../../standards'
import { foreOf, painted, stepOf, unmeasured, type Side } from './places'

const MID = TRACK.h / 2

/** the side drawn above the centre line: the east (or north) one, so the chart reads like a map */
export const upperSide = (names: SideNames): Side => (names.ditchL === 'East' || names.ditchL === 'North' ? 'L' : 'R')

export function RoadsideChart({ length, station, pick, sections, names, std }: {
  length: number; station: number; pick: (s: number) => void; sections?: Section[]; names: SideNames; std: Standards
}) {
  const up = upperSide(names)
  const marks = useMemo(() => {
    const ticks: { s: number; up: boolean; h: number; over: boolean }[] = []
    const pale: { s0: number; s1: number }[] = []
    for (const s of [...(sections ?? [])].sort((a, b) => a.ref.station_ft - b.ref.station_ft)) {
      const x = s.ref.station_ft
      if (unmeasured(s)) {
        const last = pale[pale.length - 1]
        if (last && x - 12.5 - last.s1 <= 26) last.s1 = x + 12.5; else pale.push({ s0: x - 12.5, s1: x + 12.5 })
        continue
      }
      for (const k of ['L', 'R'] as const) {
        const r = foreOf(s, k), step = painted(s) ? stepOf(s, k) : undefined
        const over = (step != null && step >= std.dropoff_in) || (r != null && r < std.critical_ratio)
        const steep = r != null && r < std.recoverable_ratio
        if (!over && !steep) continue
        // height: 1V:4H a short tick, 1V:3H the full height; anything over a standard full height
        const span = Math.max(0.5, std.recoverable_ratio - std.critical_ratio)
        const h = over ? MID - 2 : 4 + (MID - 6) * Math.min(1, Math.max(0, (std.recoverable_ratio - (r ?? std.recoverable_ratio)) / span))
        ticks.push({ s: x, up: k === up, h, over })
      }
    }
    // red drawn last so grey never covers it
    ticks.sort((a, b) => Number(a.over) - Number(b.over))
    return { ticks, pale }
  }, [sections, std, up])

  return (
    <TrackChart length={length} station={station} onPick={pick}
      label={`Foreslopes steeper than 1:${std.recoverable_ratio}, ${up === 'L' ? names.ditchL : names.ditchR} side above the centre line; edge steps of ${std.dropoff_in} in or more in red`}>
      {marks.pale.map(p => <Unmeasured key={p.s0} s0={p.s0} s1={p.s1} />)}
      <line x1={0} x2={length} y1={MID} y2={MID} stroke={TRACK.grey} strokeWidth={1} vectorEffect="non-scaling-stroke" opacity={0.6} />
      {marks.ticks.map((t, i) => (
        <line key={i} x1={t.s} x2={t.s} y1={t.up ? MID - 1 : MID + 1} y2={t.up ? MID - 1 - t.h : MID + 1 + t.h}
          stroke={t.over ? TRACK.over : TRACK.grey} strokeWidth={t.over ? 2.5 : 1.5} vectorEffect="non-scaling-stroke" />
      ))}
    </TrackChart>
  )
}
