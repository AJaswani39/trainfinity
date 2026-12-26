import { atlantaHour, dayMs, serviceDayStart } from '../../shared/atlantaTime.ts'
import type {
  CancellationSummary, CoverageReport, CoverageTotals, DataQualityWarning, DayCoverage,
  DuplicateSummary, EventClassification, Freshness, GapClassification, HourCoverage,
  IncompleteDay, MetricSupport, PredictionSummary, SampleSize, ServiceDayAttribution,
} from '../../shared/history.ts'

interface DateStats {
  serviceDate: string
  events: number
  firstObserved: number
  lastObserved: number
}

interface PredictionByDate {
  serviceDate: string
  n: number
}

interface CancellationByDate {
  serviceDate: string
  n: number
}

interface GapRow {
  id: number
  start: number
  end: number | null
  reason: string
  scope: string
}

interface LineStat {
  line: string
  events: number
  runs: number
  positions: number
  departures: number
  firstObserved: number | null
  lastObserved: number | null
}

interface RouteStat {
  routeId: string | null
  positions: number
  vehicles: number
  firstObserved: number
  lastObserved: number
}

interface ByKindRow {
  kind: string
  certainty: string
  source: string
  records: number
}

interface DepartureStateRow {
  state: string
  n: number
}

interface MonitorRow {
  lastSuccess: number | null
  lastAttempt: number | null
  healthy: number | null
}

/** Stored service dates use YYYY-MM-DD (history) or YYYYMMDD (GTFS alert calls). Normalize both. */
export function normalizeServiceDate(value: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value
  if (/^\d{8}$/.test(value)) return `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`
  return value
}

export function mergeDateStats(
  rows: { serviceDate: string; events: number; firstObserved: number; lastObserved: number }[],
): { serviceDate: string; events: number; firstObserved: number; lastObserved: number }[] {
  const merged = new Map<string, { serviceDate: string; events: number; firstObserved: number; lastObserved: number }>()
  for (const row of rows) {
    const key = normalizeServiceDate(row.serviceDate)
    const existing = merged.get(key)
    if (!existing) { merged.set(key, { ...row, serviceDate: key }); continue }
    existing.events += row.events
    existing.firstObserved = Math.min(existing.firstObserved, row.firstObserved)
    existing.lastObserved = Math.max(existing.lastObserved, row.lastObserved)
  }
  return [...merged.values()]
}

export function mergeDateCount(rows: { serviceDate: string; n: number }[]): { serviceDate: string; n: number }[] {
  const merged = new Map<string, { serviceDate: string; n: number }>()
  for (const row of rows) {
    const key = normalizeServiceDate(row.serviceDate)
    const existing = merged.get(key)
    if (!existing) { merged.set(key, { ...row, serviceDate: key }); continue }
    existing.n += row.n
  }
  return [...merged.values()]
}

export interface CoverageReportInputs {
  generatedAt: number
  lastCollectedAt: number
  schemaVersion: number
  observationPeriod: { first: number | null; last: number | null } | null
  dateCount: number
  totals: CoverageTotals
  eventHourBuckets: { at: number; events: number }[]
  dateStats: DateStats[]
  predictionsByDate: PredictionByDate[]
  cancellationsByDate: CancellationByDate[]
  cancellationRecords: CancellationSummary['records']
  gaps: GapRow[]
  lineStats: LineStat[]
  routeStats: RouteStat[]
  byKind: ByKindRow[]
  departureStates: DepartureStateRow[]
  duplicates: DuplicateSummary
  integrity: { status: string | null; fkViolations: number | null }
  simulatedRecords: number
  calendarStart: string | null
  calendarEnd: string | null
  withinCalendar: number
  outsideCalendar: number
  monitor: MonitorRow | null
  alertMonitors: { source: string; lastSample: number | null }[]
  newestDeparture: number | null
  eventsPerDay: number[]
  positionsPerRun: number[]
  departuresPerLine: number[]
}

export function bucketByHour(buckets: { at: number; events: number }[]): HourCoverage[] {
  const counts = new Map<number, number>()
  for (const { at, events } of buckets) {
    const hour = atlantaHour(at)
    counts.set(hour, (counts.get(hour) ?? 0) + events)
  }
  return [...counts.entries()]
    .map(([hour, events]) => ({ hour, events }))
    .sort((left, right) => left.hour - right.hour)
}

