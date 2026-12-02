// The assistant's server side: the only place the API key lives. It fixes the model, the instructions and the tools, so
// a browser can send a conversation but cannot change what the assistant is told. Mounted on the dev and preview
// servers at /api/chat (vite.config.ts). The preview server is public through the Cloudflare link, hence the limits.
import Anthropic from '@anthropic-ai/sdk'
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { z } from 'zod'
import { MAX_TOKENS, MODEL, REVIEW_SYSTEM, SYSTEM, TOOLS } from '../src/bot/spec.ts'

const Review = z.object({ ok: z.boolean(), problems: z.array(z.string()) })
type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
const EFFORTS: readonly string[] = ['low', 'medium', 'high', 'xhigh', 'max']

const MAX_BODY = 2_000_000
const MAX_MESSAGES = 240
const MAX_REVIEW_CHARS = 60_000
const PER_MINUTE = 30

export interface ChatOptions { apiKey?: string; dailyCap?: number; effort?: string }

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

function read(req: IncomingMessage): Promise<unknown> {
  return new Promise((done, fail) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => { size += c.length; if (size > MAX_BODY) { fail(new Error('too large')); req.destroy() } else chunks.push(c) })
    req.on('end', () => { try { done(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch { fail(new Error('not json')) } })
    req.on('error', fail)
  })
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

export function chatHandler(opts: ChatOptions) {
  const client = opts.apiKey ? new Anthropic({ apiKey: opts.apiKey }) : null
  const cap = opts.dailyCap && opts.dailyCap > 0 ? opts.dailyCap : 600
  const effort = (EFFORTS.includes(opts.effort ?? '') ? opts.effort : 'medium') as Effort
  const tools = TOOLS.map(t => ({ ...t })) as unknown as Anthropic.Tool[]
  const recent = new Map<string, number[]>()
  let day = '', used = 0

  return async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method === 'GET') return send(res, 200, { ready: !!client })
    if (req.method !== 'POST') return send(res, 405, { error: 'failed', message: 'Use POST.' })
    if (!client) return send(res, 503, { error: 'setup', message: 'The assistant is not set up on this server.' })

    const who = String(req.headers['cf-connecting-ip'] ?? String(req.headers['x-forwarded-for'] ?? '').split(',')[0] ?? '') || req.socket.remoteAddress || 'local'
    const now = Date.now(), today = new Date(now).toISOString().slice(0, 10)
    if (today !== day) { day = today; used = 0 }
    const mine = (recent.get(who) ?? []).filter(t => now - t < 60_000)
    if (mine.length >= PER_MINUTE) return send(res, 429, { error: 'busy', message: 'Too many questions at once. Try again in a minute.' })
    if (used >= cap) return send(res, 429, { error: 'limit', message: 'The assistant has reached its limit for today. The survey pages are unaffected.' })
    mine.push(now); recent.set(who, mine); used++

    let body: { mode?: unknown; messages?: unknown; question?: unknown; answer?: unknown; facts?: unknown }
    try { body = (await read(req)) as typeof body } catch { return send(res, 400, { error: 'failed', message: 'The request could not be read.' }) }

    try {
      if (body.mode === 'answer') {
        if (!isMessages(body.messages)) return send(res, 400, { error: 'failed', message: 'This conversation is too long. Start a new one.' })
        const message = await client.messages.stream({
          model: MODEL, max_tokens: MAX_TOKENS, tools,
          system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
          output_config: { effort },
          messages: marked(body.messages),
        }).finalMessage()
        log('answer', message.usage)
        return send(res, 200, { content: message.content, stop_reason: message.stop_reason })
      }
      if (body.mode === 'review') {
        const { question, answer, facts } = body
        if (typeof question !== 'string' || typeof answer !== 'string' || typeof facts !== 'string' || question.length + answer.length + facts.length > MAX_REVIEW_CHARS)
          return send(res, 400, { error: 'failed', message: 'The request could not be read.' })
        const message = await client.messages.parse({
          model: MODEL, max_tokens: 4000,
          system: [{ type: 'text', text: REVIEW_SYSTEM, cache_control: { type: 'ephemeral' } }],
          output_config: { effort: 'medium', format: zodOutputFormat(Review) },
          messages: [{ role: 'user', content: `Question:\n${question}\n\nFacts:\n${facts}\n\nAnswer (a line with no id must not state anything about the road):\n${answer}` }],
        })
        log('review', message.usage)
        // no verdict is not a pass: the page then shows the survey lines as written
        if (!message.parsed_output) return send(res, 200, { ok: false, problems: [] })
        return send(res, 200, message.parsed_output)
      }
      return send(res, 400, { error: 'failed', message: 'The request could not be read.' })
    } catch (e) {
      if (e instanceof Anthropic.AuthenticationError) return send(res, 503, { error: 'setup', message: 'The assistant is not set up on this server.' })
      if (e instanceof Anthropic.RateLimitError) return send(res, 429, { error: 'busy', message: 'The assistant is busy. Try again in a minute.' })
      if (e instanceof Anthropic.BadRequestError) { console.error('[chat] bad request:', e.message); return send(res, 400, { error: 'failed', message: 'The assistant could not read this conversation. Start a new one.' }) }
      if (e instanceof Anthropic.APIError) { console.error('[chat] api error:', e.status, e.message); return send(res, 502, { error: 'failed', message: 'The assistant can\'t be reached right now. The survey pages are unaffected.' }) }
      console.error('[chat]', e)
      return send(res, 500, { error: 'failed', message: 'The assistant can\'t be reached right now. The survey pages are unaffected.' })
    }
  }
}

/** token counts only, never the conversation */
function log(mode: string, u: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }) {
  console.log(`[chat] ${mode}: in ${u.input_tokens}, cached ${u.cache_read_input_tokens ?? 0}, written ${u.cache_creation_input_tokens ?? 0}, out ${u.output_tokens}`)
}
