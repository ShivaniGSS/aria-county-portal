// Assets layers: Signs, Markings, Poles, Mailboxes, Driveways, and Guardrail (looked for, none found). A chip shows its own
// assets on the view; Signs also marks the ones mounted low or standing close to the road.
import type { Asset } from '../../contract'
import { ASSET_CLASS } from '../../data/assetClasses'
import { sta } from '../../data/format'
import { noPaint } from '../../data/markings'
import { TRACK } from '../TrackChart'
import { end, INK, merged, PAINT, place, plural, RED, val, type Layer, type LayerCtx } from './types'

const LOW_RULE = 'Standard: MUTCD 11th ed. 2A.15 (rural): the bottom of a sign at least **5 ft** above the pavement edge; a plaque below it at least **4 ft**.\nMeasured: height from the **bottom of the sign panel** in the LiDAR.'
const CLOSE_RULE = 'Standard: MUTCD 11th ed. 2A.16: signs **12 ft** from the edge of the travelled way (guidance), down to **2 ft** where 12 ft is impractical on a low-volume rural road.\nMeasured: sign position from the LiDAR.'
const of = (c: LayerCtx, cls: Asset['class'][]) => c.assets.filter(a => cls.includes(a.class)).sort((a, b) => a.ref.station_ft - b.ref.station_ft)
const mh = (a: Asset) => val(a.dims?.mount_height_ft)
const name = (a: Asset) => `${a.subclass ? `${a.subclass} ` : ''}${ASSET_CLASS[a.class].label.toLowerCase()}`
/** what a sign is called on the view: its MUTCD code, else what the photo check called it */
const signName = (a: Asset) => a.subclass ?? ((a.label ?? '').replace(/^sign:\s*/i, '').replace(/_/g, ' ').replace(/ sign\b/, '').replace(/^other$/, '').trim() || 'sign')
/** signs on one post (within 1.5 ft): drawn and labelled once, the low one first */
function posts(c: LayerCtx, l: Set<string>) {
  const out: Asset[][] = []
  for (const a of of(c, ['sign'])) {
    const p = out.find(g => Math.abs(g[0]!.ref.station_ft - a.ref.station_ft) < 1.5 && Math.abs((g[0]!.ref.offset_ft ?? 0) - (a.ref.offset_ft ?? 0)) < 1.5)
    if (p) p.push(a); else out.push([a])
  }
  return out.map(g => g.sort((x, y) => Number(l.has(y.id)) - Number(l.has(x.id)) || (mh(x) ?? 9) - (mh(y) ?? 9)))
}
const sideOf = (c: LayerCtx, a: Asset) => ((a.ref.offset_ft ?? 0) < 0 ? c.names.ditchL : c.names.ditchR)
const low = (c: LayerCtx) => new Set(c.decisions.filter(d => d.kind === 'sign-low' && d.asset).map(d => d.asset!))
const close = (c: LayerCtx) => c.sight.filter(r => r.kind === 'sign_offset' && r.verdict === 'short')
/** the sign a sign-offset record is about: the sign standing within a foot of it */
const signAt = (c: LayerCtx, s: number, o?: number) => of(c, ['sign']).find(a => Math.abs(a.ref.station_ft - s) < 1 && (o == null || Math.abs((a.ref.offset_ft ?? 0) - o) < 1.5))
/** the signs mounted low or standing closer to the road than MUTCD advises, by asset id */
export const deficientSigns = (c: LayerCtx) => new Set([...low(c), ...close(c).map(r => signAt(c, r.ref.station_ft, r.ref.offset_ft)?.id).filter((x): x is string => !!x)])
const tickRow = (c: LayerCtx, y0: number, h: number, items: Asset[], red: Set<string> = new Set()) => <>
  <line x1={0} x2={c.length} y1={y0 + h / 2} y2={y0 + h / 2} stroke="#D6D6D0" vectorEffect="non-scaling-stroke" />
  {items.map(a => <rect key={a.id} x={a.ref.station_ft - c.length / 1600} width={c.length / (red.has(a.id) ? 600 : 1000)} y={(a.ref.offset_ft ?? 0) < 0 ? y0 + 2 : y0 + h / 2 + 1} height={h / 2 - 3}
    fill={red.has(a.id) ? RED : TRACK.grey}><title>{`${name(a)} · ${sta(a.ref.station_ft)}`}</title></rect>)}</>

