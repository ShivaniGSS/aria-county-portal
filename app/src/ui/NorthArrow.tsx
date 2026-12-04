// A standard north arrow for every map and view: a split arrowhead with N at its tip. `deg` turns it clockwise from
// straight up, so 0 means north is at the top of the view.
import type { CSSProperties } from 'react'

const INK = '#1F1F1F'

/** the arrow's SVG markup, for places outside React (map controls) */
export const northSvg = (deg = 0, size = 34) =>
  `<svg width="${size}" height="${size}" viewBox="-20 -20 40 40" aria-hidden="true"><g transform="rotate(${deg})">` +
  `<path d="M0 -12 L-6 10 L0 6 Z" fill="${INK}"/><path d="M0 -12 L6 10 L0 6 Z" fill="#FFFFFF" stroke="${INK}" stroke-width="1.2" stroke-linejoin="round"/>` +
  `<text x="0" y="-14.5" text-anchor="middle" font-size="9" font-weight="700" fill="${INK}" font-family="-apple-system, BlinkMacSystemFont, 'Helvetica Neue', Arial, sans-serif">N</text></g></svg>`

export function NorthArrow({ deg = 0, size = 34, className, style }: { deg?: number; size?: number; className?: string; style?: CSSProperties }) {
  const turn = Math.round(deg)
  return (
    <span className={`north${className ? ` ${className}` : ''}`} style={style} role="img" aria-label={turn === 0 ? 'North arrow: north is up' : `North arrow, turned ${((turn % 360) + 360) % 360}° from up`}
      dangerouslySetInnerHTML={{ __html: northSvg(deg, size) }} />
  )
}

/** compass bearing of the road at a station (degrees clockwise from north), from the station table */
export function bearingAt(table: [number, number, number][] | undefined, s: number, span = 60): number | undefined {
  if (!table || table.length < 2) return undefined
  const pt = (t: number): [number, number] => {
    let i = 1
    while (i < table.length - 1 && table[i]![0] < t) i++
    const [s0, x0, y0] = table[i - 1]!, [s1, x1, y1] = table[i]!
    const k = s1 === s0 ? 0 : Math.min(1, Math.max(0, (t - s0) / (s1 - s0)))
    return [x0 + k * (x1 - x0), y0 + k * (y1 - y0)]
  }
  const [lon0, lat0] = pt(s - span), [lon1, lat1] = pt(s + span)
  const dx = (lon1 - lon0) * Math.cos((lat0 * Math.PI) / 180), dy = lat1 - lat0
  if (!dx && !dy) return undefined
  return ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360
}

/** on a straightened plan (up-station to the right, right of travel down), where north points: degrees clockwise from up */
export const planNorth = (bearing: number) => 90 - bearing
