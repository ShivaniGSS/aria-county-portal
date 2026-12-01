// A floating card the engineer can drag out of the way by its title bar (double-click the bar to put it back).
// The offset is a CSS translate, so it adds to whatever position and transform the card's own class gives it, and the
// card stays inside the view it floats over.
import { useRef, useState, type PointerEvent, type ReactNode } from 'react'

const HEAD = '.ecard__head, .drawer__head'

export function Movable({ className, children }: { className: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [off, setOff] = useState<[number, number]>([0, 0])
  const onHead = useRef(false)                           // the last press was on the title bar (a captured pointer retargets the double-click)
  const down = (e: PointerEvent<HTMLDivElement>) => {
    const t = e.target as Element
    onHead.current = !!t.closest(HEAD) && !t.closest('button')
    if (e.button !== 0 || !onHead.current) return
    const el = ref.current!, box = el.parentElement!.getBoundingClientRect(), r = el.getBoundingClientRect()
    const x0 = e.clientX, y0 = e.clientY, [ox, oy] = off
    // how far the card may go before an edge leaves the view
    const lim = { l: box.left - r.left, r: box.right - r.right, t: box.top - r.top, b: box.bottom - r.bottom }
    const clamp = (v: number, a: number, b: number) => Math.min(Math.max(v, Math.min(a, 0)), Math.max(b, 0))
    e.preventDefault(); e.stopPropagation()
    el.setPointerCapture(e.pointerId); el.classList.add('is-moving')
    const move = (m: globalThis.PointerEvent) => setOff([ox + clamp(m.clientX - x0, lim.l, lim.r), oy + clamp(m.clientY - y0, lim.t, lim.b)])
    const up = () => { el.classList.remove('is-moving'); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up) }
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up)
  }
  return (
    <div ref={ref} className={`${className} movable`} style={{ translate: `${off[0]}px ${off[1]}px` }} onPointerDown={down}
      onDoubleClick={() => { if (onHead.current) setOff([0, 0]) }}>
      {children}
    </div>
  )
}
