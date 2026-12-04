// The assistant's tools. Each one reads the road through the same functions the pages draw from (the layers' cards and
// places, the Road page's lines, the forecast helpers, the Reports table) and returns facts: one sentence each, with an
// id the answer has to cite and, where there is one, the link that opens that place. Nothing here asks the model for a
// number; the model only chooses which facts to read.
import type { Asset, Forecast } from '../contract'
import { ASSET_CLASS, dimLabel } from '../data/assetClasses'
import { average, classWords, factor, firstYearAt, horizons, miles as fcMiles, rate, restoreAt, spentBy, stretches, usd, WORK, workMiles, type Money, type Year } from '../data/forecast'
import { measure, parseSta, sta, trustLabel } from '../data/format'
import { TOOL_LAYERS } from '../next/layers'
import { condition } from '../next/layers/pavement'
import type { Layer, LayerCtx } from '../next/layers/types'
import { allFindings, stations } from '../next/pages/v2/reports/findings'
import { LINES, layerOf, lineText } from '../next/roadLines'
import { plainNote } from '../next/layers/LayerCard'
import { BASE, PAGES as SHELL_PAGES, pageHref } from '../next/Shell'
import { DEFAULTS } from '../next/standards'
import { sideLabel, surveyWords } from '../next/useRoad'
import { ASSET_CLASSES, GUIDE, PAGES, TOOL_LABEL, type BotPage, type ToolName } from './spec'

export interface Fact { id: string; text: string; href?: string; label?: string }

/** Everything the tools read: what the Road page has loaded. */
export interface BotData {
  roadId: string
  ctx: LayerCtx
  forecast?: Forecast
  /** the survey date in words, as the pages give it */
  survey?: string
  county: string
  roads: { id: string; name: string }[]
}

/** The facts of one conversation, numbered as they are first read. */
export class Ledger {
  readonly facts: Fact[] = []
  private byText = new Map<string, Fact>()
  add(text: string, link?: { href: string; label: string }): Fact {
    const clean = text.replace(/\s+/g, ' ').trim()
    const key = `${clean}|${link?.href ?? ''}`
    let f = this.byText.get(key)
    if (!f) { f = { id: `F${this.facts.length + 1}`, text: clean, ...link }; this.facts.push(f); this.byText.set(key, f) }
    return f
  }
  get(id: string): Fact | undefined { return id.startsWith('G') ? guideFact(id, this.roadId) : this.facts.find(f => f.id === id) }
  constructor(private roadId: string) {}
}

const pageLabel = (p: BotPage) => (p === 'standards' ? 'County standards' : SHELL_PAGES.find(x => x.key === p)?.label ?? p)
const pageLink = (roadId: string, p: BotPage, st?: number) => (p === 'standards' ? `#${BASE}/settings?road=${roadId}` : pageHref(roadId, p, st))
function guideFact(id: string, roadId: string): Fact | undefined {
  const g = GUIDE.find(x => x.id === id)
  return g && { id: g.id, text: g.text, ...(g.page ? { href: pageLink(roadId, g.page), label: pageLabel(g.page) } : {}) }
}

const toolOf = (l: Layer) => TOOL_LABEL[l.tool as keyof typeof TOOL_LABEL]
const name = (l: Layer) => `${toolOf(l)} › ${l.label}`
/** Explore on a layer, at a station (and on one of its places) */
function exploreLink(roadId: string, l: Layer, st?: number, dec?: string) {
  const q = new URLSearchParams({ tool: l.tool, layer: l.key })
  if (st != null) q.set('st', String(Math.round(st)))
  if (dec) q.set('dec', dec)
  return { href: `#${BASE}/road/${roadId}/explore?${q}`, label: `Explore › ${name(l)}${st != null ? ` at ${sta(st)}` : ''}` }
}
const stop = (s: string) => (/[.!?]$/.test(s.trim()) ? s.trim() : `${s.trim()}.`)
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

