// Road: what the survey shows, one line per tool of Explore, each with its answer and its row along the whole road.
// A line opens its tool. Red appears only where a standard is exceeded. Built to the canvas board "Main".
import { useParams } from 'react-router-dom'
import { sta } from '../../data/format'
import { EmptyState } from '../../ui/States'
import { TOOL_LAYERS } from '../layers'
import { foreslope } from '../layers/section'
import { condition, ride } from '../layers/pavement'
import { signs } from '../layers/assets'
import { sight } from '../layers/plan'
import { curvesV } from '../layers/strip'
import { end, flags, painted, plural, side, val, type Layer, type LayerCtx } from '../layers/types'
import { BASE, NextHeader, pageHref } from '../Shell'
import { TrackChart } from '../TrackChart'
import { useLayerCtx } from './Explore'

type Piece = string | { red: string }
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
  return [`${word ? `Mostly ${word}: ` : ''}PASER ${mode} on ${nm} of ${r.length} tenth-miles. `,
    ...(low.length ? [{ red: `PASER 4 or lower on ${low.length}` }, `, at ${runs.map(([a, b]) => `${sta(a)} to ${sta(b)}`).join(' and ')}. `] : []),
    med != null ? `IRI: median ${Math.round(med)} in/mi per 100 ft` : '', ridePlaces ? '; ' : '.', ...(ridePlaces ? [{ red: `${plural(ridePlaces, '100-ft stretch', '100-ft stretches')} over 170` }, '.'] : [])]
}

function sectionLine(c: LayerCtx): Piece[] {
  const sides = c.sections.flatMap(s => (['L', 'R'] as const).map(k => side(s, 'foreslope_ratio', k))).filter((v): v is number => v != null)
  const crit = sides.filter(v => v < 3).length, trav = sides.filter(v => v >= 3 && v < 4).length
  const steps = c.sections.filter(painted).flatMap(s => (['L', 'R'] as const).map(k => side(s, 'edge_dropoff_in', k))).filter((v): v is number => v != null && v >= 2).length
  return [crit ? { red: `${plural(crit, 'foreslope')} steeper than 1:3. ` } : 'No foreslope steeper than 1:3. ', `${plural(trav, 'side')} between 1:3 and 1:4 (traversable, not recoverable). `,
    ...(steps ? [{ red: `${plural(steps, 'painted edge')} step down 2 in or more` }, '.'] : ['No painted edge steps down 2 in.'])]
}

function assetsLine(c: LayerCtx): Piece[] {
  const n = c.assets.filter(a => a.class === 'sign').length, low = c.decisions.filter(d => d.kind === 'sign-low').length
  const close = c.sight.filter(r => r.kind === 'sign_offset' && r.verdict === 'short').length
  return [`${plural(n, 'sign')}. `, ...(low ? [{ red: `${low} mounted low` }, ' (MUTCD 5 ft, plaques 4 ft)'] : ['None mounted low']),
    close ? ` and ${close} closer to the road than MUTCD advises.` : '.', ` ${plural(c.assets.filter(a => a.class === 'utility_pole').length, 'utility pole')}, ${plural(c.assets.filter(a => a.class === 'mailbox').length, 'mailbox', 'mailboxes')}.`]
}

function planLine(c: LayerCtx): Piece[] {
  const ssd = c.sight.filter(r => r.kind === 'ssd_short' && r.verdict === 'short')
  const hills = sight.places(c).length
  const isd = c.sight.filter(r => r.kind === 'intersection' && r.verdict === 'short')
  const cross = (s: number) => (c.road.cross_streets ?? []).reduce<{ name: string; station_ft: number } | undefined>((b, x) => (!b || Math.abs(x.station_ft - s) < Math.abs(b.station_ft - s) ? x : b), undefined)?.name.replace(/ (Rd|Road)$/, '')
  return [...(ssd.length ? [{ red: `${plural(ssd.length, 'stretch', 'stretches')} can’t see far enough to stop` }, ` at 55 mph, all behind ${plural(hills, 'crest')}. `] : ['Every stretch can see far enough to stop. ']),
    ...isd.map(r => { const leg = LEG[/-([nsew])-(left|right)/.exec(r.id)?.[1] ?? '']; return `${cross(r.ref.station_ft)}${leg ? ` ${leg} leg` : ''} sees ${val(r.measures?.available_ft)} ft of ${r.required?.isd_setting}. ` })]
}

