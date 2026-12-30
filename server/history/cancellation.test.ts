import type { DatabaseSync } from 'node:sqlite'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildCancellationReport, groupKey, dedupeCancellations, dedupeKey, isFullTripCancellation, parseCancellationRows } from './cancellations.ts'
import type { RailAlert } from '../../shared/alerts.ts'
import type { RailArrival } from '../../shared/rail.ts'
import { HistoryDatabase } from './database.ts'

const base = Date.parse('2026-12-14T05:00:00Z')
const settings = { path: ':memory:', retentionDays: 30, gapAfter: 90_000 }

function prediction(id: string, arrivalAt: number, delaySeconds: number, observedAt: number): RailArrival {
  return {
    id, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
    trainId: '401', arrivalAt, observedAt, realtime: true, delaySeconds,
  }
}

function cancellationAlert(call: {
  tripId: string
  serviceDate: string
  station: string
  line: string
  direction: string
  destination: string
  scheduledDeparture: number
  scheduledArrival: number | null
  fullTrip: boolean
}): RailAlert {
  return {
    id: 'cancel-1', source: 'GTFS trip updates', sourceId: 'cancel-1', title: 'Gold Line cancellation',
    text: 'Gold Line northbound departure from Arts Center was cancelled.',
    url: 'https://www.itsmarta.com/', publishedAt: null, listingExpiresAt: null,
    periods: [{ start: base - 3_600_000, end: base + 8 * 3_600_000 }], category: 'cancellation', severity: 'severe',
    lines: ['GOLD'], stations: [call.station], tripIds: call.fullTrip ? [call.tripId] : [], segments: [],
    calls: [{ tripId: call.tripId, serviceDate: call.serviceDate, station: call.station, line: call.line,
      direction: call.direction, destination: call.destination, kind: 'cancellation',
      scheduledArrival: call.scheduledArrival, scheduledDeparture: call.scheduledDeparture }],
  }
}

function renewedAlert(call: {
  tripId: string
  serviceDate: string
  station: string
  line: string
  direction: string
  destination: string
  scheduledDeparture: number
  scheduledArrival: number | null
}): RailAlert {
  return {
    id: 'cancel-2', source: 'GTFS trip updates', sourceId: 'cancel-2', title: 'Gold Line cancellation',
    text: 'Gold Line northbound departure from Arts Center was cancelled.',
    url: 'https://www.itsmarta.com/', publishedAt: null, listingExpiresAt: null,
    periods: [{ start: base - 3_600_000, end: base + 8 * 3_600_000 }], category: 'cancellation', severity: 'severe',
    lines: ['GOLD'], stations: [call.station], tripIds: [], segments: [],
    calls: [{ tripId: call.tripId, serviceDate: call.serviceDate, station: call.station, line: call.line,
      direction: call.direction, destination: call.destination, kind: 'cancellation',
      scheduledArrival: call.scheduledArrival, scheduledDeparture: call.scheduledDeparture }],
  }
}

function seedScheduled(db: HistoryDatabase) {
  db.start(base)
  db.success(base + 1, { trains: [], arrivals: [] })
}

function findScheduled(db: HistoryDatabase) {
  return db.history({}, 5000).events.filter(event =>
    event.kind === 'Scheduled' && event.line === 'GOLD' && event.direction === 'N' && event.station === 'ARTS CENTER')
}

test('parsed cancellation rows extract alert and call evidence', () => {
  const rows = parseCancellationRows([{
    id: 1, at: base, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
    destination: 'DORAVILLE', targetAt: base + 3_600_000, runId: null, departureId: null,
    alertData: JSON.stringify({ id: 'alert-1', url: 'https://www.itsmarta.com/', title: 'Cancellation',
      text: 'Cancelled.', tripIds: ['trip-1'], selectors: [{ tripId: 'trip-1', serviceDate: '2026-12-13' }],
      calls: [{ tripId: 'trip-1', serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD',
        direction: 'N', destination: 'DORAVILLE', kind: 'cancellation', scheduledArrival: null,
        scheduledDeparture: base + 3_600_000 }] }),
  }])
  assert.equal(rows.length, 1)
  assert.equal(rows[0].alert?.id, 'alert-1')
  assert.equal(rows[0].call?.tripId, 'trip-1')
  assert.equal(rows[0].call?.scheduledDeparture, base + 3_600_000)
})

