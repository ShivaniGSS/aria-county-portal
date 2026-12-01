// "If we add 3 in here": a small action in the engineer's view that opens a compact card for the section at the
// current station: the edge step after the lift with nothing done, with a Safety Edge, and the shoulder fill it takes.
// Uses the old page's simulator (next/roadside.ts) on the published edge (paint + 0.45 ft) and step, and the county
// limits. RoadPage has no slot for page tools, so this mounts into the engineer's view (#engineer) through a portal.
import { useMemo, useState } from 'react'
import type { Section } from '../../../../contract'
import { sta } from '../../../../data/format'
import type { SideNames } from '../../../../engineer/naming'
import { useView } from '../../../../state/view'
import { checkSections, simulateSide, type SectionCheck } from '../../../roadside'
import type { Standards } from '../../../standards'
import { upperSide } from './Chart'

const fmt = (v: number) => (v >= 10 ? v.toFixed(0) : v.toFixed(1))

export function Simulator({ sections, names, std, station }: { sections?: Section[]; names: SideNames; std: Standards; station: number }) {
  const [open, setOpen] = useState(false)
  const { st } = useView()
  const checks = useMemo(() => (sections ? checkSections(sections, std) : []), [sections, std])
  // the section the Section tool has cut: a stepped cut puts its station (a multiple of 25) in the URL; otherwise the
  // cut is the photo stop's station rounded to 25 ft (as RoadPage does)
  const at = st != null && st % 25 === 0 ? st : Math.round(station / 25) * 25
  const here: SectionCheck | undefined = useMemo(() => (checks.length ? checks.reduce((b, c) => (Math.abs(c.s - at) < Math.abs(b.s - at) ? c : b)) : undefined), [checks, at])
  if (!here) return null

  const lift = std.lift_in
  const up = upperSide(names)
  const order = [up, up === 'L' ? 'R' : 'L'] as const
  const name = (k: 'L' | 'R') => (k === 'L' ? names.ditchL : names.ditchR)
  const ok = (k: 'L' | 'R') => here[k].measured && here[k].paved && here[k].dropoff_in != null
  const none = (k: 'L' | 'R') => simulateSide(here[k], lift, 'none', std)
  const fill = (k: 'L' | 'R') => simulateSide(here[k], lift, 'shoulder', std)

  const card = open ? (
    <div className="rs-sim" role="dialog" aria-label={`Overlay of ${lift} in at ${sta(here.s)}`}>
      <article className="ecard">
        <div className="ecard__head">
          <span className="ecard__sub">Section · {sta(here.s)}</span>
          <h2 className="ecard__title">If we add {lift} in here</h2>
          <button type="button" className="ecard__x" aria-label="Close" onClick={() => setOpen(false)}>×</button>
        </div>
        {!order.some(ok) ? <p className="rs-sim__note">No measured pavement edge at this section (gravel, or no edge lines), so the overlay cannot be worked out here.</p> : (
          <table className="rs-sim__t">
            <thead><tr><th scope="col"><span className="visually-hidden">Edge treatment</span></th>{order.map(k => <th key={k} scope="col">{name(k)}</th>)}</tr></thead>
            <tbody>
              <tr><th scope="row">Edge left as is</th>{order.map(k => {
                if (!ok(k)) return <td key={k} className="is-pending">not measured</td>
                const d = none(k).dropoff_in ?? 0, over = d >= std.dropoff_in
                return <td key={k} className={over ? 'is-alert' : undefined}>{fmt(Math.max(0, d))} in step{over ? `, over ${std.dropoff_in} in` : ''}</td>
              })}</tr>
              <tr><th scope="row">Safety Edge</th>{order.map(k => <td key={k} className={ok(k) ? undefined : 'is-pending'}>{ok(k) ? '30° edge, no step' : 'not measured'}</td>)}</tr>
              <tr><th scope="row">Shoulder brought up</th>{order.map(k => {
                if (!ok(k)) return <td key={k} className="is-pending">not measured</td>
                const r = fill(k), cy = (r.fill_ft2 * 25) / 27
                return <td key={k}>{cy.toFixed(2)} yd³ · {(cy * std.aggregate_t_per_cy).toFixed(1)} t{r.reaches_ditch ? ', reaches the ditch' : ''}</td>
              })}</tr>
            </tbody>
          </table>
        )}
        <p className="rs-sim__note">Fill per 25 ft of road at 1V:{std.fill_ratio}H, {std.aggregate_t_per_cy} t/yd³ (county settings). Step limit {std.dropoff_in} in. Edge at the edge-line paint + 0.45 ft.</p>
      </article>
    </div>
  ) : (
    <button type="button" className="btn rs-sim__open" onClick={() => setOpen(true)}>If we add {lift} in here…</button>
  )
  return card
}
