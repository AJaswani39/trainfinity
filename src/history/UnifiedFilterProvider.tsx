import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { UnifiedFilters, unifiedDefaults } from './unifiedFilters.ts'
import { sameFilters } from './filterState.ts'

export function UnifiedFilterProvider({ children }: { children: ReactNode }) {
  const [filters, setFilters] = useState(unifiedDefaults)
  const apply = useCallback((next: Record<string, string>) => setFilters(current => {
    const merged = { ...current, ...next }
    return sameFilters(current, merged) ? current : merged
  }), [])
  const value = useMemo(() => ({ filters, apply }), [filters, apply])
  return <UnifiedFilters.Provider value={value}>{children}</UnifiedFilters.Provider>
}
