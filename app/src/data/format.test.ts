import { describe, expect, it } from 'vitest'
import { measure, parseSta, sta, trust } from './format'

describe('stations', () => {
  it('formats and parses', () => {
    expect(sta(1234.6)).toBe('12+35')
    expect(sta(5)).toBe('0+05')
    expect(parseSta('12+35')).toBe(1235)
    expect(parseSta('1235 ft')).toBe(1235)
    expect(parseSta('pole')).toBeNull()
  })
})

describe('measures', () => {
  it('says plainly when a value is pending', () => {
    expect(measure({ value: null, unit: 'ft' })).toBe('Not measured yet')
    expect(measure({ value: 11.66, unit: 'ft', uncertainty: { value: 0.12, level: '1-sigma' } })).toBe('11.7 ± 0.1 ft')
    expect(measure({ value: 8500, unit: 'usd' })).toBe('$8,500')
  })
  it('treats corrected as trusted', () => {
    expect(trust({ review: 'corrected' })).toBe('confirmed')
    expect(trust({ review: 'unreviewed', confidence: 0.99 })).toBe('unreviewed')
  })
})
