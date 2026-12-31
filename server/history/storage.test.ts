import { historySchemaVersion, migrate } from './migrations.ts'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import type { RailAlert } from '../../shared/alerts.ts'
import type { BusVehicle } from '../../shared/bus.ts'
import type { RailData, Train } from '../../shared/rail.ts'
import { HistoryDatabase } from './database.ts'
import { HistoryService } from './service.ts'
import type { HistoryStartupProgress } from './startup.ts'

const base = Date.parse('2020-01-13T04:59:50Z')
const settings = { path: ':memory:', retentionDays: 30, gapAfter: 90_000 }
const train: Train = { id: '401', line: 'RED', direction: 'N', destination: 'North Springs',
  latitude: 33.75387, longitude: -84.39157, observedAt: base }
const prediction = { id: 'p', station: 'FIVE POINTS', line: train.line, direction: train.direction,
  destination: train.destination, trainId: train.id, arrivalAt: base + 65_000, observedAt: base,
  realtime: true, delaySeconds: 30 }
const vehicle: BusVehicle = { id: 'bus-1', label: '1001', routeId: '10', tripId: 'trip-1', serviceDate: '20200112',
  observedAt: base, latitude: 33.75, longitude: -84.39, bearing: null, destination: null }

test('indexed storage statistics retain exact bounds through inserts, updates, deletions and empty tables', t => {
  const db = new HistoryDatabase(settings)
  const raw = (db as unknown as { db: DatabaseSync }).db
  const prepare = t.mock.method(raw, 'prepare')
  const stats = () => new Map(db.storageReport(true).tables.map(table => [table.name, table]))
  const check = (name: string, records: number, oldest: number | null, newest: number | null) => {
    assert.deepEqual(stats().get(name), { name, records, oldest, newest })
  }
  try {
    check('events', 0, null, null)
    check('positions', 0, null, null)
    raw.exec(`INSERT INTO train_runs(id,train_id,service_date,line,direction,destination,first_seen,last_seen)
      VALUES(1,'401','20200113','RED','N','North Springs',0,100);
      INSERT INTO positions(run_id,at,latitude,longitude) VALUES(1,3,33,-84),(1,1,33,-84),(1,2,33,-84);
      INSERT INTO events(kind,certainty,source,at,service_date,line,direction,destination)
      VALUES('Scheduled','observed','GTFS',30,'20200113','RED','N','North Springs'),
        ('Scheduled','observed','GTFS',10,'20200113','RED','N','North Springs'),
        ('Scheduled','observed','GTFS',20,'20200113','RED','N','North Springs'),
        ('Scheduled','observed','GTFS',30,'20200113','RED','N','North Springs')`)
    check('events', 4, 10, 30)
    check('positions', 3, 1, 3)
    raw.exec('DELETE FROM events WHERE at=10; UPDATE events SET at=40 WHERE at=20; DELETE FROM positions WHERE at=3; UPDATE positions SET at=0 WHERE at=2')
    check('events', 3, 30, 40)
    check('positions', 2, 0, 1)
    for (const [name, index] of [['events', 'events_retention'], ['positions', 'position_retention']]) {
      const sql = prepare.mock.calls.map(call => String(call.arguments[0]))
        .find(query => query.includes(`(SELECT min(at) FROM ${name})`))
      assert.ok(sql, 'inspect the actual Storage query for ' + name)
      const plan = raw.prepare('EXPLAIN QUERY PLAN ' + sql).all()
      assert.equal(plan.filter(row => String(row.detail).includes(`SEARCH ${name} USING COVERING INDEX ${index}`)).length, 2)
    }
    raw.exec('DELETE FROM events; DELETE FROM positions')
    check('events', 0, null, null)
    check('positions', 0, null, null)
  } finally { db.close() }
})