test('isFullTripCancellation classifies trip-level and station-level cancellations', () => {
  const call = { tripId: 'trip-1', serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
    destination: 'DORAVILLE', kind: 'cancellation', scheduledArrival: null, scheduledDeparture: base }
  assert.equal(isFullTripCancellation(null, call), false)
  assert.equal(isFullTripCancellation({ tripIds: ['trip-1'], selectors: [] } as unknown as RailAlert, call), true)
  assert.equal(isFullTripCancellation(
    { tripIds: [], selectors: [{ tripId: 'trip-1', serviceDate: '2026-12-13' }] } as unknown as RailAlert, call), true)
  assert.equal(isFullTripCancellation({ tripIds: ['other'], selectors: [] } as unknown as RailAlert, call), false)
})

test('unchanged observations of one identifiable notice are grouped without merging separate notices', () => {
  const alertData = JSON.stringify(cancellationAlert({ tripId: 'trip-1', serviceDate: '20261213', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', scheduledDeparture: base + 3_600_000, scheduledArrival: null, fullTrip: true }))
  const rows = parseCancellationRows([
    { id: 1, at: base, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
      destination: 'DORAVILLE', targetAt: base + 3_600_000, runId: null, departureId: null, alertData },
    { id: 2, at: base + 1000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
      destination: 'DORAVILLE', targetAt: base + 3_600_000, runId: null, departureId: null, alertData },
    { id: 3, at: base + 2000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N',
      destination: 'DORAVILLE', targetAt: base + 3_600_000, runId: null, departureId: null, alertData },
  ])
  assert.equal(dedupeKey(rows[0]), dedupeKey(rows[1]))
  assert.notEqual(dedupeKey(rows[0]), dedupeKey(rows[2]))
  const groups = dedupeCancellations(rows)
  assert.equal(groups.length, 2)
  assert.equal(groups[0].records.length, 2)
  assert.equal(groups[0].duplicates, 1)
  assert.equal(groups[0].records[0].at, base)
  assert.equal(groups[1].records.length, 1)
  assert.equal(groups[1].duplicates, 0)
})

test('counts explicitly confirmed cancellations and preserves evidence links', () => {
  const db = new HistoryDatabase(settings)
  try {
    seedScheduled(db)
    const calls = findScheduled(db)
    assert.ok(calls.length >= 1)
    const call = calls[0]
    assert.ok(call.targetAt !== null)
    const scheduledAt = call.targetAt!
    const serviceDate = call.serviceDate
    db.recordAlerts(scheduledAt + 60_000, { 'GTFS trip updates': [cancellationAlert({
      tripId: 'trip-1', serviceDate: serviceDate.replaceAll('-', ''), station: 'ARTS CENTER', line: 'GOLD',
      direction: 'N', destination: 'DORAVILLE', scheduledDeparture: scheduledAt, scheduledArrival: scheduledAt,
      fullTrip: true,
    })] })
    const report = db.cancellationReport({
      from: serviceDate, to: serviceDate, line: 'GOLD', direction: 'N', station: 'ARTS CENTER',
    })
    assert.ok(report)
    assert.equal(report.summary.confirmed, 1)
    assert.equal(report.summary.fullTrip, 1)
    assert.equal(report.summary.partialTrip, 0)
    assert.ok(report.summary.scheduledDepartures > 0)
    assert.equal(report.records.length, 1)
    assert.equal(report.records[0].tripSpecific, true)
    assert.equal(report.records[0].alertId, 'cancel-1')
    assert.equal(report.records[0].alertTitle, 'Gold Line cancellation')
    assert.equal(report.records[0].evidenceUrl, 'https://www.itsmarta.com/')
    assert.equal(report.records[0].scheduledDeparture, scheduledAt)
    assert.equal(report.serviceRange.from, serviceDate)
    assert.equal(report.serviceRange.to, serviceDate)
  } finally { db.close() }
})

test('repeated alerts do not inflate cancellation counts', () => {
  const db = new HistoryDatabase(settings)
  try {
    seedScheduled(db)
    const [call] = findScheduled(db)
    assert.ok(call)
    const scheduledAt = call.targetAt!
    const serviceDate = call.serviceDate
    const alert = cancellationAlert({
      tripId: 'trip-1', serviceDate: serviceDate.replaceAll('-', ''), station: 'ARTS CENTER', line: 'GOLD',
      direction: 'N', destination: 'DORAVILLE', scheduledDeparture: scheduledAt, scheduledArrival: scheduledAt,
      fullTrip: true,
    })
    db.recordAlerts(scheduledAt + 60_000, { 'GTFS trip updates': [alert] })
    db.recordAlerts(scheduledAt + 120_000, { 'GTFS trip updates': [alert] })
    const report = db.cancellationReport({ from: serviceDate, to: serviceDate, line: 'GOLD', direction: 'N', station: 'ARTS CENTER' })
    assert.equal(report.summary.confirmed, 1)
    assert.equal(report.records[0].duplicates, 0)
  } finally { db.close() }
})

test('renewed alerts remain separate notices while affected departures are counted once', () => {
  const db = new HistoryDatabase(settings)
  try {
    seedScheduled(db)
    const [call] = findScheduled(db)
    assert.ok(call)
    const scheduledAt = call.targetAt!
    const serviceDate = call.serviceDate
    const common = {
      tripId: 'trip-1', serviceDate: serviceDate.replaceAll('-', ''), station: 'ARTS CENTER', line: 'GOLD',
      direction: 'N', destination: 'DORAVILLE', scheduledDeparture: scheduledAt, scheduledArrival: scheduledAt,
    }
    db.recordAlerts(scheduledAt + 60_000, { 'GTFS trip updates': [cancellationAlert({ ...common, fullTrip: true })] })
    db.recordAlerts(scheduledAt + 120_000, { 'GTFS trip updates': [renewedAlert({ ...common, tripId: 'trip-2' })] })
    const report = db.cancellationReport({ from: serviceDate, to: serviceDate, line: 'GOLD', direction: 'N', station: 'ARTS CENTER' })
    assert.equal(report.summary.confirmed, 1)
    assert.equal(report.summary.noticeCount, 2)
    assert.equal(report.records.length, 2)
    assert.ok(report.records.every(record => record.duplicates === 0))
  } finally { db.close() }
})

test('distinguishes full-trip from partial-trip cancellations', () => {
  const db = new HistoryDatabase(settings)
  try {
    seedScheduled(db)
    const calls = findScheduled(db)
    assert.ok(calls.length >= 2)
    const ordered = [...calls].sort((left, right) => left.targetAt! - right.targetAt!)
    const fullCall = ordered[0]
    const partialCall = ordered[1]
    assert.ok(fullCall.targetAt !== null && partialCall.targetAt !== null)
    const serviceDate = fullCall.serviceDate
    db.recordAlerts(ordered[0].targetAt! + 60_000, { 'GTFS trip updates': [cancellationAlert({
      tripId: 'trip-a', serviceDate: serviceDate.replaceAll('-', ''), station: 'ARTS CENTER', line: 'GOLD',
      direction: 'N', destination: 'DORAVILLE', scheduledDeparture: ordered[0].targetAt!, scheduledArrival: ordered[0].targetAt!,
      fullTrip: true,
    })] })
    db.recordAlerts(ordered[1].targetAt! + 60_000, { 'GTFS trip updates': [cancellationAlert({
      tripId: 'trip-b', serviceDate: serviceDate.replaceAll('-', ''), station: 'ARTS CENTER', line: 'GOLD',
      direction: 'N', destination: 'DORAVILLE', scheduledDeparture: ordered[1].targetAt!, scheduledArrival: ordered[1].targetAt!,
      fullTrip: false,
    })] })
    const report = db.cancellationReport({ from: serviceDate, to: serviceDate, line: 'GOLD', direction: 'N', station: 'ARTS CENTER' })
    assert.equal(report.summary.confirmed, 2)
    assert.equal(report.summary.fullTrip, 1)
    assert.equal(report.summary.partialTrip, 1)
    const byType = new Map(report.records.map(record => [record.scheduledDeparture, record.type]))
    assert.equal(byType.get(fullCall.targetAt), 'full-trip')
    assert.equal(byType.get(partialCall.targetAt), 'partial-trip')
  } finally { db.close() }
})

test('detects short-turn services via continued run activity', () => {
  const report = buildCancellationReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: null, station: null, from: null, to: null },
    serviceRange: { from: null, to: null, days: 0 },
    cancellations: [
      { id: 1, at: base, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 3_600_000, runId: 7, departureId: null, alertData: null },
      { id: 2, at: base, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'RED', direction: 'N',
        destination: 'North Springs', targetAt: base + 3_600_000, runId: null, departureId: null, alertData: null },
    ],
    scheduled: [
      { id: 10, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD',
        direction: 'N', destination: 'DORAVILLE', runId: 7 },
      { id: 11, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'RED',
        direction: 'N', destination: 'North Springs', runId: null },
    ],
    positions: [{ runId: 7, at: base + 7_200_000 }],
    reinstatements: new Map(),
    simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })
  assert.equal(report.records[0].shortTurn, true)
  assert.equal(report.records[1].shortTurn, false)
})

