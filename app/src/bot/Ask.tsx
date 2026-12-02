// The assistant on the Road page: a greeting, what ARIA is in two lines, and a box that puts a question to the survey.
// An answer appears only after it has been checked (agent.ts); under it are the places it opens and the survey lines
// it rests on. The conversation stays while the engineer visits the pages an answer opens.
import { useEffect, useRef, useState, type FormEvent } from 'react'
import type { Answer } from './agent'
import { chatFor, ready, useTurns, type Turn } from './client'
import { VIEWER } from './config'
import type { BotData } from './facts'
import '../styles/ask.css'

const STARTERS = ['Where does the road fall short of a standard?', 'What will the pavement cost, and when?', 'Which signs are mounted too low?', 'How do I see the cross-section at a station?']
const LINKS = 8

interface Props {
  roadId: string
  name: string
  /** what the tools read; undefined until every dataset has loaded */
  data: BotData | undefined
  loaded: 'loading' | 'ready' | 'error'
}

export function Ask({ roadId, name, data, loaded }: Props) {
  const chat = chatFor(roadId), turns = useTurns(chat)
  const [there, setThere] = useState<boolean | null>(null)
  const [text, setText] = useState('')
  const last = useRef<HTMLLIElement>(null), box = useRef<HTMLInputElement>(null)
  const busy = turns.at(-1)?.state === 'working', count = turns.length

  useEffect(() => { let live = true; void ready().then(r => live && setThere(r)); return () => { live = false } }, [])
  // a new question moves to the top of the page, with its answer and the box below it
  const first = useRef(true)
  useEffect(() => {
    if (first.current) { first.current = false; return }
    if (count) last.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' })
  }, [count])

  const ask = (q: string) => {
    if (!data || busy || !q.trim()) return
    setText('')
    void chat.ask(q, data)
  }
  const submit = (e: FormEvent) => { e.preventDefault(); ask(text) }
  const on = there === true && loaded !== 'error'

  return (
    <section className="ask" aria-label="Ask ARIA">
      <h1 className="ask__hi">Hi, {VIEWER}.</h1>
      <p className="ask__what">ARIA measures every mile of your county's roads from a survey drive and holds it against the standards: pavement, roadside, sight lines and signs.</p>
      <p className="ask__what">{there === false
        ? 'See what needs work, where, and what the pavement will cost. Open any row to see it on the road.'
        : 'See what needs work, where, and what the pavement will cost. Ask below, or open any row to see it on the road.'}</p>

      {count > 0 && (
        <ol className="ask__thread">
          {turns.map((t, i) => <TurnView key={t.id} turn={t} ref_={i === count - 1 ? last : undefined} />)}
        </ol>
      )}

      {there === true && loaded === 'error' && <p className="ask__error">Part of the survey did not load, so questions are off. Reload the page to try again.</p>}
      {on && (
        <form className="ask__form" onSubmit={submit}>
          <label className="ask__label" htmlFor="ask-box">Ask about {name}</label>
          <input id="ask-box" ref={box} className="ask__box" value={text} onChange={e => setText(e.target.value)} maxLength={500} autoComplete="off"
            placeholder={loaded === 'loading' ? 'Loading the survey…' : count ? 'Ask another question' : `Ask about ${name}`} disabled={loaded === 'loading'} />
          <button className="btn btn--primary ask__go" type="submit" disabled={!data || busy || !text.trim()}>Ask</button>
        </form>
      )}
      {on && count === 0 && (
        <ul className="ask__starters" aria-label="Questions to start with">
          {STARTERS.map(q => <li key={q}><button type="button" className="ask__starter" disabled={!data} onClick={() => ask(q)}>{q}</button></li>)}
        </ul>
      )}
      {on && (
        <p className="ask__note">
          Written by an AI model from the survey's own lines. No answer is shown until its figures match them.
          {count > 0 && <> <button type="button" className="ask__reset" disabled={busy} onClick={() => { chat.reset(); box.current?.focus() }}>Start a new conversation</button></>}
        </p>
      )}
    </section>
  )
}

function TurnView({ turn: t, ref_ }: { turn: Turn; ref_?: React.Ref<HTMLLIElement> }) {
  return (
    <li className="ask__turn" ref={ref_}>
      <h2 className="ask__q">{t.question}</h2>
      {t.state === 'working' && <p className="ask__status" role="status">{t.progress}</p>}
      {t.state === 'error' && <p className="ask__error" role="alert">{t.error}</p>}
      {t.state === 'done' && t.answer && <AnswerView a={t.answer} />}
    </li>
  )
}

function AnswerView({ a }: { a: Answer }) {
  // consecutive list lines become one list
  const blocks: { bullet: boolean; lines: string[] }[] = []
  for (const l of a.lines) {
    const b = blocks.at(-1)
    if (b && b.bullet && l.bullet) b.lines.push(l.text)
    else blocks.push({ bullet: l.bullet, lines: [l.text] })
  }
  // a link to the page the engineer is on opens nothing
  const links = a.links.filter(l => l.href !== window.location.hash).slice(0, LINKS)
  return (
    <>
      <div className="ask__a">
        {blocks.map((b, i) => (b.bullet
          ? <ul key={i}>{b.lines.map((x, j) => <li key={j}>{x}</li>)}</ul>
          : <p key={i}>{b.lines[0]}</p>))}
      </div>
      {links.length > 0 && (
        <p className="ask__links"><span className="ask__open">Open</span>
          {links.map(l => <a key={l.href} className="ask__link" href={l.href}>{l.label}</a>)}
        </p>
      )}
      {!a.verbatim && a.facts.length > 0 && (
        <details className="ask__src">
          <summary>Checked against {a.facts.length} survey line{a.facts.length === 1 ? '' : 's'}</summary>
          <ul>{a.facts.map(f => <li key={f.id}>{f.text}</li>)}</ul>
        </details>
      )}
    </>
  )
}