export const signs: Layer = {
  key: 'signs', tool: 'assets', label: 'Signs', classes: ['sign'], window: [90, 160], noun: 'sign',
  headline: c => ({ text: `${of(c, ['sign']).length} · low ${low(c).size}`, over: low(c).size > 0 }),
  start: c => { const l = low(c); return [...of(c, ['sign'])].filter(a => l.has(a.id)).sort((a, b) => (mh(a) ?? 9) - (mh(b) ?? 9))[0]?.ref.station_ft },
  draw: c => {
    const l = low(c), near = new Set(close(c).map(r => signAt(c, r.ref.station_ft, r.ref.offset_ft)?.id).filter(Boolean))
    const ps = posts(c, l)
    return {
      dots: ps.map(g => ({ s: g[0]!.ref.station_ft, o: g[0]!.ref.offset_ft ?? 0, r: 7, fill: g.some(a => l.has(a.id) || near.has(a.id)) ? RED : INK, shape: 'diamond' as const, title: g.map(signName).join(', ') })),
      labels: ps.map(g => {
        const o = g[0]!.ref.offset_ft ?? 0
        return { s: g[0]!.ref.station_ft, o: o + (o < 0 ? -6 : 6), text: g.map(a => `${signName(a)}${mh(a) != null ? `: ${mh(a)!.toFixed(1)} ft up` : ''}`).join(' · '), tone: g.some(a => l.has(a.id)) ? 'onred' as const : 'ink' as const }
      }),
    }
  },
  track: (c, y0, h) => tickRow(c, y0, h, of(c, ['sign']), deficientSigns(c)),
  trackLabel: 'Ticks: every sign, east above the line, west below. Red: mounted low or closer than advised.',
  places: c => {
    const lows = c.decisions.filter(d => d.kind === 'sign-low')
    const lowIds = new Set(lows.map(d => d.asset))
    const near = close(c).flatMap(r => {
      const a = signAt(c, r.ref.station_ft, r.ref.offset_ft)
      if (a && lowIds.has(a.id)) return []
      const v = val(r.measures?.offset_from_travelled_way_ft)
      return [place(r.id.replace(/^.*:/, ''), 'sign-offset', `Sign ${v != null ? `${v.toFixed(1)} ft` : 'close'} from the road`, r.ref.station_ft, undefined, r.finding ?? '', CLOSE_RULE, a?.id)]
    })
    return [...lows.map(d => ({ ...d, over: true })), ...near].sort((a, b) => a.station_ft - b.station_ft)   // the low signs lead the Road page's link
  },
  card: (c, st) => {
    const all = of(c, ['sign']), l = low(c), n = close(c).length
    const a = all.filter(x => Math.abs(x.ref.station_ft - st) < 80).sort((x, y) => Math.round(Math.abs(x.ref.station_ft - st) / 2) - Math.round(Math.abs(y.ref.station_ft - st) / 2) || Number(l.has(y.id)) - Number(l.has(x.id)))[0]
    const whole = `${plural(all.length, 'sign')} on the road; ${l.size} mounted low and ${n} closer to the road than MUTCD advises.`
    if (!a) return { where: 'Whole road', title: `${l.size} signs mounted low`, over: l.size > 0, body: whole, note: LOW_RULE }
    const h = mh(a), bad = l.has(a.id)
    const mate = all.filter(x => x !== a && Math.abs(x.ref.station_ft - a.ref.station_ft) < 1.5)
    return { where: `${sta(a.ref.station_ft)} · ${sideOf(c, a).toLowerCase()} side`, title: `${signName(a)}${h != null ? ` ${h.toFixed(1)} ft up` : ''}`, over: bad,
      body: `${bad ? `Below the ${/P$/.test(a.subclass ?? '') ? 4 : 5}-ft rural minimum. ` : ''}${mate.length ? `On the same post: ${mate.map(m => `${signName(m)}${mh(m) != null ? ` at ${mh(m)!.toFixed(1)} ft` : ''}`).join(', ')}. ` : ''}${whole}`, note: LOW_RULE }
  },
}