test('identifies cancellations affecting final scheduled trips', () => {
  const report = buildCancellationReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: null, direction: null, station: null, from: null, to: null },
    serviceRange: { from: null, to: null, days: 0 },
    cancellations: [
      { id: 1, at: base, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 3_600_000, runId: null, departureId: null, alertData: null },
      { id: 2, at: base, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 7_200_000, runId: null, departureId: null, alertData: null },
    ],
    scheduled: [
      { id: 10, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD',
        direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 11, targetAt: base + 7_200_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD',
        direction: 'N', destination: 'DORAVILLE', runId: null },
    ],
    positions: [], reinstatements: new Map(), simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })
  assert.equal(report.summary.finalTrip, 1)
  assert.equal(report.finalTrips.length, 1)
  assert.equal(report.finalTrips[0].scheduledDeparture, base + 7_200_000)
  assert.equal(report.records[0].finalTrip, false)
  assert.equal(report.records[1].finalTrip, true)
})

test('detects consecutive cancelled trips', () => {
  const report = buildCancellationReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: null, direction: null, station: null, from: null, to: null },
    serviceRange: { from: null, to: null, days: 0 },
    cancellations: [
      { id: 1, at: base, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 3_600_000, runId: null, departureId: null, alertData: null },
      { id: 2, at: base, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 7_200_000, runId: null, departureId: null, alertData: null },
      { id: 3, at: base, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 10_800_000, runId: null, departureId: null, alertData: null },
      { id: 4, at: base, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'RED', direction: 'N',
        destination: 'North Springs', targetAt: base + 3_600_000, runId: null, departureId: null, alertData: null },
    ],
    scheduled: [
      { id: 10, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 11, targetAt: base + 7_200_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 12, targetAt: base + 10_800_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 13, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'RED', direction: 'N', destination: 'North Springs', runId: null },
      { id: 14, targetAt: base + 7_200_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'RED', direction: 'N', destination: 'North Springs', runId: null },
    ],
    positions: [], reinstatements: new Map(), simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })
  assert.equal(report.summary.consecutive, 3)
  assert.equal(report.summary.sequences, 1)
  assert.equal(report.consecutiveSequences[0].trips, 3)
  assert.deepEqual(report.consecutiveSequences[0].records, [1, 2, 3])
})

