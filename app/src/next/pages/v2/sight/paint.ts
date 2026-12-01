// The centre line as painted, station by station: the photo label of each traced line (markings.json), with the
// passing direction of the "one way" stretches read by eye on the forward photos. That photo read is recorded in the
// sight pipeline (pipeline/aria/adapters/sight.py, ONE_WAY; docs/sight_geometry.md section 3), not in sight.json, so it
// is repeated here exactly; the same rules give the passing zones that sight.json's passing_zone records were checked on.
import type { Marking } from '../../../../contract'

/** none = no passing (double solid); both = passing both ways (single dashed); SB / NB = passing that way only
 *  (dashed next to that lane, solid next to the other); one = one way, direction not read; unconfirmed = type not read */
export type Paint = 'none' | 'both' | 'SB' | 'NB' | 'one' | 'unconfirmed'
export interface PaintRun { s0: number; s1: number; paint: Paint; corrected?: boolean }

/** [from, to, direction]; 'both' = the photo shows a single dashed line, so the "one way" label was wrong there */
export const ONE_WAY: [number, number, 'SB' | 'NB' | 'both'][] = [
  [6375.0, 7138.0, 'SB'], [7750.9, 8567.8, 'NB'], [8776.8, 9700.0, 'SB'], [9700.0, 10139.7, 'both'],
  [10490.6, 10571.6, 'both'], [11255.5, 11782.5, 'NB'], [12432.5, 13000.5, 'SB'], [16501.6, 17379.6, 'SB'],
  [18656.5, 18755.5, 'both'],
]

const STEP = 5

export function centreRuns(markings: Marking[], length: number): PaintRun[] {
  const n = Math.floor(length / STEP) + 1
  const lab: (Paint | '')[] = new Array(n).fill('')
  const fixed: boolean[] = new Array(n).fill(false)
  const cent = markings.filter(m => m.type.startsWith('centre')).sort((a, b) => a.ref.station_ft - b.ref.station_ft)
  for (const m of cent) {
    const a = m.ref.station_ft, b = m.ref.station_end_ft ?? a
    for (let i = Math.ceil(a / STEP); i <= Math.min(n - 1, Math.floor(b / STEP)); i++) {
      if (m.type === 'centre_passing') lab[i] = 'both'
      else if (m.type === 'centre_no_passing') lab[i] = 'none'
      else if (m.type === 'centre_one_way_passing') lab[i] = 'one'
      else if (lab[i] === '') lab[i] = 'unconfirmed'
    }
  }
  for (const [a, b, d] of ONE_WAY)
    for (let i = Math.ceil(a / STEP); i <= Math.min(n - 1, Math.floor(b / STEP)); i++) {
      if (lab[i] !== 'one' && lab[i] !== 'both') continue
      if (d === 'both' && lab[i] === 'one') fixed[i] = true
      lab[i] = d
    }
  const runs: PaintRun[] = []
  for (let i = 0; i < n; i++) {
    const p = lab[i]
    if (!p) continue
    const last = runs[runs.length - 1]
    if (last && last.paint === p && !!last.corrected === fixed[i] && Math.abs(last.s1 - i * STEP) <= STEP) last.s1 = (i + 1) * STEP
    else runs.push({ s0: i * STEP, s1: (i + 1) * STEP, paint: p, ...(fixed[i] ? { corrected: true } : {}) })
  }
  return runs
}
