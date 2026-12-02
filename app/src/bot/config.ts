// The two things about the assistant that change per deployment.

/** who the Road page greets. Set VITE_VIEWER_NAME at build time to change it. */
export const VIEWER: string = import.meta.env.VITE_VIEWER_NAME ?? 'Justin'

/** where the assistant's server may answer, tried in this order. The preview and dev servers answer at ./api/chat
 * (vite.config.ts). A static host has nothing there, so the published site also names its Worker (worker/index.ts) in
 * VITE_CHAT_URL at build time. Where neither answers, the Road page shows no ask box. */
export const CHAT_URLS: string[] = ['./api/chat', import.meta.env.VITE_CHAT_URL].filter((u): u is string => !!u)
