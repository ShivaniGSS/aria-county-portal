// The Road page's lines: the highway asset conditions, a few short bullets per tool of Explore. Kept apart from the page
// so that anything else that says what the survey shows (the assistant on the Road page) says it in the same words.
import { TOOL_LAYERS } from './layers'
import { foreslope, hazardObjects, hazards, shortSides } from './layers/section'
import { condition, ride } from './layers/pavement'
import { deficientSigns, signs } from './layers/assets'
import { lowestOver, sight } from './layers/plan'
import { curvesV } from './layers/strip'
import { flags, painted, plural, side, val, type Layer, type LayerCtx } from './layers/types'
import { BASE } from './Shell'

/** words, or a figure past its standard; `at` is the layer the figure opens, `list` opens it with its places listed */
export type Piece = string | { red: string; at?: string; list?: boolean }
/** one bullet of a line */
export type Bullet = Piece[]
const LEG: Record<string, string> = { n: 'north', s: 'south', e: 'east', w: 'west' }

function pavementLine(c: LayerCtx): Bullet[] {
  const r = c.ratings.filter(x => x.system === 'PASER' && typeof x.value === 'number')
  if (!r.length) return [['Not rated yet']]
  const n = new Map<number, number>(); for (const x of r) n.set(x.value as number, (n.get(x.value as number) ?? 0) + 1)
  const low = r.filter(x => (x.value as number) <= 4).length
  const fine = [...n.entries()].filter(([v]) => v > 4).sort((a, b) => b[0] - a[0]).map(([v, k]) => `${k} at ${v}`)
  const ridePlaces = ride.places(c).length
  const iri = c.roughness.filter(x => x.base_length_ft === 100 && x.wheel_path === 'mean' && !flags(x).some(f => f.startsWith('unpaved') || f.startsWith('excluded') || f === 'near-noise-floor')).map(x => val(x.iri_corrected_in_mi)).filter((v): v is number => v != null).sort((a, b) => a - b)
  const med = iri[Math.floor(iri.length / 2)]
  const steps = c.sections.filter(painted).flatMap(s => (['L', 'R'] as const).map(k => side(s, 'edge_dropoff_in', k))).filter((v): v is number => v != null && v >= 2).length
  return [
    [`PASER, ${r.length} tenth-miles: ${fine.join(', ')}${low ? ', ' : ''}`, ...(low ? [{ red: `${low} at 4 or lower`, at: 'condition' }] : [])],
    ...(med != null ? [[`IRI: median ${Math.round(med)} in/mi`, ...(ridePlaces ? ['; ', { red: `${plural(ridePlaces, '100-ft stretch', '100-ft stretches')} over 170`, at: 'ride' }] : [])]] : []),
    steps ? ['Edge drop-off: ', { red: `${plural(steps, 'edge')} 2 in or more`, at: 'edge' }] : ['Edge drop-off: none 2 in or more'],
  ]
}

function sectionLine(c: LayerCtx): Bullet[] {
  const sides = c.sections.flatMap(s => (['L', 'R'] as const).map(k => side(s, 'foreslope_ratio', k))).filter((v): v is number => v != null)
  const crit = sides.filter(v => v < 3).length, trav = sides.filter(v => v >= 3 && v < 4).length
  const objs = hazards(c), short = shortSides(c)
  return [
    crit ? [{ red: `${plural(crit, 'foreslope')} steeper than 1:3`, at: 'foreslope' }] : ['No foreslope steeper than 1:3'],
    [`${plural(trav, 'foreslope')} 1:3 to 1:4 (traversable, not recoverable)`],
    objs ? [{ red: `${plural(objs, 'tree or pole', 'trees and poles')} inside the clear zone`, at: 'objects' }] : ['No tree or pole inside the clear zone'],
    ...(short ? [[{ red: `${plural(short, '25-ft side')} short of the clear zone`, at: 'clear' }]] : []),
  ]
}

function assetsLine(c: LayerCtx): Bullet[] {
  const n = (cls: string) => c.assets.filter(a => a.class === cls).length
  const signs = deficientSigns(c).size
  const poles = hazardObjects(c).filter(o => /pole/i.test(o.type)).length
  const rail = n('guardrail')
  return [
    [`Total: ${plural(n('sign'), 'sign')}, ${plural(n('utility_pole'), 'utility pole')}, ${plural(n('mailbox'), 'mailbox', 'mailboxes')}, ${rail} guardrail`],
    ['Deficient: ', signs ? { red: plural(signs, 'sign'), at: 'signs' } : '0 signs', ', ', poles ? { red: plural(poles, 'utility pole'), at: 'objects' } : '0 utility poles', ', mailboxes not checked, guardrail NA'],
  ]
}

