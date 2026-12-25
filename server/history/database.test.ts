import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import type { RailArrival, Train } from '../../shared/rail.ts'
import { HistoryDatabase } from './database.ts'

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
      olderSchema.exec(`DROP TABLE bus_positions; DROP TABLE lifecycle_events; DROP TABLE lifecycle_notices; DROP TABLE lifecycle_gaps;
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