export function classifyEvents(byKind: ByKindRow[]): EventClassification {
  let scheduled = 0
  let predicted = 0
  let observed = 0
  let inferred = 0
  let alerts = 0
  for (const row of byKind) {
    const records = row.records
    switch (row.kind) {
      case 'Scheduled': scheduled += records; break
      case 'Prediction received':
      case 'Prediction updated':
      case 'Prediction expired':
      case 'Prediction withdrawn':
      case 'Delay increased':
      case 'Delay decreased': predicted += records; break
      case 'Train last observed': observed += records; break
      case 'Arrival inferred': inferred += records; break
      default:
        if (row.kind.startsWith('Alert') || row.kind === 'Confirmed cancellation' || row.kind === 'Prediction-alert conflict') {
          alerts += records
        } else {
          inferred += records
        }
    }
  }
  return {
    scheduled,
    predicted,
    observed,
    inferred,
    alerts,
    byKind: byKind.map(row => ({ kind: row.kind, certainty: row.certainty, source: row.source, records: row.records })),
  }
}

export function classifyGaps(gaps: GapRow[]): GapClassification[] {
  return gaps.map(gap => {
    const backendDowntime = gap.reason === 'MARTA refresh unavailable'
    // Absence of observations is never interpreted as service downtime or Cosmic Silence.
    const serviceDowntime = false
    const minutes = gap.end === null ? null : Math.round((gap.end - gap.start) / 60_000)
    return {
      id: gap.id,
      start: gap.start,
      end: gap.end,
      reason: gap.reason,
      scope: gap.scope === 'feed' ? 'feed' : 'positions',
      backendDowntime,
      serviceDowntime,
      minutes,
    }
  })
}

function dayServiceWindow(serviceDate: string): { start: number; end: number } {
  const normalized = normalizeServiceDate(serviceDate)
  const day = Date.parse(normalized + 'T00:00:00Z')
  const start = serviceDayStart(day)
  return { start, end: start + dayMs }
}

export function assembleDayCoverage(
  dateStats: DateStats[],
  predictionsByDate: PredictionByDate[],
  cancellationsByDate: CancellationByDate[],
  gaps: GapRow[],
  periodFirst: number | null,
  periodLast: number | null,
): DayCoverage[] {
  const predictions = new Map(predictionsByDate.map(row => [row.serviceDate, row.n]))
  const cancellations = new Map(cancellationsByDate.map(row => [row.serviceDate, row.n]))
  // Feed-gap overlaps per service day (scope 'feed' indicates monitoring/backend gaps).
  const feedGaps = gaps.filter(gap => gap.scope === 'feed')
  const coverageByDate: DayCoverage[] = []
  for (const stat of dateStats) {
    const { start, end } = dayServiceWindow(stat.serviceDate)
    const overlapping = feedGaps.filter(gap => gap.start < end && (gap.end === null || gap.end > start)).length
    const predictionsCount = predictions.get(stat.serviceDate) ?? 0
    const cancellationsCount = cancellations.get(stat.serviceDate) ?? 0
    let complete = true
    let reason: string | null = null
    if (overlapping > 0) {
      complete = false
      reason = 'Monitoring gap overlaps this service day'
    } else if (stat.events === 0) {
      complete = false
      reason = 'No observations recorded'
    } else if (periodFirst !== null && stat.firstObserved - periodFirst > 2 * dayMs) {
      complete = false
      reason = 'Collection began well into the service day'
    } else if (periodLast !== null && periodLast - stat.lastObserved > 2 * dayMs) {
      complete = false
      reason = 'Collection ended well before the service day closed'
    }
    coverageByDate.push({
      serviceDate: stat.serviceDate,
      events: stat.events,
      firstObserved: stat.firstObserved,
      lastObserved: stat.lastObserved,
      predictions: predictionsCount,
      confirmedCancellations: cancellationsCount,
      overlappingGaps: overlapping,
      complete,
      reason,
    })
  }
  coverageByDate.sort((left, right) => left.serviceDate.localeCompare(right.serviceDate))
  return coverageByDate
}

