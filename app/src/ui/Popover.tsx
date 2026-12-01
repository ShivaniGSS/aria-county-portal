// A button that opens a small panel under it: click outside or Escape closes it, focus goes back to the button.
// Used where a row of controls is cut down to the few people use most (More layers, Tools).
import { useEffect, useRef, useState, type ReactNode } from 'react'

export function Popover({ label, button, className, panelClass, align = 'left', children }: {
  label: string; button: ReactNode; className?: string; panelClass?: string; align?: 'left' | 'right'
  children: (close: () => void) => ReactNode
}) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const btn = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const out = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); btn.current?.focus() } }
    document.addEventListener('mousedown', out)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('mousedown', out); document.removeEventListener('keydown', key) }
  }, [open])
  return (
    <div className="pop" ref={root}>
      <button ref={btn} type="button" className={className} aria-haspopup="true" aria-expanded={open} aria-label={label} onClick={() => setOpen(o => !o)}>{button}</button>
      {open && <div className={`pop__panel is-${align}${panelClass ? ` ${panelClass}` : ''}`} role="group" aria-label={label}>{children(() => setOpen(false))}</div>}
    </div>
  )
}