test('v10 upgrade preserves grouped event counts and indexes subsequent event changes', () => {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-storage-index-'))
  const path = join(directory, 'history.sqlite')
  try {
    const initial = new HistoryDatabase({ ...settings, path })
    initial.close()
    const raw = new DatabaseSync(path)
    const grouped = 'SELECT kind,certainty,source,count(*) AS records FROM events GROUP BY kind,certainty,source'
    try {
      raw.exec(`DROP INDEX events_kind_certainty_source; PRAGMA user_version=10;
        INSERT INTO events(kind,certainty,source,at,service_date,line,direction,destination)
        VALUES('Prediction received','observed','MARTA',1,'20200113','RED','N','North Springs'),
          ('Prediction received','observed','MARTA',2,'20200113','RED','N','North Springs'),
          ('Scheduled','inferred','GTFS',3,'20200113','RED','N','North Springs')`)
      const before = raw.prepare(grouped).all()
      const progress: HistoryStartupProgress[] = []
      migrate(raw, path, event => progress.push(event))
      assert.deepEqual(progress.map(event => [event.phase, event.state]), [
        ['backup', 'started'], ['backup', 'completed'], ['migration', 'started'],
        ['migration', 'completed'], ['commit', 'started'], ['commit', 'completed'],
      ])
      assert.ok(progress.filter(event => event.state === 'completed').every(event => Number(event.elapsedMs) >= 0))
      assert.deepEqual(raw.prepare(grouped).all(), before)
      assert.equal(raw.prepare('PRAGMA user_version').get()!.user_version, historySchemaVersion)
      const plan = raw.prepare('EXPLAIN QUERY PLAN ' + grouped).all()
      assert.ok(plan.some(row => String(row.detail).includes('COVERING INDEX events_kind_certainty_source')))
      assert.ok(!plan.some(row => String(row.detail).includes('TEMP B-TREE')))
      raw.exec(`UPDATE events SET source='Monitor' WHERE at=1;
        DELETE FROM events WHERE at=2;
        INSERT INTO events(kind,certainty,source,at,service_date,line,direction,destination)
        VALUES('Scheduled','inferred','GTFS',4,'20200113','RED','N','North Springs')`)
      const indexed = raw.prepare(grouped).all()
      const scanned = raw.prepare(grouped.replace('FROM events', 'FROM events NOT INDEXED')).all()
      assert.deepEqual(indexed, scanned)
      assert.equal(indexed.reduce((sum, row) => sum + Number(row.records), 0), 3)
      migrate(raw, path) // Opening an already upgraded database must remain safe.
      assert.deepEqual(raw.prepare(grouped).all(), indexed)
    } finally { raw.close() }
    const backup = new DatabaseSync(path + '.pre-v' + historySchemaVersion + '.sqlite', { readOnly: true })
    try {
      assert.equal(backup.prepare('PRAGMA user_version').get()!.user_version, 10)
      assert.equal(backup.prepare('SELECT count(*) n FROM events').get()!.n, 3)
      assert.equal(backup.prepare("SELECT name FROM sqlite_master WHERE name='events_kind_certainty_source'").get(), undefined)
    } finally { backup.close() }
  } finally { rmSync(directory, { recursive: true, force: true }) }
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

test('storage report covers sizes, tables, retention, budget, kinds, duplicates and integrity', () => {
  const db = new HistoryDatabase({ ...settings, storageBudgetBytes: 1024 * 1024 })
  try {
    db.start(base)
    db.success(base + 1, { trains: [train], arrivals: [prediction] })
    db.success(base + 2, { trains: [train], arrivals: [prediction] })
    db.recordBusPositions(base + 3, [vehicle, vehicle])
    db.recordAlerts(base + 4, { 'GTFS trip updates': [cancellationAlert()] })
    const report = db.storageReport(true)
    assert.equal(report.schemaVersion, historySchemaVersion)
    assert.equal(report.retentionDays, 30)
    assert.equal(report.budgetBytes, 1024 * 1024)
    assert.ok(report.budgetUtilization !== null && report.budgetUtilization >= 0)
    assert.ok(report.pageSize > 0 && report.pageCount > 0)
    assert.equal(report.occupiedBytes + report.freeBytes, report.pageCount * report.pageSize)
    const byName = new Map(report.tables.map(table => [table.name, table]))
    assert.equal(byName.get('positions')?.records, 1)
    assert.equal(byName.get('bus_positions')?.records, 1)
    assert.ok((byName.get('events')?.records ?? 0) >= 2)
    for (const table of report.tables) {
      if (table.records > 0) assert.ok(table.oldest !== null && table.newest !== null && table.oldest <= table.newest, table.name)
    }
    assert.ok(!report.tables.some(table => /device|location|gps|user/i.test(table.name)))
    assert.equal(report.cancellations, 1)
    assert.equal(report.promotionsRecorded, 0)
    assert.equal(report.simulatedRecords, 0)
    assert.deepEqual(report.duplicates, { positions: 0, busPositions: 0, alertEvents: 0 })
    assert.ok(report.eventsByKind.every(row => ['MARTA', 'GTFS', 'Monitor'].includes(row.source)))
    assert.ok(report.eventsByKind.some(row => row.kind === 'Prediction received' && row.certainty === 'observed'))
    assert.ok(report.eventsByKind.some(row => row.kind === 'Confirmed cancellation'))
    assert.ok(!report.eventsByKind.some(row => row.kind === 'Arrival confirmed'))
    assert.equal(report.integrity.status, 'ok')
    assert.equal(report.integrity.foreignKeyViolations, 0)
    assert.equal(report.cleanup.lastAt, base)
    assert.equal(report.growth.source, 'insufficient')
  } finally { db.close() }
})

test('simulated payloads and invalid or personal-style coordinates never enter the database', () => {
  const db = new HistoryDatabase(settings)
  try {
    db.start(base)
    db.success(base + 1, { trains: [train], arrivals: [prediction], simulated: true } as unknown as RailData)
    db.success(base + 2, { trains: [{ ...train, simulated: true } as unknown as Train], arrivals: [] })
    db.success(base + 3, { trains: [{ ...train, latitude: 999, observedAt: base + 3 }], arrivals: [] })
    db.success(base + 4, { trains: [{ ...train, latitude: Number.NaN, observedAt: base + 4 }], arrivals: [] })
    db.success(base + 5, { trains: [{ point: [33.75, -84.39], accuracy: 10, timestamp: base + 5 } as unknown as Train], arrivals: [] })
    db.recordBusPositions(base + 6, [
      { ...vehicle, simulated: true } as unknown as BusVehicle,
      { ...vehicle, id: 'bus-2', latitude: 999 },
      { ...vehicle, id: 'bus-3', longitude: Number.POSITIVE_INFINITY },
    ])
    assert.equal(db.stats().positions, 0)
    assert.equal(db.stats().busPositions, 0)
    assert.equal(db.stats().events, 0)
    const report = db.storageReport(true)
    assert.equal(report.simulatedRecords, 0)
    db.recordBusPositions(base + 7, [vehicle])
    assert.equal(db.stats().busPositions, 1)
  } finally { db.close() }
})

test('a failed batch rolls back completely and the database stays usable', () => {
  const db = new HistoryDatabase(settings)
  try {
    const broken = { ...cancellationAlert(), calls: undefined } as unknown as RailAlert
    assert.throws(() => db.recordAlerts(base, { 'GTFS trip updates': [broken] }))
    assert.equal(db.stats().events, 0)
    assert.equal(db.storageReport(true).tables.find(table => table.name === 'service_alerts')?.records, 0)
    db.recordAlerts(base + 1, { 'GTFS trip updates': [cancellationAlert()] })
    assert.equal(db.storageReport(true).tables.find(table => table.name === 'service_alerts')?.records, 1)
    assert.equal(db.storageReport(true).cancellations, 1)
  } finally { db.close() }
})

test('confirmed cancellations survive cleanup inside retention and expire only with it', () => {
  const db = new HistoryDatabase(settings)
  try {
    db.start(base)
    db.recordAlerts(base + 1, { 'GTFS trip updates': [cancellationAlert()] })
    db.success(base + 3_700_000, { trains: [], arrivals: [] })
    assert.equal(db.storageReport(true).cancellations, 1)
    assert.equal(db.storageReport(true).cleanup.lastAt, base + 3_700_000)
    db.failure(base + 31 * 86_400_000)
    const report = db.storageReport(true)
    assert.equal(report.cancellations, 0)
    assert.ok(report.cleanup.lastDeleted > 0)
  } finally { db.close() }
})

test('expired records are removed in bounded chunks and cleanup is recorded', () => {
  const db = new HistoryDatabase({ ...settings, retentionDays: 1 })
  try {
    db.start(base)
    const arrivals = Array.from({ length: 5000 }, (_, index) => ({ ...prediction, id: 'a' + index,
      trainId: 'train-' + index }))
    db.success(base + 1, { trains: [], arrivals })
    assert.equal(db.stats().events, 5000)
    db.failure(base + 2 * 86_400_000)
    assert.equal(db.stats().events, 0)
    const report = db.storageReport(true)
    assert.ok(report.cleanup.lastDeleted >= 5000)
    assert.equal(report.cleanup.lastAt, base + 2 * 86_400_000)
  } finally { db.close() }
})

test('station and line filters merge column and alert-document matches exactly once', () => {
  const db = new HistoryDatabase(settings)
  try {
    db.start(base)
    db.success(base + 1, { trains: [train], arrivals: [prediction] })
    const advisory: RailAlert = { ...cancellationAlert(), id: 'advisory-1', category: 'delay',
      stations: ['FIVE POINTS', 'NORTH SPRINGS'], lines: ['RED', 'GOLD'], calls: [], tripIds: [] }
    db.recordAlerts(base + 2, { 'GTFS trip updates': [advisory] })
    const stations = db.history({ station: 'FIVE POINTS' }, 10).events
    assert.deepEqual(stations.map(event => event.kind), ['Alert observed', 'Prediction received'])
    assert.equal(db.history({ line: 'GOLD' }, 10).events.length, 1)
    assert.equal(db.history({ station: 'FIVE POINTS', line: 'GOLD' }, 10).events.length, 1)
    assert.equal(db.history({ station: 'FIVE POINTS', line: 'BLUE' }, 10).events.length, 0)
    assert.equal(db.history({ station: 'NOWHERE' }, 10).events.length, 0)
    const first = db.history({ station: 'FIVE POINTS' }, 1)
    const second = db.history({ station: 'FIVE POINTS', before: first.next ?? undefined }, 10)
    assert.deepEqual([...first.events, ...second.events].map(event => event.id),
      stations.map(event => event.id))
  } finally { db.close() }
})

test('cleanup schedule persists across restart so maintenance does not overlap', () => {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-storage-'))
  const options = { ...settings, path: join(directory, 'history.sqlite') }
  try {
    let db = new HistoryDatabase(options)
    db.start(base)
    db.success(base + 60_000, { trains: [train], arrivals: [prediction] })
    db.close()
    db = new HistoryDatabase(options)
    try {
      db.start(base + 120_000)
      assert.equal(db.storageReport(true).cleanup.lastAt, base)
      db.success(base + 3_700_000, { trains: [], arrivals: [] })
      assert.equal(db.storageReport(true).cleanup.lastAt, base + 3_700_000)
    } finally { db.close() }
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('daily growth is measured from persisted snapshots after hourly cleanups', () => {
  const db = new HistoryDatabase(settings)
  try {
    db.start(base)
    db.success(base + 3_700_000, { trains: [], arrivals: [] })
    const report = db.storageReport(true)
    assert.equal(report.growth.source, 'snapshots')
    assert.ok(report.growth.basedOnDays !== null && report.growth.basedOnDays > 0.04)
    assert.ok(report.growth.bytesPerDay !== null && report.growth.rowsPerDay !== null && report.growth.rowsPerDay >= 0)
  } finally { db.close() }
})

test('migrations back up the previous schema before upgrading and preserve data', () => {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-storage-backup-'))
  const path = join(directory, 'history.sqlite')
  try {
    const first = new HistoryDatabase({ ...settings, path })
    first.success(base, { trains: [train], arrivals: [prediction] })
    first.close()
    const older = new DatabaseSync(path)
    try {
      older.exec(`DROP INDEX events_kind_certainty_source; DROP INDEX events_cancellation_at; DROP TRIGGER coverage_event_insert; DROP TRIGGER coverage_event_delete; DROP TRIGGER coverage_event_update; DROP TABLE coverage_day_state; DROP INDEX events_scheduled_date_target; DROP INDEX events_alert_data; DROP TABLE storage_snapshots; DROP TABLE storage_meta; PRAGMA user_version=6`)
    } finally { older.close() }
    const second = new HistoryDatabase({ ...settings, path })
    try {
      assert.equal(second.stats().positions, 1)
      assert.equal(second.storageReport(true).schemaVersion, historySchemaVersion)
    } finally { second.close() }
    const backup = new DatabaseSync(path + '.pre-v' + historySchemaVersion + '.sqlite', { readOnly: true })
    try {
      assert.equal(Number((backup.prepare('PRAGMA user_version').get() as { user_version: number }).user_version), 6)
      assert.equal(Number((backup.prepare('SELECT count(*) n FROM positions').get() as { n: number }).n), 1)
    } finally { backup.close() }
    assert.ok(existsSync(path + '.pre-v' + historySchemaVersion + '.sqlite'))
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('history service shuts down gracefully and serves the storage report', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-storage-service-'))
  const service = new HistoryService(join(directory, 'history.sqlite'), 30, 90_000)
  const keepAlive = setInterval(() => {}, 1000)
  try {
    const report = await service.request<{ schemaVersion: number }>({ kind: 'storage', fresh: true })
    assert.equal(report.schemaVersion, historySchemaVersion)
    await service.close()
    await assert.rejects(service.request({ kind: 'stats' }))
  } finally {
    clearInterval(keepAlive)
    await service.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
