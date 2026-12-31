import { DatabaseSync } from 'node:sqlite'
import { CoverageEventCache, rollupCoverageEvents, type CoverageEventBucket } from './coverageRollup.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HistoryDatabase } from './database.ts'
import {
  buildCoverageReport, bucketByHour, classifyEvents, classifyGaps, assembleDayCoverage,
  buildWarnings, assembleMetricSupport, median, sampleSizeStats,
  type CoverageReportInputs,
} from './coverage.ts'
import type { CoverageReport } from '../../shared/history.ts'
import type { RailAlert } from '../../shared/alerts.ts'

const base = Date.parse('2020-01-13T04:59:50Z')
const settings = { path: ':memory:', retentionDays: 30, gapAfter: 90_000 }

test('Coverage consolidates rail counts without changing line totals, states or per-run samples', () => {
  const db = new HistoryDatabase(settings)
  const raw = (db as unknown as { db: DatabaseSync }).db
  try {
    raw.exec(`INSERT INTO train_runs(id,train_id,service_date,line,direction,destination,first_seen,last_seen)
      VALUES(1,'R1','2020-01-13','RED','N','Terminal',100,200),
        (2,'R2','2020-01-13','RED','N','Terminal',50,300),
        (3,'B1','2020-01-13','BLUE','E','Terminal',25,75),
        (4,'G1','2020-01-13','GREEN','E','Terminal',5,5);
      INSERT INTO positions(run_id,at,latitude,longitude)
        VALUES(1,1,33,-84),(1,2,33,-84),(1,3,33,-84),(2,1,33,-84),(3,1,33,-84),(3,2,33,-84);
      WITH input(id,line,state) AS (VALUES(1,'RED','active'),(2,'RED','active'),(3,'RED','expired'),(4,'BLUE','scheduled'),(5,'GREEN','withdrawn'))
      INSERT INTO departures(id,source_key,service_date,station,line,direction,destination,first_seen,last_seen,source_at,target_at,state)
        SELECT id,'source-'||id,'2020-01-13','Station',line,'N','Terminal',0,100,0,200,state FROM input`)
    const report = db.coverageReport()
    assert.deepEqual(report.rail.lines, [
      { line: 'BLUE', events: 0, runs: 1, positions: 2, departures: 1, firstObserved: 25, lastObserved: 75 },
      { line: 'GREEN', events: 0, runs: 1, positions: 0, departures: 1, firstObserved: 5, lastObserved: 5 },
      { line: 'RED', events: 0, runs: 2, positions: 4, departures: 3, firstObserved: 50, lastObserved: 300 },
    ])
    assert.equal(report.totals.positions, 6)
    assert.equal(report.totals.departures, 5)
    assert.equal(report.predictions.activeDepartures, 2)
    assert.equal(report.predictions.expiredDepartures, 1)
    assert.equal(report.predictions.withdrawnDepartures, 1)
    assert.deepEqual(report.sampleSizes.find(row => row.label === 'Position observations per train run'),
      { label: 'Position observations per train run', min: 1, median: 2, max: 3, count: 3 })
    assert.deepEqual(report.sampleSizes.find(row => row.label === 'Departure records per rail line'),
      { label: 'Departure records per rail line', min: 1, median: 1, max: 3, count: 3 })
  } finally { db.close() }
})

function cancellationAlert(): RailAlert {
  return {
    id: 'cancel-1', source: 'GTFS trip updates', sourceId: 'cancel-1', title: 'Red Line cancellation',
    text: 'Red Line northbound departure from Five Points was cancelled.',
    url: 'https://www.itsmarta.com/', publishedAt: null, listingExpiresAt: null,
    periods: [{ start: base, end: base + 3_600_000 }], category: 'cancellation', severity: 'severe',
    lines: ['RED'], stations: ['FIVE POINTS'], tripIds: [], segments: [],
    calls: [{ tripId: 'trip-1', serviceDate: '20200112', station: 'FIVE POINTS', line: 'RED', direction: 'N',
      destination: 'North Springs', kind: 'cancellation', scheduledArrival: base + 540_000,
      scheduledDeparture: base + 600_000 }],
  }
}

