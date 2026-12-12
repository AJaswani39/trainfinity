import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { RailAlert } from '../../shared/alerts.ts'
import { HistoryDatabase } from './database.ts'

const minute = 60_000
// Just before midnight in Atlanta, with the first deadline on the next calendar day.
const base = Date.parse('2026-12-12T04:59:00Z')
const settings = { path: ':memory:', retentionDays: 30, gapAfter: 90_000, alertGapAfter: 4 * minute, alertRenewalWindow: 5 * minute }
const source = 'GTFS alerts'

function notice(id: string, changes: Partial<RailAlert> = {}): RailAlert {
  return {
    id, source, sourceId: id, title: 'Red Line', text: 'Red Line delays at North Springs due to an equipment issue.',
    url: 'https://www.itsmarta.com/', publishedAt: null, listingExpiresAt: null,
    periods: [{ start: base, end: base + 2 * minute }], category: 'delay', severity: 'warning',
    lines: ['RED'], stations: ['NORTH SPRINGS'], tripIds: [], segments: [], calls: [], ...changes,
  }
}

function sample(db: HistoryDatabase, minutes: number, alerts: RailAlert[] | null) {
  db.recordAlerts(base + minutes * minute, { [source]: alerts })
}

function kinds(db: HistoryDatabase, incident: number) {
  return db.alertTimeline(incident).events.map(event => event.kind).reverse()
}

test('expires at an official deadline across midnight and groups a conservative inferred renewal', () => {
  const db = new HistoryDatabase(settings)
  try {
    const initial = notice('alpha')
    sample(db, 0, [initial])
    sample(db, 1, [initial])
    sample(db, 2, [initial])
    const expired = db.alertLifecycle({ status: 'expired' }).incidents[0]
    assert.equal(expired.notices[0].lastSeen, base + 2 * minute)
    assert.deepEqual(kinds(db, expired.id), ['Observed', 'Expired'])
    const renewal = notice('beta', { periods: [{ start: base + 3 * minute, end: base + 9 * minute }] })
    sample(db, 3, [renewal])
    const result = db.alertLifecycle({ line: 'RED', status: 'active', minimumDuration: 3 * minute }).incidents[0]
    assert.equal(result.id, expired.id)
    assert.equal(result.renewals, 1)
    assert.equal(result.extensions, 0)
    assert.deepEqual(kinds(db, result.id), ['Observed', 'Expired', 'Observed', 'Renewal linked'])
    assert.equal(db.alertTimeline(result.id).events[0].relatedRecordId, expired.notices[0].id)
    assert.equal(db.alertTimeline(result.id).events.at(-1)?.alert.periods[0].end, base + 2 * minute)
  } finally { db.close() }
})

test('keeps exact revisions, counts confirmed extensions once, and links exact duplicate windows', () => {
  const db = new HistoryDatabase(settings)
  try {
    const initial = notice('a')
    sample(db, 0, [initial, notice('duplicate')])
    const revised = { ...initial, text: initial.text + ' Expect longer waits.' }
    sample(db, 0.5, [revised])
    const extended = { ...revised, periods: [{ start: base, end: base + 6 * minute }] }
    sample(db, 1, [extended])
    sample(db, 1, [extended])
    sample(db, 2, [extended])
    const extendedAgain = { ...extended, periods: [{ start: base, end: base + 7 * minute }] }
    sample(db, 3, [extendedAgain])
    const incident = db.alertLifecycle({}).incidents[0]
    assert.equal(incident.noticeCount, 2)
    assert.equal(incident.extensions, 2)
    assert.equal(incident.modifications, 1)
    assert.equal(incident.duplicates, 1)
    assert.deepEqual(kinds(db, incident.id), ['Observed', 'Observed', 'Duplicate linked', 'Modified', 'Withdrawn', 'Extended', 'Extended'])
    assert.equal(db.alertTimeline(incident.id).events.find(event => event.kind === 'Modified')?.alert.text, revised.text)
  } finally { db.close() }
})

test('keeps overlapping but distinct windows, stations and dated trips separate', () => {
  const db = new HistoryDatabase(settings)
  try {
    sample(db, 1, [
      notice('a'),
      notice('b', { periods: [{ start: base + minute, end: base + 5 * minute }] }),
      notice('c', { stations: ['SANDY SPRINGS'] }),
      notice('trip-a', { tripIds: ['train'], selectors: [{ tripId: 'train', serviceDate: '20261211' }] }),
      notice('trip-b', { tripIds: ['train'], selectors: [{ tripId: 'train', serviceDate: '20261212' }] }),
    ])
    assert.equal(db.alertLifecycle({}).incidents.length, 5)
  } finally { db.close() }
})

test('records outages, resets missing-sample evidence and withdraws an open-ended notice only after recovery', () => {
  const db = new HistoryDatabase(settings)
  try {
    sample(db, 0, [notice('open', { periods: [] })])
    sample(db, 1, [])
    sample(db, 2, null)
    sample(db, 3, null)
    assert.deepEqual(db.alertLifecycle({}).gaps, [{ source, start: base + 2 * minute, end: null }])
    sample(db, 4, [])
    assert.equal(db.alertLifecycle({ status: 'withdrawn' }).incidents.length, 0)
    sample(db, 5, [])
    const withdrawn = db.alertLifecycle({ status: 'withdrawn' })
    assert.deepEqual(kinds(db, withdrawn.incidents[0].id), ['Observed', 'Withdrawn'])
    assert.equal(withdrawn.gaps[0].end, base + 4 * minute)
  } finally { db.close() }
})

test('blocks inferred renewals across gaps or outside the configured window', () => {
  for (const gap of [true, false]) {
    const db = new HistoryDatabase(settings)
    try {
      sample(db, 0, [notice('expired')])
      sample(db, 2, gap ? null : [])
      const at = gap ? 3 : 8
      if (!gap) sample(db, 5, [])
      sample(db, at, [notice('new', { periods: [{ start: base + at * minute, end: base + 12 * minute }] })])
      assert.equal(db.alertLifecycle({}).incidents.length, 2)
      assert.equal(db.alertLifecycle({ status: 'active' }).incidents[0].renewals, 0)
    } finally { db.close() }
  }
})

test('persists through restart, records elapsed monitoring gaps and prunes lifecycle history', () => {
  const folder = mkdtempSync(join(tmpdir(), 'trainfinity-ttl-'))
  const options = { ...settings, path: join(folder, 'history.sqlite') }
  try {
    let db = new HistoryDatabase(options)
    try {
      sample(db, 0, [notice('lasting', { periods: [] })])
      sample(db, 1, [])
    } finally { db.close() }
    db = new HistoryDatabase(options)
    try {
      sample(db, 10, [])
      assert.equal(db.alertLifecycle({ status: 'active' }).incidents.length, 1)
      assert.deepEqual(db.alertLifecycle({}).gaps, [{ source, start: base + minute, end: base + 10 * minute }])
      const id = db.alertLifecycle({}).incidents[0].id
      db.start(base + 31 * 86_400_000)
      assert.equal(db.alertLifecycle({}).incidents.length, 0)
      assert.equal(db.alertLifecycle({}).gaps.length, 0)
      assert.equal(db.alertTimeline(id).events.length, 0)
    } finally { db.close() }
  } finally { rmSync(folder, { recursive: true, force: true }) }
})
