// The page's side of the assistant: the two calls to the server (server/core.ts), and the conversation each road keeps
// while the engineer moves between pages.
import { useSyncExternalStore } from 'react'
import { Conversation, type Answer, type Reply, type Review, type Transport } from './agent'
import { CHAT_URLS } from './config'
import type { BotData } from './facts'

const DOWN = 'The assistant can\'t be reached right now. The survey pages are unaffected.'
const FAILED = 'That question could not be answered just now. The survey pages are unaffected.'
/** a failure whose words are written for the engineer */
class Unreachable extends Error {}

let found: Promise<string | null> | undefined
/** the first server that says it is ready. A static copy of the portal with no Worker behind it has none. */
function where(): Promise<string | null> {
  return found ??= (async () => {
    for (const url of CHAT_URLS) {
      const there = await fetch(url).then(r => (r.ok ? r.json() : null)).then(j => (j as { ready?: unknown } | null)?.ready === true).catch(() => false)
      if (there) return url
    }
    return null
  })()
}
/** whether a server is there to answer */
export const ready = (): Promise<boolean> => where().then(url => url !== null)

async function post<T>(body: unknown, has: (json: unknown) => boolean): Promise<T> {
  const url = await where()
  if (!url) throw new Unreachable(DOWN)
  let res: Response
  try { res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) } catch { throw new Unreachable(DOWN) }
  const json = await res.json().catch(() => null) as { message?: unknown } | null
  if (!res.ok || !has(json)) throw new Unreachable(typeof json?.message === 'string' ? json.message : DOWN)
  return json as T
}

export const server: Transport = {
  answer: messages => post<Reply>({ mode: 'answer', messages }, j => Array.isArray((j as Reply | null)?.content)),
  review: (question, answer, facts) => post<Review>({ mode: 'review', question, answer, facts }, j => typeof (j as Review | null)?.ok === 'boolean' && Array.isArray((j as Review).problems)),
}

export interface Turn { id: number; question: string; state: 'working' | 'done' | 'error'; progress: string; answer?: Answer; error?: string }

/** past this many messages the model starts a fresh history, so a long sitting stays quick; the page keeps every turn */
const LONG = 80

export class Chat {
  private turns: Turn[] = []
  private convo: Conversation
  private subs = new Set<() => void>()
  private n = 0
  constructor(private roadId: string, private via: Transport = server) { this.convo = new Conversation(roadId) }

  subscribe = (f: () => void) => { this.subs.add(f); return () => { this.subs.delete(f) } }
  snapshot = () => this.turns
  get busy() { return this.turns.at(-1)?.state === 'working' }

  private set(turns: Turn[]) { this.turns = turns; this.subs.forEach(f => f()) }
  private patch(id: number, p: Partial<Turn>) { this.set(this.turns.map(t => (t.id === id ? { ...t, ...p } : t))) }

  async ask(question: string, data: BotData): Promise<void> {
    const q = question.trim()
    if (!q || this.busy) return
    if (this.convo.messages.length > LONG) this.convo = new Conversation(this.roadId)
    const id = ++this.n, convo = this.convo
    this.set([...this.turns, { id, question: q, state: 'working', progress: 'Reading the survey…' }])
    try {
      const answer = await convo.ask(q, data, this.via, progress => this.patch(id, { progress }))
      this.patch(id, { state: 'done', answer })
    } catch (e) {
      this.patch(id, { state: 'error', error: e instanceof Unreachable ? e.message : FAILED })
    }
  }

  /** a new conversation. Not while a question is being answered. */
  reset() {
    if (this.busy) return
    this.convo = new Conversation(this.roadId)
    this.set([])
  }
}

const chats = new Map<string, Chat>()
export function chatFor(roadId: string): Chat {
  let c = chats.get(roadId)
  if (!c) { c = new Chat(roadId); chats.set(roadId, c) }
  return c
}

export function useTurns(chat: Chat): Turn[] {
  return useSyncExternalStore(chat.subscribe, chat.snapshot)
}