function baseInputs(overrides: Partial<CoverageReportInputs> = {}): CoverageReportInputs {
  return {
    generatedAt: base,
    schemaVersion: 7,
    observationPeriod: { first: base, last: base + 100_000 },
    dateCount: 1,
    totals: { events: 10, departures: 4, positions: 6, busPositions: 0, runs: 2, alerts: 1 },
    eventHourBuckets: [base, base + 3_600_000, base + 7_200_000].map(at => ({ at, events: 1 })),
    dateStats: [{ serviceDate: '2020-01-12', events: 10, firstObserved: base, lastObserved: base + 100_000 }],
    predictionsByDate: [{ serviceDate: '2020-01-12', n: 4 }],
    cancellationsByDate: [],
    cancellationRecords: [],
    gaps: [{ id: 1, start: base, end: base + 10_000, reason: 'Monitoring restarted', scope: 'feed' }],
    lineStats: [{ line: 'RED', events: 6, runs: 1, positions: 4, departures: 3, firstObserved: base, lastObserved: base + 50_000 }],
    routeStats: [],
    byKind: [
      { kind: 'Scheduled', certainty: 'observed', source: 'GTFS', records: 2 },
      { kind: 'Prediction received', certainty: 'observed', source: 'MARTA', records: 3 },
      { kind: 'Prediction updated', certainty: 'observed', source: 'MARTA', records: 1 },
      { kind: 'Train last observed', certainty: 'observed', source: 'Monitor', records: 1 },
      { kind: 'Arrival inferred', certainty: 'inferred', source: 'Monitor', records: 1 },
      { kind: 'Alert observed', certainty: 'observed', source: 'MARTA', records: 2 },
    ],
    departureStates: [{ state: 'active', n: 1 }, { state: 'expired', n: 2 }, { state: 'withdrawn', n: 1 }],
    duplicates: { positions: 0, busPositions: 0, alertEvents: 0 },
    integrity: { status: 'ok', fkViolations: 0 },
    simulatedRecords: 0,
    calendarStart: '2026-12-12', calendarEnd: '2027-04-16', withinCalendar: 0, outsideCalendar: 10,
    monitor: { lastSuccess: base, lastAttempt: base, healthy: 1 },
    alertMonitors: [{ source: 'GTFS trip updates', lastSample: base }],
    newestDeparture: base + 100_000,
    eventsPerDay: [10],
    positionsPerRun: [3, 3],
    departuresPerLine: [3],
    ...overrides,
    lastCollectedAt: overrides.lastCollectedAt ?? base,
  }
}

test('bucketByHour combines both occurrences of the Atlanta fall-back hour', () => {
  const hours = bucketByHour([
    { at: Date.parse('2026-11-01T05:00:00Z'), events: 3 },
    { at: Date.parse('2026-11-01T06:00:00Z'), events: 5 },
    { at: Date.parse('2026-11-01T07:00:00Z'), events: 2 },
  ])
  assert.deepEqual(hours, [{ hour: 1, events: 8 }, { hour: 2, events: 2 }])
})

test('bucketByHour groups observation timestamps by Atlanta hour', () => {
  const hours = bucketByHour([base, base + 3_600_000, base + 7_200_000].map(at => ({ at, events: 1 })))
  assert.equal(hours.length, 3)
  assert.ok(hours.every(entry => entry.events === 1))
  assert.deepEqual(hours.map(entry => entry.hour), [0, 1, 23])
})

