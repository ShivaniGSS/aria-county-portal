/// <reference types="vitest/config" />
import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { createReadStream, cpSync, existsSync, statSync } from 'node:fs'
import { extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chatHandler } from './server/chat.ts'

// Built datasets live in ../data (written by the pipeline). Dev serves them at /data; build copies them into dist.
const ROOT = fileURLToPath(new URL('.', import.meta.url))
const DATA = resolve(ROOT, '../data')
const TYPES: Record<string, string> = { '.json': 'application/json', '.jpg': 'image/jpeg', '.png': 'image/png', '.laz': 'application/octet-stream' }

function portalData(): Plugin {
  return {
    name: 'portal-data',
    configureServer(server) {
      server.middlewares.use('/data', (req, res, next) => {
        const rel = normalize(decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/')).replace(/^(\.\.[/\\])+/, '')
        const file = join(DATA, rel)
        if (!file.startsWith(DATA) || !existsSync(file) || !statSync(file).isFile()) return next()
        res.setHeader('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream')
        res.setHeader('Cache-Control', 'no-cache')
        createReadStream(file).pipe(res)
      })
    },
    closeBundle() {
      if (existsSync(DATA)) cpSync(DATA, resolve(ROOT, 'dist/data'), { recursive: true, dereference: true })
    },
  }
}

// The Road page's assistant: /api/chat on the dev and preview servers. The key comes from ANTHROPIC_API_KEY in
// .env.local (never committed, never in the built site); without it the page shows no ask box.
// ARIA_CHAT_ORIGINS names other sites whose pages the preview server may answer ("https://example.github.io", comma
// separated): a published copy of the portal can then ask here, for as long as this machine and its link are up.
function chatApi(): Plugin {
  let handle: ReturnType<typeof chatHandler> = chatHandler({})
  return {
    name: 'aria-chat',
    config(_, { mode }) {
      const env = loadEnv(mode, ROOT, '')
      handle = chatHandler({ apiKey: env.ANTHROPIC_API_KEY, dailyCap: Number(env.ARIA_CHAT_DAILY_CAP), effort: env.ARIA_CHAT_EFFORT })
      const origin = (env.ARIA_CHAT_ORIGINS ?? '').split(',').map(o => o.trim()).filter(Boolean)
      if (origin.length) return { preview: { cors: { origin } } }
    },
    configureServer(server) { server.middlewares.use('/api/chat', (req, res) => void handle(req, res)) },
    configurePreviewServer(server) { server.middlewares.use('/api/chat', (req, res) => void handle(req, res)) },
  }
}

export default defineConfig({
  base: './',
  plugins: [react(), portalData(), chatApi()],
  optimizeDeps: { exclude: ['maplibre-gl'] },
  // a shareable preview through a Cloudflare quick tunnel (cloudflared tunnel --url http://localhost:5182)
  preview: { port: 5182, allowedHosts: ['.trycloudflare.com'] },
  test: { environment: 'jsdom', globals: false, include: ['src/**/*.test.{ts,tsx}'] },
})
