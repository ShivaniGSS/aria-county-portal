// View state lives in the URL so every view can be shared and reloaded: /road/:roadId?st=1234&sel=<asset id>&look=ahead
import { useCallback } from 'react'
import { useSearchParams } from 'react-router-dom'

export type Look = 'ahead' | 'right' | 'behind' | 'left'
const LOOKS: Look[] = ['ahead', 'right', 'behind', 'left']

export function useView() {
  const [p, setP] = useSearchParams()
  const st = p.get('st') === null ? null : Number(p.get('st'))
  const sel = p.get('sel')
  const look = (LOOKS as string[]).includes(p.get('look') ?? '') ? (p.get('look') as Look) : 'ahead'
  const set = useCallback((patch: { st?: number | null; sel?: string | null; look?: Look }) => {
    setP(prev => {
      const n = new URLSearchParams(prev)
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === undefined) n.delete(k)
        else n.set(k, k === 'st' ? String(Math.round(v as number)) : String(v))
      }
      return n
    }, { replace: true })
  }, [setP])
  return { st: st !== null && Number.isFinite(st) ? st : null, sel, look, set }
}
