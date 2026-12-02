import { describe, expect, it } from 'vitest'
import { lines, tokens, verify, type Cited } from './verify'

const FACTS: Cited[] = [
  { id: 'F1', text: 'Plan › Sight at 59+50 to 67+10: NB 310 ft of 490 ft · SB 320 ft of 505 ft · crest 63+17. Standard: AASHTO Green Book 7th ed. (2018) 3.2.2 · 55 mph.' },
  { id: 'F2', text: 'Road page, Pavement: Mostly good: PASER 6 on 23 of 34 tenth-miles. PASER 4 or lower on 3, at 179+72 to 190+28 and 195+56 to 200+84. IRI: median 101 in/mi per 100 ft; 3 100-ft stretches over 170. 3 painted edges step down 2 in or more.' },
  { id: 'F3', text: 'Plan "Overlay at 4", total spent, Inflation adjusted: $0.62M by 2031, $1.79M by 2051.' },
  { id: 'F4', text: 'Plan "Overlay at 4", the work by year, each to the nearest $1,000: 2027 2 in overlay on 0.6 mi, $105,000; 2030 2 in overlay on 2.3 mi, $439,000.' },
  { id: 'F5', text: 'Finding, Sign mounted low at 47+40, RT (West): R1-1 · 3.3 ft to the bottom of the sign. Standard: 5 ft minimum · MUTCD 11th ed. 2A.15.' },
  { id: 'F6', text: 'Road page, Section: 15 foreslopes steeper than 1:3. About 129 sides between 1:3 and 1:4.' },
  { id: 'F7', text: 'Plan "Overlay at 4" (every stretch stays at 5 or better), total spent from 2027, Inflation adjusted: $0.62M by 2031 (5 years), $1.00M by 2046 (20 years).' },
  { id: 'G4', text: 'A red figure opens the place it is about.' },
]
const get = (id: string) => FACTS.find(f => f.id === id)
const check = (answer: string, said = '') => verify(answer, get, said)

