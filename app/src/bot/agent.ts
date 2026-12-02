// One conversation with the assistant. The model chooses which survey lines to read (facts.ts runs the tools here, in
// the page, on the data the page has drawn) and writes an answer that cites them. Nothing is returned until the answer
// has passed the program check (verify.ts) and a second reading for meaning. If it cannot pass, the engineer gets the
// survey lines themselves, word for word, and never an unchecked sentence.
import type { ContentBlock, MessageParam, ToolResultBlockParam } from '@anthropic-ai/sdk/resources/messages'
import { Ledger, runTool, toolWords, type BotData, type Fact } from './facts'
import { MAX_CALLS } from './spec'
import { verify, type Line } from './verify'

export interface Reply { content: ContentBlock[]; stop_reason: string | null }
export interface Review { ok: boolean; problems: string[] }
/** the two calls the server makes for the page; tests script them */
export interface Transport {
  answer(messages: MessageParam[]): Promise<Reply>
  review(question: string, answer: string, facts: string): Promise<Review>
}

export interface Answer {
  lines: Line[]
  /** the cited survey lines that open a place, in the order cited */
  links: Fact[]
  /** every survey line the answer rests on */
  facts: Fact[]
  /** true when the answer could not be confirmed and the survey lines are shown as written */
  verbatim: boolean
}

/** rewrites allowed after the program check finds a figure it cannot confirm, and after the second reading objects */
const FIXES = 2
const OBJECTIONS = 2
const SHOWN_VERBATIM = 8
const REVIEW_FACTS = 60

const again = (problems: string[]) => `That answer was not shown to the engineer. A check against the survey facts found:
${problems.map(p => `- ${p}`).join('\n')}
Write the whole answer again with these fixed. State only what the facts say and copy their figures as written; where the facts do not support a statement, leave it out or say the survey does not show it. You may call tools again if you need another fact.`

export class Conversation {
  readonly messages: MessageParam[] = []
  readonly ledger: Ledger
  private said: string[] = []
  private note = ''
  constructor(roadId: string) { this.ledger = new Ledger(roadId) }

  async ask(question: string, data: BotData, transport: Transport, onProgress: (words: string) => void = () => {}): Promise<Answer> {
    const mark = this.messages.length, seen: Fact[] = []
    let lastCited: string[] = []
    this.said.push(question)
    this.messages.push({ role: 'user', content: this.note ? `${this.note}\n\n${question}` : question })
    try {
      let fixes = 0, objections = 0
      for (let call = 0; call < MAX_CALLS; call++) {
        const res = await transport.answer(this.messages)
        if (res.stop_reason === 'refusal' || !res.content.length) break
        this.messages.push({ role: 'assistant', content: res.content })
        const cut = res.stop_reason === 'max_tokens'
        const uses = res.content.filter(b => b.type === 'tool_use')
        if (uses.length) {
          const results: ToolResultBlockParam[] = uses.map(u => {
            if (cut) return { type: 'tool_result', tool_use_id: u.id, content: 'Your reply was cut off before this call was complete. Make the call again.', is_error: true }
            onProgress(`${toolWords(u.name, u.input)}…`)
            const r = runTool(u.name, u.input, data, this.ledger)
            for (const f of r.facts) if (!seen.includes(f)) seen.push(f)
            return { type: 'tool_result', tool_use_id: u.id, content: r.text, ...(r.is_error ? { is_error: true } : {}) }
          })
          this.messages.push({ role: 'user', content: results })
          continue
        }
        let problems: string[], objected = false
        const text = res.content.flatMap(b => (b.type === 'text' ? [b.text] : [])).join('\n').trim()
        if (cut) problems = ['The answer was cut off. Make it shorter.']
        else {
          onProgress('Checking the answer against the survey…')
          const checked = verify(text, id => this.ledger.get(id), this.said.join('\n'))
          lastCited = checked.cited
          problems = checked.problems
          if (checked.ok) {
            const facts = checked.cited.flatMap(id => this.ledger.get(id) ?? [])
            const shown = (facts.length ? facts : seen.slice(0, REVIEW_FACTS)).map(f => `[${f.id}] ${f.text}`).join('\n')
            const review = await transport.review(question, text, `${shown || '(no facts were read)'}\n(The road is ${data.ctx.road.name}, ${data.county}.)`)
            if (review.ok) {
              this.note = ''
              return { lines: checked.lines, links: links([...checked.lines.flatMap(l => l.ids.flatMap(id => this.ledger.get(id) ?? []).find(f => f.href) ?? []), ...facts]), facts, verbatim: false }
            }
            problems = review.problems.length ? review.problems : ['The answer says something the cited facts do not support.']
            objected = true
          }
        }
        if (objected ? objections++ >= OBJECTIONS : fixes++ >= FIXES) break
        this.messages.push({ role: 'user', content: again(problems) })
      }
    } catch (e) {
      this.messages.length = mark
      this.said.pop()
      throw e
    }
    // Not confirmed. Drop the drafts from the history and show the survey's own lines.
    this.messages.length = mark
    const cited = lastCited.flatMap(id => this.ledger.get(id) ?? [])
    const facts = (cited.length ? cited : seen).slice(0, SHOWN_VERBATIM)
    if (!facts.length) {
      this.note = `(The engineer's previous question, "${question}", got the reply that it cannot be answered from the survey data.)`
      return { lines: [{ text: 'I can\'t answer that from the survey data.', ids: [], bullet: false }], links: [], facts: [], verbatim: true }
    }
    this.note = `(For the engineer's previous question, "${question}", no answer could be confirmed, so these survey lines were shown as written:\n${facts.map(f => `[${f.id}] ${f.text}`).join('\n')})`
    return {
      lines: [{ text: 'I could not confirm an answer against the survey, so here is what the survey says, word for word:', ids: [], bullet: false },
        ...facts.map(f => ({ text: f.text, ids: [f.id], bullet: true }))],
      links: links(facts), facts, verbatim: true,
    }
  }
}

/** one link per place: an answer passes the first place of each of its lines, then the rest in the order cited */
function links(facts: Fact[]): Fact[] {
  const seen = new Set<string>()
  return facts.filter(f => f.href && !seen.has(f.href) && seen.add(f.href))
}
