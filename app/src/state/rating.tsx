// The rating system the viewer reads pavement condition in. One choice for the whole app, remembered per viewer.
import { createContext, useContext, useState, type ReactNode } from 'react'
import type { RatingSystem } from '../contract'

export const RATING_SYSTEMS: { value: RatingSystem; title: string; scale: string; note: string }[] = [
  { value: 'CRS', title: 'CRS', scale: '1 to 9', note: 'IDOT Condition Rating Survey' },
  { value: 'PCI', title: 'PCI', scale: '0 to 100', note: 'ASTM D6433 distress survey' },
  { value: 'PASER', title: 'PASER', scale: '1 to 10', note: 'Visual rating, Wisconsin TIC manual' },
]
const KEY = 'aria.rating'
const Ctx = createContext<{ system: RatingSystem; setSystem: (s: RatingSystem) => void }>({ system: 'CRS', setSystem: () => {} })

function initial(): RatingSystem {
  try {
    const v = localStorage.getItem(KEY)
    if (v === 'PCI' || v === 'PASER' || v === 'CRS') return v
  } catch { /* storage blocked: fall back to the default */ }
  return 'CRS'       // what IDOT and Illinois counties use
}

export function RatingProvider({ children }: { children: ReactNode }) {
  const [system, set] = useState<RatingSystem>(initial)
  const setSystem = (s: RatingSystem) => {
    set(s)
    try { localStorage.setItem(KEY, s) } catch { /* not persisted; still applies for this visit */ }
  }
  return <Ctx.Provider value={{ system, setSystem }}>{children}</Ctx.Provider>
}

export const useRating = () => useContext(Ctx)
