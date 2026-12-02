// Layered tools: each tool of the engineer's view (Safety, Roadside, Alignment, Pavement, Assets; keys plan, section, strip) carries a row of layer chips.
// A layer is one check run over the whole road. It draws itself on the view (in station and offset, so the 2D plan and
// the 3D model draw it alike), puts one row on the station track, lists the places worth a look (what "Next" steps
// through) and says its answer on the card. Colours: ink = measured, red only past a standard, pale = not measured.
import type { ReactNode } from 'react'
import type { Asset, Crash, Distress, Marking, ProfilePoint, Rating, RoadRecord, Roughness, Section } from '../../contract'
import type { Decision } from '../../data/decisions'
import type { Overlay } from '../../engineer/EngineerView'
import type { SideNames } from '../../engineer/naming'
import type { SightRecord } from '../places'

export const INK = '#1F1F1F', G1 = '#3D3D3A', G2 = '#6B6B66', G3 = '#B9B9B3', RED = '#B42318', PAINT = '#C99A06', WHITE = '#FFFFFF'

/** What a layer draws on the view, in road coordinates: s = station (ft), o = offset (ft, + right of travel up-station). */
export interface Draw {
  /** wash the roadside (outside the pavement edges) so the pavement reads first; the image underneath is unchanged */
  veil?: boolean
  /** pick: the station of the photo that rated this band (click looks from there; outlined harder while it is the photo shown) */
  bands?: { s0: number; s1: number; o0: number; o1: number; fill: string; opacity?: number; stroke?: string; dash?: string; title?: string; pick?: number }[]
  /** lines along the road; px is the screen width in the plan (the 3D model draws px / 5 ft) */
  lines?: { pts: [number, number][]; stroke: string; px: number; halo?: boolean; dash?: string; opacity?: number; title?: string }[]
  dots?: { s: number; o: number; r: number; fill: string; shape?: 'circle' | 'diamond' | 'ring' | 'box'; title?: string }[]
  /** an arrow across the road from o0 to o1 at station s (which way water runs) */
  arrows?: { s: number; o0: number; o1: number; stroke: string }[]
  labels?: { s: number; o: number; text: string; tone?: 'ink' | 'red' | 'muted' | 'onred'; anchor?: 'start' | 'middle' | 'end' }[]
  /** rows of marks under the road, by station only (where something was seen in a photo window, not where exactly) */
  rail?: { title: string; rows: { label: string; spans: [number, number][]; kind?: 'bar' | 'dot' | 'box' }[] }
}

export interface Geo {
  id: string; kind: string; curve_type?: string; verdict: string; finding?: string; standard?: string; speed_mph?: number
  ref: { station_ft: number; station_end_ft?: number }
  measures: Record<string, { value?: number | null } | undefined>; required?: Record<string, number>
  quality?: { flags?: string[] }
}
export interface Drain {
  id: string; kind: string; ref: { station_ft: number; station_end_ft?: number; offset_ft?: number; side?: string }
  grade_pct?: { value?: number | null } | number | null; flow_direction?: string; depth_ft?: { value?: number | null } | null
}

/** Everything the layers read, loaded once by the Explore page. */
export interface LayerCtx {
  road: RoadRecord; length: number
  sections: Section[]; roughness: Roughness[]; markings: Marking[]; profile: ProfilePoint[]; assets: Asset[]
  distresses: Distress[]; ratings: Rating[]; sight: SightRecord[]; geometry: Geo[]; drainage: Drain[]; crashes: Crash[]
  decisions: Decision[]; names: SideNames; surface: { from_ft: number; to_ft: number; type: string }[]
  /** the years of IDOT crash records searched */
  crashYears?: number[]
  /** the distresses file's validation rows (how each check scored, what it covered) */
  distressChecks?: { metric: string; value: number; reference: string; scope?: string }[]
}

/** One row on the station track, drawn in station units on x and y0..y0+h px (TrackChart). */
export type TrackRow = (c: LayerCtx, y0: number, h: number) => ReactNode

/** one line of a card's list; clicking it moves to its station */
export interface Item { station_ft: number; text: string }

export interface LayerCard {
  where: string
  title: string
  /** what each colour on the layer stands for, shown as swatches under the body */
  legend?: { color: string; label: string }[]
  /** the title is red: something on this layer is past its standard */
  over?: boolean
  body: string
  note: string
}

export interface Layer {
  key: string
  tool: Overlay
  label: string
  /** the chip's headline number; red when it counts things past a standard */
  headline?: (c: LayerCtx) => { text: string; over?: boolean } | null
  /** the layer can't be shown (not in the data): the chip is drawn dashed with this text and can't be picked */
  missing?: string
  draw?: (c: LayerCtx) => Draw
  track: TrackRow
  /** under the track: what the row shows */
  trackLabel: string
  places: (c: LayerCtx) => Decision[]
  /** the card at the station you are at */
  card: (c: LayerCtx, st: number) => LayerCard
  /** the card's numbered list, one line per thing past the standard (the Road page's figure opens the card on it) */
  items?: (c: LayerCtx) => Item[]
  /** opening this layer goes here when the URL gives no station */
  start?: (c: LayerCtx) => number | undefined
  /** asset classes shown on the view with this layer (Assets tool); undefined = the tool's default */
  classes?: Asset['class'][]
  /** the plan stretches offsets this many times (sight distance needs the length of the road and the width of a lane) */
  ky?: number
  /** feet of road either side of the station in the plan */
  window?: [number, number]
  /** what Next steps to (default: place) */
  noun?: string
}

/** The places of a layer, numbered along the road. */
export const place = (id: string, kind: Decision['kind'], title: string, s0: number, s1: number | undefined, detail: string, rule: string, asset?: string, over = true): Decision =>
  ({ id: `place-${id}`, kind, title, station_ft: s0, station_end_ft: s1, detail, rule, audience: 'portal', asset, over })

export const val = (m: unknown): number | undefined => {
  const v = m && typeof m === 'object' ? (m as { value?: unknown }).value : m
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}
export const side = (rec: unknown, field: string, k: 'L' | 'R'): number | undefined => val(((rec as Record<string, Record<string, unknown> | undefined>)[field] ?? {})[k])
export const flags = (r: { quality?: { flags?: string[] } }) => r.quality?.flags ?? []
/** a section where the pavement edge was placed from the edge-line paint (not at junctions or on gravel) */
export const painted = (s: Section) => !flags(s).some(f => f.startsWith('unpaved') || f === 'edge-no-paint' || f === 'edges-assumed')
export const end = (r: { ref: { station_ft: number; station_end_ft?: number } }, len: number) => r.ref.station_end_ft ?? r.ref.station_ft + len
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`
/** ranges of station joined where they touch */
export function merged(items: [number, number][]): [number, number][] {
  const out: [number, number][] = []
  for (const [a, b] of [...items].sort((x, y) => x[0] - y[0])) {
    const l = out[out.length - 1]
    if (l && a <= l[1] + 1) l[1] = Math.max(l[1], b); else out.push([a, b])
  }
  return out
}
