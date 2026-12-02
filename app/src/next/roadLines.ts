// The Road page's lines: what the survey shows, one line per tool of Explore. Kept apart from the page so that anything
// else that says what the survey shows (the assistant on the Road page) says it in the same words.
import { sta } from '../data/format'
import { TOOL_LAYERS } from './layers'
import { foreslope, hazards, shortSides } from './layers/section'
import { condition, ride } from './layers/pavement'
import { signs } from './layers/assets'
import { lowestOver, sight } from './layers/plan'
import { curvesV } from './layers/strip'
import { end, flags, painted, plural, side, val, type Layer, type LayerCtx } from './layers/types'
import { BASE } from './Shell'

/** words, or a figure past its standard; `at` is the layer the figure opens */
export type Piece = string | { red: string; at?: string }
const LEG: Record<string, string> = { n: 'north', s: 'south', e: 'east', w: 'west' }

function pavementLine(c: LayerCtx): Piece[] {
  const r = c.ratings.filter(x => x.system === 'PASER' && typeof x.value === 'number').sort((a, b) => a.ref.station_ft - b.ref.station_ft)
  if (!r.length) return ['Not rated yet.']
  const n = new Map<number, number>(); for (const x of r) n.set(x.value as number, (n.get(x.value as number) ?? 0) + 1)
  const [mode, nm] = [...n.entries()].sort((a, b) => b[1] - a[1])[0]!
  const word = r.find(x => x.value === mode)?.category
  const low = r.filter(x => (x.value as number) <= 4)
  const runs: [number, number][] = []
  for (const x of low) { const l = runs[runs.length - 1]; if (l && Math.abs(x.ref.station_ft - l[1]) <= 1) l[1] = end(x, 528); else runs.push([x.ref.station_ft, end(x, 528)]) }
  const ridePlaces = ride.places(c).length
  const iri = c.roughness.filter(x => x.base_length_ft === 100 && x.wheel_path === 'mean' && !flags(x).some(f => f.startsWith('unpaved') || f.startsWith('excluded') || f === 'near-noise-floor')).map(x => val(x.iri_corrected_in_mi)).filter((v): v is number => v != null).sort((a, b) => a - b)
  const med = iri[Math.floor(iri.length / 2)]
  const steps = c.sections.filter(painted).flatMap(s => (['L', 'R'] as const).map(k => side(s, 'edge_dropoff_in', k))).filter((v): v is number => v != null && v >= 2).length
  return [`${word ? `Mostly ${word}: ` : ''}PASER ${mode} on ${nm} of ${r.length} tenth-miles. `,
    ...(low.length ? [{ red: `PASER 4 or lower on ${low.length}`, at: 'condition' }, `, at ${runs.map(([a, b]) => `${sta(a)} to ${sta(b)}`).join(' and ')}. `] : []),
    med != null ? `IRI: median ${Math.round(med)} in/mi per 100 ft` : '', ridePlaces ? '; ' : '. ', ...(ridePlaces ? [{ red: `${plural(ridePlaces, '100-ft stretch', '100-ft stretches')} over 170`, at: 'ride' }, '. '] : []),
    ...(steps ? [{ red: `${plural(steps, 'painted edge')} ${steps === 1 ? 'steps' : 'step'} down 2 in or more`, at: 'edge' }, '.'] : ['No painted edge steps down 2 in.'])]
}

function sectionLine(c: LayerCtx): Piece[] {
  const sides = c.sections.flatMap(s => (['L', 'R'] as const).map(k => side(s, 'foreslope_ratio', k))).filter((v): v is number => v != null)
  const crit = sides.filter(v => v < 3).length, trav = sides.filter(v => v >= 3 && v < 4).length
  const objs = hazards(c), short = shortSides(c)
  return [...(crit ? [{ red: `${plural(crit, 'foreslope')} steeper than 1:3`, at: 'foreslope' }, '. '] : ['No foreslope steeper than 1:3. ']), `${plural(trav, 'side')} between 1:3 and 1:4 (traversable, not recoverable). `,
    ...(objs ? [{ red: `${plural(objs, 'tree or pole', 'trees and poles')} inside the clear zone`, at: 'objects' }, '. '] : ['No tree or pole inside the clear zone. ']),
    ...(short ? [{ red: `${plural(short, 'side')} with less recovery room than the clear zone`, at: 'clear' }, '.'] : [])]
}

