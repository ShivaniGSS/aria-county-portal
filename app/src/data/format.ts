import type { Measure, Quality } from '../contract'

/** 1234.5 ft -> "12+35" */
export function sta(ft: number): string {
  const r = Math.round(ft)
  const sign = r < 0 ? '−' : ''
  const a = Math.abs(r)
  return `${sign}${Math.floor(a / 100)}+${String(a % 100).padStart(2, '0')}`
}

/** Parses "12+35", "1235" or "1235 ft" into feet; null if not a station. */
export function parseSta(text: string): number | null {
  const t = text.trim().replace(/\s*ft$/i, '')
  const m = t.match(/^(\d+)\+(\d{1,2}(?:\.\d+)?)$/)
  if (m) return Number(m[1]) * 100 + Number(m[2])
  return /^\d+(\.\d+)?$/.test(t) ? Number(t) : null
}

export function miles(ft: number): string {
  return `${(ft / 5280).toFixed(2)} mi`
}

const UNIT: Record<Measure['unit'], string> = { ft: 'ft', in: 'in', sqft: 'sq ft', pct: '%', deg: '°', 'in/mi': 'in/mi', count: '', usd: '' }

export function measure(m: Measure | undefined): string {
  if (!m || m.value === null) return 'Not measured yet'
  if (m.unit === 'usd') return `$${Math.round(m.value).toLocaleString('en-US')}`
  const digits = Math.abs(m.value) >= 100 ? 0 : 1
  const u = UNIT[m.unit]
  const pm = m.uncertainty ? ` ± ${m.uncertainty.value.toFixed(digits)}` : ''
  return `${m.value.toFixed(digits)}${pm}${u ? ' ' + u : ''}`
}

export type Trust = 'confirmed' | 'unreviewed' | 'rejected'

export function trust(q: Quality): Trust {
  if (q.review === 'rejected') return 'rejected'
  return q.review === 'confirmed' || q.review === 'corrected' ? 'confirmed' : 'unreviewed'
}

/** Says who reviewed it, never assumes: a photo check by AI and an engineer's review read differently. */
export function trustLabel(q: Quality): string {
  const by = q.reviewed_by ? ` · ${q.reviewed_by}` : ''
  switch (q.review) {
    case 'confirmed': return `Confirmed${by}`
    case 'corrected': return `Corrected${by}`
    case 'rejected': return `Rejected${by}`
    default: return 'Not yet reviewed'
  }
}

export function positionLabel(q: Quality): string | null {
  return q.position ? `Position ± ${q.position.value.toFixed(q.position.value < 10 ? 1 : 0)} ft` : null
}

export function pct(x: number): string {
  return `${Math.round(x * 100)}%`
}
