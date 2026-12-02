// The assistant's server side, without the server: the only code that calls the model. It fixes the model, the
// instructions and the tools, so a browser can send a conversation but cannot change what the assistant is told.
// Two hosts run it, each holding the API key: the dev and preview servers (server/chat.ts) and the Worker behind the
// published site (worker/index.ts). Both are public, hence the limits.
import Anthropic from '@anthropic-ai/sdk'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import { z } from 'zod'
import { MAX_TOKENS, MODEL, REVIEW_SYSTEM, SYSTEM, TOOLS } from '../src/bot/spec.ts'

const Review = z.object({ ok: z.boolean(), problems: z.array(z.string()) })
type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
const EFFORTS: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max']

export const MAX_BODY = 2_000_000
const MAX_MESSAGES = 240
const MAX_REVIEW_CHARS = 60_000
const PER_MINUTE = 30

/** what a host sends back: a status and a JSON body */
export interface Out { status: number; body: unknown }
const out = (status: number, body: unknown): Out => ({ status, body })
const failed = (status: number, message: string) => out(status, { error: 'failed', message })

export const UNREAD = failed(400, 'The request could not be read.')
const SETUP = out(503, { error: 'setup', message: 'The assistant is not set up on this server.' })
const DOWN = 'The assistant can\'t be reached right now. The survey pages are unaffected.'

/** how many calls one address may make in a minute, and everyone together in a day (UTC) */
export class Limits {
  day = ''
  used = 0
  private recent = new Map<string, number[]>()
  constructor(private cap: number) {}

  /** counts one call; returns what to send back when it is one too many */
  take(who: string, now = Date.now()): Out | null {
    const today = new Date(now).toISOString().slice(0, 10)
    if (today !== this.day) { this.day = today; this.used = 0; this.recent.clear() }
    const mine = (this.recent.get(who) ?? []).filter(t => now - t < 60_000)
    if (mine.length >= PER_MINUTE) return out(429, { error: 'busy', message: 'Too many questions at once. Try again in a minute.' })
    if (this.used >= this.cap) return out(429, { error: 'limit', message: 'The assistant has reached its limit for today. The survey pages are unaffected.' })
    mine.push(now); this.recent.set(who, mine); this.used++
    return null
  }
}

const isMessages = (m: unknown): m is Anthropic.MessageParam[] =>
  Array.isArray(m) && m.length > 0 && m.length <= MAX_MESSAGES && m.every(x => x && typeof x === 'object'
    && ((x as { role?: unknown }).role === 'user' || (x as { role?: unknown }).role === 'assistant')
    && (typeof (x as { content?: unknown }).content === 'string' || Array.isArray((x as { content?: unknown }).content)))

/** the conversation with a cache mark on its last block, so each call rereads the earlier ones from the cache */
function marked(messages: Anthropic.MessageParam[]): Anthropic.MessageParam[] {
  const last = messages[messages.length - 1]!
  if (last.role !== 'user') return messages
  const blocks: Anthropic.ContentBlockParam[] = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : [...last.content]
  const end = blocks[blocks.length - 1]
  if (!end || (end.type !== 'text' && end.type !== 'tool_result')) return messages
  blocks[blocks.length - 1] = { ...end, cache_control: { type: 'ephemeral' } }
  return [...messages.slice(0, -1), { role: 'user', content: blocks }]
}

export interface ChatOptions {
  apiKey?: string
  effort?: string
  /** false reads the whole reply in one piece, which costs a Worker less CPU than following a stream */
  stream?: boolean
}

export interface Chat {
  ready: boolean
  /** the reply to a request that needs no body read (a readiness check, a wrong method, no key); null for a question */
  before(method: string | undefined): Out | null
  /** one call for the page: an answer from the model, or the second reading of an answer */
  post(body: unknown): Promise<Out>
}

export function chat(opts: ChatOptions): Chat {
  const client = opts.apiKey ? new Anthropic({ apiKey: opts.apiKey }) : null
  const effort = (EFFORTS.includes(opts.effort ?? '') ? opts.effort : 'medium') as Effort
  const tools = TOOLS.map(t => ({ ...t })) as unknown as Anthropic.Tool[]

  return {
    ready: !!client,
    before(method) {
      if (method === 'GET') return out(200, { ready: !!client })
      if (method !== 'POST') return failed(405, 'Use POST.')
      return client ? null : SETUP
    },
    async post(raw) {
      if (!client) return SETUP
      if (!raw || typeof raw !== 'object') return UNREAD
      const body = raw as { mode?: unknown; messages?: unknown; question?: unknown; answer?: unknown; facts?: unknown }
      try {
        if (body.mode === 'answer') {
          if (!isMessages(body.messages)) return failed(400, 'This conversation is too long. Start a new one.')
          const params: Anthropic.MessageCreateParamsNonStreaming = {
            model: MODEL, max_tokens: MAX_TOKENS, tools,
            system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
            output_config: { effort },
            messages: marked(body.messages),
          }
          const message = opts.stream === false ? await client.messages.create(params) : await client.messages.stream(params).finalMessage()
          log('answer', message.usage)
          return out(200, { content: message.content, stop_reason: message.stop_reason })
        }
        if (body.mode === 'review') {
          const { question, answer, facts } = body
          if (typeof question !== 'string' || typeof answer !== 'string' || typeof facts !== 'string' || question.length + answer.length + facts.length > MAX_REVIEW_CHARS)
            return UNREAD
          const message = await client.messages.parse({
            model: MODEL, max_tokens: 4000,
            system: [{ type: 'text', text: REVIEW_SYSTEM, cache_control: { type: 'ephemeral' } }],
            output_config: { effort: 'medium', format: zodOutputFormat(Review) },
            messages: [{ role: 'user', content: `Question:\n${question}\n\nFacts:\n${facts}\n\nAnswer (a line with no id must not state anything about the road):\n${answer}` }],
          })
          log('review', message.usage)
          // no verdict is not a pass: the page then shows the survey lines as written
          return out(200, message.parsed_output ?? { ok: false, problems: [] })
        }
        return UNREAD
      } catch (e) {
        if (e instanceof Anthropic.AuthenticationError) return SETUP
        if (e instanceof Anthropic.RateLimitError) return out(429, { error: 'busy', message: 'The assistant is busy. Try again in a minute.' })
        if (e instanceof Anthropic.BadRequestError) { console.error('[chat] bad request:', e.message); return failed(400, 'The assistant could not read this conversation. Start a new one.') }
        if (e instanceof Anthropic.APIError) { console.error('[chat] api error:', e.status, e.message); return failed(502, DOWN) }
        console.error('[chat]', e)
        return failed(500, DOWN)
      }
    },
  }
}

/** token counts only, never the conversation */
function log(mode: string, u: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }) {
  console.log(`[chat] ${mode}: in ${u.input_tokens}, cached ${u.cache_read_input_tokens ?? 0}, written ${u.cache_creation_input_tokens ?? 0}, out ${u.output_tokens}`)
}
