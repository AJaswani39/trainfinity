import assert from 'node:assert/strict'
import { test } from 'node:test'
import { atlantaHour } from '../../shared/atlantaTime.ts'
import type { DelayReport, HistoryEvent } from '../../shared/history.ts'
import type { RailAlert } from '../../shared/alerts.ts'
import type { RailArrival, Train } from '../../shared/rail.ts'
import { HistoryDatabase } from './database.ts'
import { DatabaseSync } from 'node:sqlite'

const base = Date.parse('2026-12-14T05:00:00Z')
const settings = { path: ':memory:', retentionDays: 30, gapAfter: 90_000 }
const railFilter = { line: 'GOLD', direction: 'N', station: 'ARTS CENTER' }

test('network-wide date queries use the scheduled index and retain latest-evidence semantics on older schemas', t => {
  type Scope = { from: string | null; to: string | null; line: string | null; direction: string | null; station: string | null }
  type Row = { departureId: number | null; predictedDelay: number | null; observedDelay: number | null }
  const db = new HistoryDatabase(settings)
  const probe = db as unknown as { db: DatabaseSync; readDelayObservations(scope: Scope): Row[]; readTrendSchedule(scope: Scope): unknown[] }
  const raw = probe.db
  const prepare = t.mock.method(raw, 'prepare')
  const scope: Scope = { from: '2020-01-13', to: '2020-01-13', line: null, direction: null, station: null }
  try {
    raw.exec(`WITH input(id) AS (VALUES(1),(2),(3))
      INSERT INTO departures(id,source_key,service_date,station,line,direction,destination,first_seen,last_seen,source_at,target_at,state)
        SELECT id,'source-'||id,'2020-01-13','FIVE POINTS','RED','N','Terminal',0,1000,0,60000,'active' FROM input`)
    const put = raw.prepare(`INSERT INTO events(departure_id,kind,certainty,source,at,target_at,delay,service_date,line,direction,destination,station)
      VALUES(?,?,'observed',?,?,?,?,?,'RED','N','Terminal','FIVE POINTS')`)
    const event = (departure: number | null, kind: string, at: number, target: number | null = null,
      delay: number | null = null, source = 'MARTA', date = '2020-01-13') => put.run(departure, kind, source, at, target, delay, date)
    for (const id of [1, 2, 3, null]) event(id, 'Scheduled', 900, 60000, null, 'GTFS')
    event(1, 'Prediction received', 950, null, 30)
    event(1, 'Prediction updated', 925, null, 90) // Inserted later, but observed earlier.
    event(1, 'Delay decreased', 950, null, 20) // Same observation time; newer ID wins.
    event(1, 'Prediction updated', 999, null, 500, 'Simulation')
    event(1, 'Arrival inferred', 960, 90000)
    event(1, 'Arrival inferred', 940, 180000)
    event(2, 'Confirmed cancellation', 970, null, null, 'Simulation')
    event(3, 'Prediction updated', 980) // Latest null delay must not fall back to an older value.
    event(3, 'Prediction updated', 970, null, 40)
    event(3, 'Arrival inferred', 999, 200000, null, 'Simulation')
    event(null, 'Scheduled', 850, 60000, null, 'GTFS', '2020-01-12')
    const rows = probe.readDelayObservations(scope)
    assert.deepEqual(rows.map(({ departureId, predictedDelay, observedDelay }) => ({ departureId, predictedDelay, observedDelay })), [
      { departureId: null, predictedDelay: null, observedDelay: null },
      { departureId: 1, predictedDelay: 20, observedDelay: 30 },
      { departureId: 3, predictedDelay: null, observedDelay: null },
    ])
    probe.readTrendSchedule(scope)
    const sqls = prepare.mock.calls.map(call => String(call.arguments[0]))
    const delaySql = sqls.find(sql => sql.includes('AS predictedDelaySeconds') && sql.includes('INDEXED BY'))!
    const scheduleSql = sqls.find(sql => sql.includes('AS targetAt') && sql.includes('INDEXED BY'))!
    assert.ok(delaySql)
    assert.ok(scheduleSql)
    for (const [sql, values] of [[delaySql, ['Simulation', scope.from, scope.to, 'Confirmed cancellation']],
      [scheduleSql, ['Simulation', scope.from, scope.to]]] as const) {
      const plan = raw.prepare('EXPLAIN QUERY PLAN ' + sql).all(...values)
      assert.ok(plan.some(row => String(row.detail).includes('SEARCH s USING INDEX events_scheduled_date_target')))
    }
    const scopes: Scope[] = [scope, { ...scope, from: null }, { ...scope, to: null },
      { ...scope, from: null, to: null }, { ...scope, line: 'RED' }, { ...scope, station: 'FIVE POINTS' }, { ...scope, direction: 'N' }]
    const expected = scopes.map(value => ({ delays: probe.readDelayObservations(value), scheduled: probe.readTrendSchedule(value) }))
    // A read-only pre-v8 archive has no scheduled-date index.
    raw.exec('DROP INDEX events_scheduled_date_target; PRAGMA user_version=7')
    scopes.forEach((value, index) => {
      assert.deepEqual(probe.readDelayObservations(value), expected[index].delays)
      assert.deepEqual(probe.readTrendSchedule(value), expected[index].scheduled)
    })
  } finally { db.close() }
})