class Bad extends Error {}
/** a station the model gave: feet along the road, or undefined when it passed "" */
function stationOf(c: LayerCtx, text: unknown, what: string): number | undefined {
  if (typeof text !== 'string' || !text.trim()) return undefined
  const s = parseSta(text)
  if (s == null) throw new Bad(`${what} "${text}" is not a station. Write it like 61+40.`)
  if (s < 0 || s > c.length) throw new Bad(`${what} ${sta(s)} is off the road. Stations run ${sta(0)} to ${sta(c.length)}.`)
  return s
}
function span(c: LayerCtx, input: Record<string, unknown>): [number, number] | undefined {
  const a = stationOf(c, input.from_station, 'from_station'), b = stationOf(c, input.to_station, 'to_station')
  if (a == null && b == null) return undefined
  const lo = a ?? 0, hi = b ?? c.length
  return lo <= hi ? [lo, hi] : [hi, lo]
}
const between = (r: [number, number]) => `between ${sta(r[0])} and ${sta(r[1])}`

type Out = { facts: Fact[]; notes: string[] }
type Run = (d: BotData, input: Record<string, unknown>, led: Ledger, out: Out) => void

/** the layer's card at the place Explore opens it on: its first place past the standard, else its first place, else where it starts */
function home(c: LayerCtx, l: Layer): number {
  const ps = l.places(c)
  return (ps.find(p => p.over) ?? ps[0])?.station_ft ?? l.start?.(c) ?? c.length / 2
}

const overview: Run = (d, _i, led, out) => {
  const c = d.ctx, L = c.length
  const add = (t: string, link?: { href: string; label: string }) => out.facts.push(led.add(t, link))
  add(`${c.road.name} is in ${d.county}. The survey covers ${(L / 5280).toFixed(2)} mi, stations ${sta(0)} to ${sta(L)}${d.survey ? `, surveyed ${d.survey}` : ''}.`, { href: pageLink(d.roadId, 'road'), label: 'Road' })
  add(d.roads.length === 1 ? `The portal holds one road so far: ${d.roads[0]!.name}.` : `The portal holds these roads: ${d.roads.map(r => r.name).join(', ')}.`)
  const cross = c.road.cross_streets ?? []
  if (cross.length) add(`Cross streets by station: ${cross.map(x => `${x.name} at ${sta(x.station_ft)}`).join(', ')}.`)
  if (c.surface.length) add(`Surface by station: ${c.surface.map(s => `${s.type} from ${sta(s.from_ft)} to ${sta(s.to_ft)}`).join(', ')}.`)
  for (const l of LINES) {
    add(`Road page, ${l.label}: ${lineText(c, l)}`, { href: pageHref(d.roadId, 'explore', null, l.tool), label: `Explore › ${l.label}` })
  }
}

const layer: Run = (d, input, led, out) => {
  const c = d.ctx, l = layerOf(String(input.layer))
  if (!l) throw new Bad(`"${String(input.layer)}" is not a check. The checks are: ${Object.values(TOOL_LAYERS).flatMap(ls => ls ?? []).map(x => x.key).join(', ')}.`)
  const r = span(c, input)
  const add = (t: string, link?: { href: string; label: string }) => out.facts.push(led.add(t, link))
  const h = l.missing ? null : l.headline?.(c)
  if (l.missing) add(`${name(l)} in Explore: ${l.missing}.`)
  else if (h) add(`The "${l.label}" chip of ${toolOf(l)} in Explore reads "${h.text}".${h.over ? ' It is red: this check is past its standard somewhere on the road.' : ''}`, exploreLink(d.roadId, l))
  const all = l.missing ? [] : l.places(c), ps = r ? all.filter(p => (p.station_end_ft ?? p.station_ft) >= r[0] && p.station_ft <= r[1]) : all
  const st = r ? (ps.find(p => p.over) ?? ps[0])?.station_ft ?? (r[0] + r[1]) / 2 : home(c, l), card = l.card(c, st)
  add(`${name(l)}, the card at ${sta(st)} (${card.where}): ${stop(card.title)} ${card.body}`, exploreLink(d.roadId, l, st))
  if (card.note) add(`${name(l)}, how measured: ${plainNote(card.note)}`)
  add(`${name(l)}, the row on the station track: ${l.trackLabel}`)
  if (l.missing) return
  const noun = l.noun ?? 'place'
  add(all.length ? `${name(l)}: "Next" in Explore steps through ${all.length} ${all.length === 1 ? noun : `${noun}s`} on the road.` : `${name(l)}: this check lists no single places to step through; it is read along the whole road.`)
  if (r && all.length) add(`${name(l)}: ${ps.length} of its ${all.length} ${all.length === 1 ? noun : `${noun}s`} ${ps.length === 1 ? 'is' : 'are'} ${between(r)}.`)
  for (const p of ps.slice(0, CAP)) {
    const where = p.station_end_ft != null && Math.round(p.station_end_ft) !== Math.round(p.station_ft) ? `${sta(p.station_ft)} to ${sta(p.station_end_ft)}` : sta(p.station_ft)
    add(`${name(l)} at ${where}: ${stop(p.title)} ${stop(cap(p.detail))}${p.rule && p.rule !== card.note ? ` Standard: ${stop(plainNote(p.rule))}` : ''}`, exploreLink(d.roadId, l, p.station_ft, p.id))
  }
  if (ps.length > CAP) out.notes.push(`Only the first ${CAP} of ${ps.length} are listed. Give from_station and to_station to read a stretch.`)
}
const CAP = 40

