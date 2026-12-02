// The two things about the assistant that change per deployment.

/** who the Road page greets. Set VITE_VIEWER_NAME at build time to change it. */
export const VIEWER: string = import.meta.env.VITE_VIEWER_NAME ?? 'Justin'

/** where the assistant's server answers. The preview and dev servers answer at ./api/chat (vite.config.ts); a static
 * host has nothing there, and the Road page then shows no ask box. */
export const CHAT_URL: string = import.meta.env.VITE_CHAT_URL ?? './api/chat'
