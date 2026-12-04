// Plan layers: Sight, Passing zones, Intersections, Drainage, Low spots, Overhead, Crashes. Sight distance is drawn on
// the lanes (widths stretched so a lane shows over a quarter-mile); the profile drawer under the plan shows the hill.
import { sta } from '../../data/format'
import type { SightRecord } from '../places'
import { overheadPlaces } from '../places'
import { TRACK } from '../TrackChart'
import { end, INK, place, plural, RED, val, type Draw, type Layer, type LayerCtx } from './types'

const SSD_RULE = 'Standard: AASHTO Green Book 2018: driver\'s eye **3.5 ft**, a **2-ft object** in the lane.\nMeasured: over the LiDAR, **leaf-off** (March 2023).\nDrawn: plan widths **× 4**.'
const lane = (dir?: string) => (dir === 'SB' ? 5 : -5)          // SB runs up-station, in the right-hand lane
const ssd = (c: LayerCtx) => c.sight.filter(r => r.kind === 'ssd_short' && r.verdict === 'short').sort((a, b) => a.ref.station_ft - b.ref.station_ft)
const crestOf = (r: SightRecord) => r.blocker?.ref?.station_ft ?? (r.ref.station_ft + end(r, 0)) / 2
const crests = (c: LayerCtx) => c.geometry.filter(g => g.kind === 'vertical_curve' && g.curve_type === 'crest')
/** short stretches over one hill (within 60 ft of the same crest), both directions */
function hills(c: LayerCtx) {
  const out: SightRecord[][] = []
  for (const r of [...ssd(c)].sort((a, b) => crestOf(a) - crestOf(b))) {
    const g = out.find(h => Math.abs(crestOf(h[0]!) - crestOf(r)) <= 60)
    if (g) g.push(r); else out.push([r])
  }
  return out
}
const sees = (r: SightRecord) => `${r.direction} sees ${val(r.measures?.available_ft) ?? '–'} ft of ${r.required?.ssd_setting ?? '–'}`
const stopNear = (c: LayerCtx, s: number) => c.assets.some(a => a.class === 'sign' && a.subclass === 'R1-1' && Math.abs(a.ref.station_ft - s) <= 250)

