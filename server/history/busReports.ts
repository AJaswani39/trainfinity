import { historyTiming } from './timing.ts'
import { historyServiceDate } from '../../shared/historyDate.ts'
import { BusFinalSchedule } from './busPromotions.ts'
import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { atlantaHour } from '../../shared/atlantaTime.ts'
import { normalizeServiceDate } from './coverage.ts'
import { BusTimetable, readBusCatalog } from '../busTimetable.ts'
import type {
  CancellationPredictionStats,
  CancellationRecord,
  CancellationReport,
  CancellationSequence,
  DataQualityWarning,
  DelayDistributionBucket,
  DelayReport,
  DelayStats,
  FinalTripPredictionStats,
  MetricSupport,
  PredictionAccuracyGroup,
  PredictionAccuracyStats,
  PredictionReport,
  PredictionStabilityGroup,
  PredictionStabilityStats,
  PromotionGroup,
  PromotionRecord,
  PromotionReport,
  PromotionSequence,
  ReliabilityReport,
  TransferConnection,
  TransferStationGroup,
  TransferRouteGroup,
  TransferModeGroup,
  TransferHourGroup,
  TransferDayGroup,
  MarginDistributionBucket,
  RiskClassification,
} from '../../shared/history.ts'

interface ScheduledBusCall {
  sequence: number
  stopId: string
  arrival: number | null
  departure: number | null
}

interface BusCallUpdate {
  sequence: number | null
  stopId: string | null
  skipped: boolean
  noData: boolean
  arrival: number | null
  departure: number | null
  arrivalDelay: number | null
  departureDelay: number | null
}

interface BusUpdate {
  id: number
  observedAt: number
  routeId: string | null
  canceled: boolean
  calls: BusCallUpdate[]
  scheduledCalls: ScheduledBusCall[]
}

interface BusTrip {
  tripId: string
  serviceDate: string
  routeId: string
  route: string
  updates: BusUpdate[]
  latest: BusUpdate
  scheduledCalls: ScheduledBusCall[]
  metadata: ReturnType<BusTimetable['describeHistoryTrip']>
}

interface BusRow {
  updateId: number
  tripId: string
  serviceDate: string
  routeId: string | null
  observedAt: number
  evidence: string
}

interface LoadResult {
  trips: BusTrip[]
  warnings: DataQualityWarning[]
}

const HORIZONS = [1, 3, 5, 10, 15, 30] as const
const DISTRIBUTION_BUCKETS: { bucket: string; lo: number; hi: number }[] = [
  { bucket: '< -5 min', lo: -Infinity, hi: -5 * 60 },
  { bucket: '-5 to 0 min', lo: -5 * 60, hi: 0 },
  { bucket: '0 to 5 min', lo: 0, hi: 5 * 60 },
  { bucket: '5 to 10 min', lo: 5 * 60, hi: 10 * 60 },
  { bucket: '10 to 15 min', lo: 10 * 60, hi: 15 * 60 },
  { bucket: '15 to 30 min', lo: 15 * 60, hi: 30 * 60 },
  { bucket: '30 to 60 min', lo: 30 * 60, hi: 60 * 60 },
  { bucket: '> 60 min', lo: 60 * 60, hi: Infinity },
]
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const MAX_TRANSFER_WINDOW_MS = 120 * 60 * 1000

function latestBusCollectionAt(trips: BusTrip[]) {
  return Math.max(0, ...trips.flatMap(trip => trip.updates.map(update => update.observedAt)))
}

function delayStats(values: number[]): DelayStats {
  const sorted = [...values].sort((left, right) => left - right)
  const count = sorted.length
  if (count === 0) return { sampleSize: 0, median: null, p90: null, min: null, max: null, early: 0 }
  const median = count % 2 === 1 ? sorted[count / 2] : (sorted[count / 2 - 1] + sorted[count / 2]) / 2
  const p90Index = Math.min(Math.max(Math.ceil(0.9 * count) - 1, 0), count - 1)
  return {
    sampleSize: count,
    median: Math.round(median * 100) / 100,
    p90: Math.round(sorted[p90Index] * 100) / 100,
    min: Math.round(sorted[0] * 100) / 100,
    max: Math.round(sorted[count - 1] * 100) / 100,
    early: sorted.filter(value => value < 0).length,
  }
}

function round(value: number | null): number | null {
  return value === null ? null : Math.round(value * 100) / 100
}

function median(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function percentile(values: number[], percentileValue: number): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((left, right) => left - right)
  const index = Math.min(Math.max(Math.ceil(percentileValue * sorted.length) - 1, 0), sorted.length - 1)
  return sorted[index]
}

function compact(date: string): string {
  return date.replaceAll('-', '')
}

function parseDate(value: string): number {
  return Date.parse(`${value}T00:00:00Z`)
}

function daysBetween(from: string, to: string): number {
  return Math.round((parseDate(to) - parseDate(from)) / 86_400_000)
}

function dayName(date: string): string {
  return DAY_NAMES[new Date(`${date}T00:00:00Z`).getUTCDay()]
}