test('does not flag isolated cancellations as consecutive', () => {
  const report = buildCancellationReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: null, direction: null, station: null, from: null, to: null },
    serviceRange: { from: null, to: null, days: 0 },
    cancellations: [
      { id: 1, at: base, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 3_600_000, runId: null, departureId: null, alertData: null },
      { id: 2, at: base, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 7_200_000, runId: null, departureId: null, alertData: null },
    ],
    scheduled: [
      { id: 10, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 11, targetAt: base + 5_400_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 12, targetAt: base + 7_200_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
    ],
    positions: [], reinstatements: new Map(), simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })
  assert.equal(report.summary.consecutive, 0)
  assert.equal(report.summary.sequences, 0)
})

test('tracks confirmed reinstatements after a cancellation', () => {
  const db = new HistoryDatabase(settings)
  try {
    seedScheduled(db)
    const [call] = findScheduled(db)
    assert.ok(call)
    assert.ok(call.targetAt !== null)
    const scheduledAt = call.targetAt!
    const serviceDate = call.serviceDate
    db.recordAlerts(scheduledAt + 60_000, { 'GTFS trip updates': [cancellationAlert({
      tripId: 'trip-1', serviceDate: serviceDate.replaceAll('-', ''), station: 'ARTS CENTER', line: 'GOLD',
      direction: 'N', destination: 'DORAVILLE', scheduledDeparture: scheduledAt, scheduledArrival: scheduledAt,
      fullTrip: true,
    })] })
    db.success(scheduledAt + 100_000, { trains: [], arrivals: [] })
    db.success(scheduledAt + 120_000, { trains: [], arrivals: [prediction('pred-1', scheduledAt, 0, scheduledAt + 120_000)] })
    const report = db.cancellationReport({ from: serviceDate, to: serviceDate, line: 'GOLD', direction: 'N', station: 'ARTS CENTER' })
    assert.equal(report.summary.confirmed, 1)
    assert.equal(report.summary.reinstatements, 1)
    assert.equal(report.reinstatements.length, 1)
    assert.equal(report.reinstatements[0].cancellationId, report.records[0].id)
    assert.equal(report.reinstatements[0].reinstatedAt, scheduledAt + 120_000)
    assert.equal(report.reinstatements[0].evidence.length, 1)
    assert.equal(report.reinstatements[0].evidence[0].kind, 'Prediction received')
    assert.equal(report.records[0].reinstated, true)
    assert.equal(report.records[0].reinstatedAt, scheduledAt + 120_000)
  } finally { db.close() }
})