export const sight: Layer = {
  key: 'sight', tool: 'plan', label: 'Sight', ky: 4, window: [450, 550],
  headline: c => { const n = ssd(c).length; return { text: n ? `${n} short` : 'none short', over: n > 0 } },
  start: c => { const h = hills(c).filter(g => !stopNear(c, crestOf(g[0]!))).sort((a, b) => b.length - a.length)[0]; return h ? crestOf(h[0]!) : undefined },
  draw: c => {
    const d: Draw = { veil: true, lines: [], labels: [] }
    for (const r of ssd(c)) {
      const o = lane(r.direction)
      d.lines!.push({ pts: [[r.ref.station_ft, o], [end(r, 10), o]], stroke: RED, px: 10, opacity: 0.85, title: sees(r) })
      d.labels!.push({ s: (r.ref.station_ft + end(r, 10)) / 2, o: o * 3.4, text: `${sees(r)}`, tone: 'onred' })
    }
    for (const g of crests(c)) { const m = (g.ref.station_ft + end(g, 0)) / 2; d.lines!.push({ pts: [[m, -12], [m, 12]], stroke: INK, px: 2 }); d.labels!.push({ s: m, o: 15.5, text: `crest ${sta(m)}` }) }
    return d
  },
  track: (c, y0, h) => <><line x1={0} x2={c.length} y1={y0 + h / 2} y2={y0 + h / 2} stroke="#D6D6D0" vectorEffect="non-scaling-stroke" />
    {ssd(c).map(r => <rect key={r.id} x={r.ref.station_ft} width={Math.max(end(r, 10) - r.ref.station_ft, c.length / 500)} y={r.direction === 'NB' ? y0 + 3 : y0 + h / 2 + 2} height={h / 2 - 5} fill={RED}><title>{`${sees(r)} · ${sta(r.ref.station_ft)}`}</title></rect>)}</>,
  trackLabel: 'Red bars: stretches that can’t see far enough to stop at 55 mph. Northbound above, southbound below.',
  places: c => hills(c).map(g => {
    const m = crestOf(g[0]!), dirs = [...new Set(g.map(r => r.direction))]
    return place(`hill-${Math.round(m)}`, 'sight', `Hill at ${sta(m)} hides the road ${dirs.length > 1 ? 'both ways' : dirs[0]}`, m, undefined,
      `${g.map(sees).join('; ')} needed to stop at ${g[0]!.speed_mph ?? 55} mph.${stopNear(c, m) ? ' At a stop sign, where traffic is stopping anyway.' : ''}`, SSD_RULE)
  }),
  items: c => ssd(c).map(r => {
    const b = r.blocker, s = b?.ref?.station_ft, need = r.required?.ssd_setting
    const cause = b?.kind === 'ground' ? (s != null && crests(c).some(g => s >= g.ref.station_ft - 60 && s <= end(g, 0) + 60) ? 'crest vertical curve' : 'ground or bank') : (b?.what ?? 'not recorded')
    return { station_ft: (r.ref.station_ft + end(r, 10)) / 2,
      text: `${sta(r.ref.station_ft)} to ${sta(end(r, 10))} ${r.direction === 'SB' ? 'southbound' : 'northbound'} · ${r.speed_mph ?? 55} mph · ${cause} · provided ${val(r.measures?.available_ft) ?? '–'} ft, needed ${need ?? '–'} ft${((r as { quality?: { flags?: string[] } }).quality?.flags ?? []).includes('stop-approach') ? ' · approaching a stop sign' : ''}` }
  }),
  card: (c, st) => {
    const g = hills(c).find(h => h.some(r => st >= r.ref.station_ft - 150 && st <= end(r, 10) + 150))
    const n = ssd(c).length, nh = hills(c).length
    if (!g) return { where: 'Whole road', title: `${plural(n, 'stretch', 'stretches')} can’t see far enough to stop`, over: n > 0, body: `All behind ${plural(nh, 'crest')}; the ground blocks the view, not trees.`, note: SSD_RULE }
    const m = crestOf(g[0]!), K = crests(c).find(x => m >= x.ref.station_ft - 30 && m <= end(x, 0) + 30)
    return { where: `Crest at ${sta(m)} · ${g.length > 1 ? 'both directions' : g[0]!.direction}`, title: 'Hill hides the road', over: true,
      body: `${g.map(r => `${r.direction === 'SB' ? 'Southbound' : 'Northbound'} sees ${val(r.measures?.available_ft)} ft of the ${r.required?.ssd_setting} needed`).join('; ')} to stop at ${g[0]!.speed_mph ?? 55} mph.${K ? ` The crest's K is ${val(K.measures.K)} against ${K.required?.K_55}.` : ''}`, note: SSD_RULE }
  },
}

const PZ_RULE = 'Standard: MUTCD 11th ed. 3B.03, Table 3B-1: **passing sight distance** for the posted speed.\nMeasured: over the LiDAR, eye and object both **3.5 ft**.'
const pz = (c: LayerCtx) => c.sight.filter(r => r.kind === 'passing_zone').sort((a, b) => a.ref.station_ft - b.ref.station_ft)
export const passing: Layer = {
  key: 'passing', tool: 'plan', label: 'Passing zones', ky: 4, window: [450, 550],
  headline: c => { const n = pz(c).filter(r => r.verdict === 'short').length; return { text: n ? `${n} short` : 'all have the view', over: n > 0 } },
  draw: c => ({ veil: true, lines: pz(c).map(r => ({ pts: [[r.ref.station_ft, lane(r.direction)], [end(r, 10), lane(r.direction)]] as [number, number][], stroke: r.verdict === 'short' ? RED : INK, px: r.verdict === 'short' ? 10 : 4, dash: r.verdict === 'short' ? undefined : '6 4', opacity: 0.85, title: r.finding })),
    labels: pz(c).filter(r => r.verdict === 'short').map(r => ({ s: (r.ref.station_ft + end(r, 10)) / 2, o: lane(r.direction) * 3.4, text: `${r.direction} passing: sees ${val(r.measures?.psd_min_ft)} ft of ${r.required?.psd_setting}`, tone: 'onred' as const })) }),
  track: (c, y0, h) => <><line x1={0} x2={c.length} y1={y0 + h / 2} y2={y0 + h / 2} stroke="#D6D6D0" vectorEffect="non-scaling-stroke" />
    {pz(c).map(r => <rect key={r.id} x={r.ref.station_ft} width={Math.max(end(r, 10) - r.ref.station_ft, c.length / 500)} y={r.direction === 'NB' ? y0 + 3 : y0 + h / 2 + 2} height={h / 2 - 5} fill={r.verdict === 'short' ? RED : TRACK.grey}><title>{r.finding}</title></rect>)}</>,
  trackLabel: 'Red: passing allowed where the view is too short. Grey: no passing painted where the view would allow it. NB above, SB below.',
  places: c => pz(c).map(r => place(r.id.replace(/^.*:/, ''), 'sight', r.verdict === 'short' ? `${r.direction} may pass without the view` : `${r.direction} no-passing with the view to pass`, r.ref.station_ft, end(r, 10), r.finding ?? '', PZ_RULE, undefined, r.verdict === 'short')),
  card: c => {
    const sh = pz(c).filter(r => r.verdict === 'short'), dis = pz(c).filter(r => r.verdict === 'disagrees')
    return { where: 'Whole road · painted zones', title: sh.length ? `${plural(sh.length, 'zone')} too short to pass` : 'Every passing zone has the view', over: sh.length > 0,
      body: `${sh.map(r => r.finding?.split('. ')[0]).join('. ')}${sh.length ? '. ' : ''}${dis.length} no-passing stretches have the view to pass; an engineering study may keep them for crossings or driveways.`, note: PZ_RULE }
  },
}

const ISD_RULE = 'Standard: AASHTO Green Book 2018, 9.5.3: **departure sight triangle** from a stop on the cross street.\nMeasured: over the LiDAR, **leaf-off**.'
const isd = (c: LayerCtx) => c.sight.filter(r => r.kind === 'intersection')
const crossAt = (c: LayerCtx, s: number) => (c.road.cross_streets ?? []).reduce<{ name: string; station_ft: number } | undefined>((b, x) => (!b || Math.abs(x.station_ft - s) < Math.abs(b.station_ft - s) ? x : b), undefined)
const short = (name?: string) => name?.replace(/ (Rd|Road|Trl|Trail)$/, '') ?? 'the crossing'
export const intersections: Layer = {
  key: 'intersections', tool: 'plan', label: 'Intersections', window: [300, 300],
  headline: c => { const n = isd(c).filter(r => r.verdict === 'short').length; return { text: n ? `${n} short` : 'all have the view', over: n > 0 } },
  start: c => isd(c).find(r => r.verdict === 'short')?.ref.station_ft,
  draw: c => ({ dots: (c.road.cross_streets ?? []).map(x => { const bad = isd(c).some(r => r.verdict === 'short' && Math.abs(r.ref.station_ft - x.station_ft) < 60); return { s: x.station_ft, o: 0, r: 16, fill: bad ? RED : INK, shape: 'ring' as const, title: x.name } }),
    labels: (c.road.cross_streets ?? []).map(x => { const r = isd(c).find(q => q.verdict === 'short' && Math.abs(q.ref.station_ft - x.station_ft) < 60); return { s: x.station_ft, o: -26, text: r ? `${short(x.name)}: sees ${val(r.measures?.available_ft)} ft of ${r.required?.isd_setting}` : short(x.name), tone: r ? 'onred' as const : 'ink' as const } }) }),
  track: (c, y0, h) => <>{(c.road.cross_streets ?? []).map(x => { const bad = isd(c).some(r => r.verdict === 'short' && Math.abs(r.ref.station_ft - x.station_ft) < 60); return <ellipse key={x.name} cx={x.station_ft} cy={y0 + h / 2} rx={c.length / 250} ry={6} fill={bad ? RED : TRACK.ink}><title>{x.name}</title></ellipse> })}</>,
  trackLabel: 'Dots: crossings. Red: a view from the stop too short for the speed on Beaverton Rd.',
  places: c => isd(c).filter(r => r.verdict === 'short' || r.verdict === 'not-checked').map(r => {
    const x = crossAt(c, r.ref.station_ft), leg = /isd-[a-z]+-([nsew])-(left|right)/.exec(r.id)
    return place(r.id.replace(/^.*:/, ''), 'sight', r.verdict === 'short' ? `Short view at ${short(x?.name)}` : `${short(x?.name)}: Beaverton stops here`, r.ref.station_ft, undefined,
      r.verdict === 'short' ? `${leg ? `${({ n: 'North', s: 'South', e: 'East', w: 'West' } as Record<string, string>)[leg[1]!]} leg, looking ${leg[2]}: ` : ''}sees ${val(r.measures?.available_ft)} ft of ${r.required?.isd_setting} ft.` : (r.finding ?? '').split('. ')[0] + '.', ISD_RULE, undefined, r.verdict === 'short')
  }),
  card: (c, st) => {
    const x = crossAt(c, st), here = x ? isd(c).filter(r => Math.abs(r.ref.station_ft - x.station_ft) < 60) : []
    const bad = here.filter(r => r.verdict === 'short'), all = isd(c).filter(r => r.verdict === 'short')
    return { where: x ? `${x.name} · ${sta(x.station_ft)}` : 'Whole road', title: bad.length ? `Short view from the ${short(x?.name)} stop` : here.some(r => r.verdict === 'not-checked') ? 'Beaverton stops here' : 'Views from the stops are long enough', over: bad.length > 0,
      body: bad.length ? bad.map(r => `Sees ${val(r.measures?.available_ft)} ft of the ${r.required?.isd_setting} ft needed`).join('; ') + '.' : `Whole road: ${all.length ? `${plural(all.length, 'view')} too short` : 'no view too short'}.`, note: ISD_RULE }
  },
}

const drainVal = (g: unknown) => (typeof g === 'number' ? g : val(g))
const reaches = (c: LayerCtx) => c.drainage.filter(d => d.kind === 'ditch_reach')
export const drainage: Layer = {
  key: 'drainage', tool: 'plan', label: 'Drainage',
  draw: c => ({ labels: reaches(c).flatMap(r => { const g = drainVal(r.grade_pct); return g == null ? [] : [{ s: (r.ref.station_ft + end(r, 0)) / 2, o: (r.ref.offset_ft ?? 0) + ((r.ref.offset_ft ?? 0) < 0 ? -4 : 4), text: `${Math.abs(g).toFixed(1)}%` }] }) }),
  track: (c, y0, h) => {
    const y = (g: number, top: boolean) => { const v = Math.min(Math.abs(g), 3) / 3 * (h / 2 - 1); return top ? y0 + h / 2 - v : y0 + h / 2 + v }
    return <><line x1={0} x2={c.length} y1={y0 + h / 2} y2={y0 + h / 2} stroke="#D6D6D0" vectorEffect="non-scaling-stroke" />
      {reaches(c).map(r => { const g = drainVal(r.grade_pct), top = (r.ref.offset_ft ?? 0) < 0; return g == null ? null : <rect key={r.id} x={r.ref.station_ft} width={end(r, 0) - r.ref.station_ft} y={top ? y(g, true) : y0 + h / 2} height={Math.abs(y(g, top) - (y0 + h / 2))} fill={TRACK.grey}><title>{`${Math.abs(g).toFixed(1)}% · ${sta(r.ref.station_ft)}`}</title></rect> })}</>
  },
  trackLabel: 'Ditch grade by side, 0 to 3% out from the middle line: east up, west down. Arrows on the plan point downhill.',
  places: () => [],
  card: c => ({ where: 'Whole road · both ditches', title: `${reaches(c).length} ditch reaches`, body: 'Each reach runs from a high point to a low point; the plan shows which way the water goes. Low spots where it collects are the next chip.', note: 'Measured: ditch bottoms from the LiDAR sections **every 25 ft**.\nNot in the data: **culverts**.' }),
}

const LOW_RULE = 'Measured: ditch bottom **below the high points** on either side along the ditch (LiDAR, 75-ft running median).\nFlow: **transverse flow**. Culverts are not in the data.'
const lows = (c: LayerCtx) => c.drainage.filter(d => d.kind === 'low_point').sort((a, b) => a.ref.station_ft - b.ref.station_ft)
export const lowSpots: Layer = {
  key: 'lows', tool: 'plan', label: 'Low spots',
  headline: c => ({ text: `${lows(c).length}` }),
  draw: c => ({ dots: lows(c).map(d => ({ s: d.ref.station_ft, o: d.ref.offset_ft ?? 0, r: 7, fill: '#2B7BB9', title: 'Low spot' })),
    labels: lows(c).map(d => ({ s: d.ref.station_ft, o: (d.ref.offset_ft ?? 0) + ((d.ref.offset_ft ?? 0) < 0 ? -6 : 6), text: `${drainVal(d.depth_ft)?.toFixed(1) ?? '–'} ft deep` })) }),
  track: (c, y0, h) => <><line x1={0} x2={c.length} y1={y0 + h / 2} y2={y0 + h / 2} stroke="#D6D6D0" vectorEffect="non-scaling-stroke" />
    {lows(c).map(d => <ellipse key={d.id} cx={d.ref.station_ft} cy={(d.ref.offset_ft ?? 0) < 0 ? y0 + h / 4 : y0 + (3 * h) / 4} rx={c.length / 300} ry={4.5} fill={TRACK.ink}><title>{`${sta(d.ref.station_ft)} · ${drainVal(d.depth_ft)?.toFixed(1)} ft`}</title></ellipse>)}</>,
  trackLabel: 'Dots: ditch low spots, east above the line, west below.',
  places: c => lows(c).map(d => place(d.id.replace(/^.*:/, ''), 'ditch-low', `Low spot, ${drainVal(d.depth_ft)?.toFixed(1) ?? '–'} ft deep`, d.ref.station_ft, undefined,
    `${(d.ref.offset_ft ?? 0) < 0 ? c.names.ditchL : c.names.ditchR} ditch, ${Math.abs(d.ref.offset_ft ?? 0).toFixed(0)} ft from the centre line. Check for a culvert.`, LOW_RULE, undefined, false)),
  card: c => ({ where: 'Whole road · both ditches', title: `${plural(lows(c).length, 'low spot')} in the ditches`, body: 'Each is a place a culvert or outlet should be; the inventory has no culverts to check against.', note: LOW_RULE }),
}

const OH_RULE = 'Standard: AASHTO Green Book 2018: **14 ft** vertical clearance over local and collector roads, for limbs; **15.5 ft** for wires (NESC).\nMeasured: LiDAR points over the travelled way, **leaf-off** (March 2023).'
const oh = (c: LayerCtx) => c.sight.filter(r => r.kind === 'overhead' && r.verdict === 'short')
/** the lowest wire or limb under the clearance, ft */
export const lowestOver = (c: LayerCtx) => { const v = oh(c).map(r => val(r.measures?.clearance_ft)).filter((x): x is number => x != null); return v.length ? Math.min(...v) : undefined }
export const overhead: Layer = {
  key: 'overhead', tool: 'plan', label: 'Overhead',
  headline: c => { const v = lowestOver(c); return { text: v != null ? `lowest ${v.toFixed(1)} ft` : 'clear', over: v != null } },
  start: c => [...oh(c)].sort((a, b) => (val(a.measures?.clearance_ft) ?? 99) - (val(b.measures?.clearance_ft) ?? 99))[0]?.ref.station_ft,
  draw: c => ({ dots: oh(c).map(r => ({ s: r.ref.station_ft, o: r.ref.offset_ft ?? 0, r: 7, fill: RED, title: r.finding })),
    labels: oh(c).map(r => ({ s: r.ref.station_ft, o: (r.ref.offset_ft ?? 0) + 7, text: `${val(r.measures?.clearance_ft)} ft over the road`, tone: 'onred' as const })) }),
  track: (c, y0, h) => <>{oh(c).map(r => <ellipse key={r.id} cx={r.ref.station_ft} cy={y0 + h / 2} rx={c.length / 300} ry={5} fill={RED}><title>{`${val(r.measures?.clearance_ft)} ft · ${sta(r.ref.station_ft)}`}</title></ellipse>)}</>,
  trackLabel: 'Red dots: limbs or wires lower than 14 ft over the road.',
  places: c => overheadPlaces(c.sight).map(({ severity: _s, ...p }) => ({ ...p, rule: OH_RULE })),
  card: c => { const n = oh(c).length; return { where: 'Whole road · over the lanes', title: n ? `${plural(n, 'object')} under 14 ft` : 'Nothing under 14 ft', over: n > 0, body: 'Limbs and wires hanging over the travelled way; leaves in summer will hang lower.', note: OH_RULE } },
}

const CRASH_RULE = 'Source: IDOT crash records (county sheriff\'s department) within **250 ft** of the centre line.\nExact locations: need an **IDOT data request**.'
const crashesOn = (c: LayerCtx) => c.crashes.filter(x => x.assigned_to !== 'cross_street').sort((a, b) => a.ref.station_ft - b.ref.station_ft)
const yrs = (c: LayerCtx) => (c.crashYears?.length ? ` ${Math.min(...c.crashYears)}–${Math.max(...c.crashYears)}` : '')
export const crashes: Layer = {
  key: 'crashes', tool: 'plan', label: 'Crashes',
  headline: c => { const on = crashesOn(c).filter(x => x.assigned_to === 'this_road').length, maybe = crashesOn(c).length - on
    return { text: maybe ? `${on} · ${maybe} at crossings` : `${on}` } },
  draw: c => ({ dots: crashesOn(c).map(x => ({ s: x.ref.station_ft, o: x.ref.offset_ft ?? 0, r: 7, fill: INK, shape: x.assigned_to === 'this_road' ? 'circle' as const : 'ring' as const, title: `${x.date} · ${x.at}` })),
    labels: crashesOn(c).map(x => ({ s: x.ref.station_ft, o: (x.ref.offset_ft ?? 0) - 8, text: `${x.date.slice(0, 4)} · ${String(x.type ?? '').toLowerCase()}` })) }),
  track: (c, y0, h) => <>{crashesOn(c).map(x => <ellipse key={x.id} cx={x.ref.station_ft} cy={y0 + h / 2} rx={c.length / 300} ry={5} fill={x.assigned_to === 'this_road' ? TRACK.ink : '#FFFFFF'} stroke={TRACK.ink} strokeWidth={1.5} vectorEffect="non-scaling-stroke"><title>{`${x.date} · ${x.at}`}</title></ellipse>)}</>,
  trackLabel: 'Filled: on this road. Ring: the record can’t say whether it was on the cross street.',
  places: c => crashesOn(c).map(x => place(x.id.replace(/^.*:/, ''), 'crash', `${x.date.slice(0, 4)} crash at ${short(String(x.at ?? '').replace(/ intersection$/, ''))}`, x.ref.station_ft, undefined,
    `${x.date} · ${String(x.type ?? '')}${x.assigned_to === 'this_road' ? '' : ' · may be on the cross street'}.`, CRASH_RULE, undefined, false)),
  card: c => ({ where: `Whole road · IDOT records${yrs(c)}`, title: `${plural(crashesOn(c).filter(x => x.assigned_to === 'this_road').length, 'crash', 'crashes')} on this road`, body: `${crashesOn(c).filter(x => x.assigned_to !== 'this_road').length} more at crossings may have been on the cross street.${crashesOn(c).every(x => /intersection/i.test(String(x.at ?? ''))) ? ' All at intersections.' : ''}`, note: CRASH_RULE }),
}

export const PLAN: Layer[] = [sight, passing, intersections, drainage, lowSpots, overhead, crashes]
