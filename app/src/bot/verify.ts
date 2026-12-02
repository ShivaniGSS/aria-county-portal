// The program check on an answer, run before anything is shown. Every figure on a line (station, feet, inches, dollars,
// year, count, sign code, ratio) has to appear in a survey line that the same line cites, or in what the engineer typed.
// It reads figures, not meaning: a second pass by the reviewer (agent.ts) reads the meaning.

export interface Cited { id: string; text: string }

const CITE = /[[(]\s*([FG]\d+(?:\s*[,;]\s*[FG]\d+)*)\s*[\])]/g
const UNITS: [RegExp, string][] = [
  [/^(?:in\/mi|inches per mile)\b/i, 'in/mi'], [/^(?:ft|feet|foot)\b/i, 'ft'], [/^(?:in|inch|inches)\b(?!\s+(?:\d{4}|the|a|an|that|this|each|every|all|total|its)\b)/i, 'in'], [/^(?:mi|mile|miles)\b/i, 'mi'],
  [/^(?:%|percent\b)/i, '%'], [/^mph\b/i, 'mph'], [/^(?:yr|yrs|year|years)\b/i, 'yr'], [/^(?:°|deg\b|degrees?\b)/i, 'deg'],
]
const WORDS: Record<string, string> = { two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10', eleven: '11', twelve: '12' }
/** words that state a figure the survey line may not: allowed only when the cited line uses the same word */
const DERIVED = /\b(twice|doubl(?:e|es|ed|ing)|tripl(?:e|es|ed|ing)|half|halved|halves)\b/gi
/** a ranking or comparison of places, allowed only when a line cited on that line makes it (the engineer's own words do not count) */
const RANK = /\b(lowest|highest|worst|best|steepest|shortest|longest|largest|smallest|biggest|roughest|narrowest|widest|deepest|tallest|closest|nearest|farthest|furthest|most|least|by far)\b/gi
/** a hedge in front of a figure, allowed only when the cited line has the same hedge on the same figure */
const HEDGE = /\b(about|around|roughly|approximately|nearly|almost|more than|less than|at least|at most|up to|over|under)\s+\$?(\d[\d,]*(?:\.\d+)?)/gi

export interface Tokens { exact: Set<string>; nums: Map<string, Set<string>>; hedges: Set<string>; derived: Set<string>; ranks: Set<string> }
const num = (s: string) => String(parseFloat(s.replace(/,/g, '')))

/** The figures in a piece of text. `exact` holds the ones that must match as written (stations, sign codes, ratios,
 * dollars, dates); `nums` holds each plain number with the units it was written with ('' = none). */
export function tokens(text: string): Tokens {
  const t: Tokens = { exact: new Set(), nums: new Map(), hedges: new Set(), derived: new Set(), ranks: new Set() }
  let s = text.replace(/[\u2010-\u2015]/g, '-').replace(/\u00a0/g, ' ')
  for (const m of s.matchAll(HEDGE)) t.hedges.add(`${m[1]!.toLowerCase()} ${num(m[2]!)}`)
  for (const m of s.matchAll(DERIVED)) t.derived.add(m[1]!.toLowerCase().replace(/(e|es|ed|ing)$/, ''))
  for (const m of s.matchAll(RANK)) t.ranks.add(m[1]!.toLowerCase())
  const take = (re: RegExp, canon: (m: RegExpMatchArray) => string) => { s = s.replace(re, (...a) => { t.exact.add(canon(a as unknown as RegExpMatchArray)); return ' ' }) }
  take(/\b\d{4}-\d{2}-\d{2}\b/g, m => m[0]!)
  take(/\b(\d{1,4})\+(\d{2})\b/g, m => `${Number(m[1])}+${m[2]}`)
  take(/\b[A-Z]{1,2}\d{1,2}-\d{1,2}[A-Za-z]?\b/g, m => m[0]!.toUpperCase())
  take(/\b1:(\d+(?:\.\d+)?)\b/g, m => `1:${num(m[1]!)}`)
  take(/\$\s?(\d[\d,]*(?:\.\d+)?)\s?(million|thousand|[MKk])?\b/g, m => `$${num(m[1]!)}${m[2] ? (/^m/i.test(m[2]) ? 'M' : 'K') : ''}`)
  const re = /\d[\d,]*(?:\.\d+)?/g
  for (let m = re.exec(s); m; m = re.exec(s)) {
    const raw = m[0].replace(/,+$/, ''), rest = s.slice(m.index + raw.length).replace(/^[\s-]{0,2}/, '')
    const unit = UNITS.find(([u]) => u.test(rest))?.[1] ?? ''
    const n = num(raw)
    if (!t.nums.has(n)) t.nums.set(n, new Set())
    t.nums.get(n)!.add(unit)
  }
  for (const m of s.matchAll(/\b(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/gi)) {
    const n = WORDS[m[1]!.toLowerCase()]!
    if (!t.nums.has(n)) t.nums.set(n, new Set())
    t.nums.get(n)!.add('')
  }
  return t
}

function merge(all: Tokens[]): Tokens {
  const t: Tokens = { exact: new Set(), nums: new Map(), hedges: new Set(), derived: new Set(), ranks: new Set() }
  for (const a of all) {
    a.exact.forEach(x => t.exact.add(x)); a.hedges.forEach(x => t.hedges.add(x)); a.derived.forEach(x => t.derived.add(x)); a.ranks.forEach(x => t.ranks.add(x))
    a.nums.forEach((units, n) => { if (!t.nums.has(n)) t.nums.set(n, new Set()); units.forEach(u => t.nums.get(n)!.add(u)) })
  }
  return t
}

export interface Line { text: string; ids: string[]; bullet: boolean }
/** the answer as lines, with the citations taken out of the words */
export function lines(answer: string): Line[] {
  return answer.split(/\n+/).map(raw => {
    const ids: string[] = []
    for (const m of raw.matchAll(CITE)) for (const id of m[1]!.split(/[,;]/)) if (!ids.includes(id.trim())) ids.push(id.trim())
    const bullet = /^\s*(?:[-*•]|\d+[.)])\s+/.test(raw)
    const text = raw.replace(CITE, '').replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '').replace(/\s+([.,;:])/g, '$1').replace(/\s{2,}/g, ' ').trim()
    return { text, ids, bullet }
  }).filter(l => l.text)
}