export function buildWarnings(inputs: {
  totals: CoverageTotals
  bus: { totalPositions: number; totalRoutes: number }
  gaps: GapClassification[]
  duplicates: DuplicateSummary
  integrity: { status: string | null; fkViolations: number | null }
  simulatedRecords: number
  incompleteDays: IncompleteDay[]
  serviceDayAttribution: ServiceDayAttribution
  classification: EventClassification
  cancellations: CancellationSummary
}): DataQualityWarning[] {
  const warnings: DataQualityWarning[] = []
  const { totals, bus, duplicates, integrity, simulatedRecords, incompleteDays,
    serviceDayAttribution, classification, cancellations } = inputs

  if (simulatedRecords > 0) {
    warnings.push({ code: 'simulated-records', severity: 'error',
      message: 'Simulated records were found in the history database and must not be used for analytics.' })
  }
  if (bus.totalPositions === 0) {
    warnings.push({ code: 'no-bus-observations', severity: 'warning',
      message: 'No bus position observations have been collected; bus route coverage is empty.' })
  }
  if (duplicates.positions > 0 || duplicates.busPositions > 0 || duplicates.alertEvents > 0) {
    warnings.push({ code: 'duplicate-records', severity: 'warning',
      message: 'Exact duplicate records detected (train positions, bus positions, or alert events).' })
  }
  if (integrity.status !== 'ok') {
    warnings.push({ code: 'integrity-failed', severity: 'error',
      message: `Database integrity check is ${integrity.status ?? 'not available'}.` })
  }
  if (integrity.fkViolations !== null && integrity.fkViolations > 0) {
    warnings.push({ code: 'foreign-key-violations', severity: 'error',
      message: `${integrity.fkViolations} foreign key violation(s) detected.` })
  }
  const openGaps = inputs.gaps.filter(gap => gap.end === null && gap.backendDowntime).length
  if (openGaps > 0) {
    warnings.push({ code: 'ongoing-backend-gap', severity: 'warning',
      message: `${openGaps} monitoring/backend gap(s) are ongoing; recent coverage may be incomplete.` })
  }
  if (incompleteDays.length > 0) {
    warnings.push({ code: 'incomplete-days', severity: 'warning',
      message: `${incompleteDays.length} service day(s) have incomplete observation coverage.` })
  }
  if (serviceDayAttribution.outsideCalendar > 0) {
    warnings.push({ code: 'service-date-outside-calendar', severity: 'warning',
      message: `${serviceDayAttribution.outsideCalendar} event(s) carry a service date outside the bundled GTFS calendar.` })
  }
  if (cancellations.confirmed === 0 && totals.events > 0) {
    warnings.push({ code: 'no-confirmed-cancellations', severity: 'info',
      message: 'No explicitly confirmed cancellations are recorded; absence of observations is not treated as cancellation.' })
  }
  const predictedShare = totals.events > 0 ? classification.predicted / totals.events : 0
  if (predictedShare > 0.9) {
    warnings.push({ code: 'prediction-heavy', severity: 'info',
      message: 'Most recorded events are predictions; confirmed departures are not available from the feed.' })
  }
  return warnings
}