function hourLabel(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`
}

function stopName(catalog: ReturnType<typeof readBusCatalog>, stopId: string | null): string {
  if (stopId === null) return 'Unknown'
  return catalog.stops[stopId]?.[0] ?? stopId
}

function routeName(catalog: ReturnType<typeof readBusCatalog>, routeId: string | null): string {
  if (routeId === null) return 'Unknown'
  return catalog.routes[routeId]?.[1] ?? routeId
}

function matchScheduledCall(
  call: BusCallUpdate,
  bySequence: Map<number, ScheduledBusCall>,
  byStop: Map<string, ScheduledBusCall | null>,
): ScheduledBusCall | undefined {
  if (call.sequence === null) return call.stopId === null ? undefined : byStop.get(call.stopId) ?? undefined
  const scheduled = bySequence.get(call.sequence)
  return scheduled && (call.stopId === null || scheduled.stopId === call.stopId) ? scheduled : undefined
}

function scheduledMaps(calls: ScheduledBusCall[]) {
  const bySequence = new Map<number, ScheduledBusCall>()
  const byStop = new Map<string, ScheduledBusCall | null>()
  for (const call of calls) {
    bySequence.set(call.sequence, call)
    byStop.set(call.stopId, byStop.has(call.stopId) ? null : call)
  }
  return { bySequence, byStop }
}

function firstDeparture(trip: BusTrip): number | null {
  for (const call of trip.scheduledCalls) if (call.departure !== null) return call.departure
  return null
}

function lastScheduledCall(trip: BusTrip): ScheduledBusCall | null {
  for (let index = trip.scheduledCalls.length - 1; index >= 0; index--) {
    const call = trip.scheduledCalls[index]
    if (call.departure !== null || call.arrival !== null) return call
  }
  return null
}

function emptyWarnings(code: string, message: string): DataQualityWarning[] {
  return [{ code, message, severity: 'warning' }]
}

function metricSupport(metric: string, basis: string, limitation: string | null = null): MetricSupport {
  return { metric, supported: true, basis, limitation }
}

function accuracyStats(values: number[]): PredictionAccuracyStats {
  if (values.length === 0) return { sampleSize: 0, meanAbsoluteErrorSeconds: null, medianAbsoluteErrorSeconds: null,
    rmseSeconds: null, p90AbsoluteErrorSeconds: null, biasSeconds: null }
  const absolute = values.map(value => Math.abs(value))
  const absoluteSorted = [...absolute].sort((left, right) => left - right)
  return {
    sampleSize: values.length,
    meanAbsoluteErrorSeconds: round(median(absolute)),
    medianAbsoluteErrorSeconds: round(median(values)),
    rmseSeconds: round(Math.sqrt(values.reduce((sum, value) => sum + value * value, 0) / values.length)),
    p90AbsoluteErrorSeconds: round(percentile(absoluteSorted, 0.9)),
    biasSeconds: round(median(values)),
  }
}

function horizonFor(seconds: number): number | null {
  if (seconds <= 0 || seconds > 30 * 60) return null
  let best: (typeof HORIZONS)[number] = HORIZONS[0]
  for (const horizon of HORIZONS) if (Math.abs(horizon * 60 - seconds) < Math.abs(best * 60 - seconds)) best = horizon
  return best
}

interface PredictionObservation {
  tripId: string
  route: string
  direction: string
  stopId: string
  serviceDate: string
  at: number
  scheduledDeparture: number
  predictedTime: number
  errorSeconds: number
  horizon: number
}

export class BusReportArchive {
  private readonly path: string
  private readonly catalog = readBusCatalog()
  private timetable?: BusTimetable
  // A timetable instance is immutable for this worker's lifetime. Cache one day only;
  // unusually large days are computed normally without retaining their structures.
  private publishedDay: { serviceDate: string; finals: BusFinalSchedule } | undefined

  constructor(path: string) {
    this.path = path
  }

  private publishedFinals(serviceDate: string, timing?: ReturnType<typeof historyTiming>) {
    if (this.publishedDay?.serviceDate === serviceDate) {
      timing?.mark(`publishedFinalsCacheHit:${serviceDate}`)
      return this.publishedDay.finals
    }
    // Release the previous day before constructing the next one.
    this.publishedDay = undefined
    this.timetable ??= new BusTimetable()
    const schedule = this.timetable.promotionSchedule(serviceDate)
    timing?.mark(`schedule:${serviceDate}`)
    const finals = new BusFinalSchedule(schedule)
    timing?.mark(`finalSchedule:${serviceDate}`)
    if (schedule.length <= 400_000) this.publishedDay = { serviceDate, finals }
    return finals
  }

  private finalTripKeys(trips: BusTrip[], station?: string | null) {
    const atStop = (stopId: string) => !station || [stopId, stopName(this.catalog, stopId)]
      .some(value => value.toUpperCase() === station.toUpperCase())
    const finals = new Set<string>()
    // Process one day at a time; publishedFinals retains at most the most recently used day.
    for (const date of new Set(trips.map(trip => trip.serviceDate))) {
      const published = this.publishedFinals(date)
      for (const trip of trips) {
        if (trip.serviceDate === date && trip.metadata.basis === 'matched-timetable' && published.isFinalTrip(trip, atStop)) finals.add(`${date}\u0000${trip.tripId}`)
      }
    }
    return finals
  }

  private open(): DatabaseSync | undefined {
    if (!existsSync(this.path)) return undefined
    try {
      const db = new DatabaseSync(this.path, { readOnly: true })
      db.exec('PRAGMA busy_timeout = 2000')
      return db
    } catch {
      return undefined
    }
  }

  private newestServiceDate(): string | null {
    const db = this.open()
    if (!db) return null
    try {
      const row = db.prepare('SELECT service_date FROM trip_updates ORDER BY service_date DESC LIMIT 1').get() as
        { service_date: string } | undefined
      return row ? normalizeServiceDate(String(row.service_date)) : null
    } finally {
      db.close()
    }
  }

  private resolveRange(params: {
    from?: string | null
    to?: string | null
    latestServiceDay?: boolean
  }): { from: string | null; to: string | null } {
    if (params.from && params.to) return { from: params.from, to: params.to }
    if (params.latestServiceDay) {
      const newest = this.newestServiceDate()
      return newest ? { from: newest, to: newest } : { from: null, to: null }
    }
    return { from: params.from ?? null, to: params.to ?? null }
  }

  private loadTrips(params: {
    from: string | null
    to: string | null
    line?: string | null
    station?: string | null
    direction?: string | null
    destination?: string | null
  }): LoadResult {
    const warnings: DataQualityWarning[] = []
    const db = this.open()
    if (!db) return { trips: [], warnings: emptyWarnings('no-bus-history', 'Bus history has not been collected yet.') }
    try {
      db.exec('BEGIN')
      const conditions: string[] = []
      const values: string[] = []
      if (params.from) { conditions.push('tu.service_date >= ?'); values.push(compact(params.from)) }
      if (params.to) { conditions.push('tu.service_date <= ?'); values.push(compact(params.to)) }
      const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
      const rows = db.prepare(`
        SELECT tu.id AS updateId, tu.trip_id AS tripId, tu.service_date AS serviceDate,
          tu.route_id AS routeId, tu.observed_at AS observedAt, tu.evidence AS evidence
        FROM trip_updates tu
        ${where}
        ORDER BY tu.service_date, tu.observed_at, tu.id
      `).all(...values) as unknown as BusRow[]
      // A trip's saved schedule is identical across its updates. Read and parse it once,
      // rather than copying the same JSON into every update row.
      const keys = [...new Set(rows.map(row => JSON.stringify([row.tripId, row.serviceDate])))]
      const schedules = keys.length === 0 ? [] : db.prepare(`
        SELECT ts.trip_id AS tripId, ts.service_date AS serviceDate, ts.calls AS schedule
        FROM json_each(?) wanted JOIN trip_schedules ts
          ON ts.trip_id = json_extract(wanted.value, '$[0]')
          AND ts.service_date = json_extract(wanted.value, '$[1]')
      `).all('[' + keys.join(',') + ']') as unknown as { tripId: string; serviceDate: string; schedule: string }[]
      db.exec('COMMIT')
      const parsedSchedules = new Map(schedules.map(row => [
        `${row.tripId}\u0000${normalizeServiceDate(row.serviceDate)}`, JSON.parse(row.schedule) as ScheduledBusCall[],
      ]))
      const grouped = new Map<string, BusTrip>()
      for (const row of rows) {
        const evidence = JSON.parse(row.evidence) as { canceled?: boolean; calls?: BusCallUpdate[] }
        const key = `${row.tripId}\u0000${normalizeServiceDate(row.serviceDate)}`
        const schedule = parsedSchedules.get(key) ?? []
        let trip = grouped.get(key)
        if (!trip) {
          trip = {
            tripId: row.tripId,
            serviceDate: normalizeServiceDate(row.serviceDate),
            routeId: row.routeId ?? '',
            route: routeName(this.catalog, row.routeId),
            updates: [],
            latest: undefined as unknown as BusUpdate,
            scheduledCalls: schedule,
            metadata: { direction: 'Unknown', destination: 'Unknown', basis: 'unavailable', reason: 'Timetable not yet matched.' },
          }
          grouped.set(key, trip)
        }
        const update: BusUpdate = {
          id: row.updateId,
          observedAt: row.observedAt,
          routeId: row.routeId,
          canceled: evidence.canceled ?? false,
          calls: evidence.calls ?? [],
          scheduledCalls: schedule,
        }
        trip.updates.push(update)
        if (!trip.latest || update.observedAt > trip.latest.observedAt
          || (update.observedAt === trip.latest.observedAt && update.id >= trip.latest.id)) trip.latest = update
        if (schedule.length > 0) trip.scheduledCalls = schedule
      }
      const filtered = [...grouped.values()].filter(trip => {
        if (params.line) {
          const line = params.line.toUpperCase()
          if (trip.routeId.toUpperCase() !== line && trip.route.toUpperCase() !== line) return false
        }
        if (params.station) {
          const station = params.station.toUpperCase()
          const matches = trip.scheduledCalls.some(call => call.stopId.toUpperCase() === station
            || this.catalog.stops[call.stopId]?.[0]?.toUpperCase() === station)
          if (!matches) return false
        }
        return true
      })
      if (filtered.length) this.timetable ??= new BusTimetable()
      for (const trip of filtered) trip.metadata = this.timetable!.describeHistoryTrip(trip)
      const inactive = filtered.filter(trip => trip.metadata.reasonCode === 'service-date-inactive')
      if (inactive.length) warnings.push({ code: 'bus-service-date-inactive', severity: 'warning',
        message: `${inactive.length} archived trip(s) exist in the bundled timetable but are not scheduled to operate on their reported service date(s): ${[...new Set(inactive.map(trip => trip.serviceDate))].sort().join(', ')}. Feed-reported statuses remain archived; direction and destination remain Unknown, and these trips are excluded from final-service changes.` })
      const unmatched = filtered.filter(trip => trip.metadata.basis === 'unavailable' && trip.metadata.reasonCode !== 'service-date-inactive').length
      if (unmatched) warnings.push({ code: 'bus-direction-unmatched', severity: 'warning',
        message: `${unmatched} archived trip(s) could not be verified against the bundled timetable. Their direction and destination remain Unknown; unmatched trips are not combined into directional sequences.` })
      const scoped = filtered.filter(trip => (!params.direction || trip.metadata.direction.toUpperCase() === params.direction.toUpperCase())
        && (!params.destination || trip.metadata.destination.toUpperCase() === params.destination.toUpperCase()))
      const today = historyServiceDate(Date.now())
      const futureDates = [...new Set([...scoped.map(trip => trip.serviceDate), params.from, params.to]
        .filter((date): date is string => date !== null && date > today))].sort()
      if (futureDates.length) warnings.push({ code: 'future-bus-service-date', severity: 'info',
        message: `This report includes future service date(s): ${futureDates.join(', ')}. Feed updates can announce cancellations in advance; these are not observations of completed service. Latest service day means the newest date in the archive, which can be in the future.` })
      scoped.sort((left, right) => left.serviceDate.localeCompare(right.serviceDate)
        || left.route.localeCompare(right.route) || (firstDeparture(left) ?? 0) - (firstDeparture(right) ?? 0))
      return { trips: scoped, warnings }
    } catch (error) {
      void error
      return { trips: [], warnings: emptyWarnings('bus-history-unreadable', 'Bus history could not be read.') }
    } finally {
      db.close()
    }
  }

  private rangeReport(from: string | null, to: string | null, trips: BusTrip[]): { from: string | null; to: string | null; days: number } {
    const actualFrom = from ?? trips.map(trip => trip.serviceDate).sort()[0] ?? null
    const actualTo = to ?? trips.map(trip => trip.serviceDate).sort().at(-1) ?? null
    if (!actualFrom || !actualTo) return { from: null, to: null, days: 0 }
    return { from: actualFrom, to: actualTo, days: daysBetween(actualFrom, actualTo) + 1 }
  }

  delay(params: {
    latestServiceDay?: boolean
    from?: string | null
    to?: string | null
    line?: string | null
    direction?: string | null
    station?: string | null
  }): DelayReport {
    const generatedAt = Date.now()
    const { from, to } = this.resolveRange(params)
    const warnings: DataQualityWarning[] = []
    const loaded = this.loadTrips({ from, to, line: params.line, station: params.station, direction: params.direction })
    warnings.push(...loaded.warnings)
    const trips = loaded.trips
    const observed: { delay: number; route: string; direction: string; stop: string | null; at: number; serviceDate: string; final: boolean }[] = []
    const predicted: typeof observed = []
    for (const trip of trips) {
      if (trip.latest.canceled) continue
      const { bySequence, byStop } = scheduledMaps(trip.scheduledCalls)
      const finalCall = lastScheduledCall(trip)
      for (const call of trip.latest.calls) {
        if (call.skipped || call.noData) continue
        const scheduled = matchScheduledCall(call, bySequence, byStop)
        if (!scheduled || scheduled.departure === null) continue
        const final = finalCall !== null && (call.sequence === finalCall.sequence || call.stopId === finalCall.stopId)
        let predictedDelay: number | null = null
        if (call.departure !== null) predictedDelay = (call.departure - scheduled.departure) / 1000
        else if (call.departureDelay !== null) predictedDelay = call.departureDelay
        let observedDelay: number | null = null
        if (call.departureDelay !== null) observedDelay = call.departureDelay
        else if (call.arrivalDelay !== null && scheduled.arrival !== null) observedDelay = (call.arrival! - scheduled.arrival) / 1000
        const item = { route: trip.route, direction: trip.metadata.direction, stop: call.stopId, at: scheduled.departure, serviceDate: trip.serviceDate, final }
        if (predictedDelay !== null) predicted.push({ ...item, delay: predictedDelay })
        if (observedDelay !== null) observed.push({ ...item, delay: observedDelay })
      }
    }
    const serviceRange = this.rangeReport(from, to, trips)
    if (observed.length === 0 && predicted.length === 0) {
      warnings.push(...emptyWarnings('no-bus-delay-data',
        'No bus delay observations are available for the selected filters. Bus trip updates or positions have not been collected for this range.'))
    }
    const aggregate = (items: typeof observed, keyOf: (item: typeof observed[number]) => string) => {
      const labels = new Set([...observed, ...predicted].map(item => keyOf(item)))
      const buckets = (rows: typeof observed) => {
        const groups = new Map<string, number[]>()
        for (const item of rows) {
          const label = keyOf(item)
          const values = groups.get(label) ?? []
          values.push(item.delay)
          groups.set(label, values)
        }
        return groups
      }
      const observedGroups = buckets(items)
      const predictedGroups = buckets(predicted)
      return [...labels].sort().map(label => ({
        label,
        observed: delayStats(observedGroups.get(label) ?? []),
        predicted: delayStats(predictedGroups.get(label) ?? []),
      }))
    }
    const byHourGroups = aggregate([...observed, ...predicted], item => hourLabel(atlantaHour(item.at)))
    const byDayGroups = aggregate([...observed, ...predicted], item => dayName(item.serviceDate))
      .sort((left, right) => DAY_NAMES.indexOf(left.label) - DAY_NAMES.indexOf(right.label))
    const finalObserved = observed.filter(item => item.final).map(item => item.delay)
    const finalPredicted = predicted.filter(item => item.final).map(item => item.delay)
    const distribution: DelayDistributionBucket[] = DISTRIBUTION_BUCKETS.map(bucket => ({
      bucket: bucket.bucket,
      observed: observed.filter(item => item.delay / 60 >= bucket.lo && item.delay / 60 < bucket.hi).length,
      predicted: predicted.filter(item => item.delay / 60 >= bucket.lo && item.delay / 60 < bucket.hi).length,
    }))
    return {
      generatedAt,
      lastCollectedAt: latestBusCollectionAt(trips),
      serviceRange,
      scope: { mode: 'bus', line: params.line ?? null, direction: params.direction ?? null, station: params.station ?? null, from, to },
      summary: {
        observed: delayStats(observed.map(item => item.delay)),
        predicted: delayStats(predicted.map(item => item.delay)),
        finalTripObserved: delayStats(finalObserved),
        finalTripPredicted: delayStats(finalPredicted),
      },
      byLine: aggregate([...observed, ...predicted], item => item.route),
      byDirection: aggregate([...observed, ...predicted], item => item.direction),
      byStation: aggregate([...observed, ...predicted], item => stopName(this.catalog, item.stop)),
      byHour: byHourGroups,
      byDayOfWeek: byDayGroups,
      delayDistribution: distribution,
      coverage: {
        departures: new Set([...observed, ...predicted].map(item => `${item.serviceDate}\u0000${item.route}\u0000${item.at}\u0000${item.stop}`)).size,
        withObserved: observed.length,
        withPredicted: predicted.length,
        observedCoverage: observed.length > 0 ? observed.length / Math.max(1, observed.length + predicted.length) : 0,
        predictedCoverage: predicted.length > 0 ? predicted.length / Math.max(1, observed.length + predicted.length) : 0,
      },
      warnings,
    }
  }

  cancellations(params: {
    latestServiceDay?: boolean
    from?: string | null
    to?: string | null
    line?: string | null
    direction?: string | null
    station?: string | null
  }): CancellationReport {
    const timing = historyTiming('bus-cancellations')
    const generatedAt = Date.now()
    const { from, to } = this.resolveRange(params)
    timing.mark('resolveRange')
    const warnings: DataQualityWarning[] = []
    const loaded = this.loadTrips({ from, to, line: params.line, station: params.station, direction: params.direction })
    timing.mark('loadTrips')
    warnings.push(...loaded.warnings)
    const trips = loaded.trips
    const finalTripKeys = this.finalTripKeys(trips, params.station)
    timing.mark('finalTripMatching')
    const records: CancellationRecord[] = []
    for (const trip of trips) {
      const last = lastScheduledCall(trip)
      const skipped = trip.latest.calls.filter(call => call.skipped && !call.noData)
      if (trip.latest.canceled) {
        records.push({
          id: trip.latest.id,
          at: trip.latest.observedAt,
          alertId: null,
          alertUrl: null,
          alertTitle: null,
          alertText: null,
          tripId: trip.tripId,
          serviceDate: trip.serviceDate,
          station: skipped[0]?.stopId ? stopName(this.catalog, skipped[0].stopId) : null,
          stationId: skipped[0]?.stopId ?? null,
          line: trip.route,
          direction: trip.metadata.direction,
          destination: trip.metadata.destination,
          directionBasis: trip.metadata.basis,
          directionUnavailableReason: trip.metadata.reason,
          scheduledArrival: last?.arrival ?? null,
          scheduledDeparture: last?.departure ?? null,
          type: skipped.length > 0 ? 'partial-trip' : 'full-trip',
          shortTurn: skipped.length > 0,
          finalTrip: finalTripKeys.has(`${trip.serviceDate}\u0000${trip.tripId}`),
          tripSpecific: true,
          duplicates: 0,
          reinstated: false,
          reinstatedAt: null,
          evidenceUrl: null,
        })
      } else if (skipped.length > 0) {
        for (const call of skipped) {
          records.push({
            id: trip.latest.id,
            at: trip.latest.observedAt,
            alertId: null,
            alertUrl: null,
            alertTitle: null,
            alertText: null,
            tripId: trip.tripId,
            serviceDate: trip.serviceDate,
            station: call.stopId ? stopName(this.catalog, call.stopId) : null,
            stationId: call.stopId,
            line: trip.route,
            direction: trip.metadata.direction,
            destination: trip.metadata.destination,
            directionBasis: trip.metadata.basis,
            directionUnavailableReason: trip.metadata.reason,
            scheduledArrival: last?.arrival ?? null,
            scheduledDeparture: last?.departure ?? null,
            type: 'partial-trip',
            shortTurn: true,
            finalTrip: false,
            tripSpecific: true,
            duplicates: 0,
            reinstated: false,
            reinstatedAt: null,
            evidenceUrl: null,
          })
        }
      }
    }
    const fullTrip = records.filter(record => record.type === 'full-trip').length
    const partialTrip = records.filter(record => record.type === 'partial-trip').length
    const finalTrips = records.filter(record => record.finalTrip)
    const scheduledDepartures = trips.reduce((sum, trip) => sum + trip.scheduledCalls.filter(call => call.departure !== null).length, 0)
    const sequences: CancellationSequence[] = []
    const groups = (keyOf: (record: CancellationRecord) => string) => {
      const map = new Map<string, CancellationRecord[]>()
      for (const record of records) {
        const label = keyOf(record)
        map.set(label, [...(map.get(label) ?? []), record])
      }
      return [...map.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([label, items]) => ({
        label,
        cancellations: items.length,
        fullTrip: items.filter(record => record.type === 'full-trip').length,
        partialTrip: items.filter(record => record.type === 'partial-trip').length,
        finalTrip: items.filter(record => record.finalTrip).length,
      }))
    }
    const groupedRecords = new Map<string, CancellationRecord[]>()
    for (const record of records) {
      const key = JSON.stringify([record.line, record.serviceDate, record.direction, record.destination, record.stationId ?? record.station, record.directionBasis === 'unavailable' ? record.tripId : null])
      groupedRecords.set(key, [...(groupedRecords.get(key) ?? []), record])
    }
    for (const items of groupedRecords.values()) {
      if (items.length < 2) continue
      sequences.push({
        line: items[0].line,
        direction: items[0].direction,
        destination: items[0].destination,
        stationId: items[0].stationId ?? null,
        station: items[0].station,
        from: Math.min(...items.map(item => item.at)),
        to: Math.max(...items.map(item => item.at)),
        trips: new Set(items.map(item => item.tripId)).size,
        records: items.map(item => item.id),
      })
    }
    const serviceRange = this.rangeReport(from, to, trips)
    if (records.length === 0) warnings.push(...emptyWarnings('no-bus-cancellation-data',
      'No bus cancellations or skipped stops are recorded for the selected filters.'))
    timing.mark('recordsAndSequences')
    const report: CancellationReport = {
      generatedAt,
      lastCollectedAt: latestBusCollectionAt(trips),
      schemaVersion: 1,
      scope: { mode: 'bus', line: params.line ?? null, direction: params.direction ?? null, station: params.station ?? null, from, to },
      serviceRange,
      summary: {
        confirmed: records.length,
        fullTrip,
        partialTrip,
        shortTurn: records.filter(record => record.shortTurn).length,
        finalTrip: finalTrips.length,
        consecutive: sequences.length,
        sequences: sequences.length,
        reinstatements: 0,
        rate: scheduledDepartures > 0 ? records.length / scheduledDepartures : null,
        rateSupported: scheduledDepartures > 0,
        scheduledDepartures,
      },
      byRoute: groups(record => record.line),
      byStation: groups(record => stopName(this.catalog, record.station)),
      byDirection: groups(record => record.direction),
      byHour: groups(record => hourLabel(atlantaHour(record.at))),
      byDayOfWeek: groups(record => dayName(record.serviceDate)),
      finalTrips,
      consecutiveSequences: sequences,
      reinstatements: [],
      records,
      warnings,
      metricSupport: [
        metricSupport('Confirmed bus cancellations', 'Canceled GTFS trip updates and skipped-stop updates.'),
        metricSupport('Final-trip cancellations', 'Explicit cancellations matched to the full published final boarding opportunities by route, terminal-bound direction, destination and stop.',
          'Counts canceled trips, not changed boarding stops. Tied final departures may retain service. Unmatched archive schedules cannot establish final-trip status.'),
        metricSupport('Bus cancellation rate', 'Canceled bus trips divided by retained scheduled bus departures.'),
        metricSupport('Bus direction and destination', 'Trip ID, route, active service date and archived stop times verified against the published timetable.', 'Toward labels name the scheduled terminal, not a compass bearing or verified operation. Unmatched trips remain Unknown.'),
        metricSupport('Consecutive cancellations', 'Groups of cancellation records on the same route, service date, terminal-bound direction, destination and boarding stop.'),
      ],
    }
    timing.mark('reportAssembly')
    timing.finish({ from, to, trips: trips.length, records: records.length })
    return report
  }

  promotions(params: {
    latestServiceDay?: boolean
    from?: string | null
    to?: string | null
    line?: string | null
    direction?: string | null
    station?: string | null
    destination?: string | null
  }): PromotionReport {
    const timing = historyTiming('bus-promotions')
    const generatedAt = Date.now()
    const { from, to } = this.resolveRange(params)
    timing.mark('resolveRange')
    const warnings: DataQualityWarning[] = []
    const loaded = this.loadTrips({ from, to, line: params.line, station: params.station })
    timing.mark('loadTrips')
    warnings.push(...loaded.warnings)
    const trips = loaded.trips
    const records: PromotionRecord[] = []
    for (const serviceDate of new Set(trips.map(trip => trip.serviceDate))) {
      const candidates: BusTrip[] = []
      const warnUnverified = (trip: BusTrip) => {
        if (trip.metadata.reasonCode !== 'service-date-inactive') warnings.push({ code: 'unverified-bus-cancellation', severity: 'warning',
          message: `Canceled trip ${trip.tripId} on ${serviceDate} could not be verified against the published timetable; excluded from promotions.` })
      }
      for (const trip of trips.filter(item => item.serviceDate === serviceDate && item.latest.canceled)) {
        if (trip.metadata.basis === 'matched-timetable') candidates.push(trip)
        else warnUnverified(trip)
      }
      timing.mark(`eligibleCancellations:${serviceDate}`)
      // No verified canceled trip can change the final boarding opportunity for this day.
      if (candidates.length === 0) continue
      const published = this.publishedFinals(serviceDate, timing)
      const canceled = new Map<string, BusTrip>()
      for (const trip of candidates) {
        // Refuse to reinterpret old evidence using a changed or unmatched timetable.
        const valid = published.matchedCalls(trip).length > 0
        if (valid) canceled.set(trip.tripId, trip)
        else warnUnverified(trip)
      }
      timing.mark(`cancellationMatching:${serviceDate}`)
      if (canceled.size === 0) continue
      const changes = published.changes(new Set(canceled.keys()))
      timing.mark(`finalBusChanges:${serviceDate}`)
      for (const change of changes) {
        const { original, revised, canceledTrips } = change
        if (params.line && ![original.routeId, routeName(this.catalog, original.routeId)].some(value => value.toUpperCase() === params.line!.toUpperCase())) continue
        if (params.station && ![original.stopId, stopName(this.catalog, original.stopId)].some(value => value.toUpperCase() === params.station!.toUpperCase())) continue
        if (params.destination && original.destination !== params.destination) continue
        if (params.direction && original.direction !== params.direction) continue
        const evidence = canceledTrips.map(id => canceled.get(id)!)
        records.push({
          id: records.length + 1, at: Math.max(...evidence.map(trip => trip.latest.observedAt)),
          alertId: null, alertUrl: null, alertTitle: null, serviceDate,
          line: routeName(this.catalog, original.routeId), direction: original.direction,
          destination: original.destination, station: stopName(this.catalog, original.stopId), level: 'station',
          originalScheduledDeparture: original.departure, revisedFinalDeparture: revised.departure,
          departureDeadlineChangeMs: revised.departure - original.departure,
          cancellationCount: canceledTrips.length, shortTurn: false,
          retroactiveDeathGate: false, cascadingTransferFailure: false, deathGateReversal: false,
          reversedAt: null, duplicates: 0, evidenceUrl: null,
          historicalReconstruction: true, observedInRealTime: false,
          promotionReason: 'Explicit final-trip cancellation moved the last scheduled boarding opportunity earlier; remaining bus operation is not verified',
        })
      }
    }
    timing.mark('promotionRecords')
    const groups = (keyOf: (record: PromotionRecord) => string): PromotionGroup[] => {
      const map = new Map<string, PromotionRecord[]>()
      for (const record of records) {
        const label = keyOf(record)
        map.set(label, [...(map.get(label) ?? []), record])
      }
      return [...map.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([label, items]) => ({
        label,
        promotions: items.length,
        routeLevel: 0,
        stationLevel: items.length,
        destinationLevel: 0,
        journeyLevel: 0,
        chained: items.filter(record => record.cancellationCount > 1).length,
        retroactiveDeathGates: 0,
        cascadingTransferFailures: 0,
        deathGateReversals: 0,
        medianServiceWindowReductionMs: median(items.map(record => -record.departureDeadlineChangeMs)),
        maxServiceWindowReductionMs: Math.max(...items.map(record => -record.departureDeadlineChangeMs), -Infinity),
      }))
    }
    const sequences: PromotionSequence[] = []
    const reductions = records.map(record => -record.departureDeadlineChangeMs)
    const daysWithObservations = new Set(trips.map(trip => trip.serviceDate)).size
    const observationSamples = trips.reduce((sum, trip) => sum + trip.updates.length, 0)
    const serviceRange = this.rangeReport(from, to, trips)
    if (records.length === 0) warnings.push(...emptyWarnings('no-bus-promotion-data',
      'No verified final-service cancellations moved the last scheduled boarding opportunity earlier for the selected filters.'))
    else warnings.push({ code: 'scheduled-bus-promotions', severity: 'info',
      message: 'Bus promotions compare the full published service-day timetable with explicit trip cancellations. Remaining departures are scheduled service, not verified operation. Direction labels describe the scheduled terminal. Skipped stops alone do not establish a promotion or short turn.' })
    timing.mark('summaries')
    const report: PromotionReport = {
      generatedAt,
      lastCollectedAt: latestBusCollectionAt(trips),
      schemaVersion: 1,
      scope: { mode: 'bus', line: params.line ?? null, direction: params.direction ?? null, station: params.station ?? null,
        destination: params.destination ?? null, from, to },
      serviceRange,
      summary: {
        totalPromotions: records.length,
        routeLevel: 0,
        stationLevel: records.length,
        destinationLevel: 0,
        journeyLevel: 0,
        chainedPromotions: records.filter(record => record.cancellationCount > 1).length,
        retroactiveDeathGates: 0,
        cascadingTransferFailures: 0,
        deathGateReversals: 0,
        historicalReconstructions: records.length,
        observedInRealTime: 0,
        averageServiceWindowReductionMs: round(reductions.length ? reductions.reduce((sum, value) => sum + value, 0) / reductions.length : null),
        medianServiceWindowReductionMs: round(median(reductions)),
        maxServiceWindowReductionMs: reductions.length > 0 ? Math.max(...reductions) : null,
        scheduledDepartures: trips.reduce((sum, trip) => sum + trip.scheduledCalls.filter(call => call.departure !== null).length, 0),
      },
      byRoute: groups(record => record.line),
      byStation: groups(record => record.station ?? 'Unspecified'),
      byDirection: groups(record => record.direction),
      byDestination: groups(record => record.destination),
      byHour: groups(record => hourLabel(atlantaHour(record.at))),
      byDayOfWeek: groups(record => dayName(record.serviceDate)),
      chainedSequences: sequences,
      retroactiveDeathGates: [],
      cascadingTransferFailures: [],
      deathGateReversals: [],
      records,
      warnings,
      metricSupport: [
        metricSupport('Final-service cancellation promotions', 'Full published service-day schedule and explicitly canceled final trips at each boarding stop and destination.',
          'Remaining service is scheduled, not observed. Historical evidence must match the bundled timetable. Skipped-stop promotions and actual short turns are not established.'),
      ],
      observationCoverage: {
        totalServiceDays: serviceRange.days,
        daysWithPromotions: new Set(records.map(record => record.serviceDate)).size,
        daysWithObservations,
        sampleSize: observationSamples,
        completeness: serviceRange.days > 0 ? daysWithObservations / serviceRange.days : 0,
      },
    }
    timing.mark('reportAssembly')
    timing.finish({ from, to, trips: trips.length, records: records.length })
    return report
  }

  prediction(params: {
    latestServiceDay?: boolean
    from?: string | null
    to?: string | null
    line?: string | null
    direction?: string | null
    station?: string | null
    finalTripsOnly?: boolean
  }): PredictionReport {
    const generatedAt = Date.now()
    const { from, to } = this.resolveRange(params)
    const warnings: DataQualityWarning[] = []
    const loaded = this.loadTrips({ from, to, line: params.line, station: params.station, direction: params.direction })
    warnings.push(...loaded.warnings)
    const trips = loaded.trips
    const finalTripKeys = this.finalTripKeys(trips, params.station)
    const observations: PredictionObservation[] = []
    for (const trip of trips) {
      if (params.finalTripsOnly && !finalTripKeys.has(`${trip.serviceDate}\u0000${trip.tripId}`)) continue
      const { bySequence, byStop } = scheduledMaps(trip.scheduledCalls)
      for (const update of trip.updates) {
        if (update.canceled) continue
        for (const call of update.calls) {
          if (call.skipped || call.noData) continue
          const scheduled = matchScheduledCall(call, bySequence, byStop)
          if (!scheduled || scheduled.departure === null) continue
          const predictedTime = call.departure ?? (call.departureDelay !== null ? scheduled.departure + call.departureDelay * 1000 : null)
          if (predictedTime === null) continue
          const horizon = horizonFor((scheduled.departure - update.observedAt) / 1000)
          if (horizon === null) continue
          observations.push({
            tripId: trip.tripId,
            route: trip.route,
            direction: trip.metadata.direction,
            stopId: call.stopId ?? scheduled.stopId,
            serviceDate: trip.serviceDate,
            at: update.observedAt,
            scheduledDeparture: scheduled.departure,
            predictedTime,
            errorSeconds: (predictedTime - scheduled.departure) / 1000,
            horizon,
          })
        }
      }
    }
    const accuracyGroup = (label: string, items: PredictionObservation[]): PredictionAccuracyGroup => {
      const horizons = Object.fromEntries(HORIZONS.map(horizon => [
        horizon,
        accuracyStats(items.filter(item => item.horizon === horizon).map(item => item.errorSeconds)),
      ])) as Record<1 | 3 | 5 | 10 | 15 | 30, PredictionAccuracyStats>
      return { label, horizons }
    }
    const accuracyByHorizon = [accuracyGroup('All', observations)]
    const accuracyByRoute = [...new Set(observations.map(item => item.route))].sort()
      .map(label => accuracyGroup(label, observations.filter(item => item.route === label)))
    const accuracyByStation = [...new Set(observations.map(item => stopName(this.catalog, item.stopId)))].sort()
      .map(label => accuracyGroup(label, observations.filter(item => stopName(this.catalog, item.stopId) === label)))
    const accuracyByDirection = [...new Set(observations.map(item => item.direction))].sort()
      .map(label => accuracyGroup(label, observations.filter(item => item.direction === label)))
    const accuracyByHour = [...new Set(observations.map(item => hourLabel(atlantaHour(item.scheduledDeparture))))].sort()
      .map(label => accuracyGroup(label, observations.filter(item => hourLabel(atlantaHour(item.scheduledDeparture)) === label)))
    const accuracyByDayOfWeek = [...new Set(observations.map(item => dayName(item.serviceDate)))].sort()
      .map(label => accuracyGroup(label, observations.filter(item => dayName(item.serviceDate) === label)))
      .sort((left, right) => DAY_NAMES.indexOf(left.label) - DAY_NAMES.indexOf(right.label))
    const stabilityStats = (items: PredictionObservation[]): PredictionStabilityStats => {
      const grouped = new Map<string, PredictionObservation[]>()
      for (const item of items) {
        const key = `${item.tripId}\u0000${item.stopId}`
        grouped.set(key, [...(grouped.get(key) ?? []), item])
      }
      let suddenChanges = 0
      let countdownResets = 0
      let frozenPredictions = 0
      let oscillationEvents = 0
      let persistingBeyondTarget = 0
      for (const group of grouped.values()) {
        group.sort((left, right) => left.at - right.at)
        let previous: PredictionObservation | null = null
        let sameStreak = 0
        let lastSign = 0
        for (const current of group) {
          if (previous) {
            if (Math.abs(current.predictedTime - previous.predictedTime) > 5 * 60_000) suddenChanges++
            if (current.predictedTime < previous.predictedTime - 1000) countdownResets++
            sameStreak = current.predictedTime === previous.predictedTime ? sameStreak + 1 : 0
            if (sameStreak >= 2) frozenPredictions++
            const sign = Math.sign(current.errorSeconds)
            if (lastSign !== 0 && sign !== 0 && sign !== lastSign) oscillationEvents++
            if (sign !== 0) lastSign = sign
          }
          if (current.predictedTime > current.scheduledDeparture + 30 * 60_000) persistingBeyondTarget++
          previous = current
        }
      }
      return {
        totalPredictions: items.length,
        suddenChanges,
        countdownResets,
        frozenPredictions,
        disappearingPredictions: 0,
        reappearingPredictions: 0,
        oscillationEvents,
        persistingBeyondTarget,
      }
    }
    const stabilityGroup = (label: string, items: PredictionObservation[]): PredictionStabilityGroup => ({ label, stats: stabilityStats(items) })
    const stabilityByRoute = [...new Set(observations.map(item => item.route))].sort()
      .map(label => stabilityGroup(label, observations.filter(item => item.route === label)))
    const stabilityByStation = [...new Set(observations.map(item => stopName(this.catalog, item.stopId)))].sort()
      .map(label => stabilityGroup(label, observations.filter(item => stopName(this.catalog, item.stopId) === label)))
    const canceled = trips.filter(trip => trip.latest.canceled)
    const cancellationPredictions: CancellationPredictionStats = {
      confirmedCancellationsWithPredictions: canceled.filter(trip => trip.updates.some(update => !update.canceled && update.calls.length > 0)).length,
      predictionsPersistingAfterCancellation: 0,
      countdownResetsAfterCancellation: 0,
      predictionsReappearingForCancelledTrips: 0,
      reinstatementPredictions: canceled.filter(trip => trip.updates.some(update => update.canceled)
        && trip.updates.some(update => !update.canceled)).length,
      meanPersistenceMs: round(median(canceled.flatMap(trip => {
        const canceledAt = Math.min(...trip.updates.filter(update => update.canceled).map(update => update.observedAt))
        const later = trip.updates.filter(update => !update.canceled && update.observedAt > canceledAt)
        return later.length ? [Math.min(...later.map(update => update.observedAt)) - canceledAt] : []
      }))),
      medianPersistenceMs: round(median(canceled.flatMap(trip => {
        const canceledAt = Math.min(...trip.updates.filter(update => update.canceled).map(update => update.observedAt))
        const later = trip.updates.filter(update => !update.canceled && update.observedAt > canceledAt)
        return later.length ? [Math.min(...later.map(update => update.observedAt)) - canceledAt] : []
      }))),
    }
    const lastTrips = trips.filter(trip => finalTripKeys.has(`${trip.serviceDate}\u0000${trip.tripId}`))
    const finalTripPredictions: FinalTripPredictionStats = {
      originalFinalDepartures: lastTrips.length,
      promotedUltimateDepartures: 0,
      finalViableJourneyPredictions: 0,
      instabilityNearDeathGates: 0,
      predictionsPersistingForCancelledUltimateTrips: lastTrips.filter(trip => trip.latest.canceled).length,
      predictionChangesAffectingFinalConnections: 0,
    }
    const serviceRange = this.rangeReport(from, to, trips)
    if (observations.length === 0) warnings.push(...emptyWarnings('no-bus-prediction-data',
      'No bus prediction snapshots are available for the selected filters.'))
    else warnings.push({ code: 'bus-prediction-limits', severity: 'info',
      message: 'Bus accuracy is measured against the timetable because separately observed arrival times are not stored; stability counts changes across archived GTFS-RT updates.' })
    const dates = new Set(observations.map(item => item.serviceDate))
    return {
      generatedAt,
      lastCollectedAt: latestBusCollectionAt(trips),
      schemaVersion: 1,
      scope: { mode: 'bus', line: params.line ?? null, direction: params.direction ?? null, station: params.station ?? null,
        from, to, finalTripsOnly: Boolean(params.finalTripsOnly) },
      serviceRange,
      summary: {
        totalPredictionsAnalyzed: observations.length,
        totalTripStopEvents: observations.length,
        accuracyAvailable: observations.length > 0,
        stabilityAvailable: observations.length > 0,
        cancellationIntegrationAvailable: canceled.length > 0,
        finalTripIntegrationAvailable: lastTrips.length > 0,
      },
      accuracyByHorizon,
      accuracyByRoute,
      accuracyByStation,
      accuracyByDirection,
      accuracyByHour,
      accuracyByDayOfWeek,
      stabilityByRoute,
      stabilityByStation,
      cancellationPredictions,
      finalTripPredictions,
      observationCoverage: {
        totalServiceDays: serviceRange.days,
        daysWithPredictions: dates.size,
        daysWithVerifiedObservations: 0,
        predictionSampleSize: observations.length,
        verifiedObservationSampleSize: 0,
        completeness: serviceRange.days > 0 ? dates.size / serviceRange.days : 0,
      },
      warnings,
      metricSupport: [
        metricSupport('Bus prediction accuracy', 'GTFS-RT update times compared with scheduled times; no separate observed-arrival snapshot is stored.',
          'This measures delay relative to schedule, not forecast-versus-realized error.'),
        metricSupport('Bus prediction stability', 'Changes in predicted departure times across archived updates for the same trip and stop.'),
        metricSupport('Cancellation and final-trip integration', 'Canceled final trips and reinstatement-like updates inferred from update history.',
          'Reinstatements are inferred from later non-canceled updates.'),
      ],
    }
  }

  reliability(params: {
    latestServiceDay?: boolean
    from?: string | null
    to?: string | null
    line?: string | null
    direction?: string | null
    station?: string | null
    destination?: string | null
    transferStation?: string | null
    incomingRoute?: string | null
    connectingRoute?: string | null
    transferMode?: 'rail-to-rail' | 'rail-to-bus' | 'bus-to-rail' | 'bus-to-bus' | null
    timeOfDay?: string | null
    dayOfWeek?: string | null
    finalConnectionsOnly?: boolean
    evidenceQuality?: 'all' | 'observed' | 'predicted' | 'scheduled'
  }): ReliabilityReport {
    const generatedAt = Date.now()
    const { from, to } = this.resolveRange(params)
    const warnings: DataQualityWarning[] = []
    if (params.transferMode && params.transferMode !== 'bus-to-bus') warnings.push({ code: 'bus-transfer-mode-unavailable', severity: 'info',
      message: 'Only bus-to-bus connections are available for bus reliability.' })
    const loaded = this.loadTrips({ from, to, line: null, station: null })
    warnings.push(...loaded.warnings)
    const trips = loaded.trips
    const transferStationFilter = params.transferStation ?? params.station
    const matchesRoute = (route: string, filter: string | null | undefined) => {
      if (!filter) return true
      const value = filter.toUpperCase()
      return route.toUpperCase() === value
    }
    const connections: TransferConnection[] = []
    let id = 1
    for (const date of new Set(trips.map(trip => trip.serviceDate))) {
      const publishedFinals = this.publishedFinals(date)
      const dateTrips = trips.filter(trip => trip.serviceDate === date)
      const byStop = new Map<string, BusTrip[]>()
      for (const trip of dateTrips) {
        for (const call of trip.scheduledCalls) {
          const list = byStop.get(call.stopId) ?? []
          list.push(trip)
          byStop.set(call.stopId, list)
        }
      }
      for (const [stopId, stopTrips] of byStop) {
        for (let i = 0; i < stopTrips.length; i++) {
          for (let j = 0; j < stopTrips.length; j++) {
            if (i === j) continue
            const incoming = stopTrips[i]
            const connecting = stopTrips[j]
            const incomingCall = incoming.scheduledCalls.find(call => call.stopId === stopId)
            const connectingCall = connecting.scheduledCalls.find(call => call.stopId === stopId)
            if (!incomingCall || !connectingCall) continue
            if (incomingCall.arrival === null && incomingCall.departure === null) continue
            if (connectingCall.departure === null && connectingCall.arrival === null) continue
            const incomingArrival = incomingCall.arrival ?? incomingCall.departure
            const connectingDeparture = connectingCall.departure ?? connectingCall.arrival
            if (incomingArrival === null || connectingDeparture === null) continue
            if (connectingDeparture < incomingArrival || connectingDeparture - incomingArrival > MAX_TRANSFER_WINDOW_MS) continue
            const incomingLatest = incoming.latest
            const connectingLatest = connecting.latest
            const incomingUpdateCall = incomingLatest.calls.find(call => call.stopId === stopId)
            const connectingUpdateCall = connectingLatest.calls.find(call => call.stopId === stopId)
            const incomingPredicted = incomingUpdateCall?.departure ?? incomingUpdateCall?.arrival
              ?? ((incomingUpdateCall?.departureDelay !== null && incomingUpdateCall?.departureDelay !== undefined)
                ? incomingArrival + incomingUpdateCall.departureDelay * 1000 : null)
            const connectingPredicted = connectingUpdateCall?.departure ?? connectingUpdateCall?.arrival
              ?? ((connectingUpdateCall?.departureDelay !== null && connectingUpdateCall?.departureDelay !== undefined)
                ? connectingDeparture + connectingUpdateCall.departureDelay * 1000 : null)
            const scheduledMargin = connectingDeparture - incomingArrival
            const predictedMargin = incomingPredicted !== null && connectingPredicted !== null
              ? connectingPredicted - incomingPredicted : null
            const finalConnection = connecting.metadata.basis === 'matched-timetable' && publishedFinals.isFinalTrip(connecting, candidate => candidate === stopId)
            if (params.direction && connecting.metadata.direction.toUpperCase() !== params.direction.toUpperCase()) continue
            if (params.destination && connecting.metadata.destination.toUpperCase() !== params.destination.toUpperCase()) continue
            if (params.incomingRoute && !matchesRoute(incoming.route, params.incomingRoute)) continue
            if (params.connectingRoute && !matchesRoute(connecting.route, params.connectingRoute)) continue
            if (params.line && !matchesRoute(incoming.route, params.line) && !matchesRoute(connecting.route, params.line)) continue
            if (transferStationFilter && stopName(this.catalog, stopId) !== transferStationFilter
              && stopId !== transferStationFilter) continue
            if (params.finalConnectionsOnly && !finalConnection) continue
            if (params.transferMode && params.transferMode !== 'bus-to-bus') continue
            const connectingHour = atlantaHour(connectingDeparture)
            if (params.timeOfDay && !params.timeOfDay.startsWith(String(connectingHour).padStart(2, '0'))) continue
            if (params.dayOfWeek && dayName(date) !== params.dayOfWeek) continue
            connections.push({
              id: id++,
              serviceDate: date,
              transferStation: stopName(this.catalog, stopId),
              incomingRoute: incoming.route,
              incomingMode: 'bus',
              incomingDirection: incoming.metadata.direction,
              incomingDestination: incoming.metadata.destination,
              incomingTripId: incoming.tripId,
              incomingScheduledArrival: incomingArrival,
              incomingPredictedArrival: incomingPredicted,
              incomingObservedArrival: null,
              connectingRoute: connecting.route,
              connectingMode: 'bus',
              connectingDirection: connecting.metadata.direction,
              connectingDestination: connecting.metadata.destination,
              connectingTripId: connecting.tripId,
              connectingScheduledDeparture: connectingDeparture,
              connectingPredictedDeparture: connectingPredicted,
              connectingObservedDeparture: null,
              requiredTransferTimeMs: 0,
              boardingBufferMs: 0,
              scheduledMarginMs: scheduledMargin,
              predictedMarginMs: predictedMargin,
              observedMarginMs: null,
              scheduledFeasible: scheduledMargin >= 0,
              predictedFeasible: predictedMargin === null ? null : predictedMargin >= 0,
              observedFeasible: null,
              finalConnection,
              ultimatePromotion: false,
              chainedPromotion: false,
              retroactiveDeathGate: false,
              cascadingFailure: false,
              deathGateReversal: false,
              confirmedReinstatement: false,
              serviceWindowReductionMs: null,
              transferMode: 'bus-to-bus',
            })
          }
        }
      }
    }
    const scheduledMargins = connections.map(connection => connection.scheduledMarginMs)
    const predictedMargins = connections.map(connection => connection.predictedMarginMs).filter((value): value is number => value !== null)
    const group = <T extends { label: string }>(
      labelOf: (connection: TransferConnection) => string,
      extra: (items: TransferConnection[]) => Omit<T, 'label'>,
    ): T[] => {
      const map = new Map<string, TransferConnection[]>()
      for (const connection of connections) {
        const label = labelOf(connection)
        map.set(label, [...(map.get(label) ?? []), connection])
      }
      return [...map.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([label, items]) => ({
        label,
        ...extra(items),
      })) as T[]
    }
    const stationGroup = (items: TransferConnection[]) => ({
      connections: items.length,
      scheduledFeasible: items.filter(item => item.scheduledFeasible).length,
      predictedFeasible: items.filter(item => item.predictedFeasible === true).length,
      observedFeasible: 0,
      observedInfeasible: 0,
      medianScheduledMarginMs: round(median(items.map(item => item.scheduledMarginMs))),
      medianObservedMarginMs: null,
      p10ObservedMarginMs: null,
      cancellations: 0,
      delays: items.filter(item => item.predictedMarginMs === null || item.predictedMarginMs < 0).length,
      finalConnectionVulnerabilities: items.filter(item => item.finalConnection && item.scheduledMarginMs < 0).length,
      cascadingFailures: 0,
    })
    const routeGroup = stationGroup
    const hourGroup = (items: TransferConnection[]) => ({
      connections: items.length,
      scheduledFeasible: items.filter(item => item.scheduledFeasible).length,
      predictedFeasible: items.filter(item => item.predictedFeasible === true).length,
      observedFeasible: 0,
      observedInfeasible: 0,
      medianScheduledMarginMs: round(median(items.map(item => item.scheduledMarginMs))),
      medianObservedMarginMs: null,
      p10ObservedMarginMs: null,
      cancellations: 0,
      delays: items.filter(item => item.predictedMarginMs === null || item.predictedMarginMs < 0).length,
    })
    const dayGroup = hourGroup
    const modeGroup = (items: TransferConnection[]) => ({
      mode: 'bus-to-bus' as const,
      connections: items.length,
      scheduledFeasible: items.filter(item => item.scheduledFeasible).length,
      predictedFeasible: items.filter(item => item.predictedFeasible === true).length,
      observedFeasible: 0,
      observedInfeasible: 0,
      medianScheduledMarginMs: round(median(items.map(item => item.scheduledMarginMs))),
      medianObservedMarginMs: null,
      p10ObservedMarginMs: null,
      cancellations: 0,
      delays: items.filter(item => item.predictedMarginMs === null || item.predictedMarginMs < 0).length,
      finalConnectionVulnerabilities: items.filter(item => item.finalConnection && item.scheduledMarginMs < 0).length,
      cascadingFailures: 0,
    })
    const byStation = group<TransferStationGroup>(connection => connection.transferStation,
      items => ({ ...stationGroup(items), medianObservedMarginMs: null, p10ObservedMarginMs: null }))
    const byIncomingRoute = group<TransferRouteGroup>(connection => connection.incomingRoute,
      items => ({ ...routeGroup(items) }))
    const byConnectingRoute = group<TransferRouteGroup>(connection => connection.connectingRoute,
      items => ({ ...routeGroup(items) }))
    const byTransferMode = group<TransferModeGroup>(connection => connection.transferMode,
      items => ({ ...modeGroup(items) }))
    const byHour = group<TransferHourGroup>(connection => hourLabel(atlantaHour(connection.connectingScheduledDeparture)),
      items => ({ ...hourGroup(items) }))
    const byDayOfWeek = group<TransferDayGroup>(connection => dayName(connection.serviceDate),
      items => ({ ...dayGroup(items) }))
      .sort((left, right) => DAY_NAMES.indexOf(left.label) - DAY_NAMES.indexOf(right.label))
    const riskCounts: Record<RiskClassification, number> = {
      comfortable: 0, narrow: 0, critical: 0, infeasible: 0, unknown: 0,
    }
    for (const connection of connections) {
      if (connection.scheduledMarginMs >= 5 * 60_000) riskCounts.comfortable++
      else if (connection.scheduledMarginMs >= 0) riskCounts.narrow++
      else if (connection.scheduledMarginMs < -10 * 60_000) riskCounts.infeasible++
      else riskCounts.critical++
    }
    const marginDistribution: MarginDistributionBucket[] = [
      { bucket: '< -15 min', scheduled: scheduledMargins.filter(value => value < -15 * 60_000).length,
        predicted: predictedMargins.filter(value => value < -15 * 60_000).length, observed: 0 },
      { bucket: '-15 to 0 min', scheduled: scheduledMargins.filter(value => value >= -15 * 60_000 && value < 0).length,
        predicted: predictedMargins.filter(value => value >= -15 * 60_000 && value < 0).length, observed: 0 },
      { bucket: '0 to 5 min', scheduled: scheduledMargins.filter(value => value >= 0 && value < 5 * 60_000).length,
        predicted: predictedMargins.filter(value => value >= 0 && value < 5 * 60_000).length, observed: 0 },
      { bucket: '5 to 15 min', scheduled: scheduledMargins.filter(value => value >= 5 * 60_000 && value < 15 * 60_000).length,
        predicted: predictedMargins.filter(value => value >= 5 * 60_000 && value < 15 * 60_000).length, observed: 0 },
      { bucket: '> 15 min', scheduled: scheduledMargins.filter(value => value >= 15 * 60_000).length,
        predicted: predictedMargins.filter(value => value >= 15 * 60_000).length, observed: 0 },
    ]
    const serviceRange = this.rangeReport(from, to, trips)
    if (connections.length === 0) warnings.push(...emptyWarnings('no-bus-connection-data',
      'No bus-to-bus connections could be derived from the retained bus trip schedules and updates for the selected filters.'))
    const daysWithConnections = new Set(connections.map(connection => connection.serviceDate)).size
    const historicalReliability = {
      observedFeasibleCount: 0,
      observedInfeasibleCount: 0,
      observedFeasibleRate: null,
      observedInfeasibleRate: null,
      medianTransferMarginMs: round(median(predictedMargins)),
      p10TransferMarginMs: percentile(predictedMargins, 0.1),
      cancellationFailureCount: 0,
      delayFailureCount: connections.filter(connection => connection.predictedMarginMs !== null && connection.predictedMarginMs < 0).length,
      finalConnectionVulnerabilityCount: connections.filter(connection => connection.finalConnection && connection.scheduledMarginMs < 0).length,
      sampleSize: connections.length,
      observationCoverage: serviceRange.days > 0 ? daysWithConnections / serviceRange.days : 0,
      evidenceQuality: (connections.length < 10 ? 'insufficient' : connections.length < 30 ? 'sparse' : 'sufficient') as 'insufficient' | 'sparse' | 'sufficient',
    }
    return {
      generatedAt,
      lastCollectedAt: latestBusCollectionAt(trips),
      schemaVersion: 1,
      scope: {
        mode: 'bus',
        line: params.line ?? null,
        direction: params.direction ?? null,
        station: params.station ?? null,
        destination: params.destination ?? null,
        from,
        to,
        transferStation: params.transferStation ?? null,
        incomingRoute: params.incomingRoute ?? null,
        connectingRoute: params.connectingRoute ?? null,
        transferMode: 'bus-to-bus',
        timeOfDay: params.timeOfDay ?? null,
        dayOfWeek: params.dayOfWeek ?? null,
        finalConnectionsOnly: Boolean(params.finalConnectionsOnly),
        evidenceQuality: (params.evidenceQuality ?? 'all') as 'all' | 'observed' | 'predicted' | 'scheduled',
      },
      serviceRange,
      summary: {
        totalConnectionsAnalyzed: connections.length,
        scheduledFeasible: connections.filter(connection => connection.scheduledFeasible).length,
        predictedFeasible: connections.filter(connection => connection.predictedFeasible === true).length,
        observedFeasible: 0,
        observedInfeasible: 0,
        medianScheduledMarginMs: round(median(scheduledMargins)),
        medianPredictedMarginMs: round(median(predictedMargins)),
        medianObservedMarginMs: null,
        p10ScheduledMarginMs: percentile(scheduledMargins, 0.1),
        p10PredictedMarginMs: percentile(predictedMargins, 0.1),
        p10ObservedMarginMs: null,
        negativeScheduledMargins: scheduledMargins.filter(value => value < 0).length,
        negativePredictedMargins: predictedMargins.filter(value => value < 0).length,
        negativeObservedMargins: 0,
        cancellationRelatedFailures: 0,
        delayRelatedFailures: connections.filter(connection => connection.predictedMarginMs !== null && connection.predictedMarginMs < 0).length,
        finalConnectionVulnerabilities: connections.filter(connection => connection.finalConnection && connection.scheduledMarginMs < 0).length,
        cascadingJourneyFailures: 0,
        historicalRescues: 0,
        serviceWindowReductions: 0,
        observationCoverage: serviceRange.days > 0 ? daysWithConnections / serviceRange.days : 0,
      },
      connectionsByTransferStation: byStation,
      connectionsByIncomingRoute: byIncomingRoute,
      connectionsByConnectingRoute: byConnectingRoute,
      connectionsByTransferMode: byTransferMode,
      connectionsByHour: byHour,
      connectionsByDayOfWeek: byDayOfWeek,
      historicalReliability,
      cascadingStrandEvents: [],
      historicalRescues: [],
      serviceWindowReductions: [],
      riskClassificationCounts: riskCounts,
      transferMarginDistribution: marginDistribution,
      warnings,
      metricSupport: [
        metricSupport('Bus-to-bus scheduled feasibility', 'Scheduled departure and arrival times from GTFS trip schedules.'),
        metricSupport('Bus-to-bus predicted feasibility', 'Latest GTFS-RT update delays applied to scheduled times.'),
        metricSupport('Observed transfer feasibility', 'Not available for bus because stop-level observed arrivals are not stored.',
          'Bus positions are retained but not matched to trip stop passages in this report.'),
      ],
      observationCoverage: {
        totalServiceDays: serviceRange.days,
        daysWithConnections: daysWithConnections,
        sampleSize: connections.length,
        completeness: serviceRange.days > 0 ? daysWithConnections / serviceRange.days : 0,
      },
    }
  }
}
