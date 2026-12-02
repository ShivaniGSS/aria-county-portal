// What the forecast rests on: every input with where it came from, and how far the answer moves when the two weakest
// inputs change. All of it is read from the forecast dataset.
import { useEffect } from 'react'
import { X } from 'lucide-react'
import type { Forecast } from '../../contract'
import { usd } from '../../data/forecast'

const GROUPS: { key: Forecast['inputs'][number]['group']; label: string }[] = [
  { key: 'measured', label: 'Measured on this road' },
  { key: 'borrowed', label: 'Borrowed' },
  { key: 'assumed', label: 'Assumed' },
  { key: 'not_used', label: 'Not used' },
]

export function ForecastBasis({ f, title, road, survey, onClose }: { f: Forecast; title: string; road: string; survey: string; onClose: () => void }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [onClose])
  const last = f.years[f.years.length - 1] ?? f.start_year
  const tenth = f.start_year + 10
  const cases = f.cases ?? []
  return (
    <div className="about" role="dialog" aria-modal="true" aria-labelledby="basis-title" onClick={onClose}>
      <article className="about__panel fc-basis" onClick={e => e.stopPropagation()}>
        <header className="about__head">
          <div>
            <span className="about__sub">{road} · forecast {f.start_year} to {last}</span>
            <h2 id="basis-title">{title}</h2>
          </div>
          <button type="button" className="ecard__x" aria-label="Close" onClick={onClose}><X size={16} aria-hidden="true" /></button>
        </header>
        <p className="about__lede">
          This is a forecast, not a measurement. It starts from the {f.system} ratings of {survey} and ages each tenth-mile at the pace this road has kept since it was paved.
          Costs are {f.price_year} prices per mile.
        </p>
        {GROUPS.map(g => {
          const rows = f.inputs.filter(i => i.group === g.key)
          return rows.length > 0 && (
            <section key={g.key}>
              <h3 className="fc-basis__h">{g.label}</h3>
              <dl className="about__dl">
                {rows.map(i => (
                  <div key={i.label}>
                    <dt>{i.label}</dt>
                    <dd>{i.value}{i.source && <span className="fc-basis__src">{i.source}</span>}{i.firmer && <span className="fc-basis__src">What would firm it up: {i.firmer}</span>}</dd>
                  </div>
                ))}
              </dl>
            </section>
          )
        })}
        {cases.length > 0 && (
          <section>
            <h3 className="fc-basis__h">How far the answer moves</h3>
            <table className="fc-table fc-table--small">
              <thead>
                <tr>
                  <th scope="col">Case</th>
                  <th scope="col">Whole road at 1 to 2 from<small>with no work</small></th>
                  <th scope="col">Cost to restore in {tenth}<small>with no work</small></th>
                  {f.plans.map(p => <th key={p.key} scope="col">{p.label}<small>{f.start_year} to {last}</small></th>)}
                </tr>
              </thead>
              <tbody>
                {cases.map(c => (
                  <tr key={c.label} className={c.shown ? 'is-on' : undefined}>
                    <th scope="row">{c.label}{c.shown && <small>the case the pages show</small>}</th>
                    <td>{c.failed_from ?? `after ${last}`}</td>
                    <td>{c.restore_10yr === undefined ? 'Not estimated' : usd(c.restore_10yr)}</td>
                    {f.plans.map(p => <td key={p.key}>{usd(c.totals[p.key] ?? 0)}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="fc__how">How to read: each row reruns the forecast with a different pace and a different rate of ageing below 4, the two inputs with the least behind them. Costs are in {f.price_year} dollars, not adjusted.</p>
            {f.plans.filter(p => p.caveat).map(p => <p key={p.key} className="fc-basis__note"><b>{p.label}.</b> {p.caveat}</p>)}
          </section>
        )}
      </article>
    </div>
  )
}