function scheduledTrain(observedAt: number): Train {
  return {
    id: '401', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
    latitude: 33.78918, longitude: -84.38728, observedAt,
  }
}

function prediction(id: string, arrivalAt: number, delaySeconds: number, observedAt: number): RailArrival {
  return {
    id, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
    trainId: '401', arrivalAt, observedAt, realtime: true, delaySeconds,
  }
}

function cancellationAlert(): RailAlert {
  return {
    id: 'cancel-1', source: 'GTFS trip updates', sourceId: 'cancel-1', title: 'Red Line cancellation',
    text: 'Red Line northbound departure from Five Points was cancelled.',
    url: 'https://www.itsmarta.com/', publishedAt: null, listingExpiresAt: null,
    periods: [{ start: base, end: base + 3_600_000 }], category: 'cancellation', severity: 'severe',
    lines: ['RED'], stations: ['FIVE POINTS'], tripIds: [], segments: [],
    calls: [{ tripId: 'trip-1', serviceDate: '20261213', station: 'FIVE POINTS', line: 'RED', direction: 'N',
      destination: 'North Springs', kind: 'cancellation', scheduledArrival: base + 540_000,
      scheduledDeparture: base + 600_000 }],
  }
}

function seedScheduled(db: HistoryDatabase) {
  db.start(base)
  db.success(base + 1, { trains: [], arrivals: [] })
}

function findScheduled(db: HistoryDatabase): HistoryEvent[] {
  return db.history({}, 5000).events.filter(event =>
    event.kind === 'Scheduled' && event.line === railFilter.line && event.direction === railFilter.direction && event.station === railFilter.station)
}

test('delayStats median and p90 are deterministic', () => {
  const stats = (values: number[]): DelayReport['summary']['observed'] => {
    const sorted = [...values].sort((a, b) => a - b)
    const count = sorted.length
    if (count === 0) return { sampleSize: 0, median: null, p90: null, min: null, max: null, early: 0 }
    const mid = Math.floor(count / 2)
    const median = count % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
    const p90Index = Math.min(Math.max(Math.ceil(0.9 * count) - 1, 0), count - 1)
    return { sampleSize: count, median: Math.round(median * 100) / 100, p90: sorted[p90Index],
      min: sorted[0], max: sorted[count - 1], early: sorted.filter(value => value < 0).length }
  }
  assert.deepEqual(stats([]), { sampleSize: 0, median: null, p90: null, min: null, max: null, early: 0 })
  assert.deepEqual(stats([1, 2, 3]), { sampleSize: 3, median: 2, p90: 3, min: 1, max: 3, early: 0 })
  assert.deepEqual(stats([1, 2, 3, 4]), { sampleSize: 4, median: 2.5, p90: 4, min: 1, max: 4, early: 0 })
  assert.deepEqual(stats([0, 60, 120, 180, 300]), { sampleSize: 5, median: 120, p90: 300, min: 0, max: 300, early: 0 })
  assert.deepEqual(stats([-60, -30, 0, 30]), { sampleSize: 4, median: -15, p90: 30, min: -60, max: 30, early: 2 })
})

