import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { test } from 'node:test'
import { HistoryDatabase } from './database.ts'
import { historySchemaVersion } from './migrations.ts'
import type { CoverageReport } from '../../shared/history.ts'

type Probe = { db: DatabaseSync; all: (sql: string, ...values: SQLInputValue[]) => unknown[] }

function fixture(retentionDays = 30) {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-persistent-coverage-'))
  const path = join(directory, 'history.sqlite')
  const settings = { path, retentionDays, gapAfter: 90_000 }
  const writer = new HistoryDatabase(settings)
  const raw = (writer as unknown as Probe).db
  const insert = raw.prepare(`INSERT INTO events(kind,certainty,source,at,target_at,service_date,station,line,direction,destination)
    VALUES (?, 'observed', 'MARTA', ?, ?, ?, 'FIVE POINTS','RED','N','North Springs')`)
  const put = (date: string, kind = 'Prediction received', offset = 0) => {
    const at = Date.parse(date + 'T12:00:00Z')
    return Number(insert.run(kind, at + offset, at + 60_000, date).lastInsertRowid)
  }
  const read = () => {
    const reader = new HistoryDatabase(settings, true)
    const probe = reader as unknown as Probe
    const original = probe.all.bind(reader)
    const scans: SQLInputValue[][] = []
    probe.all = (sql, ...values) => {
      if (sql.includes('GROUP BY service_date, line, kind, certainty, source, hour')) scans.push(values)
      return original(sql, ...values)
    }
    try { return { report: reader.readSnapshot(() => reader.coverageReport()), scans } }
    finally { reader.close() }
  }
  return { directory, path, settings, writer, raw, put, read,
    cleanup: () => { writer.close(); rmSync(directory, { recursive: true, force: true }) } }
}

const stable = (report: CoverageReport) => JSON.parse(JSON.stringify(report, (key, value) => key === 'generatedAt' ? 0 : value))

test('persistent coverage survives a reader restart and invalidates only days changed by corrections or late evidence', () => {
  const f = fixture()
  try {
    const corrected = f.put('2020-01-10')
    f.put('2020-01-11', 'Scheduled')
    f.put('2020-01-12', 'Confirmed cancellation')
    const first = f.read()
    assert.equal(first.scans.length, 1)
    assert.ok(existsSync(f.path + '.coverage.sqlite'))
    const restarted = f.read()
    assert.equal(restarted.scans.length, 0, 'new reader does not regroup raw events')
    assert.deepEqual(stable(restarted.report), stable(first.report))
    const before = f.raw.prepare('SELECT * FROM coverage_day_state WHERE service_date=?').get('2020-01-10')!
    f.raw.prepare("UPDATE events SET kind='Prediction updated',at=at+3600000 WHERE id=?").run(corrected)
    const after = f.raw.prepare('SELECT * FROM coverage_day_state WHERE service_date=?').get('2020-01-10')!
    assert.equal(after.records, before.records)
    assert.equal(after.last_id, before.last_id)
    assert.notEqual(after.revision, before.revision, 'in-place corrections invalidate unchanged count/max-ID signatures')
    const changed = f.read()
    assert.deepEqual(JSON.parse(String(changed.scans[0][0])), ['2020-01-10'])
    assert.equal(changed.report.totals.events, 3)
    f.put('2020-01-12', 'Prediction received', 3000) // Later prediction for the cancelled departure is reinstatement evidence.
    const reinstated = f.writer.cancellationReport({ from: '2020-01-12', to: '2020-01-12' })
    assert.equal(reinstated.summary.reinstatements, 1)
    const late = f.read()
    assert.deepEqual(JSON.parse(String(late.scans[0][0])), ['2020-01-12'])
    assert.equal(late.report.totals.events, 4)
    assert.equal(late.report.cancellations.confirmed, 1, 'reinstatement does not erase recorded cancellation evidence')
    assert.equal(f.read().scans.length, 0)
  } finally { f.cleanup() }
})

test('persistent coverage removes pruned days and tracks partial pruning and moved service dates', () => {
  const f = fixture()
  try {
    const removed = f.put('2020-01-10')
    f.put('2020-01-10', 'Scheduled')
    f.put('2020-01-11')
    const moved = f.put('2020-01-12')
    f.read()
    f.raw.prepare('DELETE FROM events WHERE id=?').run(removed)
    assert.equal(f.read().report.totals.events, 3)
    f.raw.prepare("UPDATE events SET service_date='2020-01-13' WHERE id=?").run(moved)
    assert.equal(f.read().report.totals.events, 3)
    f.raw.exec("DELETE FROM events WHERE service_date='2020-01-11'")
    assert.equal(f.read().report.totals.events, 2)
    const cache = new DatabaseSync(f.path + '.coverage.sqlite', { readOnly: true })
    try { assert.equal(cache.prepare("SELECT * FROM coverage_days WHERE service_date IN ('2020-01-11','2020-01-12')").all().length, 0) }
    finally { cache.close() }
    f.raw.exec('DELETE FROM events')
    assert.equal(f.read().report.totals.events, 0)
    f.put('2020-01-10')
    assert.equal(f.read().report.totals.events, 1)
  } finally { f.cleanup() }
})