test('classifyEvents separates scheduled, predicted, observed, inferred and alerts', () => {
  const inputs = baseInputs()
  const classification = classifyEvents(inputs.byKind)
  assert.equal(classification.scheduled, 2)
  assert.equal(classification.predicted, 4)
  assert.equal(classification.observed, 1)
  assert.equal(classification.inferred, 1)
  assert.equal(classification.alerts, 2)
  assert.equal(classification.byKind.length, 6)
})

test('classifyGaps distinguishes backend downtime and never infers service downtime', () => {
  const gap = { id: 1, start: base, end: base + 600_000, reason: 'Monitoring restarted', scope: 'feed' }
  const gaps = classifyGaps([gap])
  assert.equal(gaps.length, 1)
  assert.equal(gaps[0].backendDowntime, false)
  assert.equal(gaps[0].serviceDowntime, false)
  assert.equal(gaps[0].minutes, 10)

  const downtime = classifyGaps([{ ...gap, reason: 'MARTA refresh unavailable' }])
  assert.equal(downtime[0].backendDowntime, true)
  assert.equal(downtime[0].serviceDowntime, false)
  assert.equal(downtime[0].minutes, 10)

  const open = classifyGaps([{ ...gap, end: null }])
  assert.equal(open[0].minutes, null)
  assert.equal(open[0].backendDowntime, false)
  assert.equal(open[0].serviceDowntime, false)
})

test('assembleDayCoverage flags incomplete days without treating absence as cancellation', () => {
  const inputs = baseInputs()
  const days = assembleDayCoverage(
    inputs.dateStats, inputs.predictionsByDate, inputs.cancellationsByDate, inputs.gaps,
    inputs.observationPeriod!.first, inputs.observationPeriod!.last,
  )
  assert.equal(days.length, 1)
  assert.equal(days[0].complete, false)
  assert.equal(days[0].confirmedCancellations, 0)
  assert.equal(days[0].overlappingGaps, 1)
  assert.ok(days[0].reason?.includes('gap'))
})

test('buildCoverageReport enforces core integrity constraints', () => {
  const inputs = baseInputs()
  const report = buildCoverageReport(inputs) as CoverageReport
  assert.equal(report.schemaVersion, 7)
  assert.equal(report.totals.events, 10)
  assert.equal(report.observationPeriod.days, 1)
  assert.equal(report.rail.totalLines, 1)
  assert.equal(report.rail.lines[0].line, 'RED')
  assert.equal(report.bus.totalPositions, 0)
  assert.equal(report.bus.totalRoutes, 0)

  // Scheduled / predicted / observed are distinguished.
  assert.equal(report.classification.scheduled, 2)
  assert.equal(report.classification.predicted, 4)
  assert.equal(report.classification.observed, 1)
  assert.equal(report.classification.inferred, 1)

  // No explicit confirmations -> zero confirmed cancellations; absence is not a cancellation.
  assert.equal(report.cancellations.confirmed, 0)

  // Predictions are tracked separately from confirmed departures (none are reported as confirmed).
  assert.equal(report.predictions.received, 3)
  assert.equal(report.predictions.updated, 1)

  // Service downtime is never inferred from missing observations.
  assert.equal(report.serviceDowntime.determinable, false)
  assert.ok(report.serviceDowntime.note.includes('not interpreted'))

  // Gaps classify backend vs positions scope and never flag service downtime.
  assert.equal(report.gaps.length, 1)
  assert.equal(report.gaps[0].serviceDowntime, false)

  // Simulated records are not counted as real observations.
  assert.equal(report.totals.events, 10)

  // Warnings reflect real conditions: no bus observations, incomplete days, outside-calendar dates.
  assert.ok(report.warnings.some(w => w.code === 'no-bus-observations'))
  assert.ok(report.warnings.some(w => w.code === 'incomplete-days'))
  assert.ok(report.warnings.some(w => w.code === 'service-date-outside-calendar'))

  // No personal location or device tables are reported.
  assert.ok(!report.warnings.some(w => /location|gps|user/i.test(w.code)))
  assert.equal(report.supportedMetrics.length, 10)
})

