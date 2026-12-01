import type { CSSProperties, ReactNode } from 'react'

export function EmptyState({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty" role="status">
      <p className="empty__title">{title}</p>
      {children && <p className="empty__text">{children}</p>}
      {action}
    </div>
  )
}

export function Skeleton({ w = '100%', h = 14, style }: { w?: number | string; h?: number | string; style?: CSSProperties }) {
  return <span className="skeleton" aria-hidden="true" style={{ display: 'block', width: w, height: h, ...style }} />
}

export function Chip({ children, tone, dot, ring }: { children: ReactNode; tone?: 'accent' | 'warn'; dot?: string; ring?: boolean }) {
  return (
    <span className={`chip${tone ? ` chip--${tone}` : ''}`}>
      {dot && <span className="chip__dot" style={{ background: dot }} aria-hidden="true" />}
      {ring && <span className="chip__ring" aria-hidden="true" />}
      {children}
    </span>
  )
}
