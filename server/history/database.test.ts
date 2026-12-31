import { historySchemaVersion } from './migrations.ts'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import type { RailArrival, Train } from '../../shared/rail.ts'
import { HistoryDatabase, reportDateConditions } from './database.ts'
import type { SQLInputValue } from 'node:sqlite'

// These prediction-only fixtures are outside the bundled GTFS coverage.
const base = Date.parse('2020-01-13T04:59:50Z')
const settings = { path: ':memory:', retentionDays: 30, gapAfter: 90_000 }
const train: Train = { id: '401', line: 'RED', direction: 'N', destination: 'North Springs',
  latitude: 33.75387, longitude: -84.39157, observedAt: base }
const prediction: RailArrival = { id: 'p', station: 'FIVE POINTS', line: train.line,
  direction: train.direction, destination: train.destination, trainId: train.id,
  arrivalAt: base + 65_000, observedAt: base, realtime: true, delaySeconds: 30 }

test('deduplicates unchanged observations and groups a run across midnight', () => {
  const db = new HistoryDatabase(settings)
  try {
    db.start(base)
    db.success(base + 1, { trains: [train], arrivals: [prediction] })
    db.success(base + 2, { trains: [train], arrivals: [prediction] })
    assert.equal(db.stats().positions, 1)
    assert.equal(db.stats().events, 1)
    db.success(base + 20_000, { trains: [{ ...train, latitude: 33.756, observedAt: base + 20_000 }],
      arrivals: [{ ...prediction, observedAt: base + 20_000, arrivalAt: base + 80_000, delaySeconds: 45 }] })
    db.success(base + 40_000, { trains: [{ ...train, latitude: 33.757, observedAt: base + 40_000 }],
      arrivals: [{ ...prediction, observedAt: base + 40_000, arrivalAt: base + 70_000, delaySeconds: 35 }] })
    const path = db.trainPath(train.id)
    assert.equal(path?.run.serviceDate, '2020-01-12')
    assert.equal(path?.points.length, 3)
    const filter = { station: 'FIVE POINTS', date: '2020-01-12', line: 'RED', destination: 'North Springs' }
    const first = db.history(filter, 2)
    const second = db.history({ ...filter, before: first.next ?? undefined }, 20)
    assert.deepEqual([...first.events, ...second.events].map(event => event.kind),
      ['Delay decreased', 'Prediction updated', 'Delay increased', 'Prediction updated', 'Prediction received'])
    assert.equal(first.events[0].firstSeen, base + 1)
    assert.equal(first.events[0].lastSeen, base + 40_000)

    db.success(base + 60_000, { trains: [train], arrivals: [] })
    db.success(base + 75_000, { trains: [train], arrivals: [] })
    assert.equal(db.history({}, 20).events[0].kind, 'Prediction expired')
    db.success(base + 76_000, { trains: [{ ...train, observedAt: base + 76_000, direction: 'S', destination: 'Airport' }], arrivals: [] })
    assert.notEqual(db.trainPath(train.id)?.run.id, path?.run.id)
    assert.equal(db.history({}, 20).events[0].kind, 'Train last observed')
  } finally {
    db.close()
  }
})