test('buildCoverageReport reports confirmed cancellations only when explicitly recorded', () => {
  const inputs = baseInputs({
    cancellationsByDate: [{ serviceDate: '2020-01-12', n: 2 }],
    cancellationRecords: [
      { id: 1, at: base, station: 'FIVE POINTS', line: 'RED', direction: 'N', destination: 'North Springs', serviceDate: '2020-01-12' },
      { id: 2, at: base + 1000, station: 'NORTH SPRINGS', line: 'RED', direction: 'S', destination: 'Airport', serviceDate: '2020-01-12' },
    ],
  })
  const report = buildCoverageReport(inputs)
  assert.equal(report.cancellations.confirmed, 2)
  assert.equal(report.coverageByDate[0].confirmedCancellations, 2)
  assert.ok(!report.warnings.some(w => w.code === 'no-confirmed-cancellations'))
})

test('buildCoverageReport warns about duplicates, integrity failures and ongoing backend gaps', () => {
  const inputs = baseInputs({
    duplicates: { positions: 3, busPositions: 0, alertEvents: 0 },
    integrity: { status: 'failed', fkViolations: 2 },
    gaps: [{ id: 1, start: base, end: null, reason: 'MARTA refresh unavailable', scope: 'feed' }],
  })
  const report = buildCoverageReport(inputs)
  assert.ok(report.warnings.some(w => w.code === 'duplicate-records' && w.severity === 'warning'))
  assert.ok(report.warnings.some(w => w.code === 'integrity-failed' && w.severity === 'error'))
  assert.ok(report.warnings.some(w => w.code === 'foreign-key-violations' && w.severity === 'error'))
  assert.ok(report.warnings.some(w => w.code === 'ongoing-backend-gap' && w.severity === 'warning'))
  assert.equal(report.backendDowntime.incidents, 1)
  assert.equal(report.backendDowntime.totalMinutes, null)
})

test('assembleMetricSupport reflects which metrics the data can support', () => {
  const inputs = baseInputs()
  const warnings = buildWarnings({
    totals: inputs.totals,
    bus: { totalPositions: inputs.totals.busPositions, totalRoutes: inputs.routeStats.length },
    gaps: classifyGaps(inputs.gaps),
    duplicates: inputs.duplicates,
    integrity: inputs.integrity,
    simulatedRecords: inputs.simulatedRecords,
    incompleteDays: [],
    serviceDayAttribution: { calendarStart: '2026-12-12', calendarEnd: '2027-04-16', withinCalendar: 0, outsideCalendar: 10, cutoffRule: 'x' },
    classification: classifyEvents(inputs.byKind),
    cancellations: { confirmed: 0, records: [] },
  })
  const support = assembleMetricSupport({
    totals: inputs.totals,
    bus: { totalPositions: inputs.totals.busPositions },
    classification: classifyEvents(inputs.byKind),
    cancellations: { confirmed: 0, records: [] },
    serviceDayAttribution: { calendarStart: '2026-12-12', calendarEnd: '2027-04-16', withinCalendar: 0, outsideCalendar: 10, cutoffRule: 'x' },
    warnings,
  })
  const byMetric = new Map(support.map(item => [item.metric, item]))
  assert.equal(byMetric.get('Rail coverage by line')?.supported, true)
  assert.equal(byMetric.get('Bus coverage by route')?.supported, false)
  assert.equal(byMetric.get('On-time performance by line')?.supported, false)
  assert.ok(byMetric.get('On-time performance by line')?.limitation?.includes('confirmed'))
  assert.equal(byMetric.get('Service reliability / cancellations')?.supported, false)
})

test('median and sampleSizeStats are deterministic', () => {
  assert.equal(median([1, 2, 3]), 2)
  assert.equal(median([1, 2, 3, 4]), 2.5)
  assert.equal(median([]), 0)
  const stats = sampleSizeStats('Events per day', [1, 5, 3])
  assert.deepEqual(stats, { label: 'Events per day', min: 1, median: 3, max: 5, count: 3 })
})

