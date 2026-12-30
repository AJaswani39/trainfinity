import { createContext, useContext, useMemo, useState } from 'react'
import { clearReportModeFilters, projectReportFilters, sameFilters, sharedFilterKeys } from './filterState.ts'

export { unifiedDefaults } from './filterState.ts'
export const UnifiedFilters = createContext<{ filters: Record<string, string>; apply: (next: Record<string, string>) => void; reportFilters: Record<string, Record<string, string>>; saveReportFilters: (kind: string, next: Record<string, string>) => void } | null>(null)

/** Keep report-specific controls local; share only parameters supported by that report. */
export function useReportFilters(initial: Record<string, string>, kind: string) {
  const shared = useContext(UnifiedFilters)
  const [local, setLocal] = useState(() => ({ ...initial, ...shared?.reportFilters[kind] }))
  const sharedFilters = shared?.filters
  if (sharedFilters && local.mode !== sharedFilters.mode) setLocal(clearReportModeFilters(local, initial, sharedFilters.mode))
  const applied = useMemo(() => projectReportFilters(local, initial, sharedFilters, kind), [local, sharedFilters, initial, kind])
  function apply(next: Record<string, string>) {
    setLocal(current => sameFilters(current, next) ? current : next)
    if (!shared) return
    shared.saveReportFilters(kind, next)
    const patch: Record<string, string> = {}
    for (const key of sharedFilterKeys) if (key in initial) patch[key] = next[key]
    if (next.mode !== applied.mode) { patch.line = ''; patch.station = ''; patch.direction = '' }
    if (next.from || next.to) patch.latestServiceDay = ''
    if (kind === 'trends') patch.timeOfDay = next.timeOfDay
    if (kind === 'reliability') patch.reliabilityHour = next.timeOfDay
    shared.apply(patch)
  }
  return [applied, apply] as const
}
