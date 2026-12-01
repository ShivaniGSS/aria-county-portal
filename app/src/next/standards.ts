// County standards: every limit a check uses, with where the default comes from. Saved in this browser until accounts exist.
import { useCallback, useEffect, useState } from 'react'

export interface Standards {
  /** edge drop-off at or above this is flagged (in) */
  dropoff_in: number
  /** foreslopes steeper than 1V:nH are flagged as critical (not traversable) */
  critical_ratio: number
  /** 1V:nH and flatter is recoverable */
  recoverable_ratio: number
  /** the steepest class: steeper than 1V:nH */
  steep_ratio: number
  /** algebraic difference between lane and shoulder cross slope (%) */
  rollover_pct: number
  /** shoulder narrower than this is flagged (ft); 0 = not checked */
  shoulder_min_ft: number
  /** overlay simulator: default lift (in) */
  lift_in: number
  /** overlay simulator: slope of new shoulder fill, 1V:nH */
  fill_ratio: number
  /** overlay simulator: compacted aggregate, tons per cubic yard */
  aggregate_t_per_cy: number
}

export const DEFAULTS: Standards = {
  dropoff_in: 2, critical_ratio: 3, recoverable_ratio: 4, steep_ratio: 1, rollover_pct: 8, shoulder_min_ft: 0,
  lift_in: 3, fill_ratio: 3, aggregate_t_per_cy: 1.9,
}

export const FIELDS: { key: keyof Standards; label: string; unit: string; source: string; step: number; group: 'Roadside' | 'Overlay simulator' }[] = [
  { key: 'dropoff_in', label: 'Edge drop-off limit', unit: 'in', step: 0.25, group: 'Roadside', source: 'Typical national value: FHWA treats drop-offs over 2 in as a concern' },
  { key: 'recoverable_ratio', label: 'Recoverable foreslope, 1V : nH or flatter', unit: 'H', step: 0.5, group: 'Roadside', source: 'AASHTO Roadside Design Guide: 1V:4H and flatter is recoverable' },
  { key: 'critical_ratio', label: 'Critical foreslope, steeper than 1V : nH', unit: 'H', step: 0.5, group: 'Roadside', source: 'AASHTO Roadside Design Guide: steeper than 1V:3H is critical' },
  { key: 'steep_ratio', label: 'Steepest flag, steeper than 1V : nH', unit: 'H', step: 0.25, group: 'Roadside', source: 'County request: highlight slopes steeper than 1:1' },
  { key: 'rollover_pct', label: 'Rollover limit (lane to shoulder)', unit: '%', step: 0.5, group: 'Roadside', source: 'AASHTO Green Book: no more than 8% difference' },
  { key: 'shoulder_min_ft', label: 'Minimum shoulder width (0 = not checked)', unit: 'ft', step: 0.5, group: 'Roadside', source: 'Set to the county standard' },
  { key: 'lift_in', label: 'Default overlay lift', unit: 'in', step: 0.5, group: 'Overlay simulator', source: 'County practice' },
  { key: 'fill_ratio', label: 'New shoulder fill slope, 1V : nH', unit: 'H', step: 0.5, group: 'Overlay simulator', source: 'Assumed; set to the county detail' },
  { key: 'aggregate_t_per_cy', label: 'Shoulder aggregate', unit: 't/yd³', step: 0.05, group: 'Overlay simulator', source: 'Assumed compacted unit weight; set to the county supplier value' },
]

const KEY = 'aria.standards.v1'
const read = (): Standards => {
  try { return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Standards>) } } catch { return DEFAULTS }
}

export function useStandards() {
  const [s, setS] = useState<Standards>(read)
  useEffect(() => {
    const on = (e: StorageEvent) => { if (e.key === KEY) setS(read()) }
    window.addEventListener('storage', on)
    return () => window.removeEventListener('storage', on)
  }, [])
  const set = useCallback((patch: Partial<Standards> | null) => {
    setS(prev => {
      const n = patch === null ? DEFAULTS : { ...prev, ...patch }
      try { if (patch === null) localStorage.removeItem(KEY); else localStorage.setItem(KEY, JSON.stringify(n)) } catch { /* private window: this visit only */ }
      return n
    })
  }, [])
  const changed = (k: keyof Standards) => s[k] !== DEFAULTS[k]
  return { s, set, changed }
}
