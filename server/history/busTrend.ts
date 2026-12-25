import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import type { BusCallUpdate, BusHistoryUpdate } from '../../shared/bus.ts'
import type { TrendQuery } from '../../shared/history.ts'
import { dayMs, serviceDayStart } from '../../shared/atlantaTime.ts'
import { historyServiceDate } from '../../shared/historyDate.ts'
import { readBusCatalog } from '../busTimetable.ts'
import { normalizeServiceDate } from './coverage.ts'
import { buildArchivedBusTrend, resolveTrendWindows, type ArchivedBusTrip } from './trends.ts'
import { busPassagePilotRoute, inferBusStopPassages, type BusPositionSample } from './busStopPassage.ts'

interface ArchivedUpdate {
  tripId: string
  routeId: string | null
  observedAt: number
  evidence: string
  schedule: string | null
}

type ScheduledCall = BusHistoryUpdate['scheduledCalls'][number]

function matchScheduledCall(call: BusCallUpdate, bySequence: Map<number, ScheduledCall>, byStop: Map<string, ScheduledCall | null>) {
  if (call.sequence === null) return call.stopId === null ? undefined : byStop.get(call.stopId) ?? undefined
  const scheduled = bySequence.get(call.sequence)
  return scheduled && (call.stopId === null || scheduled.stopId === call.stopId) ? scheduled : undefined
}

function buildDay(
  rows: ArchivedUpdate[], serviceDate: string, catalog: ReturnType<typeof readBusCatalog>,
  positions: Map<string, BusPositionSample[]>,
): ArchivedBusTrip[] {
  const trips = new Map<string, {
    trip: ArchivedBusTrip
    bySequence: Map<number, ScheduledCall>
    byStop: Map<string, ScheduledCall | null>
    predicted: Map<number, ArchivedBusTrip['predictions'][number]>
    skipped: Map<string, ArchivedBusTrip['skipped'][number]>
  }>()
  for (const row of rows) {
    let item = trips.get(row.tripId)
    if (!item) {
      const calls: ScheduledCall[] = row.schedule ? JSON.parse(row.schedule) : []
      const byStop = new Map<string, ScheduledCall | null>()
      for (const call of calls) byStop.set(call.stopId, byStop.has(call.stopId) ? null : call)
      item = {
        trip: { serviceDate, route: '', canceledAt: null, scheduledCalls: calls, predictions: [], skipped: [], passages: [] },
        bySequence: new Map(calls.map(call => [call.sequence, call])),
        byStop, predicted: new Map(), skipped: new Map(),
      }
      trips.set(row.tripId, item)
    }
    if (row.routeId) item.trip.route = catalog.routes[row.routeId]?.[0] ?? row.routeId
    const evidence = JSON.parse(row.evidence) as { canceled: boolean; calls: BusCallUpdate[] }
    if (evidence.canceled) {
      item.trip.canceledAt ??= row.observedAt
      continue
    }
    for (const call of evidence.calls) {
      const scheduled = matchScheduledCall(call, item.bySequence, item.byStop)
      if (call.skipped) {
        const key = scheduled?.sequence ?? call.sequence ?? call.stopId
        if (key !== null) item.skipped.set(String(key), {
          stopId: scheduled?.stopId ?? call.stopId,
          at: scheduled?.departure ?? scheduled?.arrival ?? row.observedAt,
        })
        continue
      }
      if (call.noData || !scheduled || scheduled.departure === null) continue
      const delay = call.departure === null ? call.departureDelay : (call.departure - scheduled.departure) / 1000
      if (delay === null || !Number.isFinite(delay) || Math.abs(delay) > 7200) continue
      item.predicted.set(scheduled.sequence, {
        stopId: scheduled.stopId, at: scheduled.departure, delaySeconds: delay,
      })
    }
  }
  return [...trips.entries()].map(([id, { trip, predicted, skipped, bySequence }]) => {
    const samples = positions.get(id)
    const skippedStops = new Set([...skipped.values()].map(call => call.stopId))
    const passages = samples && trip.route === busPassagePilotRoute && trip.canceledAt === null
      ? inferBusStopPassages([...bySequence.values()], samples, catalog.stops).filter(passage => !skippedStops.has(passage.stopId))
      : []
    return { ...trip, predictions: [...predicted.values()], skipped: [...skipped.values()], passages }
  })
}