test('distinguishes observed delays from predicted delays', () => {
  const db = new HistoryDatabase(settings)
  try {
    seedScheduled(db)
    const [call] = findScheduled(db)
    assert.ok(call)
    const scheduledAt = call.targetAt!
    const serviceDate = call.serviceDate
    db.success(base + 1_000, { trains: [], arrivals: [prediction('pred-1', scheduledAt + 60_000, 60, base + 1_000)] })
    db.success(scheduledAt + 30_000, {
      trains: [scheduledTrain(scheduledAt + 30_000)],
      arrivals: [prediction('pred-1', scheduledAt + 60_000, 60, scheduledAt + 30_000)],
    })
    const params = { from: serviceDate, to: serviceDate, ...railFilter }
    const report = db.delayReport(params)
    assert.deepEqual(db.delayReport(params, true), {
      summary: { observed: report.summary.observed, predicted: report.summary.predicted },
      coverage: report.coverage,
      warnings: report.warnings,
    })
    db.warmNextTrendDay(Date.parse(serviceDate + 'T17:00:00Z'))
    assert.deepEqual(db.delayReport(params, true), {
      summary: { observed: report.summary.observed, predicted: report.summary.predicted },
      coverage: report.coverage,
      warnings: report.warnings,
    })
    assert.ok(report.coverage.departures > 0)
    assert.equal(report.coverage.withObserved, 1)
    assert.equal(report.coverage.withPredicted, 1)
    assert.equal(report.summary.observed.sampleSize, 1)
    assert.equal(report.summary.observed.median, 30)
    assert.equal(report.summary.observed.max, 30)
    assert.equal(report.summary.observed.early, 0)
    assert.equal(report.summary.predicted.sampleSize, 1)
    assert.equal(report.summary.predicted.median, 60)
    assert.equal(report.summary.predicted.max, 60)
    assert.equal(report.summary.predicted.early, 0)
  } finally { db.close() }
})

test('repeated predictions for the same trip count once', () => {
  const db = new HistoryDatabase(settings)
  try {
    seedScheduled(db)
    const calls = findScheduled(db)
    const call = calls.find(c => c.targetAt !== null && c.targetAt! > base + 60_000)
    assert.ok(call)
    const scheduledAt = call.targetAt!
    const serviceDate = call.serviceDate
    const t0 = scheduledAt - 30_000
    const t1 = scheduledAt + 30_000
    assert.ok(t0 > base)
    db.success(t0, { trains: [], arrivals: [prediction('pred-1', scheduledAt + 60_000, 60, t0)] })
    db.success(t1, { trains: [], arrivals: [prediction('pred-1', scheduledAt + 120_000, 120, t1)] })
    const report = db.delayReport({ from: serviceDate, to: serviceDate, ...railFilter })
    assert.equal(report.coverage.withPredicted, 1)
    assert.equal(report.summary.predicted.sampleSize, 1)
    assert.equal(report.summary.predicted.median, 120)
    assert.equal(report.summary.predicted.p90, 120)
    assert.equal(report.summary.observed.sampleSize, 0)
    assert.equal(report.summary.observed.median, null)
    assert.equal(report.summary.observed.max, null)
  } finally { db.close() }
})