const atStation: Run = (d, input, led, out) => {
  const c = d.ctx, st = stationOf(c, input.station, 'station')
  if (st == null) throw new Bad('Give a station, like 61+40.')
  const add = (t: string, link?: { href: string; label: string }) => out.facts.push(led.add(t, link))
  const surf = c.surface.find(s => st >= s.from_ft && st <= s.to_ft)
  if (surf) add(`At ${sta(st)} the surface is ${surf.type}.`)
  const cross = (c.road.cross_streets ?? []).reduce<{ name: string; station_ft: number } | undefined>((b, x) => (!b || Math.abs(x.station_ft - st) < Math.abs(b.station_ft - st) ? x : b), undefined)
  if (cross) add(`The cross street nearest ${sta(st)} is ${cross.name}, at ${sta(cross.station_ft)}.`)
  for (const l of Object.values(TOOL_LAYERS).flatMap(ls => ls ?? [])) {
    if (l.missing) continue
    const card = l.card(c, st)
    add(`${name(l)}, the card at ${sta(st)} (${card.where}): ${stop(card.title)} ${card.body}`, exploreLink(d.roadId, l, st))
  }
}

/** an asset as its card names it */
const assetName = (a: Asset) => (a.class === 'other' && a.label ? cap(a.label) : `${a.subclass ? `${a.subclass} ` : ''}${ASSET_CLASS[a.class].label}`)
function assetFact(d: BotData, a: Asset) {
  const q = a.quality
  const all = Object.entries(a.dims ?? {})
  const dims = all.filter(([, m]) => m.value != null).map(([k, m]) => `${dimLabel(k).toLowerCase()} ${measure(m)}`)
  const pending = all.filter(([, m]) => m.value == null).map(([k]) => dimLabel(k).toLowerCase())
  const side = a.ref.side === 'L' || a.ref.side === 'R' ? `, ${sideLabel(d.ctx.names, a.ref.side)}` : ''
  const words = a.class === 'sign' && a.label && !a.label.includes('other_sign') ? a.label.replace(/^sign: /, '').replace(a.subclass ?? '', '').trim() : ''
  const label = words ? ` (${words})` : ''
  const seen = q.reviewed_on ? ` Reviewed ${q.reviewed_on}${q.reviewed_by?.includes('AI') ? '; not yet seen by an engineer' : ''}.` : ''
  return `${assetName(a)}${label} at ${sta(a.ref.station_ft)}${side}: ${dims.length ? dims.join('; ') : 'no dimensions measured'}.${pending.length ? ` Not measured yet: ${pending.join(', ')}.` : ''} ${trustLabel(q)}.${seen}${q.note ? ` ${stop(cap(q.note))}` : ''}`
}
const ASSET_CAP = 120