function planLine(c: LayerCtx): Bullet[] {
  const ssd = c.sight.filter(r => r.kind === 'ssd_short' && r.verdict === 'short')
  const isd = c.sight.filter(r => r.kind === 'intersection' && r.verdict === 'short')
  const cross = (s: number) => (c.road.cross_streets ?? []).reduce<{ name: string; station_ft: number } | undefined>((b, x) => (!b || Math.abs(x.station_ft - s) < Math.abs(b.station_ft - s) ? x : b), undefined)?.name ?? 'Crossing'
  const low = lowestOver(c)
  return [
    ssd.length ? [{ red: `${plural(ssd.length, 'location')} with inadequate stopping sight distance`, at: 'sight', list: true }] : ['Stopping sight distance adequate everywhere'],
    ...isd.map(r => { const leg = LEG[/-([nsew])-(left|right)/.exec(r.id)?.[1] ?? '']; return [{ red: `${cross(r.ref.station_ft)}${leg ? `, ${leg} leg` : ''}: ${val(r.measures?.available_ft)} ft of ${r.required?.isd_setting} ft`, at: 'intersections' }, ' from the stop'] }),
    ...(low != null ? [['Overhead: ', { red: `lowest wire or limb ${low.toFixed(1)} ft`, at: 'overhead' }, ' (14 ft clearance)']] : []),
  ]
}

function stripLine(c: LayerCtx): Bullet[] {
  const vc = c.geometry.filter(g => g.kind === 'vertical_curve'), sh = vc.filter(g => g.curve_type === 'crest' && g.verdict === 'short').length
  return [[`${plural(vc.length, 'vertical curve')} in total`], sh ? [{ red: `${sh} deficient`, at: 'vertical', list: true }, ` (${sh === 1 ? 'crest' : 'crests'} too short for the speed)`] : ['None deficient']]
}

export const LINES: { tool: keyof typeof TOOL_LAYERS; label: string; layer: Layer; text: (c: LayerCtx) => Bullet[] }[] = [
  { tool: 'pavement', label: 'Pavement', layer: condition, text: pavementLine },
  { tool: 'section', label: 'Roadside', layer: foreslope, text: sectionLine },
  { tool: 'assets', label: 'Assets', layer: signs, text: assetsLine },
  { tool: 'plan', label: 'Safety', layer: sight, text: planLine },
  { tool: 'strip', label: 'Alignment', layer: curvesV, text: stripLine },
]

/** What a red headline means, for a layer past its standard that no line above names. */
const WHY: Record<string, string> = {
  passing: 'Passing zones without the view to pass',
  horizontal: 'Curves that need a warning sign',
  potholes: 'Open potholes',
  crown: 'Lanes too flat to shed water',
}

/** a layer of a tool, by its key */
export const layerOf = (key: string) => Object.values(TOOL_LAYERS).flatMap(ls => ls ?? []).find(l => l.key === key)

/** Explore on that layer, at the first place past its standard; with `list`, at its first item with the card open on the list */
export function layerHref(c: LayerCtx, roadId: string, l: Layer, list = false) {
  const q = new URLSearchParams({ tool: l.tool, layer: l.key })
  const first = list ? l.items?.(c)[0] : undefined
  if (first) { q.set('st', String(Math.round(first.station_ft))); q.set('list', '1') }
  else {
    const ps = l.places(c), p = ps.find(x => x.over) ?? ps[0]
    if (p) { q.set('st', String(Math.round(p.station_ft))); q.set('dec', p.id) }
  }
  return `#${BASE}/road/${roadId}/explore?${q}`
}

/** Explore on that layer at the place nearest a station (within `reach` ft), else at the station itself */
export function nearHref(c: LayerCtx, roadId: string, l: Layer, s: number, reach: number) {
  const q = new URLSearchParams({ tool: l.tool, layer: l.key })
  const p = l.places(c).reduce<ReturnType<Layer['places']>[number] | undefined>((b, x) => (!b || Math.abs(x.station_ft - s) < Math.abs(b.station_ft - s) ? x : b), undefined)
  if (p && Math.abs(p.station_ft - s) <= reach) { q.set('st', String(Math.round(p.station_ft))); q.set('dec', p.id) }
  else q.set('st', String(Math.max(0, Math.round(s))))
  return `#${BASE}/road/${roadId}/explore?${q}`
}

/** the tool's layers past their standard that its bullets have not named, so nothing red in Explore is missing here */
export function unnamed(c: LayerCtx, tool: keyof typeof TOOL_LAYERS, said: Bullet[]): Bullet[] {
  const named = new Set(said.flat().flatMap(p => (typeof p === 'string' || !p.at ? [] : [p.at])))
  return (TOOL_LAYERS[tool] ?? []).flatMap(l => {
    const h = l.missing || named.has(l.key) ? null : l.headline?.(c)
    return h?.over ? [[`${WHY[l.key] ?? l.label}: `, { red: h.text, at: l.key }]] : []
  })
}

/** a tool's bullets as the page shows them: its own, then any layer past its standard it has not named */
export const linePieces = (c: LayerCtx, l: (typeof LINES)[number]): Bullet[] => { const said = l.text(c); return [...said, ...unnamed(c, l.tool, said)] }
/** the same bullets as one line of text (what the assistant reads) */
export const lineText = (c: LayerCtx, l: (typeof LINES)[number]) => linePieces(c, l).map(b => b.map(p => (typeof p === 'string' ? p : p.red)).join('')).join('; ') + '.'

