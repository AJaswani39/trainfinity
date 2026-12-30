export const unifiedDefaults: Record<string, string> = { mode: 'rail', line: '', direction: '', station: '', from: '', to: '', latestServiceDay: '1', timeOfDay: '', reliabilityHour: '' }
export type ReportFilters = Record<string, string>
export const sharedFilterKeys = ['mode', 'line', 'direction', 'station', 'from', 'to', 'latestServiceDay'] as const
const modeSpecificKeys = ['destination', 'transferStation', 'incomingRoute', 'connectingRoute', 'transferMode']

export function sameFilters(first: ReportFilters, second: ReportFilters) {
  const keys = new Set([...Object.keys(first), ...Object.keys(second)])
  return [...keys].every(key => (first[key] ?? '') === (second[key] ?? ''))
}

export function trendRangeError(filters: ReportFilters) {
  if (!!filters.from !== !!filters.to) return 'Trends requires both start and end dates. Other reports still use the selected open-ended range.'
  if (filters.from && filters.to && (Date.parse(filters.to) - Date.parse(filters.from)) / 86_400_000 + 1 > 90) {
    return 'Trends supports at most 90 service days. Other reports still use the selected date range.'
  }
}

export function clearReportModeFilters(local: ReportFilters, initial: ReportFilters, mode: string): ReportFilters {
  if (local.mode === mode) return local
  const next: ReportFilters = { ...local, mode, line: '', station: '', direction: '' }
  for (const key of modeSpecificKeys) if (key in initial) next[key] = initial[key]
  return next
}

export function projectReportFilters(local: ReportFilters, initial: ReportFilters, shared: ReportFilters | undefined, kind: string) {
  if (!shared) return local
  const applied = { ...clearReportModeFilters(local, initial, shared.mode) }
  for (const key of sharedFilterKeys) if (key in initial) applied[key] = shared[key]
  // The endpoints use different time semantics; never substitute one for the other.
  if (kind === 'trends') applied.timeOfDay = shared.timeOfDay
  if (kind === 'reliability') applied.timeOfDay = shared.reliabilityHour
  if (shared.mode === 'bus' && kind !== 'promotions') applied.direction = ''
  return applied
}