const assets: Run = (d, input, led, out) => {
  const c = d.ctx, cls = String(input.class)
  if (!(ASSET_CLASSES as readonly string[]).includes(cls)) throw new Bad(`"${cls}" is not an asset class. Use one of: ${ASSET_CLASSES.join(', ')}.`)
  const r = span(c, input)
  const inSpan = c.assets.filter(a => !r || (a.ref.station_ft >= r[0] && a.ref.station_ft <= r[1]))
  const where = r ? between(r) : 'on the whole road'
  const add = (t: string, link?: { href: string; label: string }) => out.facts.push(led.add(t, link))
  const count = (k: Asset['class']) => {
    const of = inSpan.filter(a => a.class === k)
    const by = (rev: string[]) => of.filter(a => rev.includes(a.quality.review)).length
    const parts = [[by(['confirmed']), 'confirmed'], [by(['corrected']), 'corrected'], [by(['unreviewed']), 'not yet reviewed']].filter(([n]) => (n as number) > 0).map(([n, w]) => `${n} ${w}`)
    add(`Asset inventory, ${where}: ${of.length} ${ASSET_CLASS[k].plural.toLowerCase()}${k === 'other' ? ' objects' : ''}${parts.length ? ` (${parts.join(', ')})` : ''}.`)
    return of
  }
  if (cls === 'all') {
    for (const k of ASSET_CLASSES) if (k !== 'all' && c.assets.some(a => a.class === k)) count(k)
    add('The inventory comes from the survey photos, with positions and dimensions from the LiDAR. No guardrail was found in the photos.')
    return
  }
  const of = count(cls as Asset['class']).sort((a, b) => a.ref.station_ft - b.ref.station_ft)
  const signs = layerOf('signs')
  for (const a of of.slice(0, ASSET_CAP)) {
    const q = new URLSearchParams({ tool: 'assets', st: String(Math.round(a.ref.station_ft)), sel: a.id })
    add(assetFact(d, a), cls === 'sign' && signs ? exploreLink(d.roadId, signs, a.ref.station_ft) : { href: `#${BASE}/road/${d.roadId}/explore?${q}`, label: `Explore › Assets at ${sta(a.ref.station_ft)}` })
  }
  if (of.length > ASSET_CAP) out.notes.push(`Only the first ${ASSET_CAP} of ${of.length} are listed. Give from_station and to_station to read a stretch.`)
}

const findings: Run = (d, _i, led, out) => {
  const c = d.ctx
  const rows = allFindings({ decisions: c.decisions, assets: c.assets, sections: c.sections, sight: c.sight, ratings: c.ratings, cross: c.road.cross_streets ?? [], names: c.names, dropoffIn: DEFAULTS.dropoff_in })
    .sort((a, b) => a.s0 - b.s0)
  const add = (t: string, link?: { href: string; label: string }) => out.facts.push(led.add(t, link))
  add(`The Reports page lists ${rows.length} findings on the road, each a place past a standard.`, { href: pageLink(d.roadId, 'reports'), label: 'Reports' })
  const kinds = new Map<string, number>()
  for (const f of rows) { const k = f.kind.replace(/^PASER \d+$/, 'PASER 4 or lower'); kinds.set(k, (kinds.get(k) ?? 0) + 1) }
  add(`Findings on the Reports page by kind: ${[...kinds.entries()].map(([k, n]) => `${k} ${n}`).join('; ')}.`, { href: pageLink(d.roadId, 'reports'), label: 'Reports' })
  add('How the Reports table counts: a post close to the road is one finding however many signs it carries; both directions over one crest are one finding; a crest within 150 ft of where this road itself stops is left out. So the table can have fewer close-sign and short-sight rows than the Road page counts signs and stretches.', { href: pageLink(d.roadId, 'reports'), label: 'Reports' })
  for (const [k, n] of kinds) {
    const of = rows.filter(f => f.kind === k && f.ratio != null)
    if (n < 2 || of.length < n) continue
    const top = Math.max(...of.map(f => f.ratio!))
    for (const f of of.filter(x => top - x.ratio! < 1e-9))
      add(`Of the ${n} "${k}" findings, furthest past its standard: ${stations(f)}${f.side ? `, ${f.side}` : ''}, ${stop(f.measured)} ${stop(f.sure)}`, { href: pageHref(d.roadId, f.page, f.s0), label: `Explore at ${sta(f.s0)}` })
  }
  for (const f of rows) {
    add(`Finding, ${f.kind} at ${stations(f)}${f.side ? `, ${f.side}` : ''}: ${stop(f.measured)} Standard: ${stop(f.standard)} ${stop(f.sure)}`,
      { href: pageHref(d.roadId, f.page, f.s0), label: `Explore at ${sta(f.s0)}` })
  }
}

