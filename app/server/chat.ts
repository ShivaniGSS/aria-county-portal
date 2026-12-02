// The assistant on the dev and preview servers, mounted at /api/chat (vite.config.ts). The key, the model and the
// limits are in server/core.ts; this file only reads the request and writes the reply. The preview server is public
// through the Cloudflare link, hence the limits.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { chat, Limits, MAX_BODY, UNREAD, type Out } from './core.ts'

export interface ChatOptions { apiKey?: string; dailyCap?: number; effort?: string }

function send(res: ServerResponse, { status, body }: Out) {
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

export function chatHandler(opts: ChatOptions) {
  const core = chat({ apiKey: opts.apiKey, effort: opts.effort })
  const limits = new Limits(opts.dailyCap && opts.dailyCap > 0 ? opts.dailyCap : 600)

  return async (req: IncomingMessage, res: ServerResponse) => {
    const who = String(req.headers['cf-connecting-ip'] ?? String(req.headers['x-forwarded-for'] ?? '').split(',')[0] ?? '') || req.socket.remoteAddress || 'local'
    const early = core.before(req.method) ?? limits.take(who)
    if (early) return send(res, early)
    let body: unknown
    try { body = await read(req) } catch { return send(res, UNREAD) }
    send(res, await core.post(body))
  }
}