test('expired alerts without reinstatement evidence are not reinstatements', () => {
  const db = new HistoryDatabase(settings)
  try {
    seedScheduled(db)
    const [call] = findScheduled(db)
    assert.ok(call)
    assert.ok(call.targetAt !== null)
    const scheduledAt = call.targetAt!
    const serviceDate = call.serviceDate
    db.recordAlerts(scheduledAt + 60_000, { 'GTFS trip updates': [cancellationAlert({
      tripId: 'trip-1', serviceDate: serviceDate.replaceAll('-', ''), station: 'ARTS CENTER', line: 'GOLD',
      direction: 'N', destination: 'DORAVILLE', scheduledDeparture: scheduledAt, scheduledArrival: scheduledAt,
      fullTrip: true,
    })] })
    const report = db.cancellationReport({ from: serviceDate, to: serviceDate, line: 'GOLD', direction: 'N', station: 'ARTS CENTER' })
    assert.equal(report.summary.reinstatements, 0)
    assert.equal(report.records[0].reinstated, false)
    assert.equal(report.records[0].reinstatedAt, null)
  } finally { db.close() }
})

test('absence of observations is not counted as a cancellation', () => {
  const db = new HistoryDatabase(settings)
  try {
    seedScheduled(db)
    const serviceDate = findScheduled(db)[0].serviceDate
    const report = db.cancellationReport({ from: serviceDate, to: serviceDate, line: 'GOLD', direction: 'N', station: 'ARTS CENTER' })
    assert.equal(report.summary.confirmed, 0)
    assert.ok(report.summary.scheduledDepartures > 0)
    assert.ok(report.warnings.some(warning => warning.code === 'no-confirmed-cancellations'))
    assert.equal(report.summary.rate, 0)
  } finally { db.close() }
})

test('supports configurable historical date ranges', () => {
  const db = new HistoryDatabase(settings)
  try {
    seedScheduled(db)
    const [call] = findScheduled(db)
    assert.ok(call)
    assert.ok(call.targetAt !== null)
    const serviceDate = call.serviceDate
    db.recordAlerts(call.targetAt! + 60_000, { 'GTFS trip updates': [cancellationAlert({
      tripId: 'trip-1', serviceDate: serviceDate.replaceAll('-', ''), station: 'ARTS CENTER', line: 'GOLD',
      direction: 'N', destination: 'DORAVILLE', scheduledDeparture: call.targetAt!, scheduledArrival: call.targetAt!,
      fullTrip: true,
    })] })
    const inRange = db.cancellationReport({ from: serviceDate, to: serviceDate, line: 'GOLD', direction: 'N', station: 'ARTS CENTER' })
    assert.equal(inRange.summary.confirmed, 1)
    const outOfRange = db.cancellationReport({ from: '2026-12-10', to: '2026-12-11', line: 'GOLD', direction: 'N', station: 'ARTS CENTER' })
    assert.equal(outOfRange.summary.confirmed, 0)
    assert.equal(outOfRange.summary.scheduledDepartures, 0)
    assert.ok(outOfRange.warnings.some(warning => warning.code === 'no-cancellation-data'))
  } finally { db.close() }
})