const tenths: Run = (d, _i, led, out) => {
  const c = d.ctx
  const rs = c.ratings.filter(r => r.system === 'PASER' && typeof r.value === 'number').sort((a, b) => a.ref.station_ft - b.ref.station_ft)
  if (!rs.length) { out.facts.push(led.add('The pavement of this road has not been rated yet.')); return }
  for (const r of rs) {
    const a = r.ref.station_ft, b = r.ref.station_end_ft ?? a, card = condition.card(c, (a + b) / 2)
    out.facts.push(led.add(`Pavement › PASER, ${card.where}: ${stop(card.title)} ${card.body.replace(/ ?Whole road: .*$/, '')}`, exploreLink(d.roadId, condition, (a + b) / 2)))
  }
  const card = condition.card(c, home(c, condition))
  if (card.note) out.facts.push(led.add(`${name(condition)}, how measured: ${plainNote(card.note)}`))
}

const MONEY: Record<Money, string> = { inflated: 'Inflation adjusted', plain: 'Not adjusted', npv: 'NPV' }
const when = (f: Forecast, fallback?: string) => (f.provenance.captured_on ? surveyWords(f.provenance.captured_on) : fallback ?? String(Math.floor(f.survey_year)))
const noForecast = 'This road has no pavement forecast yet. A forecast starts from the road\'s PASER ratings and the year it was last paved.'

const forecast: Run = (d, input, led, out) => {
  const f = d.forecast
  if (!f) { out.facts.push(led.add(noForecast)); return }
  const hs = horizons(f), survey = when(f, d.survey), surveyYear = String(Math.floor(f.survey_year))
  const asked = typeof input.year === 'string' ? input.year.trim() : ''
  let year: Year | undefined
  if (asked === 'survey' || asked === surveyYear) year = null
  else if (asked) {
    year = Number(asked)
    if (!f.years.includes(year)) throw new Bad(`The forecast has no year "${asked}". It runs ${f.years[0]} to ${f.years[f.years.length - 1]}; "survey" gives ${surveyYear}.`)
  }
  const link = (y: Year, st?: number) => {
    const q = new URLSearchParams()
    if (y === null) q.set('yr', 'survey'); else if (y !== hs[0]?.year) q.set('yr', String(y))
    if (st != null) q.set('st', String(Math.round(st)))
    return { href: `#${BASE}/road/${d.roadId}/forecast${q.toString() ? `?${q}` : ''}`, label: `Forecast${y === null ? `, ${surveyYear}` : `, ${y}`}${st != null ? ` at ${sta(st)}` : ''}` }
  }
  const add = (t: string, l?: { href: string; label: string }) => out.facts.push(led.add(t, l))
  const avg = (y: Year) => (average(f, y) ?? 0).toFixed(1)
  const near = hs[0]?.year, far = hs[hs.length - 1]?.year
  const worst = f.treatments.reduce((a, b) => (b.rating_min < a.rating_min ? b : a)), failing = firstYearAt(f, worst.rating_max, 'cracked')
  add(`This is a forecast, not a measurement. It starts from the ${f.system} ratings of ${survey} and ages each tenth-mile at the pace this road has kept since it was paved. It covers the ${fcMiles(f).toFixed(2)} mi of asphalt.`, link(near ?? null))
  if (near && far) add(`Forecast page: ${far !== near ? `With no work the road averages PASER ${avg(near)} in ${near} and ${avg(far)} in ${far}.` : `With no work the road averages PASER ${avg(far)} in ${far}.`} It averaged ${avg(null)} when surveyed in ${survey}.${failing ? ` The ${fcMiles(f, 'cracked').toFixed(1)} mi with alligator cracking needs ${worst.label} from ${failing}.` : ''}`, link(near))
  const row = (y: Year) => {
    const m = workMiles(f, y).map((v, i) => `${WORK[i]!.label} (${WORK[i]!.range}) ${v < 0.05 ? '0 mi' : `${v.toFixed(1)} mi`}`)
    add(`Forecast with no work, ${y === null ? `${surveyYear} (surveyed)` : y}: average PASER ${avg(y)}. Miles needing each kind of work in that year, if nothing is done before then: ${m.join('; ')}. By rating: ${classWords(f, y)}.`, link(y))
  }
  const shown: Year[] = year === undefined ? [null, ...hs.map(h => h.year)] : [year]
  shown.forEach(row)
  const at = year === undefined ? near ?? null : year
  const runs = stretches(f, at), whenWords = at === null ? `When surveyed in ${survey}` : `In ${at} with no work`
  if (!runs.length) add(`${whenWords}, no stretch is rated 4 or lower.`, link(at))
  for (const r of runs) add(`${whenWords}, ${sta(r.from)} to ${sta(r.to)} is rated PASER ${r.rating}.`, link(at, (r.from + r.to) / 2))
}