describe('the program check on an answer', () => {
  it('passes figures copied from the fact the line cites', () => {
    expect(check('Northbound sees 310 ft of the 490 ft needed between 59+50 and 67+10, at 55 mph. [F1]').problems).toEqual([])
    expect(check('PASER is 4 or lower on 3 tenth-miles: 179+72 to 190+28 and 195+56 to 200+84. [F2]\nThe median IRI is 101 in/mi. [F2]').ok).toBe(true)
    expect(check('The stop sign (R1-1) at 47+40 is 3.3 ft to the bottom; MUTCD asks for 5 ft. [F5]').ok).toBe(true)
  })

  it('catches a figure the cited fact does not hold', () => {
    const r = check('Northbound sees 330 ft of the 490 ft needed. [F1]')
    expect(r.ok).toBe(false)
    expect(r.problems[0]).toMatch(/^Line 1: 330 is not in \[F1\] as written/)
  })

  it('catches a figure taken from a fact the line does not cite', () => {
    expect(check('Northbound sees 310 ft. [F2]').ok).toBe(false)
    expect(check('Northbound sees 310 ft. [F1, F2]').ok).toBe(true)
  })

  it('catches a right number with the wrong unit', () => {
    const r = check('Northbound sees 310 in of the 490 needed. [F1]')
    expect(r.problems[0]).toContain('310 in')
    expect(check('The crest is at 63+17, where 320 mi is seen. [F1]').ok).toBe(false)
  })

  it('catches a station, a sign code, a ratio or a dollar figure that is off by one character', () => {
    expect(check('The crest is at 63+18. [F1]').ok).toBe(false)
    expect(check('The sign is an R1-2. [F5]').ok).toBe(false)
    expect(check('15 foreslopes are steeper than 1:3; about 129 sides are between 1:3 and 1:4. [F6]').ok).toBe(true)
    expect(check('15 foreslopes are steeper than 1:6. [F6]').ok).toBe(false)
    expect(check('The plan costs $1.97M by 2051. [F3]').ok).toBe(false)
  })

  it('reads dollars written either way as the same figure', () => {
    expect(check('The plan costs $1.79 million by 2051. [F3]').ok).toBe(true)
    expect(check('The 2030 overlay costs $439,000. [F4]').ok).toBe(true)
    expect(check('The 2030 overlay costs $439K. [F4]').ok).toBe(false)
  })

  it('wants a fact for every line that states a figure', () => {
    const r = check('The road is 4.35 mi long.')
    expect(r.problems[0]).toMatch(/^Line 1 states 4.35 but cites no fact/)
    expect(check('I can\'t answer that from the survey data.').ok).toBe(true)
  })

  it('rejects an id that was never given', () => {
    expect(check('Northbound sees 310 ft. [F99]').problems[0]).toContain('[F99], which is not a fact you were given')
  })

  it('lets the answer repeat a figure the engineer typed', () => {
    expect(check('The survey has no finding at 61+40.').ok).toBe(false)
    expect(check('The survey has no finding at 61+40.', 'anything at 61+40?').ok).toBe(true)
  })

  it('rejects a hedge or a comparison the fact does not make', () => {
    expect(check('Northbound sees about 310 ft. [F1]').problems[0]).toContain('"about 310"')
    expect(check('About 129 sides are between 1:3 and 1:4. [F6]').ok).toBe(true)
    expect(check('Southbound needs 505 ft, almost twice what it has. [F1]').ok).toBe(false)
    expect(check('More than 15 foreslopes are steeper than 1:3. [F6]').ok).toBe(false)
  })

  it('rejects a ranking the cited fact does not make, whatever the engineer asked', () => {
    expect(check('The lowest sign is the R1-1 at 47+40, 3.3 ft to the bottom. [F5]', 'which sign is lowest?').problems[0]).toContain('"lowest"')
    expect(check('By far the shortest view is 310 ft. [F1]').ok).toBe(false)
    expect(check('Mostly good: PASER 6 on 23 of 34 tenth-miles. [F2]').ok).toBe(true)
    expect(check('The survey does not say which sign is lowest.', 'which sign is lowest?').ok).toBe(true)
  })

  it('reads a count written as a word', () => {
    expect(check('Three painted edges step down 2 in or more. [F2]').ok).toBe(true)
    expect(check('Seven painted edges step down 2 in or more. [F2]').ok).toBe(false)
  })

  it('takes a period from the fact that names it, and no count or hedge of the answer\'s own', () => {
    const asked = 'What will it cost over the next 20 years?'
    expect(check('Over the 20 years from 2027, "Overlay at 4" spends $1.00M by 2046. [F7]', asked).problems).toEqual([])
    expect(check('"Overlay at 4" spends $0.62M in the first 5 years. [F7]', asked).ok).toBe(true)
    expect(check('These are the totals spent from 2027 through 2046:', asked).problems[0]).toMatch(/^Line 1 states 2027, 2046 but cites no fact/)
    expect(check('Two plans keep the road in good condition by 2046. [F7]', asked).problems[0]).toMatch(/^Line 1: 2 is not in \[F7\] as written/)
    expect(check('By 2046, about 20 years out, the plan has spent $1.00M. [F7]', asked).problems[0]).toContain('"about 20"')
    expect(check('"Overlay at 4" spends $1.00M in the first 15 years. [F7]', asked).ok).toBe(false)
  })

  it('rejects an empty answer and markdown', () => {
    expect(check('').ok).toBe(false)
    expect(check('**Northbound** sees 310 ft. [F1]').ok).toBe(false)
    expect(check('## Sight\nNorthbound sees 310 ft. [F1]').ok).toBe(false)
    expect(check('See [the page](#/next). [G4]').ok).toBe(false)
  })

  it('accepts a guide line and a mix of ids', () => {
    const r = check('A red figure opens the place it is about. [G4]\n- NB sees 310 ft (F1)')
    expect(r.ok).toBe(true)
    expect(r.cited).toEqual(['G4', 'F1'])
  })
})

describe('the answer as shown', () => {
  it('takes the ids out of the words and keeps the bullets', () => {
    expect(lines('Sight is short at one crest. [F1]\n\n- NB sees 310 ft [F1][F2].\n2. SB sees 320 ft (F1; F2)')).toEqual([
      { text: 'Sight is short at one crest.', ids: ['F1'], bullet: false },
      { text: 'NB sees 310 ft.', ids: ['F1', 'F2'], bullet: true },
      { text: 'SB sees 320 ft', ids: ['F1', 'F2'], bullet: true },
    ])
  })
})

describe('figures in a piece of text', () => {
  it('keeps units with their numbers and years as plain numbers', () => {
    const t = tokens('In 2031 the road averages PASER 4.0; 3 100-ft stretches run over 170 in/mi, and 1,041 sides are short.')
    expect([...t.nums.get('2031')!]).toEqual([''])
    expect([...t.nums.get('100')!]).toEqual(['ft'])
    expect([...t.nums.get('170')!]).toEqual(['in/mi'])
    expect(t.nums.has('1041')).toBe(true)
    expect(t.nums.has('4')).toBe(true)
  })
})