export interface Checked { ok: boolean; problems: string[]; lines: Line[]; cited: string[] }

/** Checks an answer. `get` finds a survey line by id; `said` is everything the engineer has typed. */
export function verify(answer: string, get: (id: string) => Cited | undefined, said: string): Checked {
  const ls = lines(answer), problems: string[] = [], cited: string[] = []
  const own = tokens(said)
  if (!ls.length) problems.push('The answer is empty.')
  if (/(^|\n)\s*#{1,6}\s|\*\*|\]\(|(^|\n)\s*\|.*\|/.test(answer)) problems.push('Write plain text: no headings, bold, tables or links.')
  ls.forEach((l, i) => {
    const n = i + 1, facts: Cited[] = []
    for (const id of l.ids) {
      const f = get(id)
      if (!f) { problems.push(`Line ${n} cites [${id}], which is not a fact you were given.`); continue }
      facts.push(f)
      if (!cited.includes(id)) cited.push(id)
    }
    const want = tokens(l.text), theirs = merge(facts.map(f => tokens(f.text))), have = merge([own, theirs])
    const from = l.ids.length ? l.ids.map(id => `[${id}]`).join('') : ''
    const missing: string[] = []
    want.exact.forEach(x => { if (!have.exact.has(x)) missing.push(x) })
    want.nums.forEach((units, x) => {
      const got = have.nums.get(x)
      if (!got) { missing.push(x); return }
      units.forEach(u => { if (u && !got.has(u) && !got.has('')) missing.push(`${x} ${u}`) })
    })
    want.hedges.forEach(x => { if (!have.hedges.has(x)) missing.push(`"${x}"`) })
    want.derived.forEach(x => { if (!have.derived.has(x)) missing.push(`"${x}…"`) })
    if (l.ids.length || want.exact.size || want.nums.size) want.ranks.forEach(x => { if (!theirs.ranks.has(x)) missing.push(`"${x}"`) })
    if (!missing.length) return
    problems.push(l.ids.length
      ? `Line ${n}: ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not in ${from} as written. Copy the figure from the fact, cite the fact that holds it, or leave it out.`
      : `Line ${n} states ${missing.join(', ')} but cites no fact. End the line with the id of the fact it comes from.`)
  })
  return { ok: !problems.length, problems, lines: ls, cited }
}