const costs: Run = (d, input, led, out) => {
  const f = d.forecast
  if (!f) { out.facts.push(led.add(noForecast)); return }
  const mode = String(input.dollars) as Money
  if (!(mode in MONEY)) throw new Bad(`dollars is "inflated", "plain" or "npv", not "${String(input.dollars)}".`)
  const hs = horizons(f), last = f.years[f.years.length - 1] ?? f.start_year, n = last - f.start_year + 1
  const here = { href: `#${BASE}/road/${d.roadId}/costs${mode === 'inflated' ? '' : `?money=${mode}`}`, label: `Cost Estimates, ${MONEY[mode]}` }
  const add = (t: string) => out.facts.push(led.add(t, here))
  const total = (p: Forecast['plans'][number], high = false) => usd(spentBy(f, p, mode, last, high))
  const first = f.plans[0], final = f.plans[f.plans.length - 1]
  const { inflation, inflation_high, discount } = f.rates
  const note = mode === 'inflated'
    ? `Dollars of the year the work is done: ${f.price_year} prices raised ${rate(inflation)} a year.${first && final ? ` At ${rate(inflation_high)} a year the two totals are ${total(first, true)} and ${total(final, true)}.` : ''}`
    : mode === 'plain' ? `${f.price_year} prices, as if every job were bid in ${f.price_year}. No inflation, no discounting.`
    : `Present value in ${f.start_year}: the inflated cost of each job (${rate(inflation)} a year), discounted back to ${f.start_year} at ${rate(discount)} a year.`
  if (!first || !final) { add('This road has no work plans yet.'); return }
  add(`Cost Estimates, ${f.start_year} to ${last}, "${MONEY[mode]}" dollars: ${first.label} costs ${total(first)} over ${n} years. ${final.label} costs ${total(final)}. ${note}`)
  add('These are estimates from a forecast, not bids. "Forecasting Details" on the Cost Estimates page lists every input with its source.')
  const label = new Map(f.treatments.map(t => [t.key, t.label]))
  for (const p of f.plans) {
    add(`Plan "${p.label}"${p.detail ? ` (${p.detail})` : ''}, total spent from ${f.start_year}, ${MONEY[mode]}: ${[...hs.map(x => `${usd(spentBy(f, p, mode, x.year))} by ${x.year} (${x.n} years)`), ...(hs.some(x => x.year === last) ? [] : [`${total(p)} by ${last} (${n} years)`])].join(', ')}.`)
    if (p.jobs.length) add(`Plan "${p.label}", the work by year, ${MONEY[mode]}, each to the nearest $1,000: ${p.jobs.map(j => `${j.year} ${label.get(j.treatment) ?? j.treatment} on ${j.miles.toFixed(1)} mi, $${(Math.round((j.cost * factor(f, mode, j.year)) / 1000) * 1000).toLocaleString('en-US')}`).join('; ')}.`)
    if (p.caveat) add(`Plan "${p.label}", caveat: ${p.caveat}`)
  }
  add(`No work until that year (${f.start_year} is year 1), the cost to restore the whole road in that one year, ${MONEY[mode]}: ${hs.map(x => { const v = restoreAt(f, mode, x.year); return `${v === undefined ? 'not estimated' : usd(v)} in ${x.year} (year ${x.n})` }).join(', ')}.`)
}

const GROUP: Record<Forecast['inputs'][number]['group'], string> = { measured: 'measured on this road', borrowed: 'borrowed', assumed: 'assumed', not_used: 'not used' }

