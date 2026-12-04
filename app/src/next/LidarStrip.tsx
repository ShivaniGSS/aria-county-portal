// The LiDAR image from above, around the station you are at, with nothing drawn on it but a short tick at the station.
// Used where a page is about something other than the road's geometry and the image is there to say where you are.
import { useEffect, useRef, useState } from 'react'
import { sta } from '../data/format'
import { ImageBase } from '../engineer/PlanView'
import type { LidarTiles } from '../engineer/lidar'
import type { StationTable } from '../map/along'
import { bearingAt, NorthArrow, planNorth } from '../ui/NorthArrow'

const HALF_FT = 75                      // the image shows this far either side of the drive (it holds 80 ft)
const HERE_FT = 13                      // the tick spans the road, as on the plan

/** `expected`: the road has a LiDAR image, so nothing is said while it loads */
export function LidarStrip({ image, table, station, onPick, expected }: { image?: LidarTiles['image']; table?: StationTable; station: number; onPick: (s: number) => void; expected?: boolean }) {
  const host = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ w: 420, h: 300 })
  useEffect(() => {
    const el = host.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const k = size.h / (2 * HALF_FT)                                     // px per ft, the same along and across
  const from = station - size.w / (2 * k), to = station + size.w / (2 * k)
  const X = (s: number) => (s - from) * k, Y = (o: number) => size.h * 0.5 + o * k
  if (!image || !table?.length) return <div className="plan" ref={host}>{!expected && <div className="ev__empty">No LiDAR image here yet</div>}</div>
  return (
    <div className="plan" ref={host}>
      <ImageBase image={image} table={table} from={from} to={to} X={X} Y={Y} w={size.w} h={size.h} />
      <svg width={size.w} height={size.h} className="plan__svg" role="img" aria-label={`LiDAR image from above, ${sta(from)} to ${sta(to)}. Click to go to a station.`}
        style={{ cursor: 'pointer' }} onClick={e => { const r = e.currentTarget.getBoundingClientRect(); onPick(from + (e.clientX - r.left) / k) }}>
        <g className="plan__here">
          <line x1={X(station)} x2={X(station)} y1={Y(-HERE_FT)} y2={Y(HERE_FT)} />
          <text x={X(station)} y={Y(-HERE_FT) - 6} textAnchor="middle">{sta(station)}</text>
        </g>
      </svg>
      <NorthArrow deg={planNorth(bearingAt(table, station) ?? 180)} className="plan__compass" />
    </div>
  )
}