test('persists a migrated database and records outages without inferring outcomes across them', () => {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-history-'))
  const options = { ...settings, path: join(directory, 'rail.sqlite') }
  try {
    const first = new HistoryDatabase(options)
    first.success(base, { trains: [train], arrivals: [prediction] })
    first.failure(base + 10_000)
    assert.equal(first.stats().gaps[0].end, null)
    first.close()
    const olderSchema = new DatabaseSync(options.path)
    try {
      olderSchema.exec(`DROP INDEX events_kind_certainty_source; DROP INDEX events_cancellation_at; DROP TRIGGER coverage_event_insert; DROP TRIGGER coverage_event_delete; DROP TRIGGER coverage_event_update; DROP TABLE coverage_day_state;
        DROP TABLE bus_positions; DROP TABLE lifecycle_events; DROP TABLE lifecycle_notices; DROP TABLE lifecycle_gaps;
        DROP TABLE storage_snapshots; DROP TABLE storage_meta;
        DROP INDEX events_scheduled_date_target; DROP INDEX events_alert_data; DROP INDEX events_run; DROP INDEX event_alert_key; DROP TABLE service_alerts; DROP TABLE alert_monitors;
        ALTER TABLE events DROP COLUMN alert_data; ALTER TABLE events DROP COLUMN alert_key;
        ALTER TABLE monitor_state DROP COLUMN owner_pid; ALTER TABLE monitor_state DROP COLUMN lease_until; PRAGMA user_version=1`)
    } finally { olderSchema.close() }
    const second = new HistoryDatabase(options)
    try {
      second.start(base + 150_000)
      assert.equal(second.stats().positions, 1)
      second.success(base + 160_000, { trains: [], arrivals: [] })
      const events = second.history({}, 10).events
      assert.deepEqual(events.map(event => event.kind), ['Prediction received'])
      assert.equal(second.stats().gaps[0].end, base + 160_000)
      second.success(base + 31 * 86_400_000, { trains: [], arrivals: [] })
      assert.equal(second.stats().events, 0)
      assert.equal(second.stats().positions, 0)
    } finally {
      second.close()
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})

test('records an early withdrawal cautiously and never confirms arrivals', () => {
  const db = new HistoryDatabase(settings)
  try {
    db.success(base, { trains: [train], arrivals: [
      { ...prediction, id: 'near', arrivalAt: base + 20_000 },
      { ...prediction, id: 'future', station: 'NORTH SPRINGS', arrivalAt: base + 200_000 },
      { ...prediction, id: 'schedule', arrivalAt: base + 300_000, realtime: false, trainId: null },
    ] })
    db.success(base + 25_000, { trains: [], arrivals: [] })
    db.success(base + 50_000, { trains: [], arrivals: [] })
    const events = db.history({}, 40).events
    assert.ok(events.some(event => event.kind === 'Scheduled' && event.source === 'MARTA'))
    for (const kind of ['Arrival inferred', 'Prediction withdrawn', 'Prediction expired']) {
      assert.ok(events.some(event => event.kind === kind && event.certainty === 'inferred'))
    }
    assert.ok(events.every(event => event.kind !== 'Arrival confirmed'))
  } finally {
    db.close()
  }
})


test('report SQL scopes compact service dates and simulation counts while preserving reinstatement evidence', () => {
  const db = new HistoryDatabase(settings)
  try {
    const sql = (db as unknown as { db: DatabaseSync }).db
    const insert = sql.prepare(`INSERT INTO events
      (kind, certainty, source, at, target_at, service_date, station, line, direction, destination)
      VALUES (?, 'confirmed', ?, ?, ?, ?, ?, 'GOLD', 'N', 'DORAVILLE')`)
    const target = base + 60_000
    const add = (kind: string, source: string, at: number, date: string, station = 'ARTS CENTER', targetAt = target) =>
      insert.run(kind, source, at, targetAt, date, station)
    add('Scheduled', 'GTFS', base, '2020-01-13')
    add('Confirmed cancellation', 'GTFS', base + 1000, '2020-01-13')
    add('Confirmed cancellation', 'GTFS', base + 2000, '20200113')
    add('Confirmed cancellation', 'GTFS', base + 86_400_000, '20200114')
    add('Prediction received', 'GTFS', base + 3000, '2020-01-13')
    add('Prediction received', 'GTFS', base + 4000, '2020-01-13', 'FIVE POINTS')
    add('Prediction received', 'GTFS', base + 5000, '2020-01-13', 'ARTS CENTER', target + 5000)
    add('Prediction received', 'Simulation', base + 6000, '2020-01-13')
    add('Prediction updated', 'Simulation', base + 7000, '20200113')
    add('Prediction updated', 'Simulation', base + 86_400_000, '20200114')
    const scope = { from: '2020-01-13', to: '2020-01-13', line: 'GOLD', station: 'ARTS CENTER' }
    const cancellation = db.cancellationReport(scope)
    assert.equal(cancellation.summary.confirmed, 1, 'compact and ISO duplicate cancellations remain deduplicated')
    assert.equal(cancellation.summary.reinstatements, 1)
    assert.equal(cancellation.reinstatements[0].evidence.length, 1, 'only the matching departure supplies evidence')
    assert.equal(cancellation.reinstatements[0].reinstatedAt, base + 3000)
    assert.equal(db.cancellationReport({ ...scope, from: null }).summary.confirmed, 1)
    assert.equal(db.cancellationReport({ ...scope, to: null }).summary.confirmed, 2)
    for (const report of [cancellation, db.predictionReport(scope), db.promotionReport(scope), db.reliabilityReport(scope)]) {
      const simulation = report.warnings.find(warning => warning.code === 'simulated-records')
      assert.ok(simulation)
    }
    const outside = { ...scope, from: '2020-01-12', to: '2020-01-12' }
    for (const report of [db.cancellationReport(outside), db.predictionReport(outside), db.promotionReport(outside), db.reliabilityReport(outside)]) {
      assert.equal(report.warnings.some(warning => warning.code === 'simulated-records'), false)
    }
  } finally { db.close() }
})


test('ISO and compact report date bounds use date-index range searches', () => {
  const sql = new DatabaseSync(':memory:')
  try {
    sql.exec('CREATE TABLE events (id INTEGER PRIMARY KEY, service_date TEXT, kind TEXT); CREATE INDEX events_date ON events(service_date)')
    const insert = sql.prepare("INSERT INTO events(service_date, kind) VALUES (?, 'Confirmed cancellation')")
    for (const date of ['2020-01-12', '20200112', '2020-01-13', '20200113', '2020-01-14', '20200114']) insert.run(date)
    for (const [from, to, expected] of [
      ['2020-01-13', '2020-01-13', 2], ['2020-01-13', null, 4], [null, '2020-01-13', 4], [null, null, 6],
    ] as const) {
      const conditions: string[] = []
      const values: SQLInputValue[] = []
      reportDateConditions(conditions, values, from, to)
      const query = 'SELECT id FROM events e' + (conditions.length ? ' WHERE ' + conditions.join(' AND ') : '')
      assert.equal(sql.prepare(query).all(...values).length, expected)
      if (from === null && to === null) continue
      const plan = sql.prepare('EXPLAIN QUERY PLAN ' + query).all(...values)
      assert.ok(plan.some(row => String(row.detail).includes('SEARCH e USING COVERING INDEX events_date')))
      assert.equal(plan.some(row => String(row.detail).includes('SCAN e')), false)
    }
  } finally { sql.close() }
})


test('all-history cancellation counts use the cancellation-only index after upgrading an existing database', () => {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-cancellation-index-'))
  const path = join(directory, 'history.sqlite')
  try {
    const initial = new HistoryDatabase({ ...settings, path })
    initial.close()
    const older = new DatabaseSync(path)
    older.exec(`DROP INDEX events_kind_certainty_source; DROP INDEX events_cancellation_at; PRAGMA user_version=9;
      WITH RECURSIVE sample(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM sample WHERE n<1000)
      INSERT INTO events(at,kind,certainty,source,service_date,line,direction,destination)
        SELECT n,'Prediction received','observed','MARTA','2020-01-13','RED','N','North Springs' FROM sample;
      INSERT INTO events(at,kind,certainty,source,service_date,line,direction,destination,target_at)
        VALUES(1001,'Confirmed cancellation','confirmed','GTFS','2020-01-13','RED','N','North Springs',2000),
          (1002,'Confirmed cancellation','confirmed','Simulation','2020-01-13','RED','N','North Springs',2001)`)
    older.close()
    const migrated = new HistoryDatabase({ ...settings, path })
    try {
      assert.deepEqual(migrated.railCancellationSummary().byRoute, [{ label: 'RED', cancellations: 1 }])
      const raw = new DatabaseSync(path, { readOnly: true })
      try {
        const plan = raw.prepare(`EXPLAIN QUERY PLAN SELECT e.id,e.at,e.alert_data FROM events e INDEXED BY events_cancellation_at
          WHERE e.kind='Confirmed cancellation' AND e.source<>'Simulation' ORDER BY e.at,e.id`).all()
        assert.ok(plan.some(row => String(row.detail).includes('events_cancellation_at')))
        assert.equal(plan.some(row => String(row.detail).includes('events_retention')), false)
        assert.equal(raw.prepare('SELECT count(*) n FROM events').get()!.n, 1002)
      } finally { raw.close() }
      const backup = new DatabaseSync(path + '.pre-v' + historySchemaVersion + '.sqlite', { readOnly: true })
      try { assert.equal(backup.prepare('PRAGMA user_version').get()!.user_version, 9) } finally { backup.close() }
    } finally { migrated.close() }
  } finally { rmSync(directory, { recursive: true, force: true }) }
})