const basis: Run = (d, _i, led, out) => {
  const f = d.forecast
  if (!f) { out.facts.push(led.add(noForecast)); return }
  const last = f.years[f.years.length - 1] ?? f.start_year, tenth = f.start_year + 10
  const here = { href: pageLink(d.roadId, 'forecast'), label: 'Forecast' }
  const add = (t: string) => out.facts.push(led.add(t, here))
  add(`This is a forecast, not a measurement. It starts from the ${f.system} ratings of ${when(f, d.survey)} and ages each tenth-mile at the pace this road has kept since it was paved. Costs are ${f.price_year} prices per mile.`)
  for (const i of f.inputs) add(`Forecast input, ${GROUP[i.group]}: ${i.label}. ${stop(i.value)}${i.source ? ` ${stop(i.source)}` : ''}${i.firmer ? ` What would firm it up: ${stop(i.firmer)}` : ''}`)
  add(`Work and price by rating, ${f.price_year} prices per mile: ${f.treatments.map(t => `${t.label} at PASER ${t.rating_min === t.rating_max ? t.rating_min : `${t.rating_min} to ${t.rating_max}`}, $${t.cost_per_mi.toLocaleString('en-US')}`).join('; ')}.`)
  for (const c of f.cases ?? []) {
    add(`How far the answer moves, the case "${c.label}"${c.shown ? ' (the case the pages show)' : ''}: with no work the whole road is at 1 to 2 from ${c.failed_from ?? `after ${last}`}; the cost to restore it in ${tenth} with no work is ${c.restore_10yr === undefined ? 'not estimated' : usd(c.restore_10yr)}; over ${f.start_year} to ${last} ${f.plans.map(p => `${p.label} costs ${usd(c.totals[p.key] ?? 0)}`).join(', ')}. Costs in ${f.price_year} dollars, not adjusted.`)
  }
  if (f.cases?.length) add('How to read the cases: each one reruns the forecast with a different pace and a different rate of ageing below 4, the two inputs with the least behind them.')
}

const open: Run = (d, input, led, out) => {
  const c = d.ctx, page = String(input.page) as BotPage
  if (!(PAGES as readonly string[]).includes(page)) throw new Bad(`"${page}" is not a page. The pages are: ${PAGES.join(', ')}.`)
  const st = stationOf(c, input.station, 'station')
  const key = typeof input.layer === 'string' ? input.layer : ''
  if (page === 'explore' && key) {
    const l = layerOf(key)
    if (!l) throw new Bad(`"${key}" is not a check.`)
    const link = exploreLink(d.roadId, l, st)
    out.facts.push(led.add(`Link: ${link.label}.`, link))
    return
  }
  const label = `${pageLabel(page)}${st != null && page !== 'road' && page !== 'reports' && page !== 'standards' ? ` at ${sta(st)}` : ''}`
  out.facts.push(led.add(`Link: the ${label} page.`, { href: pageLink(d.roadId, page, page === 'road' || page === 'reports' ? undefined : st), label }))
}

const RUN: Record<ToolName, Run> = { road_overview: overview, layer, at_station: atStation, assets, findings, pavement_by_tenth_mile: tenths, forecast, costs, forecast_basis: basis, open_page: open }

/** Runs one tool call. The text is what the model reads: one fact per line, each with its id and where it opens. */
export function runTool(tool: string, input: unknown, d: BotData, led: Ledger): { text: string; is_error?: boolean; facts: Fact[] } {
  const run = RUN[tool as ToolName]
  if (!run) return { text: `There is no tool "${tool}".`, is_error: true, facts: [] }
  const out: Out = { facts: [], notes: [] }
  try {
    run(d, (input && typeof input === 'object' ? input : {}) as Record<string, unknown>, led, out)
  } catch (e) {
    if (e instanceof Bad) return { text: e.message, is_error: true, facts: [] }
    throw e
  }
  const lines = out.facts.map(f => `[${f.id}] ${f.text}${f.label ? ` {opens: ${f.label}}` : ''}`)
  return { text: [...lines, ...out.notes].join('\n') || 'Nothing found.', facts: out.facts }
}

/** what the page says while a tool runs */
export function toolWords(tool: string, input: unknown): string {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const l = typeof i.layer === 'string' ? layerOf(i.layer) : undefined
  switch (tool as ToolName) {
    case 'road_overview': return 'Reading the road summary'
    case 'layer': return l ? `Reading ${name(l)}` : 'Reading a check'
    case 'at_station': return `Reading every check at ${String(i.station ?? '')}`
    case 'assets': return 'Reading the asset inventory'
    case 'findings': return 'Reading every finding on the road'
    case 'pavement_by_tenth_mile': return 'Reading the PASER ratings'
    case 'forecast': return 'Reading the forecast'
    case 'costs': return 'Reading the cost estimates'
    case 'forecast_basis': return 'Reading what the forecast rests on'
    case 'open_page': return 'Finding the page'
    default: return 'Reading the survey'
  }
}