function stripLine(c: LayerCtx): Piece[] {
  const vc = c.geometry.filter(g => g.kind === 'vertical_curve'), sh = vc.filter(g => g.curve_type === 'crest' && g.verdict === 'short').length
  const z = c.profile.map(p => p.crown_z_ft).filter((v): v is number => typeof v === 'number')
  return [`${plural(vc.length, 'vertical curve')}; `, sh ? { red: `${sh} crests too short` } : 'no crest too short', sh ? ' for 55 mph. ' : '. ', z.length ? `Elevation ${Math.round(Math.min(...z))} to ${Math.round(Math.max(...z))} ft.` : '']
}

const LINES: { tool: keyof typeof TOOL_LAYERS; label: string; layer: Layer; text: (c: LayerCtx) => Piece[] }[] = [
  { tool: 'pavement', label: 'Pavement', layer: condition, text: pavementLine },
  { tool: 'section', label: 'Section', layer: foreslope, text: sectionLine },
  { tool: 'assets', label: 'Assets', layer: signs, text: assetsLine },
  { tool: 'plan', label: 'Plan', layer: sight, text: planLine },
  { tool: 'strip', label: 'Strip', layer: curvesV, text: stripLine },
]

/** What each layer's red headline means, in the order a county engineer would want to look (safety first), for the
 * "Needs a look" list. A layer past its standard that isn't named here still shows, by its name. */
const WHY: [string, string][] = [
  ['sight', 'Stretches that can’t see far enough to stop at 55 mph'],
  ['intersections', 'Crossings without the view to pull out safely'],
  ['passing', 'Passing zones without the view to pass'],
  ['overhead', 'Wires or limbs over the road (lowest clearance)'],
  ['foreslope', 'Foreslopes steeper than 1:3'],
  ['objects', 'Fixed objects inside the clear zone'],
  ['clear', 'Roadsides with less recovery room than the clear zone (sides)'],
  ['edge', 'Pavement edge steps down 2 in or more'],
  ['horizontal', 'Curves that need a warning sign'],
  ['vertical', 'Crests too short for 55 mph'],
  ['signs', 'Signs mounted lower than MUTCD allows'],
  ['condition', 'Tenth-miles rated PASER 4 or lower'],
  ['ride', '100-ft stretches rougher than IRI 170'],
  ['potholes', 'Open potholes'],
  ['crown', 'Lanes too flat to shed water'],
]

/** the count the sentence talks about: the chip's shorthand ("25 · short 5", "4–7") read for this list */
function count(l: Layer, head: string, c: LayerCtx) {
  if (l.key === 'condition') return String(c.ratings.filter(x => x.system === 'PASER' && typeof x.value === 'number' && x.value <= 4).length)
  const t = head.includes(' · ') ? head.split(' · ').slice(1).join(' · ') : head
  const m = /^(short|low) (\d+)$/.exec(t)
  return m ? `${m[2]} ${m[1]}` : t.replace(/ rough$/, '')
}

interface Look { layer: Layer; tool: string; toolLabel: string; why: string; head: string; href: string }