export function assembleMetricSupport(inputs: {
  totals: CoverageTotals
  bus: { totalPositions: number }
  classification: EventClassification
  cancellations: CancellationSummary
  serviceDayAttribution: ServiceDayAttribution
  warnings: DataQualityWarning[]
}): MetricSupport[] {
  const { totals, bus, classification, cancellations, serviceDayAttribution, warnings } = inputs
  const hasRail = totals.events > 0 && totals.positions > 0
  const hasBus = bus.totalPositions > 0
  const hasScheduled = classification.scheduled > 0
  const hasPredictions = classification.predicted > 0
  const hasCancellations = cancellations.confirmed > 0
  const withinCalendar = serviceDayAttribution.withinCalendar > 0

  return [
    {
      metric: 'Observation period and data freshness',
      supported: true,
      basis: `${totals.events.toLocaleString()} events retained from ${inputs.totals.events > 0 ? 'recorded history' : 'no records'}.`,
      limitation: null,
    },
    {
      metric: 'Rail coverage by line',
      supported: hasRail,
      basis: hasRail ? 'Train positions, runs, and events are recorded per rail line.' : 'No rail observations retained.',
      limitation: hasRail ? null : 'Requires rail position and event records.',
    },
    {
      metric: 'Bus coverage by route',
      supported: hasBus,
      basis: hasBus ? 'Bus position observations recorded per route.' : 'No bus position observations collected.',
      limitation: hasBus ? null : 'Requires bus position history collection.',
    },
    {
      metric: 'Coverage by date and hour',
      supported: totals.events > 0,
      basis: 'Events are timestamped and bucketed by Atlanta service date and hour.',
      limitation: null,
    },
    {
      metric: 'On-time performance by line',
      supported: hasScheduled && hasPredictions && !warnings.some(w => w.code === 'prediction-heavy' && w.severity === 'info') ? false : false,
      basis: 'Scheduled times and predictions are recorded.',
      limitation: 'MARTA provides no confirmed arrival/departure times, so actual on-time performance cannot be computed without conflating predictions with confirmed departures.',
    },
    {
      metric: 'Service reliability / cancellations',
      supported: hasCancellations,
      basis: 'Explicitly confirmed cancellations are recorded when present.',
      limitation: hasCancellations ? null : 'No confirmed cancellations recorded; missing observations are not interpreted as cancellations.',
    },
    {
      metric: 'Headway and frequency by route',
      supported: hasRail,
      basis: 'Train run and position records support rail headway analysis.',
      limitation: hasBus ? null : 'Bus headway analysis requires bus position history.',
    },
    {
      metric: 'GTFS service-day attribution',
      supported: withinCalendar,
      basis: `Events attributed to service dates; ${serviceDayAttribution.withinCalendar.toLocaleString()} fall within the bundled GTFS calendar.`,
      limitation: serviceDayAttribution.outsideCalendar > 0 ? 'Some service dates fall outside the bundled calendar range.' : null,
    },
    {
      metric: 'Backend vs service downtime',
      supported: true,
      basis: 'Monitoring gaps record feed/backend unavailability separately; service downtime is not inferred from missing observations.',
      limitation: 'Service downtime cannot be determined from absence of observations alone.',
    },
    {
      metric: 'Sample sizes for analytics',
      supported: totals.events > 0,
      basis: 'Per-day, per-line, and per-run observation counts are available.',
      limitation: null,
    },
  ]
}

