import type { StationTable } from '../map/along'

const DIR = ['N', 'E', 'S', 'W'] as const
const WORD = { N: 'North', E: 'East', S: 'South', W: 'West' } as const

/** What engineers call each side of this road: lanes by direction of travel (NB/SB), ditches by compass side (East/West).
 * Worked out from the road's own up-station direction, so a north-south road reads NB/SB and East/West ditches. */
export function sideNames(table?: StationTable) {
  let az = 180
  if (table && table.length > 1) {
    const [, x0, y0] = table[0]!, [, x1, y1] = table[table.length - 1]!
    az = ((Math.atan2((x1 - x0) * Math.cos((y0 * Math.PI) / 180), y1 - y0) * 180) / Math.PI + 360) % 360
  }
  const card = (a: number) => DIR[Math.round((((a % 360) + 360) % 360) / 90) % 4]!
  const up = card(az), down = card(az + 180), right = card(az + 90), left = card(az - 90)
  return {
    /** lane right of travel up-station, and the other */
    laneR: `${up}B`, laneL: `${down}B`,
    laneRWord: `${WORD[up]}bound`, laneLWord: `${WORD[down]}bound`,
    ditchR: WORD[right], ditchL: WORD[left],
    /** compass azimuth of up-station, degrees */
    az,
  }
}
export type SideNames = ReturnType<typeof sideNames>