const PAINT_RULE = 'Measured: centre line found in the **LiDAR paint** and the **photos**.\nFaded: seen in the photos but **too worn for the LiDAR** to pick out.'
const centre = (c: LayerCtx) => c.markings.filter(m => m.type.startsWith('centre'))
export const markings: Layer = {
  key: 'markings', tool: 'assets', label: 'Markings', classes: [],
  headline: c => { const f = merged(centre(c).filter(noPaint).map(m => [m.ref.station_ft, end(m, 0)] as [number, number])).reduce((s, [a, b]) => s + b - a, 0); return { text: f ? `${Math.round(f).toLocaleString()} ft faded` : 'no fading' } },
  track: (c, y0, h) => <>{centre(c).map(m => <rect key={m.id} x={m.ref.station_ft} width={Math.max(1, end(m, 0) - m.ref.station_ft)} y={y0 + h / 2 - 5} height={10} fill={noPaint(m) ? '#ECECE8' : PAINT}>
    <title>{`${noPaint(m) ? 'Faded' : 'Paint found'} · ${sta(m.ref.station_ft)} to ${sta(end(m, 0))}`}</title></rect>)}</>,
  trackLabel: 'Yellow: centre-line paint found. Pale: faded.',
  places: c => c.decisions.filter(d => d.kind === 'faded-centre'),
  card: (c, st) => {
    const here = centre(c).filter(m => st >= m.ref.station_ft && st <= end(m, 0))
    const f = merged(centre(c).filter(noPaint).map(m => [m.ref.station_ft, end(m, 0)] as [number, number])).reduce((s, [a, b]) => s + b - a, 0)
    return { where: sta(st), title: !here.length ? 'No centre line here' : here.some(noPaint) ? 'Centre line faded here' : 'Centre line painted here',
      body: `Whole road: ${f ? `${Math.round(f).toLocaleString()} ft of centre line faded` : 'no faded centre line'}. Edge lines are drawn from the paint on every tool.`, note: PAINT_RULE }
  },
}

/** a layer that shows one kind of asset: counted, drawn, no standard applied */
const inventory = (key: string, label: string, cls: Asset['class'][], what: string, note: string): Layer => ({
  key, tool: 'assets', label, classes: cls,
  headline: c => ({ text: `${of(c, cls).length}` }),
  track: (c, y0, h) => tickRow(c, y0, h, of(c, cls)),
  trackLabel: `Ticks: every ${what}, east above the line, west below.`,
  places: () => [],
  card: (c, st) => {
    const all = of(c, cls), a = all.filter(x => Math.abs(x.ref.station_ft - st) < 120).sort((x, y) => Math.abs(x.ref.station_ft - st) - Math.abs(y.ref.station_ft - st))[0]
    return { where: a ? `${sta(a.ref.station_ft)} · ${sideOf(c, a).toLowerCase()} side` : 'Whole road', title: `${plural(all.length, what, /(x|s|ch|sh)$/.test(what) ? `${what}es` : undefined)} on the road`,
      body: a ? `Nearest: ${name(a)}${val(a.dims?.offset_from_edge_ft) != null ? `, ${val(a.dims?.offset_from_edge_ft)!.toFixed(1)} ft from the pavement edge` : ''}. Click one on the view for its measures.` : 'Click one on the view for its measures.', note }
  },
})

export const poles = inventory('poles', 'Poles', ['utility_pole', 'light_pole'], 'pole', 'Measured: position, **height**, **lean** and **distance from the edge**, from the LiDAR.\nSee also: poles close to the road are on **Roadside › Objects in it**.')
export const mailboxes = inventory('mailboxes', 'Mailboxes', ['mailbox'], 'mailbox', 'Measured: found in the photos, then **placed and sized in the LiDAR**.')
export const driveways = inventory('driveways', 'Driveways', ['driveway', 'turnout'], 'driveway', 'Measured: driveways and field entrances **found in the photos**; the outline is placed on the LiDAR ground.')
export const guardrail: Layer = {
  key: 'guardrail', tool: 'assets', label: 'Guardrail', missing: 'Guardrail: none found', classes: [],
  track: c => <rect x={0} width={c.length} y={0} height={TRACK.h} fill={TRACK.pale} />, trackLabel: 'None found.', places: () => [],
  card: () => ({ where: 'Whole road', title: 'No guardrail found', body: 'The detector looks for guardrail in every photo and found none on this road. Not field-checked.', note: '' }),
}

export const ASSETS: Layer[] = [signs, markings, poles, mailboxes, driveways, guardrail]
