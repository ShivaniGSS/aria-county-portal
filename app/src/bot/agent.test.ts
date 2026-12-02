import type { ContentBlock, MessageParam } from '@anthropic-ai/sdk/resources/messages'
import { describe, expect, it } from 'vitest'
import { Conversation, type Reply, type Review, type Transport } from './agent'
import type { BotData } from './facts'
import { HAS_DATA, loadRoad } from './testctx'

const text = (t: string): Reply => ({ content: [{ type: 'text', text: t, citations: null } as unknown as ContentBlock], stop_reason: 'end_turn' })
const call = (name: string, input: unknown = {}, stop = 'tool_use'): Reply => ({ content: [{ type: 'tool_use', id: `t-${name}`, name, input } as unknown as ContentBlock], stop_reason: stop })
const OK: Review = { ok: true, problems: [] }

/** a server that plays back a script: one reply per call for an answer, one verdict per review */
function scripted(replies: (Reply | Error)[], reviews: Review[] = []) {
  const seen: MessageParam[][] = [], reviewed: { question: string; answer: string; facts: string }[] = []
  const transport: Transport = {
    async answer(messages) {
      seen.push(structuredClone(messages))
      const r = replies.shift()
      if (!r) throw new Error('the script ran out of replies')
      if (r instanceof Error) throw r
      return r
    },
    async review(question, answer, facts) {
      reviewed.push({ question, answer, facts })
      return reviews.shift() ?? OK
    },
  }
  return { transport, seen, reviewed }
}
const said = (m: MessageParam | undefined) => (typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content))