test('HistoryDatabase.coverageReport runs end to end on an empty database', () => {
  const db = new HistoryDatabase(settings)
  try {
    db.start(base)
    const report = db.coverageReport()
    assert.equal(report.totals.events, 0)
    assert.equal(report.observationPeriod.first, null)
    assert.equal(report.observationPeriod.last, null)
    assert.equal(report.observationPeriod.days, 0)
    assert.equal(report.cancellations.confirmed, 0)
    assert.equal(report.serviceDowntime.determinable, false)
    assert.equal(report.rail.totalLines, 0)
    assert.ok(report.warnings.some(w => w.code === 'no-bus-observations'))
  } finally { db.close() }
})

test('HistoryDatabase.coverageReport reflects seeded rail data, bus positions and a cancellation', async () => {
  const db = new HistoryDatabase(settings)
  try {
    const train = { id: '401', line: 'RED', direction: 'N', destination: 'North Springs',
      latitude: 33.75387, longitude: -84.39157, observedAt: base }
    const prediction = { id: 'p', station: 'FIVE POINTS', line: 'RED', direction: 'N', destination: 'North Springs',
      trainId: '401', arrivalAt: base + 65_000, observedAt: base, realtime: true, delaySeconds: 30 }
    db.start(base)
    db.success(base + 1, { trains: [train], arrivals: [prediction] })
    const vehicle = { id: 'bus-1', label: '1001', routeId: '10', tripId: 'trip-1', serviceDate: '20200112',
      observedAt: base, latitude: 33.75, longitude: -84.39, bearing: null, destination: null }
    db.recordBusPositions(base + 2, [vehicle])

    const alert = cancellationAlert()
    db.recordAlerts(base + 3, { 'GTFS trip updates': [alert] })

    const report = db.coverageReport()
    assert.ok(report.totals.events > 0)
    assert.equal(report.totals.busPositions, 1)
    assert.equal(report.bus.totalRoutes, 1)
    assert.equal(report.bus.routes[0].routeId, '10')
    assert.equal(report.cancellations.confirmed, 1)
    assert.equal(report.classification.alerts, 2)
    assert.ok(report.classification.predicted >= 1)
    // Explicitly confirmed cancellation present; absence-of-observation is not one.
    assert.equal(report.coverageByDate[0].confirmedCancellations, 1)
    assert.ok(report.supportedMetrics.some(item => item.metric === 'Bus coverage by route' && item.supported === true))
  } finally { db.close() }
})


