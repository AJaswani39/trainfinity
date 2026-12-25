export const alertSources = ['MARTA website', 'GTFS alerts', 'GTFS trip updates'] as const
export type AlertSource = (typeof alertSources)[number]
export type AlertCategory = 'cancellation' | 'delay' | 'skipped stop' | 'station closure' | 'disruption'
export type AlertSeverity = 'severe' | 'warning' | 'info'
export interface AlertPeriod { start: number | null; end: number | null }

export interface AlertCall {
  tripId: string
  serviceDate: string
  station: string
  line: string
  direction: string
  destination: string
  kind: 'cancellation' | 'skipped stop'
  scheduledArrival: number | null
  scheduledDeparture: number
}

export interface AlertTripImpact {
  tripId: string
  serviceDate: string
  kind: AlertCall['kind']
  stopId?: string
  sequence?: number
}

export interface RailAlert {
  id: string
  source: AlertSource
  sourceId: string | null
  title: string
  text: string
  url: string
  publishedAt: number | null
  listingExpiresAt: number | null
  periods: AlertPeriod[]
  category: AlertCategory
  severity: AlertSeverity
  lines: string[]
  stations: string[]
  tripIds: string[]
  /** Station pairs explicitly reported as a corridor, in normalized station names. */
  segments: [string, string][]
  calls: AlertCall[]
  tripImpacts?: AlertTripImpact[]
  selectors?: { routeId?: string; stopId?: string; tripId?: string; serviceDate?: string }[]
  effectCode?: number
  causeCode?: number
  /** Timestamp values as supplied by the source, where available. */
  sourceTimes?: {
    listingExpiration?: string
    activePeriods?: { start: string | null; end: string | null }[]
    impactPeriods?: { start: string | null; end: string | null }[]
    updateTimestamp?: string
  }
  periodBasis?: 'official notice' | 'website listing' | 'trip tracking'
}

export interface AlertConflict {
  alertId: string
  call: AlertCall
  trainId: string | null
  predictionAt: number
}

export interface AlertSnapshot {
  alerts: RailAlert[]
  sources: Record<AlertSource, { fresh: boolean; refreshedAt: number | null }>
  conflicts: AlertConflict[]
  observedAlertIds?: string[]
}

export function alertStatus(alert: RailAlert, at: number) {
  if (!alert.periods.length) return 'expired'
  if (alert.periods.some(period => (period.start === null || period.start <= at)
    && (period.end === null || at < period.end))) return 'active'
  return alert.periods.some(period => period.start !== null && period.start > at) ? 'upcoming' : 'expired'
}

export function exactAlertCall(alert: RailAlert, station: string, row: {
  line: string; direction: string; destination: string; scheduledDeparture?: number; scheduledArrival?: number
}, normalize: (text: string) => string) {
  if (row.scheduledDeparture === undefined) return undefined
  const matches = alert.calls.filter(call => call.station === station && call.line === row.line && call.direction === row.direction
    && normalize(call.destination) === normalize(row.destination) && call.scheduledDeparture === row.scheduledDeparture
    && (call.scheduledArrival === null || row.scheduledArrival === call.scheduledArrival))
  return matches.length === 1 ? matches[0] : undefined
}

export function warnsAt(alert: RailAlert, station: string, line?: string) {
  if (!alert.stations.length && alert.calls.length && !alert.calls.some(call => call.station === station)) return false
  if (alert.stations.length && !alert.stations.includes(station) && !alert.calls.some(call => call.station === station)) return false
  return !line || !alert.lines.length || alert.lines.includes(line)
}
