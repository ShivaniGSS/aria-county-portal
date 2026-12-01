/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { createReadStream, cpSync, existsSync, statSync } from 'node:fs'
import { extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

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

export default defineConfig({
  base: './',
  plugins: [react(), portalData()],
  optimizeDeps: { exclude: ['maplibre-gl'] },
  // a shareable preview through a Cloudflare quick tunnel (cloudflared tunnel --url http://localhost:5182)
  preview: { port: 5182, allowedHosts: ['.trycloudflare.com'] },
  test: { environment: 'jsdom', globals: false, include: ['src/**/*.test.{ts,tsx}'] },
})
