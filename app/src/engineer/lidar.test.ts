import { describe, expect, it } from 'vitest'
import { makeFrame } from './frame'
import { placer, type PathRow } from './lidar'
import cases from './lidar.fixture.json'

// Truth from pyproj (EPSG:3435 -> lon/lat) for real Beaverton tile rows: the app places image pixels and points from
// the rows' lon/lat plus a rotation and scale. The index gives lon/lat to 1e-7 degrees (about 0.03 ft), so the
// tolerance is 0.1 ft, well inside the image's 0.25-ft pixel.
describe('LiDAR tile placement', () => {
  for (const [n, c] of (cases as { rows: PathRow[]; truth: (string | number)[][] }[]).entries()) {
    it(`tile ${n}: pixels at +-80 ft and grid vectors match the projection`, () => {
      const mid = c.rows[Math.floor(c.rows.length / 2)]!
      const f = makeFrame(mid[5], mid[6])
      const pl = placer(c.rows, f)
      let worst = 0
      for (const t of c.truth) {
        const [x, y] = t[0] === 'g' ? pl.at(Math.floor(c.rows.length / 2), t[1] as number, t[2] as number) : pl.row(t[0] as number, t[1] as number)
        const [tx, ty] = t[0] === 'g' ? f.toLocal(t[3] as number, t[4] as number) : f.toLocal(t[2] as number, t[3] as number)
        worst = Math.max(worst, Math.hypot(x - tx, y - ty))
      }
      expect(worst).toBeLessThan(0.1)
    })
  }
})