test('aggregates cancellations by route, direction, station, hour and day of week', () => {
  const db = new HistoryDatabase(settings)
  try {
    seedScheduled(db)
    const calls = findScheduled(db)
    assert.ok(calls.length >= 2)
    const serviceDate = calls[0].serviceDate
    const ordered = [...calls].sort((left, right) => left.targetAt! - right.targetAt!)
    db.recordAlerts(ordered[0].targetAt! + 60_000, { 'GTFS trip updates': [cancellationAlert({
      tripId: 'trip-a', serviceDate: serviceDate.replaceAll('-', ''), station: 'ARTS CENTER', line: 'GOLD',
      direction: 'N', destination: 'DORAVILLE', scheduledDeparture: ordered[0].targetAt!, scheduledArrival: ordered[0].targetAt!,
      fullTrip: true,
    })] })
    db.recordAlerts(ordered[1].targetAt! + 60_000, { 'GTFS trip updates': [cancellationAlert({
      tripId: 'trip-b', serviceDate: serviceDate.replaceAll('-', ''), station: 'ARTS CENTER', line: 'GOLD',
      direction: 'N', destination: 'DORAVILLE', scheduledDeparture: ordered[1].targetAt!, scheduledArrival: ordered[1].targetAt!,
      fullTrip: false,
    })] })
    const report = db.cancellationReport({ from: serviceDate, to: serviceDate, line: 'GOLD', direction: 'N', station: 'ARTS CENTER' })
    assert.equal(report.byRoute.length, 1)
    assert.equal(report.byRoute[0].cancellations, 2)
    assert.equal(report.byDirection.length, 1)
    assert.equal(report.byStation.length, 1)
    assert.ok(report.byHour.length >= 1)
    assert.ok(report.byDayOfWeek.length >= 1)
    const dayIndex = new Date(serviceDate + 'T00:00:00Z').getUTCDay()
    const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
    assert.ok(report.byDayOfWeek.some(group => group.label === dayNames[dayIndex] && group.cancellations === 2))
  } finally { db.close() }
})

test('returns an empty bus report without fabricating data', () => {
  const db = new HistoryDatabase(settings)
  try {
    db.start(base)
    const report = db.cancellationReport({ mode: 'bus', from: '2026-12-13', to: '2026-12-13' })
    assert.equal(report.scope.mode, 'bus')
    assert.equal(report.summary.confirmed, 0)
    assert.equal(report.records.length, 0)
    assert.ok(report.warnings.some(warning => warning.code === 'no-bus-cancellation-data'))
  } finally { db.close() }
})

test('calculates cancellation rate only where coverage supports it', () => {
  const baseInputs = {
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: null, direction: null, station: null, from: null, to: null } as const,
    serviceRange: { from: '2026-12-13', to: '2026-12-13', days: 1 },
    cancellations: [
      { id: 1, at: base, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 3_600_000, runId: null, departureId: null, alertData: null },
      { id: 2, at: base, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 7_200_000, runId: null, departureId: null, alertData: null },
    ],
    scheduled: [
      { id: 10, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 11, targetAt: base + 7_200_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 12, targetAt: base + 10_800_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 13, targetAt: base + 14_400_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 14, targetAt: base + 18_000_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
    ],
    positions: [], reinstatements: new Map(), simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  }
  const supported = buildCancellationReport(baseInputs)
  assert.equal(supported.summary.confirmed, 2)
  assert.equal(supported.summary.scheduledDepartures, 5)
  assert.equal(supported.summary.rate, 0.4)
  assert.equal(supported.summary.rateSupported, true)
  assert.ok(!supported.warnings.some(warning => warning.code === 'cancellation-rate-unsupported'))

  const unsupported = buildCancellationReport({ ...baseInputs, missingServiceDays: 1 })
  assert.equal(unsupported.summary.rate, null)
  assert.equal(unsupported.summary.rateSupported, false)
  assert.ok(unsupported.warnings.some(warning => warning.code === 'cancellation-rate-unsupported'))

  const noDenominator = buildCancellationReport({ ...baseInputs, scheduled: [], serviceRange: { ...baseInputs.serviceRange, days: 1 } })
  assert.equal(noDenominator.summary.rate, null)
  assert.equal(noDenominator.summary.rateSupported, false)
  assert.ok(noDenominator.warnings.some(warning => warning.code === 'no-cancellation-data'))
})

