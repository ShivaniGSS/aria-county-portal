// An answer bar folds back to its one line when the engineer clicks elsewhere or presses Escape.
import { useEffect, useRef } from 'react'

export function useFoldOutside(open: boolean, fold: () => void, on = true) {
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!on || !open) return
    const out = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) fold() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') fold() }
    document.addEventListener('mousedown', out)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('mousedown', out); document.removeEventListener('keydown', key) }
  }, [open, fold, on])
  return ref
}
