// The assistant behind the published site. A static host serves files only and cannot keep a key, so this Cloudflare
// Worker does what the preview server does (server/chat.ts): it holds the key, lets server/core.ts decide what the
// model is told, and stops at a daily limit. It answers only pages served from ALLOWED_ORIGINS; that keeps other sites
// from using it, not a person who copies the header, which is why the daily limit is lower here. See wrangler.jsonc.
import { DurableObject } from 'cloudflare:workers'
import { chat, Limits, UNREAD, type Chat, type Out } from '../server/core.ts'

interface Env {
  /** a secret: `wrangler secret put ANTHROPIC_API_KEY` */
  ANTHROPIC_API_KEY?: string
  ALLOWED_ORIGINS?: string
  DAILY_CAP?: string
  ARIA_CHAT_EFFORT?: string
  LIMITS: DurableObjectNamespace<ChatLimits>
}

/** calls to the model in a day (UTC) from everyone together, unless DAILY_CAP says otherwise */
const DAILY_CAP = 300
/** a conversation larger than this is refused before it is read */
const MAX_BODY = 600_000

/** the one counter every visitor shares. The day's count is stored, so a restart does not hand out a second day. */
export class ChatLimits extends DurableObject<Env> {
  private limits: Limits
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env)
    this.limits = new Limits(Number(env.DAILY_CAP) > 0 ? Number(env.DAILY_CAP) : DAILY_CAP)
    void ctx.blockConcurrencyWhile(async () => {
      const kept = await ctx.storage.get<{ day: string; used: number }>('count')
      if (kept) { this.limits.day = kept.day; this.limits.used = kept.used }
    })
  }

  async take(who: string): Promise<Out | null> {
    const refused = this.limits.take(who)
    if (!refused) await this.ctx.storage.put('count', { day: this.limits.day, used: this.limits.used })
    return refused
  }
}

let core: Chat | undefined

function reply({ status, body }: Out, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } })
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = request.headers.get('origin') ?? ''
    const allowed = (env.ALLOWED_ORIGINS ?? '').split(',').map(o => o.trim()).filter(Boolean)
    if (!allowed.includes(origin)) return reply({ status: 403, body: { error: 'failed', message: 'This assistant answers only from the portal.' } })
    const cors = { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' }
    if (request.method === 'OPTIONS')
      return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Max-Age': '86400' } })

    core ??= chat({ apiKey: env.ANTHROPIC_API_KEY, effort: env.ARIA_CHAT_EFFORT, stream: false })
    const early = core.before(request.method)
    if (early) return reply(early, cors)
    if (Number(request.headers.get('content-length')) > MAX_BODY) return reply(UNREAD, cors)
    const refused = await env.LIMITS.getByName('all').take(request.headers.get('cf-connecting-ip') ?? 'unknown')
    if (refused) return reply(refused, cors)

    let body: unknown
    try {
      const text = await request.text()
      if (text.length > MAX_BODY) return reply(UNREAD, cors)
      body = JSON.parse(text)
    } catch { return reply(UNREAD, cors) }
    return reply(await core.post(body), cors)
  },
}