test('reports simulated records as an error and excludes them', () => {
  const report = buildCancellationReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: null, direction: null, station: null, from: null, to: null },
    serviceRange: { from: null, to: null, days: 0 },
    cancellations: [], scheduled: [],
    positions: [], reinstatements: new Map(), simulatedRecords: 3, openFeedGaps: 0, missingServiceDays: 0,
  })
  assert.ok(report.warnings.some(warning => warning.code === 'simulated-records' && warning.severity === 'error'))
})

test('reports ongoing backend gaps as a warning', () => {
  const report = buildCancellationReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: null, direction: null, station: null, from: null, to: null },
    serviceRange: { from: null, to: null, days: 0 },
    cancellations: [], scheduled: [],
    positions: [], reinstatements: new Map(), simulatedRecords: 0, openFeedGaps: 2, missingServiceDays: 0,
  })
  assert.ok(report.warnings.some(warning => warning.code === 'ongoing-backend-gap' && warning.severity === 'warning'))
})


test('compact retained-history rail counts match full report deduplication across repeated alerts and lines', () => {
  const db = new HistoryDatabase(settings)
  try {
    seedScheduled(db)
    const call = findScheduled(db)[0]
    assert.ok(call.targetAt)
    const alerts = ['GOLD', 'RED'].map(line => cancellationAlert({
      tripId: 'trip-' + line, serviceDate: call.serviceDate, station: 'ARTS CENTER', line,
      direction: 'N', destination: 'DORAVILLE', scheduledDeparture: call.targetAt!,
      scheduledArrival: call.targetAt!, fullTrip: true,
    }))
    alerts[1].id = 'red-cancellation'
    alerts[1].sourceId = 'red-cancellation'
    db.recordAlerts(call.targetAt! + 1000, { 'GTFS trip updates': alerts })
    db.recordAlerts(call.targetAt! + 2000, { 'GTFS trip updates': alerts })
    const summary = db.railCancellationSummary()
    const full = db.cancellationReport({ mode: 'rail' })
    assert.ok(summary.byRoute.length > 0)
    assert.deepEqual(summary.byRoute, full.byRoute.map(({ label, cancellations }) => ({ label, cancellations })))
    assert.equal(summary.byRoute.reduce((sum, row) => sum + row.cancellations, 0), full.summary.confirmed)
    assert.equal(full.summary.confirmed, 2)
  } finally { db.close() }
})


test('separate notices, meaningful modifications and reappearances survive ingestion without multiplying affected departures', () => {
  const db = new HistoryDatabase(settings)
  try {
    seedScheduled(db)
    const call = findScheduled(db)[0]
    const scheduledAt = call.targetAt!
    const alert = cancellationAlert({ tripId: 'trip-1', serviceDate: call.serviceDate.replaceAll('-', ''), station: call.station!,
      line: call.line, direction: call.direction, destination: call.destination, scheduledDeparture: scheduledAt,
      scheduledArrival: scheduledAt, fullTrip: true })
    const other = { ...alert, id: 'separate-notice', sourceId: 'separate-notice' }
    const modified = { ...other, text: 'Updated cancellation instruction for this departure.' }
    const poll = (seconds: number, alerts: RailAlert[]) => db.recordAlerts(scheduledAt + seconds * 1000, { 'GTFS trip updates': alerts })
    poll(1, [alert]); poll(2, [{ ...alert, publishedAt: scheduledAt + 2_000 }])
    poll(10, [alert, other]); poll(20, [alert, modified]); poll(30, [alert, other])
    poll(40, [alert]); poll(45, [alert]) // Confirm withdrawal of the second notice.
    db.success(scheduledAt + 46_000, { trains: [], arrivals: [] })
    db.success(scheduledAt + 50_000, { trains: [], arrivals: [prediction('reinstated', scheduledAt, 0, scheduledAt + 50_000)] })
    poll(70, [alert, other]); poll(71, [alert, other])
    const report = db.cancellationReport({ from: call.serviceDate, to: call.serviceDate, station: call.station })
    assert.equal(report.summary.confirmed, 1)
    assert.equal(report.summary.noticeCount, 5)
    assert.equal(report.records.length, 5)
    assert.deepEqual(report.records.map(record => record.at), [1, 10, 20, 30, 70].map(seconds => scheduledAt + seconds * 1000))
    assert.equal(report.records.at(-1)!.reinstated, false)
    assert.equal(report.records[0].reinstated, true)
    assert.equal(report.byRoute[0].cancellations, 1)
    assert.equal(report.byRoute[0].notices, 5)
    assert.equal(db.railCancellationSummary().byRoute[0].cancellations, 1)
    assert.ok(report.records.some(record => record.alertText === modified.text))
    assert.equal(report.summary.rate, 1 / report.summary.scheduledDepartures)
  } finally { db.close() }
})

