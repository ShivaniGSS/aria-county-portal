import { useEffect, useId, useRef, useState, type ReactNode, type KeyboardEvent } from 'react'
import { Button } from './Button'

export interface MenuOption<V extends string> { value: V; title: string; note?: string; detail?: ReactNode; disabled?: boolean }

interface Props<V extends string> {
  label: string            // accessible name of the control
  button: ReactNode        // what the closed button shows
  options: MenuOption<V>[]
  value: V
  onChange: (v: V) => void
  head?: ReactNode
  foot?: ReactNode
}

/** A single-select listbox behind a button: arrow keys, Enter/Space, Escape, click outside. */
export function Menu<V extends string>({ label, button, options, value, onChange, head, foot }: Props<V>) {
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(() => Math.max(0, options.findIndex(o => o.value === value)))
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const btn = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (!open) return
    list.current?.focus()
    const close = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])

  const pick = (i: number) => {
    const o = options[i]
    if (!o || o.disabled) return
    onChange(o.value)
    setOpen(false)
    btn.current?.focus()
  }
  const onKey = (e: KeyboardEvent) => {
    const step = (d: number) => { e.preventDefault(); setActive(a => (a + d + options.length) % options.length) }
    if (e.key === 'ArrowDown') step(1)
    else if (e.key === 'ArrowUp') step(-1)
    else if (e.key === 'Home') { e.preventDefault(); setActive(0) }
    else if (e.key === 'End') { e.preventDefault(); setActive(options.length - 1) }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(active) }
    else if (e.key === 'Escape' || e.key === 'Tab') { setOpen(false); if (e.key === 'Escape') btn.current?.focus() }
  }

  return (
    <div className="menu" ref={root}>
      <Button ref={btn} aria-haspopup="listbox" aria-expanded={open} aria-label={label}
        onClick={() => { setActive(Math.max(0, options.findIndex(o => o.value === value))); setOpen(o => !o) }}>
        {button}
      </Button>
      {open && (
        <ul className="menu__list" role="listbox" id={id} ref={list} tabIndex={-1} aria-label={label}
          aria-activedescendant={`${id}-${active}`} onKeyDown={onKey}>
          {head && <li role="presentation" className="menu__head">{head}</li>}
          {options.map((o, i) => (
            <li key={o.value} id={`${id}-${i}`} role="option" className="menu__item" aria-selected={o.value === value}
              aria-disabled={o.disabled || undefined} data-active={i === active} onMouseEnter={() => setActive(i)} onClick={() => pick(i)}>
              <span className="menu__title">{o.title}</span>
              {o.detail !== undefined && <span className="menu__value">{o.detail}</span>}
              {o.note && <span className="menu__note">{o.note}</span>}
            </li>
          ))}
          {foot && <li role="presentation" className="menu__foot">{foot}</li>}
        </ul>
      )}
    </div>
  )
}
