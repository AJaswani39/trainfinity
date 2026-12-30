import { useCallback, useMemo, useState, type ReactNode } from 'react'
import { UnifiedFilters, unifiedDefaults } from './unifiedFilters.ts'
import { sameFilters } from './filterState.ts'

export function UnifiedFilterProvider({ children, filters: controlled, onApply }: {
  children: ReactNode
  filters?: Record<string, string>
  onApply?: (next: Record<string, string>) => void
}) {
  const [local, setLocal] = useState(unifiedDefaults)
  const [reportFilters, setReportFilters] = useState<Record<string, Record<string, string>>>({})
  const filters = controlled ?? local
  const apply = useCallback((next: Record<string, string>) => {
    if (onApply) {
      const merged = { ...filters, ...next }
      if (!sameFilters(filters, merged)) onApply(merged)
    } else setLocal(current => {
      const merged = { ...current, ...next }
      return sameFilters(current, merged) ? current : merged
    })
  }, [filters, onApply])
  const saveReportFilters = useCallback((kind: string, next: Record<string, string>) => {
    setReportFilters(current => sameFilters(current[kind] ?? {}, next) ? current : { ...current, [kind]: next })
  }, [])
  const value = useMemo(() => ({ filters, apply, reportFilters, saveReportFilters }), [filters, apply, reportFilters, saveReportFilters])
  return <UnifiedFilters.Provider value={value}>{children}</UnifiedFilters.Provider>
}
