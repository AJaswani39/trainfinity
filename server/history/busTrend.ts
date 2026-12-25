import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import type { BusCallUpdate, BusHistoryUpdate } from '../../shared/bus.ts'
import type { TrendQuery } from '../../shared/history.ts'
import { dayMs } from '../../shared/atlantaTime.ts'
import { historyServiceDate } from '../../shared/historyDate.ts'
import { readBusCatalog } from '../busTimetable.ts'
import { normalizeServiceDate } from './coverage.ts'
import { buildArchivedBusTrend, resolveTrendWindows, type ArchivedBusTrip } from './trends.ts'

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

function buildDay(rows: ArchivedUpdate[], serviceDate: string, routes: ReturnType<typeof readBusCatalog>['routes']): ArchivedBusTrip[] {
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
        trip: { serviceDate, route: '', canceledAt: null, scheduledCalls: calls, predictions: [], skipped: [] },
        bySequence: new Map(calls.map(call => [call.sequence, call])),
        byStop, predicted: new Map(), skipped: new Map(),
      }
      trips.set(row.tripId, item)
    }
    if (row.routeId) item.trip.route = routes[row.routeId]?.[0] ?? row.routeId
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
  return [...trips.values()].map(({ trip, predicted, skipped }) => ({
    ...trip, predictions: [...predicted.values()], skipped: [...skipped.values()],
  }))
}

export class BusTrendArchive {
  private readonly days = new Map<string, { expiresAt: number; trips: ArchivedBusTrip[] }>()
  private readonly routes = readBusCatalog().routes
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
      for (let day = Date.parse(windows.previousWindow.from); day <= Date.parse(windows.currentWindow.to) && day <= tomorrow; day += dayMs) {
        const date = new Date(day).toISOString().slice(0, 10)
        let entry = this.days.get(date)
        if (!entry) {
          entry = { expiresAt: now + 60_000, trips: buildDay(read.all(date.replaceAll('-', '')) as unknown as ArchivedUpdate[], date, this.routes) }
          if (this.days.size >= 180) this.days.clear()
          this.days.set(date, entry)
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