test('identifies early departures from predicted evidence', () => {
  const db = new HistoryDatabase(settings)
  try {
    seedScheduled(db)
    const calls = findScheduled(db)
    assert.ok(calls.length >= 1)
    const call = calls[calls.length - 1]
    const scheduledAt = call.targetAt!
    const serviceDate = call.serviceDate
    db.success(scheduledAt - 100_000, { trains: [], arrivals: [prediction('pred-2', scheduledAt - 30_000, -30, scheduledAt - 100_000)] })
    const report = db.delayReport({ from: serviceDate, to: serviceDate, ...railFilter })
    assert.equal(report.summary.predicted.sampleSize, 1)
    assert.equal(report.summary.predicted.median, -30)
    assert.equal(report.summary.predicted.p90, -30)
    assert.equal(report.summary.predicted.max, -30)
    assert.equal(report.summary.predicted.early, 1)
  } finally { db.close() }
})

test('does not count cancellations as ordinary delays', () => {
  const db = new HistoryDatabase(settings)
  try {
    seedScheduled(db)
    const [call] = findScheduled(db)
    assert.ok(call)
    const scheduledAt = call.targetAt!
    const serviceDate = call.serviceDate
    db.success(base + 1_000, { trains: [], arrivals: [prediction('pred-1', scheduledAt + 60_000, 60, base + 1_000)] })
    db.recordAlerts(scheduledAt + 60_000, { 'GTFS trip updates': [cancellationAlert()] })
    const report = db.delayReport({ from: serviceDate, to: serviceDate, ...railFilter })
    assert.ok(report.coverage.departures > 0)
    assert.equal(report.summary.predicted.sampleSize, 1)
    assert.equal(report.summary.predicted.median, 60)
    assert.ok(!report.warnings.some(warning => warning.code === 'no-delay-data'))
  } finally { db.close() }
})

test('treats missing observations as unknown rather than on-time', () => {
  const db = new HistoryDatabase(settings)
  try {
    seedScheduled(db)
    const [call] = findScheduled(db)
    assert.ok(call)
    const serviceDate = call.serviceDate
    const report = db.delayReport({ from: serviceDate, to: serviceDate, ...railFilter })
    assert.ok(report.coverage.departures > 0, 'scheduled departures exist without observations')
    assert.equal(report.coverage.withObserved, 0)
    assert.equal(report.summary.observed.sampleSize, 0)
    assert.equal(report.summary.observed.median, null)
    assert.equal(report.summary.observed.p90, null)
    assert.equal(report.summary.observed.min, null)
    assert.equal(report.summary.observed.max, null)
    assert.equal(report.summary.observed.early, 0)
  } finally { db.close() }
})

test('analyzes final-trip delays separately', () => {
  const db = new HistoryDatabase(settings)
  try {
    seedScheduled(db)
    const calls = findScheduled(db)
    const byTime = new Map<number, HistoryEvent>()
    for (const call of calls) {
      if (call.targetAt !== null && !byTime.has(call.targetAt)) byTime.set(call.targetAt, call)
    }
    assert.ok(byTime.size >= 2, 'need at least two distinct scheduled departures')
    const times = [...byTime.keys()].sort((left, right) => left - right)
    const firstCall = byTime.get(times[0])!
    const lastCall = byTime.get(times.at(-1)!)!
    const serviceDate = firstCall.serviceDate
    const at2 = firstCall.targetAt! - 60_000
    assert.ok(at2 > base)
    db.success(at2, {
      trains: [scheduledTrain(at2)],
      arrivals: [
        prediction('pred-a', firstCall.targetAt! + 60_000, 60, at2),
        prediction('pred-b', lastCall.targetAt! + 120_000, 120, at2),
      ],
    })
    const report = db.delayReport({ from: serviceDate, to: serviceDate, ...railFilter })
    assert.equal(report.summary.predicted.sampleSize, 2)
    assert.equal(report.summary.finalTripPredicted.sampleSize, 1)
    assert.equal(report.summary.finalTripPredicted.median, 120)
    assert.equal(report.summary.finalTripPredicted.max, 120)
    assert.equal(report.summary.finalTripObserved.sampleSize, 0)
    assert.equal(report.summary.finalTripObserved.median, null)
  } finally { db.close() }
})