describe.runIf(HAS_DATA)('a conversation with the assistant', () => {
  const road = loadRoad('beaverton-rd')
  const data: BotData = { roadId: 'beaverton-rd', ctx: road.ctx, forecast: road.forecast, survey: road.survey, county: 'Boone County', roads: [{ id: 'beaverton-rd', name: road.ctx.road.name }] }
  const RIGHT = 'Beaverton Rd is 4.35 mi long, stations 0+00 to 229+58. [F1]'
  const WRONG = 'Beaverton Rd is 4.53 mi long. [F1]'

  it('reads the survey, checks the answer and returns it with the place it opens', async () => {
    const s = scripted([call('road_overview'), text(RIGHT)]), c = new Conversation('beaverton-rd'), progress: string[] = []
    const a = await c.ask('How long is the road?', data, s.transport, w => progress.push(w))
    expect(a.verbatim).toBe(false)
    expect(a.lines).toEqual([{ text: 'Beaverton Rd is 4.35 mi long, stations 0+00 to 229+58.', ids: ['F1'], bullet: false }])
    expect(a.links.map(l => [l.href, l.label])).toEqual([['#/next/road/beaverton-rd/road', 'Road']])
    expect(a.facts.map(f => f.id)).toEqual(['F1'])
    expect(progress).toEqual(['Reading the road summary…', 'Checking the answer against the survey…'])
    expect(s.reviewed).toHaveLength(1)
    expect(s.reviewed[0]!.facts).toMatch(/^\[F1\] Beaverton Rd is in Boone County\. The survey covers 4\.35 mi/)
    expect(c.messages.map(m => m.role)).toEqual(['user', 'assistant', 'user', 'assistant'])
  })

  it('does not show an answer with a figure that is not in the survey: the model is told and writes it again', async () => {
    const s = scripted([call('road_overview'), text(WRONG), text(RIGHT)]), c = new Conversation('beaverton-rd')
    const a = await c.ask('How long is the road?', data, s.transport)
    expect(a.verbatim).toBe(false)
    expect(a.lines[0]!.text).toContain('4.35 mi')
    expect(said(s.seen[2]!.at(-1))).toContain('Line 1: 4.53 is not in [F1] as written')
    expect(s.reviewed).toHaveLength(1)
  })

  it('does not show an answer the second reading objects to', async () => {
    const s = scripted([call('road_overview'), text(RIGHT), text(RIGHT)], [{ ok: false, problems: ['Line 1 says the road was paved; the fact does not.'] }, OK]), c = new Conversation('beaverton-rd')
    const a = await c.ask('How long is the road?', data, s.transport)
    expect(a.verbatim).toBe(false)
    expect(said(s.seen[2]!.at(-1))).toContain('Line 1 says the road was paved; the fact does not.')
    expect(s.reviewed).toHaveLength(2)
  })

  it('still lets the model answer the second reading after three rewrites for figures', async () => {
    const s = scripted([call('road_overview'), text(WRONG), text(WRONG), text(WRONG), text(RIGHT), text(RIGHT)], [{ ok: false, problems: ['Line 1 calls the road long; the fact does not.'] }, OK]), c = new Conversation('beaverton-rd')
    const a = await c.ask('How long is the road?', data, s.transport)
    expect(a.verbatim).toBe(false)
    expect(s.reviewed).toHaveLength(2)
  })

  it('shows the survey lines word for word when no answer can be confirmed, and keeps the drafts out of the history', async () => {
    const s = scripted([call('road_overview'), text(WRONG), text(WRONG), text(WRONG), text(WRONG), text('Noted.')]), c = new Conversation('beaverton-rd')
    const a = await c.ask('How long is the road?', data, s.transport)
    expect(a.verbatim).toBe(true)
    expect(a.lines[0]!.text).toBe('I could not confirm an answer against the survey, so here is what the survey says, word for word:')
    expect(a.lines[1]).toEqual({ text: c.ledger.get('F1')!.text, ids: ['F1'], bullet: true })
    expect(s.reviewed).toHaveLength(0)
    expect(c.messages).toHaveLength(0)
    await c.ask('And who surveyed it?', data, s.transport)
    expect(said(s.seen.at(-1)![0])).toMatch(/^\(For the engineer's previous question, "How long is the road\?", no answer could be confirmed[\s\S]*\n\nAnd who surveyed it\?$/)
  })

  it('says it cannot answer when nothing was read and nothing can be confirmed', async () => {
    const s = scripted([{ content: [], stop_reason: 'refusal' }]), c = new Conversation('beaverton-rd')
    const a = await c.ask('What is the weather?', data, s.transport)
    expect(a).toEqual({ lines: [{ text: 'I can\'t answer that from the survey data.', ids: [], bullet: false }], links: [], facts: [], verbatim: true })
    expect(c.messages).toHaveLength(0)
  })

  it('leaves the conversation as it was when the server fails', async () => {
    const s = scripted([call('road_overview'), text(RIGHT), call('findings'), new Error('down')]), c = new Conversation('beaverton-rd')
    await c.ask('How long is the road?', data, s.transport)
    const before = structuredClone(c.messages)
    await expect(c.ask('What is past a standard?', data, s.transport)).rejects.toThrow('down')
    expect(c.messages).toEqual(before)
  })

  it('tells the model when a tool call is wrong or was cut off, and carries on', async () => {
    const s = scripted([call('at_station', { station: '999+00' }), call('road_overview', {}, 'max_tokens'), call('road_overview'), text(RIGHT)]), c = new Conversation('beaverton-rd')
    const a = await c.ask('How long is the road?', data, s.transport)
    expect(a.verbatim).toBe(false)
    expect(said(s.seen[1]!.at(-1))).toContain('"is_error":true')
    expect(said(s.seen[1]!.at(-1))).toContain('Stations run 0+00 to 229+58')
    expect(said(s.seen[2]!.at(-1))).toContain('cut off')
  })

  it('accepts a figure the engineer typed in an earlier question, and no other', async () => {
    const s = scripted([text('The survey has nothing at 61+40.'), text('As asked, 61+40.'), text('It is 61+41.'), text('It is 61+41.'), text('It is 61+41.'), text('It is 61+41.')]), c = new Conversation('beaverton-rd')
    expect((await c.ask('Anything at 61+40?', data, s.transport)).verbatim).toBe(false)
    expect((await c.ask('Which station did I ask about?', data, s.transport)).verbatim).toBe(false)
    expect((await c.ask('And the next one?', data, s.transport)).verbatim).toBe(true)
  })
})