test('event changes and daily revisions roll back atomically', () => {
  const f = fixture()
  try {
    f.put('2020-01-10')
    const first = f.read().report
    const before = f.raw.prepare('SELECT * FROM coverage_day_state').all()
    f.raw.exec('BEGIN')
    f.put('2020-01-11')
    f.raw.exec("UPDATE events SET kind='Scheduled' WHERE service_date='2020-01-10'; DELETE FROM events WHERE service_date='2020-01-10'; ROLLBACK")
    assert.deepEqual(f.raw.prepare('SELECT * FROM coverage_day_state').all(), before)
    const after = f.read()
    assert.equal(after.scans.length, 0)
    assert.deepEqual(stable(after.report), stable(first))
  } finally { f.cleanup() }
})

test('malformed aggregate rows rebuild from raw history and a new source identity invalidates persisted summaries', () => {
  const f = fixture()
  try {
    f.put('2020-01-10'); f.put('2020-01-11'); f.put('2020-01-12')
    const first = f.read().report
    const cache = new DatabaseSync(f.path + '.coverage.sqlite')
    try { cache.prepare('UPDATE coverage_days SET buckets=? WHERE service_date=?').run('{broken', '2020-01-10') }
    finally { cache.close() }
    const repaired = f.read()
    assert.deepEqual(JSON.parse(String(repaired.scans[0][0])), ['2020-01-10'])
    assert.deepEqual(stable(repaired.report), stable(first))
    assert.equal(f.read().scans.length, 0)
    f.raw.exec("UPDATE storage_meta SET value='replacement-source' WHERE key='coverage_source_id'")
    const replacement = f.read()
    assert.equal(replacement.scans.length, 1)
    assert.deepEqual(stable(replacement.report), stable(first))
  } finally { f.cleanup() }
})

test('an unavailable derived cache does not make coverage unavailable', t => {
  const f = fixture()
  const warnings = t.mock.method(console, 'warn', () => {})
  try {
    f.put('2020-01-10')
    mkdirSync(f.path + '.coverage.sqlite')
    const result = f.read()
    assert.equal(result.report.totals.events, 1)
    assert.equal(result.scans.length, 1)
    assert.ok(warnings.mock.calls.length > 0)
  } finally { f.cleanup() }
})

test('more than 128 retained days can reload persisted summaries without another raw-event scan', () => {
  const f = fixture(3650)
  try {
    for (let day = 0; day < 130; day++) f.put(new Date(Date.parse('2020-01-01T00:00:00Z') + day * 86400000).toISOString().slice(0, 10))
    assert.equal(f.read().report.totals.events, 130)
    const restarted = f.read()
    assert.equal(restarted.report.totals.events, 130)
    assert.equal(restarted.scans.length, 0)
  } finally { f.cleanup() }
})

test('migration backfills day state for existing history and retains its pre-upgrade backup', () => {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-coverage-migration-'))
  const path = join(directory, 'history.sqlite')
  const settings = { path, retentionDays: 30, gapAfter: 90000 }
  try {
    const initial = new HistoryDatabase(settings)
    const raw = (initial as unknown as Probe).db
    raw.exec(`DROP INDEX events_kind_certainty_source; DROP INDEX events_cancellation_at; DROP TRIGGER coverage_event_insert; DROP TRIGGER coverage_event_delete; DROP TRIGGER coverage_event_update;
      DROP TABLE coverage_day_state; DELETE FROM storage_meta WHERE key='coverage_source_id'; PRAGMA user_version=8;
      INSERT INTO events(kind,certainty,source,at,service_date,line,direction,destination)
      VALUES('Scheduled','observed','GTFS',1,'20200113','RED','N','North Springs'),
        ('Prediction received','observed','MARTA',2,'20200113','RED','N','North Springs')`)
    initial.close()
    const migrated = new HistoryDatabase(settings)
    try {
      const state = (migrated as unknown as Probe).db.prepare('SELECT * FROM coverage_day_state').all()
      assert.equal(state.length, 1)
      assert.equal(state[0].records, 2)
      assert.equal(state[0].last_id, 2)
      assert.equal(migrated.coverageReport().totals.events, 2)
    } finally { migrated.close() }
    assert.ok(existsSync(path + '.pre-v' + historySchemaVersion + '.sqlite'))
  } finally { rmSync(directory, { recursive: true, force: true }) }
})
