// The only place the app reads data. Today: static files written by the pipeline. Later: the API, same shapes.
import { useEffect, useState } from 'react'
import type { DatasetMap, DatasetName, Manifest } from '../contract'

export const DATA_ROOT: string = (import.meta.env.VITE_DATA_URL as string | undefined) ?? './data/boone-il/'

const cache = new Map<string, Promise<unknown>>()

export function fetchJson<T>(path: string): Promise<T> {
  const url = DATA_ROOT + path
  let p = cache.get(url)
  if (!p) {
    p = fetch(url).then(r => {
      if (!r.ok) throw new Error(`${r.status} ${r.statusText} for ${path}`)
      return r.json()
    })
    p.catch(() => cache.delete(url))
    cache.set(url, p)
  }
  return p as Promise<T>
}

export function dataUrl(path: string): string {
  return DATA_ROOT + path
}

/** loading → ready | absent (no such dataset for this road yet) | error */
export type Load<T> =
  | { status: 'loading' }
  | { status: 'ready'; data: T }
  | { status: 'absent' }
  | { status: 'error'; error: string }

/** several loads as one: loading until every one has finished, error if any failed */
export function settled(...loads: { status: string }[]): 'loading' | 'ready' | 'error' {
  return loads.some(d => d.status === 'error') ? 'error' : loads.some(d => d.status === 'loading') ? 'loading' : 'ready'
}

function usePromise<T>(make: (() => Promise<T | null>) | null, deps: unknown[]): Load<T> {
  const [state, setState] = useState<Load<T>>({ status: 'loading' })
  useEffect(() => {
    if (!make) return
    let live = true
    setState({ status: 'loading' })
    make().then(
      d => live && setState(d === null ? { status: 'absent' } : { status: 'ready', data: d }),
      e => live && setState({ status: 'error', error: String(e?.message ?? e) }),
    )
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)
  return state
}

export function useManifest(): Load<Manifest> {
  return usePromise(() => fetchJson<Manifest>('manifest.json'), [])
}

export function useDataset<N extends DatasetName>(manifest: Load<Manifest>, roadId: string | undefined, name: N): Load<DatasetMap[N]> {
  const entry = manifest.status === 'ready' && roadId
    ? manifest.data.roads.find(r => r.id === roadId)?.datasets[name]
    : undefined
  const ready = manifest.status === 'ready'
  const s = usePromise<DatasetMap[N]>(
    ready ? () => (entry ? fetchJson<DatasetMap[N]>(entry.path) : Promise.resolve(null)) : null,
    [ready, roadId, name, entry?.sha256],
  )
  if (manifest.status === 'error') return manifest
  if (manifest.status === 'loading') return { status: 'loading' }
  return s
}