function assetsLine(c: LayerCtx): Piece[] {
  const n = c.assets.filter(a => a.class === 'sign').length, low = c.decisions.filter(d => d.kind === 'sign-low').length
  const close = c.sight.filter(r => r.kind === 'sign_offset' && r.verdict === 'short').length
  return [`${plural(n, 'sign')}. `, ...(low ? [{ red: `${low} mounted low`, at: 'signs' }, ' (MUTCD 5 ft, plaques 4 ft)'] : ['None mounted low']),
    close ? ` and ${close} closer to the road than MUTCD advises.` : '.', ` ${plural(c.assets.filter(a => a.class === 'utility_pole').length, 'utility pole')}, ${plural(c.assets.filter(a => a.class === 'mailbox').length, 'mailbox', 'mailboxes')}.`,
    c.assets.some(a => a.class === 'guardrail') ? '' : ' No guardrail found in the photos.']
}

function planLine(c: LayerCtx): Piece[] {
  const ssd = c.sight.filter(r => r.kind === 'ssd_short' && r.verdict === 'short')
  const hills = sight.places(c).length
  const isd = c.sight.filter(r => r.kind === 'intersection' && r.verdict === 'short')
  const cross = (s: number) => (c.road.cross_streets ?? []).reduce<{ name: string; station_ft: number } | undefined>((b, x) => (!b || Math.abs(x.station_ft - s) < Math.abs(b.station_ft - s) ? x : b), undefined)?.name.replace(/ (Rd|Road)$/, '')
  const low = lowestOver(c)
  return [...(ssd.length ? [{ red: `${plural(ssd.length, 'stretch', 'stretches')} can’t see far enough to stop`, at: 'sight' }, ` at 55 mph, all behind ${plural(hills, 'crest')}. `] : ['Every stretch can see far enough to stop. ']),
    ...isd.flatMap(r => { const leg = LEG[/-([nsew])-(left|right)/.exec(r.id)?.[1] ?? '']; return [{ red: `${cross(r.ref.station_ft)}${leg ? ` ${leg} leg` : ''} sees ${val(r.measures?.available_ft)} ft of ${r.required?.isd_setting}`, at: 'intersections' }, '. '] }),
    ...(low != null ? [{ red: `Lowest wire or limb over the road is at ${low.toFixed(1)} ft`, at: 'overhead' }, ' (14 ft clearance).'] : [])]
}

function stripLine(c: LayerCtx): Piece[] {
  const vc = c.geometry.filter(g => g.kind === 'vertical_curve'), sh = vc.filter(g => g.curve_type === 'crest' && g.verdict === 'short').length
  const z = c.profile.map(p => p.crown_z_ft).filter((v): v is number => typeof v === 'number')
  return [`${plural(vc.length, 'vertical curve')}; `, sh ? { red: `${plural(sh, 'crest')} too short`, at: 'vertical' } : 'no crest too short', sh ? ' for 55 mph. ' : '. ', z.length ? `Elevation ${Math.round(Math.min(...z))} to ${Math.round(Math.max(...z))} ft.` : '']
}

export const LINES: { tool: keyof typeof TOOL_LAYERS; label: string; layer: Layer; text: (c: LayerCtx) => Piece[] }[] = [
  { tool: 'pavement', label: 'Pavement', layer: condition, text: pavementLine },
  { tool: 'section', label: 'Section', layer: foreslope, text: sectionLine },
  { tool: 'assets', label: 'Assets', layer: signs, text: assetsLine },
  { tool: 'plan', label: 'Plan', layer: sight, text: planLine },
  { tool: 'strip', label: 'Strip', layer: curvesV, text: stripLine },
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

/** Explore on that layer, at the first place past its standard */
export function layerHref(c: LayerCtx, roadId: string, l: Layer) {
  const ps = l.places(c), p = ps.find(x => x.over) ?? ps[0]
  const q = new URLSearchParams({ tool: l.tool, layer: l.key })
  if (p) { q.set('st', String(Math.round(p.station_ft))); q.set('dec', p.id) }
  return `#${BASE}/road/${roadId}/explore?${q}`
}

/** the tool's layers past their standard that its line has not named, so nothing red in Explore is missing here */
export function unnamed(c: LayerCtx, tool: keyof typeof TOOL_LAYERS, said: Piece[]): Piece[] {
  const named = new Set(said.flatMap(p => (typeof p === 'string' || !p.at ? [] : [p.at])))
  return (TOOL_LAYERS[tool] ?? []).flatMap(l => {
    const h = l.missing || named.has(l.key) ? null : l.headline?.(c)
    return h?.over ? [` ${WHY[l.key] ?? l.label}: `, { red: h.text, at: l.key }, '.'] : []
  })
}

/** a tool's whole line as the page shows it: its own words, then any layer past its standard it has not named */
export const linePieces = (c: LayerCtx, l: (typeof LINES)[number]): Piece[] => { const said = l.text(c); return [...said, ...unnamed(c, l.tool, said)] }