export function median(sorted: number[]): number {
  if (sorted.length === 0) return 0
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

export function sampleSizeStats(label: string, values: number[]): SampleSize {
  const sorted = [...values].sort((a, b) => a - b)
  return {
    label,
    min: sorted.length === 0 ? 0 : sorted[0],
    median: median(sorted),
    max: sorted.length === 0 ? 0 : sorted[sorted.length - 1],
    count: sorted.length,
  }
}

function formatPeriod(first: number | null, last: number | null): { firstDate: string | null; lastDate: string | null } {
  const firstDate = first === null ? null : new Date(first).toISOString().slice(0, 10)
  const lastDate = last === null ? null : new Date(last).toISOString().slice(0, 10)
  return { firstDate, lastDate }
}

export function buildCoverageReport(inputs: CoverageReportInputs): CoverageReport {
  const {
    generatedAt, lastCollectedAt, schemaVersion, observationPeriod, dateCount, totals, eventHourBuckets,
    dateStats, predictionsByDate, cancellationsByDate, cancellationRecords, gaps,
    lineStats, routeStats, byKind, departureStates, duplicates, integrity, simulatedRecords,
    calendarStart, calendarEnd, withinCalendar, outsideCalendar, monitor, alertMonitors,
    newestDeparture, eventsPerDay, positionsPerRun, departuresPerLine,
  } = inputs

  const { firstDate, lastDate } = formatPeriod(observationPeriod?.first ?? null, observationPeriod?.last ?? null)
  const gapsClassified = classifyGaps(gaps)
  const backendIncidents = gapsClassified.filter(g => g.backendDowntime).length
  const hasOpenBackendGap = gapsClassified.some(g => g.backendDowntime && g.end === null)
  const backendMinutes = hasOpenBackendGap ? null : gapsClassified
    .filter(g => g.backendDowntime && g.minutes !== null)
    .reduce((sum, g) => sum + g.minutes!, 0)
  const classification = classifyEvents(byKind)

  const dayCoverage = assembleDayCoverage(
    dateStats, predictionsByDate, cancellationsByDate, gaps,
    observationPeriod?.first ?? null, observationPeriod?.last ?? null,
  )
  const incompleteDays = dayCoverage.filter(day => !day.complete)
    .map(day => ({ serviceDate: day.serviceDate, reason: day.reason ?? '' }))

  const attribution: ServiceDayAttribution = {
    calendarStart,
    calendarEnd,
    withinCalendar,
    outsideCalendar,
    cutoffRule: 'Records use a 3:00 AM Atlanta cutoff; trains after midnight are attributed to the preceding service day.',
  }

  const warnings = buildWarnings({
    totals,
    bus: { totalPositions: totals.busPositions, totalRoutes: routeStats.length },
    gaps: gapsClassified,
    duplicates,
    integrity,
    simulatedRecords,
    incompleteDays,
    serviceDayAttribution: attribution,
    classification,
    cancellations: { confirmed: cancellationRecords.length, records: cancellationRecords },
  })

  const supportedMetrics = assembleMetricSupport({
    totals,
    bus: { totalPositions: totals.busPositions },
    classification,
    cancellations: { confirmed: cancellationRecords.length, records: cancellationRecords },
    serviceDayAttribution: attribution,
    warnings,
  })

  const sampleSizes: SampleSize[] = [
    sampleSizeStats('Events per service day', eventsPerDay),
    sampleSizeStats('Position observations per train run', positionsPerRun),
    sampleSizeStats('Departure records per rail line', departuresPerLine),
  ]

  const rail = {
    lines: lineStats.map(row => ({
      line: row.line,
      events: row.events,
      runs: row.runs,
      positions: row.positions,
      departures: row.departures,
      firstObserved: row.firstObserved,
      lastObserved: row.lastObserved,
    })),
    totalLines: lineStats.length,
    totalRuns: totals.runs,
    totalPositions: totals.positions,
    totalDepartures: totals.departures,
  }
  const bus = {
    routes: routeStats.map(row => ({
      routeId: row.routeId,
      positions: row.positions,
      vehicles: row.vehicles,
      firstObserved: row.firstObserved,
      lastObserved: row.lastObserved,
    })),
    totalRoutes: routeStats.length,
    totalPositions: totals.busPositions,
    totalVehicles: routeStats.reduce((sum, row) => sum + row.vehicles, 0),
  }

  const departureState = new Map(departureStates.map(row => [row.state, row.n]))
  const predictions: PredictionSummary = {
    received: departureStates.find(row => row.state === 'Prediction received') ? 0 : 0,
    updated: 0,
    expired: 0,
    withdrawn: 0,
    delayIncreased: 0,
    delayDecreased: 0,
    activeDepartures: departureState.get('active') ?? 0,
    expiredDepartures: departureState.get('expired') ?? 0,
    withdrawnDepartures: departureState.get('withdrawn') ?? 0,
  }
  // Derive prediction event counts from classification byKind instead of departure state.
  for (const row of byKind) {
    if (row.kind === 'Prediction received') predictions.received = row.records
    else if (row.kind === 'Prediction updated') predictions.updated = row.records
    else if (row.kind === 'Prediction expired') predictions.expired = row.records
    else if (row.kind === 'Prediction withdrawn') predictions.withdrawn = row.records
    else if (row.kind === 'Delay increased') predictions.delayIncreased = row.records
    else if (row.kind === 'Delay decreased') predictions.delayDecreased = row.records
  }

  const cancellations: CancellationSummary = {
    confirmed: cancellationRecords.length,
    records: cancellationRecords,
  }

  const freshness: Freshness = {
    generatedAt,
    newestEvent: observationPeriod?.last ?? null,
    newestDeparture,
    monitorLastSuccess: monitor?.lastSuccess ?? null,
    monitorLastAttempt: monitor?.lastAttempt ?? null,
    monitorHealthy: monitor?.healthy ?? null,
    lastAlertSample: Object.fromEntries(alertMonitors.map(row => [row.source, row.lastSample])),
  }

  const report: CoverageReport = {
    generatedAt,
    lastCollectedAt,
    schemaVersion,
    observationPeriod: {
      first: observationPeriod?.first ?? null,
      last: observationPeriod?.last ?? null,
      firstDate,
      lastDate,
      days: dateCount,
    },
    totals,
    rail,
    bus,
    coverageByDate: dayCoverage,
    coverageByHour: bucketByHour(eventHourBuckets),
    classification,
    gaps: gapsClassified,
    backendDowntime: { incidents: backendIncidents, totalMinutes: backendIncidents > 0 ? backendMinutes : null },
    serviceDowntime: {
      determinable: false,
      note: 'Missing observations are not interpreted as service downtime or Cosmic Silence. Feed/backend unavailability is reported separately as monitoring gaps.',
    },
    cancellations,
    predictions,
    duplicates,
    inconsistencies: [],
    incompleteDays,
    serviceDayAttribution: attribution,
    freshness,
    sampleSizes,
    supportedMetrics,
    warnings,
  }
  return report
}