function needsLook(c: LayerCtx, roadId: string): Look[] {
  const out: Look[] = []
  for (const [tool, layers] of Object.entries(TOOL_LAYERS)) for (const l of layers ?? []) {
    const h = l.missing ? null : l.headline?.(c)
    if (!h?.over) continue
    const ps = l.places(c), p = ps.find(x => x.over) ?? ps[0]
    const q = new URLSearchParams({ tool, layer: l.key })
    if (p) { q.set('st', String(Math.round(p.station_ft))); q.set('dec', p.id) }
    out.push({ layer: l, tool, toolLabel: TOOL_LABEL[tool] ?? tool, why: WHY.find(w => w[0] === l.key)?.[1] ?? l.label, head: count(l, h.text, c), href: `#${BASE}/road/${roadId}/explore?${q}` })
  }
  const rank = (k: string) => { const i = WHY.findIndex(w => w[0] === k); return i < 0 ? WHY.length : i }
  return out.sort((a, b) => rank(a.layer.key) - rank(b.layer.key))
}
const TOOL_LABEL: Record<string, string> = { plan: 'Plan', section: 'Section', strip: 'Strip', pavement: 'Pavement', assets: 'Assets' }

export function RoadSummaryPage() {
  const { roadId } = useParams()
  const { R, ctx } = useLayerCtx(roadId)
  const header = <NextHeader manifest={R.manifest.status === 'ready' ? R.manifest.data : undefined} page="road" />
  if (R.missing) return <div className="app">{header}<EmptyState title="This road has no survey data yet" action={<a href={`#${BASE}/`}>See all roads</a>} /></div>
  if (!ctx) return <div className="app">{header}<main className="sum"><div className="ev__empty">Loading…</div></main></div>
  const L = ctx.length, cross = (ctx.road.cross_streets ?? [])
  const pct = (s: number) => `${(100 * s) / L}%`
  return (
    <div className="app">
      {header}
      <main className="sum">
        <div className="sum__head">
          <h1 className="sum__title">What the survey shows</h1>
          <p className="sum__sub">{ctx.road.name} · {(L / 5280).toFixed(2)} mi{R.survey ? ` · surveyed ${R.survey}` : ''}. Each line opens its tool in Explore. Red appears only where a standard is exceeded.</p>
        </div>
        {(() => { const looks = needsLook(ctx, roadId!); return looks.length > 0 && (
          <section className="sum__card sum__look" aria-labelledby="look-title">
            <h2 className="sum__lookhead" id="look-title">{plural(looks.length, 'thing')} need{looks.length === 1 ? 's' : ''} a look</h2>
            <ol className="sum__looks">
              {looks.map(k => (
                <li key={k.layer.key}><a href={k.href}>
                  <span className="sum__lookwhy">{k.why}</span>
                  <b className="is-over">{k.head}</b>
                  <span className="sum__lookwhere">{k.toolLabel} › {k.layer.label}</span>
                  <span className="sum__lookgo" aria-hidden="true">Open ›</span>
                </a></li>
              ))}
            </ol>
          </section>) })()}
        <section className="sum__card" aria-label="Along the road">
          <div className="sum__row sum__row--axis"><span /><span />
            <div className="sum__axis">
              <span style={{ left: 0 }}>{sta(0)}</span>
              {cross.filter(x => x.station_ft > 40 && x.station_ft < L - 40).map(x => <span key={x.name} style={{ left: pct(x.station_ft) }} className="is-mid">{x.name.replace(/ (Rd|Road|Trl|Trail)$/, '')}</span>)}
              {!cross.some(x => x.station_ft > L - 1500) && <span style={{ right: 0 }}>{sta(L)}</span>}
            </div>
          </div>
          {LINES.map(l => (
            <a key={l.tool} className="sum__row" href={pageHref(roadId!, 'explore', null, l.tool)}>
              <strong className="sum__tool">{l.label}</strong>
              <span className="sum__text">{l.text(ctx).map((p, i) => typeof p === 'string' ? <span key={i}>{p}</span> : <span key={i} className="is-over">{p.red}</span>)}</span>
              <span className="sum__strip"><TrackChart length={L} station={-L} label={l.layer.trackLabel}>{l.layer.track(ctx, 0, 44)}</TrackChart></span>
            </a>
          ))}
          <div className="sum__row sum__row--none">
            <strong className="sum__tool">Not in the data</strong>
            <span className="sum__text">Culverts, guardrail, sign reflectivity and right-of-way. Each tool says where this limits it.</span>
            <span />
          </div>
        </section>
      </main>
    </div>
  )
}