test('legacy repeated observations split at reinstatement and retain timestamps; unidentified notices stay distinct', () => {
  const targetAt = base + 3600_000
  const alert = cancellationAlert({ tripId: 'trip-1', serviceDate: '20261214', station: 'ARTS CENTER', line: 'GOLD',
    direction: 'N', destination: 'DORAVILLE', scheduledDeparture: targetAt, scheduledArrival: targetAt, fullTrip: true })
  const row = { serviceDate: '2026-12-14', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
    targetAt, runId: null, departureId: null, alertData: JSON.stringify(alert) }
  const cancellations = [100, 300, 310].map((seconds, index) => ({ ...row, id: index + 1, at: base + seconds * 1000 }))
  const inputs = { generatedAt: base + 400_000, schemaVersion: 10,
    scope: { mode: 'rail' as const, line: null, direction: null, station: null, from: '2026-12-14', to: '2026-12-14' },
    serviceRange: { from: '2026-12-14', to: '2026-12-14', days: 1 }, cancellations,
    scheduled: [{ ...row, id: 10 }], positions: [], simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
    reinstatements: new Map([[groupKey(row.serviceDate, row.station, row.line, row.direction, targetAt), [{ id: 20, at: base + 200_000, kind: 'Prediction received' }]]]) }
  const report = buildCancellationReport(inputs)
  assert.equal(report.summary.confirmed, 1)
  assert.equal(report.summary.noticeCount, 2)
  assert.equal(report.records[0].reinstated, true)
  assert.equal(report.records[1].reinstated, false)
  assert.equal(report.records[1].duplicates, 1)
  assert.deepEqual(report.records[1].observations, [{ id: 2, at: base + 300_000 }, { id: 3, at: base + 310_000 }])
  const unknown = buildCancellationReport({ ...inputs, reinstatements: new Map(), cancellations: cancellations.map(record => ({ ...record, alertData: null })) })
  assert.equal(unknown.summary.noticeCount, 3)
  assert.equal(unknown.summary.confirmed, 1)
})

test('adopting legacy ingestion keys preserves existing evidence and cannot swallow a later return to an older notice version', () => {
  for (const firstPollChanged of [false, true]) {
    const db = new HistoryDatabase(settings)
    try {
      seedScheduled(db)
      const call = findScheduled(db)[0]
      const at = call.targetAt!
      const alert = cancellationAlert({ tripId: 'trip-1', serviceDate: call.serviceDate.replaceAll('-', ''), station: call.station!,
        line: call.line, direction: call.direction, destination: call.destination, scheduledDeparture: at, scheduledArrival: at, fullTrip: true })
      db.recordAlerts(at + 60_000, { 'GTFS trip updates': [alert] })
      const raw = (db as unknown as { db: DatabaseSync }).db
      const saved = raw.prepare("SELECT id,at,alert_data FROM events WHERE kind='Confirmed cancellation'").get()!
      const document = JSON.parse(String(saved.alert_data)); delete document.historyNoticeVersion
      const legacyData = JSON.stringify(document)
      const legacyKey = JSON.stringify(['Confirmed cancellation', '', 'trip-1', alert.calls[0].serviceDate, call.station, at])
      raw.prepare('UPDATE events SET alert_key=?,alert_data=? WHERE id=?').run(legacyKey, legacyData, saved.id!)
      db.recordAlerts(at + 120_000, { 'GTFS trip updates': [firstPollChanged ? { ...alert, text: 'Changed cancellation instructions' } : alert] })
      if (firstPollChanged) db.recordAlerts(at + 180_000, { 'GTFS trip updates': [alert] })
      const report = db.cancellationReport({ from: call.serviceDate, to: call.serviceDate, station: call.station })
      assert.equal(report.summary.confirmed, 1)
      assert.equal(report.summary.noticeCount, firstPollChanged ? 3 : 1)
      const retained = raw.prepare('SELECT at,alert_data FROM events WHERE id=?').get(saved.id!)!
      assert.equal(retained.at, saved.at)
      assert.equal(retained.alert_data, legacyData)
    } finally { db.close() }
  }
})
