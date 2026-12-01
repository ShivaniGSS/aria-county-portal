import { describe, expect, it } from 'vitest'
import type { RoadRecord } from '../contract'
import { parseRouteMile, routeAt, routeLabel } from './route'

// Beaverton Rd's IDOT ties as `aria idot-mileage` wrote them (a subset)
const road = {
  agency_segments: [
    { key: '7-0086', from_ft: 0, to_ft: 4754.8, route_type: 'Township road', ties: [[0, 0], [686.8, 0.13], [4754.8, 0.9]] },
    { key: '5-0009', from_ft: 4754.8, to_ft: 22836.8, route_type: 'County highway', ties: [[4754.8, 0], [12289, 1.42], [16236.1, 2.15], [22836.8, 3.4]] },
  ],
} as unknown as RoadRecord

describe('IDOT route mileage', () => {
  it('reads IDOT mileage at its segment boundaries', () => {
    expect(routeAt(road, 12289)?.mile).toBeCloseTo(1.42, 3)       // Randall Rd
    expect(routeAt(road, 16236.1)?.mile).toBeCloseTo(2.15, 3)     // Blaine Rd
    expect(routeLabel(routeAt(road, 12289))).toBe('Rt 5-0009 · mile 1.42')
  })
  it('interpolates between ties', () => {
    expect(routeAt(road, (12289 + 16236.1) / 2)?.mile).toBeCloseTo((1.42 + 2.15) / 2, 3)
  })
  it('goes back from a route mileage to the station', () => {
    expect(parseRouteMile(road, '5-0009 1.42', 0)).toBeCloseTo(12289, 0)
    expect(parseRouteMile(road, 'Rt 5-9 mile 2.15', 0)).toBeCloseTo(16236.1, 0)
    expect(parseRouteMile(road, 'mile 0.13', 100)).toBeCloseTo(686.8, 0)     // on the route at the current station
    expect(parseRouteMile(road, '5-0009 4.2', 0)).toMatch(/runs mile 0.00 to 3.40/)
    expect(parseRouteMile(road, '12+35', 0)).toBeNull()
    expect(parseRouteMile(road, '1235', 0)).toBeNull()
  })
})