test('single-pass coverage buckets preserve original SQL totals, dates, hours, lines and evidence classifications', () => {
  const db = new DatabaseSync(':memory:')
  try {
    db.exec('CREATE TABLE events(service_date TEXT, at INTEGER, line TEXT, kind TEXT, certainty TEXT, source TEXT)')
    const put = db.prepare('INSERT INTO events VALUES(?,?,?,?,?,?)')
    const entries = [
      ['2026-11-01', Date.parse('2026-11-01T05:30:00Z'), 'RED', 'Prediction received', 'observed', 'MARTA'],
      ['20261101', Date.parse('2026-11-01T06:30:00Z'), 'GOLD', 'Prediction updated', 'observed', 'MARTA'],
      ['20261101', Date.parse('2026-11-01T06:30:00Z'), 'RED', 'Confirmed cancellation', 'confirmed', 'GTFS'],
      ['20261102', Date.parse('2026-11-02T06:30:00Z'), 'RED', 'Scheduled', 'observed', 'GTFS'],
      ['1969-12-31', -1, 'BLUE', 'Prediction withdrawn', 'inferred', 'Simulation'],
    ] as const
    for (const row of [...entries, ...entries]) put.run(...row)
    const buckets = db.prepare(`SELECT service_date AS serviceDate,line,kind,certainty,source,
      at - ((at % 3600000 + 3600000) % 3600000) AS hour, count(*) AS records,
      min(at) AS firstObserved,max(at) AS lastObserved
      FROM events NOT INDEXED GROUP BY service_date,line,kind,certainty,source,hour`).all() as unknown as CoverageEventBucket[]
    const result = rollupCoverageEvents(buckets)
    assert.equal(result.events, 10)
    assert.deepEqual(result.period, { first: -1, last: entries[3][1] })
    assert.deepEqual(result.eventDays, db.prepare(`SELECT service_date AS serviceDate,count(*) AS events,
      min(at) AS firstObserved,max(at) AS lastObserved,
      count(*) FILTER (WHERE kind IN ('Prediction received','Prediction updated','Prediction expired','Prediction withdrawn','Delay increased','Delay decreased')) AS predictions,
      count(*) FILTER (WHERE kind='Confirmed cancellation') AS cancellations FROM events GROUP BY service_date`).all().map(row => ({ ...row })))
    assert.deepEqual([...result.eventsByLine].sort(), db.prepare('SELECT line,count(*) AS n FROM events GROUP BY line').all().map(row => [row.line,row.n]))
    assert.deepEqual(result.byKind.sort((a,b) => a.kind.localeCompare(b.kind)), db.prepare('SELECT kind,certainty,source,count(*) AS records FROM events GROUP BY kind,certainty,source').all().map(row => ({ ...row })).sort((a,b) => String(a.kind).localeCompare(String(b.kind))))
    assert.deepEqual(bucketByHour(result.eventHourBuckets), bucketByHour(db.prepare(`SELECT at - ((at % 3600000 + 3600000) % 3600000) AS at,count(*) AS events FROM events GROUP BY 1`).all() as unknown as { at: number; events: number }[]))
    assert.deepEqual(rollupCoverageEvents([]).period, { first: null, last: null })
  } finally { db.close() }
})


test('daily coverage reuse stays equivalent to a cold calculation after late inserts and retention deletion', () => {
  const db = new HistoryDatabase(settings)
  const raw = (db as unknown as { db: DatabaseSync }).db
  const insert = raw.prepare(`INSERT INTO events(kind,certainty,source,at,service_date,line,direction,destination)
    VALUES (?, 'observed', ?, ?, ?, 'RED', 'N', 'North Springs')`)
  const put = (date: string, kind = 'Prediction received', source = 'MARTA') =>
    Number(insert.run(kind, source, Date.parse(date.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3') + 'T12:00:00Z'), date).lastInsertRowid)
  const verify = () => {
    const state = db as unknown as { coverageEvents: CoverageEventCache }
    const warm = db.coverageReport()
    const saved = state.coverageEvents
    state.coverageEvents = new CoverageEventCache()
    try {
      const stable = (value: CoverageReport) => JSON.parse(JSON.stringify(value, (key, item) => key === 'generatedAt' ? 0 : item))
      assert.deepEqual(stable(warm), stable(db.coverageReport()))
    } finally { state.coverageEvents = saved }
  }

  try {
    const oldest = put('2020-01-10')
    put('2020-01-11')
    put('2020-01-12')
    verify()
    verify()
    put('2020-01-10', 'Scheduled', 'GTFS') // Late evidence in an older service day.
    verify()
    raw.prepare('DELETE FROM events WHERE id=?').run(oldest) // Partial pruning, same maximum ID.
    verify()
    raw.prepare("DELETE FROM events WHERE service_date='2020-01-11'").run() // Whole-day pruning.
    verify()
    put('20200112', 'Prediction updated') // Historical compact date attribution remains distinct until folding.
    verify()
    raw.exec('DELETE FROM events')
    verify()
    put('2020-01-13')
    verify()
  } finally { db.close() }
})