test('supports configurable historical date ranges', () => {
  const db = new HistoryDatabase(settings)
  try {
    seedScheduled(db)
    const [call] = findScheduled(db)
    assert.ok(call)
    const serviceDate = call.serviceDate
    const inRange = db.delayReport({ from: serviceDate, to: serviceDate, ...railFilter })
    assert.ok(inRange.coverage.departures > 0)
    const outOfRange = db.delayReport({ from: '2026-12-10', to: '2026-12-11', ...railFilter })
    assert.equal(outOfRange.coverage.departures, 0)
    assert.equal(outOfRange.summary.observed.sampleSize, 0)
    assert.equal(outOfRange.summary.predicted.sampleSize, 0)
    assert.ok(outOfRange.warnings.some(warning => warning.code === 'no-delay-data'))
  } finally { db.close() }
})

test('aggregates by line, direction, station, hour and day of week', () => {
  const db = new HistoryDatabase(settings)
  try {
    seedScheduled(db)
    const [call] = findScheduled(db)
    assert.ok(call)
    const serviceDate = call.serviceDate
    const scheduledAt = call.targetAt!
    db.success(base + 1_000, { trains: [], arrivals: [prediction('pred-1', scheduledAt + 60_000, 60, base + 1_000)] })
    const report = db.delayReport({ from: serviceDate, to: serviceDate, ...railFilter })
    assert.ok(report.byLine.some(group => group.label === 'GOLD' && group.predicted.sampleSize === 1))
    assert.ok(report.byDirection.some(group => group.label === 'N' && group.predicted.sampleSize === 1))
    assert.ok(report.byStation.some(group => group.label === 'ARTS CENTER' && group.predicted.sampleSize === 1))
    const dayIndex = new Date(serviceDate + 'T00:00:00Z').getUTCDay()
    const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
    assert.ok(report.byDayOfWeek.some(group => group.label === dayNames[dayIndex] && group.predicted.sampleSize === 1))
    const hour = String(atlantaHour(scheduledAt)).padStart(2, '0') + ':00'
    assert.ok(report.byHour.some(group => group.label === hour && group.predicted.sampleSize === 1))
  } finally { db.close() }
})

test('returns an empty report without fabricating data', () => {
  const db = new HistoryDatabase(settings)
  try {
    db.start(base)
    const report = db.delayReport({ from: '2026-12-13', to: '2026-12-13', ...railFilter })
    assert.equal(report.coverage.departures, 0)
    assert.equal(report.summary.observed.sampleSize, 0)
    assert.equal(report.summary.predicted.sampleSize, 0)
    assert.equal(report.summary.finalTripObserved.sampleSize, 0)
    assert.equal(report.summary.finalTripPredicted.sampleSize, 0)
    assert.equal(report.summary.observed.median, null)
    assert.equal(report.summary.predicted.median, null)
    assert.equal(report.delayDistribution.length, 8)
    assert.ok(report.warnings.some(warning => warning.code === 'no-delay-data'))
    assert.equal(report.scope.mode, 'rail')
    assert.equal(report.scope.from, '2026-12-13')
    assert.equal(report.scope.to, '2026-12-13')
  } finally { db.close() }
})

test('reports bus mode as unsupported without fabricating data', () => {
  const db = new HistoryDatabase(settings)
  try {
    db.start(base)
    const report = db.delayReport({ mode: 'bus', from: '2026-12-13', to: '2026-12-13' })
    assert.equal(report.scope.mode, 'bus')
    assert.equal(report.coverage.departures, 0)
    assert.ok(report.warnings.some(warning => warning.code === 'no-bus-delay-data'))
  } finally { db.close() }
})