export class BusTrendArchive {
  private readonly days = new Map<string, { expiresAt: number; trips: ArchivedBusTrip[] }>()
  private readonly catalog = readBusCatalog()
  private readonly path: string

  constructor(path: string) {
    this.path = path
  }

  report(query: TrendQuery) {
    const now = Date.now()
    const today = historyServiceDate(now)
    if (!existsSync(this.path)) {
      return buildArchivedBusTrend(query, resolveTrendWindows(query, today), [], now)
    }
    const db = new DatabaseSync(this.path, { readOnly: true })
    try {
      db.exec('PRAGMA busy_timeout=2000; BEGIN')
      if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='trip_updates'").get()) {
        return buildArchivedBusTrend(query, resolveTrendWindows(query, today), [], now)
      }
      const newest = db.prepare('SELECT max(service_date) AS date FROM trip_updates').get()?.date
      const windows = resolveTrendWindows(query, typeof newest === 'string' ? normalizeServiceDate(newest) : today)
      const tomorrow = Date.parse(today) + dayMs
      for (const [date, entry] of this.days) {
        if (entry.expiresAt <= now) this.days.delete(date)
      }
      const trips: ArchivedBusTrip[] = []
      const read = db.prepare(`
        SELECT sample.trip_id AS tripId, sample.route_id AS routeId, sample.observed_at AS observedAt,
          sample.evidence, schedule.calls AS schedule
        FROM trip_updates AS sample LEFT JOIN trip_schedules AS schedule USING (trip_id, service_date)
        WHERE sample.service_date = ?
        ORDER BY sample.observed_at, sample.id
      `)
      const readPositions = query.line === busPassagePilotRoute ? db.prepare(`
        SELECT trip_id AS tripId, route_id AS routeId, vehicle_id AS vehicleId, observed_at AS at, latitude, longitude
        FROM positions WHERE observed_at >= ? AND observed_at < ? AND service_date = ?
          AND trip_id IS NOT NULL AND route_id IS NOT NULL
      `) : undefined
      for (let day = Date.parse(windows.previousWindow.from); day <= Date.parse(windows.currentWindow.to) && day <= tomorrow; day += dayMs) {
        const date = new Date(day).toISOString().slice(0, 10)
        const key = readPositions ? `pilot/${date}` : date
        let entry = this.days.get(key)
        if (!entry) {
          const compactDate = date.replaceAll('-', '')
          const positions = new Map<string, BusPositionSample[]>()
          if (readPositions) {
            const from = serviceDayStart(day) - 30 * 60_000
            const matches = readPositions.all(from, from + 2 * dayMs, compactDate) as unknown as
              (BusPositionSample & { tripId: string; routeId: string })[]
            for (const sample of matches) {
              if ((this.catalog.routes[sample.routeId]?.[0] ?? sample.routeId) !== busPassagePilotRoute) continue
              const group = positions.get(sample.tripId) ?? []
              group.push(sample)
              positions.set(sample.tripId, group)
            }
          }
          entry = { expiresAt: now + 60_000, trips: buildDay(read.all(compactDate) as unknown as ArchivedUpdate[], date, this.catalog, positions) }
          if (this.days.size >= 180) this.days.clear()
          this.days.set(key, entry)
        }
        for (const trip of entry.trips) trips.push(trip)
      }
      db.exec('COMMIT')
      return buildArchivedBusTrend(query, windows, trips, now)
    } finally {
      db.close()
    }
  }
}
