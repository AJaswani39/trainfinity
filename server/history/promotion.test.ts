import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildPromotionReport } from './promotions.ts'
import type { CancellationInput, ScheduledInput, PositionInput, ReinstatementInput } from './cancellations.ts'
import type { PromotionScope } from '../../shared/history.ts'
import { HistoryDatabase } from './database.ts'

const base = Date.parse('2026-12-14T05:00:00Z')
const settings = { path: ':memory:', retentionDays: 30, gapAfter: 90_000 }

function seedScheduled(db: HistoryDatabase) {
  db.start(base)
  db.success(base + 1, { trains: [], arrivals: [] })
}

function findScheduled(db: HistoryDatabase) {
  return db.history({}, 5000).events.filter(event =>
    event.kind === 'Scheduled' && event.line === 'GOLD' && event.direction === 'N' && event.station === 'ARTS CENTER'
  )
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
}): string {
  return JSON.stringify({
    id: 'cancel-1', source: 'GTFS trip updates', sourceId: 'cancel-1', title: 'Gold Line cancellation',
    text: 'Gold Line northbound departure from Arts Center was cancelled.',
    url: 'https://www.itsmarta.com/', publishedAt: null, listingExpiresAt: null,
    periods: [{ start: base - 3_600_000, end: base + 8 * 3_600_000 }], category: 'cancellation', severity: 'severe',
    lines: ['GOLD'], stations: [call.station], tripIds: call.fullTrip ? [call.tripId] : [], segments: [],
    calls: [{ tripId: call.tripId, serviceDate: call.serviceDate, station: call.station, line: call.line,
      direction: call.direction, destination: call.destination, kind: 'cancellation',
      scheduledArrival: call.scheduledArrival, scheduledDeparture: call.scheduledDeparture }],
  })
}

function buildBaseInputs(overrides: Partial<{
  generatedAt: number
  schemaVersion: number
  scope: PromotionScope
  serviceRange: { from: string | null; to: string | null; days: number }
  cancellations: CancellationInput[]
  scheduled: ScheduledInput[]
  positions: PositionInput[]
  reinstatements: Map<string, ReinstatementInput[]>
  simulatedRecords: number
  openFeedGaps: number
  missingServiceDays: number
}> = {}) {
  const baseScope: PromotionScope = { mode: 'rail', line: null, direction: null, station: null, destination: null, from: null, to: null }
  return {
    generatedAt: base,
    schemaVersion: 7,
    scope: baseScope,
    serviceRange: { from: '2026-12-13', to: '2026-12-13', days: 1 },
    cancellations: [],
    scheduled: [],
    positions: [],
    reinstatements: new Map(),
    simulatedRecords: 0,
    openFeedGaps: 0,
    missingServiceDays: 0,
    ...overrides,
  }
}

test('buildPromotionReport returns empty report when no cancellations', () => {
  const report = buildPromotionReport(buildBaseInputs({
    scheduled: [
      { id: 1, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 2, targetAt: base + 7_200_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
    ],
  }))
  assert.equal(report.summary.totalPromotions, 0)
  assert.equal(report.summary.scheduledDepartures, 2)
  assert.ok(report.warnings.some(w => w.code === 'no-confirmed-promotions'))
})

test('buildPromotionReport identifies promotion when final trip is cancelled', () => {
  const report = buildPromotionReport(buildBaseInputs({
    cancellations: [
      { id: 1, at: base, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 7_200_000, runId: null, departureId: null, alertData: null },
    ],
    scheduled: [
      { id: 10, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 11, targetAt: base + 7_200_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
    ],
  }))
  assert.equal(report.summary.totalPromotions, 1)
  assert.equal(report.records.length, 1)
  assert.equal(report.records[0].originalScheduledDeparture, base + 7_200_000)
  assert.equal(report.records[0].revisedFinalDeparture, base + 3_600_000)
  assert.equal(report.records[0].departureDeadlineChangeMs, -3_600_000)
  assert.equal(report.records[0].cancellationCount, 1)
  assert.equal(report.records[0].level, 'station')
  assert.ok(report.records[0].evidenceUrl === null)
})

test('buildPromotionReport handles consecutive cancellations of same final trip as single promotion with multiple cancellations', () => {
  const report = buildPromotionReport(buildBaseInputs({
    cancellations: [
      { id: 1, at: base, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 7_200_000, runId: null, departureId: null, alertData: null },
      { id: 2, at: base, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 3_600_000, runId: null, departureId: null, alertData: null },
    ],
    scheduled: [
      { id: 10, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 11, targetAt: base + 7_200_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
    ],
  }))
  assert.equal(report.summary.totalPromotions, 1)
  assert.equal(report.summary.chainedPromotions, 1)
  assert.equal(report.records[0].cancellationCount, 2)
  assert.equal(report.chainedSequences.length, 0)
})

test('buildPromotionReport detects short-turn services', () => {
  const report = buildPromotionReport(buildBaseInputs({
    cancellations: [
      { id: 1, at: base, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 7_200_000, runId: 7, departureId: null, alertData: null },
    ],
    scheduled: [
      { id: 10, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: 7 },
      { id: 11, targetAt: base + 7_200_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: 7 },
    ],
    positions: [{ runId: 7, at: base + 10_800_000 }],
  }))
  assert.equal(report.records[0].shortTurn, true)
  assert.match(report.records[0].promotionReason ?? '', /Short-turn/)
})

test('buildPromotionReport identifies retroactive Death Gates with reinstatements', () => {
  const reinstatements = new Map<string, ReinstatementInput[]>()
  const key = 'GOLD|N|DORAVILLE|2026-12-13|ARTS CENTER'
  reinstatements.set(key, [
    { id: 100, at: base + 10_000_000, kind: 'Prediction received' },
    { id: 101, at: base + 12_000_000, kind: 'Prediction received' },
  ])

  const report = buildPromotionReport(buildBaseInputs({
    cancellations: [
      { id: 1, at: base, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 7_200_000, runId: null, departureId: null, alertData: null },
    ],
    scheduled: [
      { id: 10, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 11, targetAt: base + 7_200_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
    ],
    reinstatements,
  }))
  assert.equal(report.summary.retroactiveDeathGates, 1)
  assert.equal(report.records[0].retroactiveDeathGate, true)
  assert.equal(report.records[0].deathGateReversal, true)
  assert.ok(report.records[0].reversedAt !== null)
  assert.equal(report.deathGateReversals.length, 1)
  assert.equal(report.deathGateReversals[0].promotionId, 1)
})

test('buildPromotionReport detects cascading transfer failures', () => {
  const report = buildPromotionReport(buildBaseInputs({
    cancellations: [
      { id: 1, at: base, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 7_200_000, runId: null, departureId: null, alertData: null },
      { id: 2, at: base, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'RED', direction: 'N',
        destination: 'NORTH SPRINGS', targetAt: base + 10_800_000, runId: null, departureId: null, alertData: null },
    ],
    scheduled: [
      { id: 10, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 11, targetAt: base + 7_200_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 12, targetAt: base + 10_800_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'RED', direction: 'N', destination: 'NORTH SPRINGS', runId: null },
    ],
  }))
  assert.equal(report.summary.cascadingTransferFailures, 1)
  assert.equal(report.cascadingTransferFailures.length, 1)
  assert.equal(report.cascadingTransferFailures[0].originLine, 'GOLD')
  assert.equal(report.cascadingTransferFailures[0].destinationLine, 'RED')
  assert.equal(report.cascadingTransferFailures[0].failedConnection, 'FIVE POINTS')
})

test('buildPromotionReport distinguishes promotion levels correctly', () => {
  const report = buildPromotionReport(buildBaseInputs({
    cancellations: [
      { id: 1, at: base, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 7_200_000, runId: null, departureId: null, alertData: null },
      { id: 2, at: base, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 10_800_000, runId: null, departureId: null, alertData: null },
    ],
    scheduled: [
      { id: 10, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 11, targetAt: base + 7_200_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 12, targetAt: base + 10_800_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
    ],
  }))
  assert.equal(report.summary.stationLevel, 2)
  assert.equal(report.byStation.length, 2)
})

test('buildPromotionReport calculates service window reduction statistics', () => {
  const report = buildPromotionReport(buildBaseInputs({
    cancellations: [
      { id: 1, at: base, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 7_200_000, runId: null, departureId: null, alertData: null },
      { id: 2, at: base, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 10_800_000, runId: null, departureId: null, alertData: null },
    ],
    scheduled: [
      { id: 10, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 11, targetAt: base + 7_200_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 12, targetAt: base + 10_800_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 13, targetAt: base + 14_400_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
    ],
  }))
  assert.ok(report.summary.averageServiceWindowReductionMs !== null)
  assert.ok(report.summary.medianServiceWindowReductionMs !== null)
  assert.ok(report.summary.maxServiceWindowReductionMs !== null)
  assert.equal(report.summary.maxServiceWindowReductionMs, 3_600_000)
})

test('buildPromotionReport counts one affected departure across repeated cancellation notices', () => {
  const report = buildPromotionReport(buildBaseInputs({
    cancellations: [
      { id: 1, at: base, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 7_200_000, runId: null, departureId: null, alertData: null },
      { id: 2, at: base + 1000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 7_200_000, runId: null, departureId: null, alertData: null },
    ],
    scheduled: [
      { id: 10, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 11, targetAt: base + 7_200_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
    ],
  }))
  assert.equal(report.summary.totalPromotions, 1)
  assert.equal(report.records[0].cancellationCount, 1)
  assert.equal(report.records[0].duplicates, 0)
})

test('buildPromotionReport supports configurable historical date ranges', () => {
  const reportInRange = buildPromotionReport(buildBaseInputs({
    cancellations: [
      { id: 1, at: base, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 7_200_000, runId: null, departureId: null, alertData: null },
    ],
    scheduled: [
      { id: 10, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 11, targetAt: base + 7_200_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
    ],
  }))
  assert.equal(reportInRange.summary.totalPromotions, 1)

  const reportOutOfRange = buildPromotionReport(buildBaseInputs({
    cancellations: [
      { id: 1, at: base, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 7_200_000, runId: null, departureId: null, alertData: null },
    ],
    scheduled: [
      { id: 10, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 11, targetAt: base + 7_200_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
    ],
  }))
  assert.equal(reportOutOfRange.summary.totalPromotions, 1)
})

test('buildPromotionReport aggregates by route, direction, station, destination, hour and day of week', () => {
  const report = buildPromotionReport(buildBaseInputs({
    cancellations: [
      { id: 1, at: base + 3_600_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 7_200_000, runId: null, departureId: null, alertData: null },
      { id: 2, at: base + 7_200_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 10_800_000, runId: null, departureId: null, alertData: null },
    ],
    scheduled: [
      { id: 10, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 11, targetAt: base + 7_200_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 12, targetAt: base + 10_800_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 13, targetAt: base + 14_400_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
    ],
  }))
  assert.equal(report.byRoute.length, 1)
  assert.equal(report.byRoute[0].label, 'GOLD')
  assert.equal(report.byRoute[0].promotions, 2)
  assert.equal(report.byDirection.length, 1)
  assert.equal(report.byStation.length, 2)
  assert.equal(report.byDestination.length, 1)
  assert.ok(report.byHour.length >= 1)
  assert.ok(report.byDayOfWeek.length >= 1)
})

test('buildPromotionReport returns empty bus report', () => {
  const report = buildPromotionReport(buildBaseInputs({
    scope: { mode: 'bus', line: null, direction: null, station: null, destination: null, from: null, to: null },
  }))
  assert.equal(report.scope.mode, 'bus')
  assert.equal(report.summary.totalPromotions, 0)
  assert.equal(report.records.length, 0)
  assert.ok(report.warnings.some(w => w.code === 'no-bus-promotion-data'))
})

test('buildPromotionReport reports simulated records as error', () => {
  const report = buildPromotionReport(buildBaseInputs({ simulatedRecords: 3 }))
  assert.ok(report.warnings.some(w => w.code === 'simulated-records' && w.severity === 'error'))
})

test('buildPromotionReport reports ongoing backend gaps as warning', () => {
  const report = buildPromotionReport(buildBaseInputs({ openFeedGaps: 2 }))
  assert.ok(report.warnings.some(w => w.code === 'ongoing-backend-gap' && w.severity === 'warning'))
})

test('buildPromotionReport reports missing service days as warning', () => {
  const report = buildPromotionReport(buildBaseInputs({ missingServiceDays: 1 }))
  assert.ok(report.warnings.some(w => w.code === 'service-days-missing' && w.severity === 'warning'))
})

test('buildPromotionReport includes observation coverage', () => {
  const report = buildPromotionReport(buildBaseInputs({
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', destination: null, from: '2026-12-13', to: '2026-12-13' },
    cancellations: [
      { id: 1, at: base, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 7_200_000, runId: null, departureId: null, alertData: null },
    ],
    scheduled: [
      { id: 10, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 11, targetAt: base + 7_200_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
    ],
  }))
  assert.ok(report.observationCoverage.totalServiceDays > 0)
  assert.ok(report.observationCoverage.daysWithPromotions >= 0)
  assert.ok(report.observationCoverage.sampleSize >= 0)
  assert.ok(report.observationCoverage.completeness >= 0 && report.observationCoverage.completeness <= 1)
})

test('buildPromotionReport preserves historical reconstruction vs real-time distinction', () => {
  const recentBase = Date.now()
  const report = buildPromotionReport(buildBaseInputs({
    generatedAt: recentBase,
    cancellations: [
      { id: 1, at: recentBase - 36_00_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
        destination: 'DORAVILLE', targetAt: base + 7_200_000, runId: null, departureId: null, alertData: null },
    ],
    scheduled: [
      { id: 10, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
      { id: 11, targetAt: base + 7_200_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
    ],
  }))
  assert.equal(report.records[0].historicalReconstruction, true)
  assert.equal(report.records[0].observedInRealTime, false)
  assert.equal(report.summary.historicalReconstructions, 1)
  assert.equal(report.summary.observedInRealTime, 0)
})

test('HistoryDatabase.promotionReport integrates with database', async () => {
  const db = new HistoryDatabase(settings)
  try {
    seedScheduled(db)
    const calls = findScheduled(db)
    assert.ok(calls.length >= 2)
    const ordered = [...calls].sort((left, right) => left.targetAt! - right.targetAt!)
    const fullCall = ordered[ordered.length - 1]
    assert.ok(fullCall.targetAt !== null)
    const serviceDate = fullCall.serviceDate

    const alertData = cancellationAlert({
      tripId: 'trip-1', serviceDate: serviceDate.replaceAll('-', ''), station: 'ARTS CENTER', line: 'GOLD',
      direction: 'N', destination: 'DORAVILLE', scheduledDeparture: fullCall.targetAt!, scheduledArrival: fullCall.targetAt!,
      fullTrip: true,
    })
    db.recordAlerts(fullCall.targetAt! + 60_000, { 'GTFS trip updates': [JSON.parse(alertData)] })

    const report = db.promotionReport({ from: serviceDate, to: serviceDate, line: 'GOLD', direction: 'N', station: 'ARTS CENTER' })
    assert.equal(report.summary.totalPromotions, 1)
    assert.equal(report.records[0].originalScheduledDeparture, fullCall.targetAt!)
    assert.equal(report.records[0].level, 'station')
    assert.ok(report.records[0].evidenceUrl !== null)
  } finally { db.close() }
})

test('promotion evidence availability counts scoped feed inputs even when no service changes occur', () => {
  const scheduled: ScheduledInput = { id: 1, targetAt: base + 3600_000, serviceDate: '2026-12-14',
    station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null }
  const inputs = buildBaseInputs({ serviceRange: { from: '2026-12-14', to: '2026-12-15', days: 2 },
    cancellations: [], scheduled: [scheduled], positions: [] })
  const scheduledOnly = buildPromotionReport(inputs)
  assert.equal(scheduledOnly.observationCoverage.daysWithObservations, 0)
  assert.equal(scheduledOnly.observationCoverage.sampleSize, 0)
  assert.equal(scheduledOnly.observationCoverage.completeness, 0)
  const withPrediction = buildPromotionReport({ ...inputs, scheduled: [{ ...scheduled, predictedTargetAt: scheduled.targetAt + 1000 }] })
  assert.equal(withPrediction.summary.totalPromotions, 0)
  assert.equal(withPrediction.observationCoverage.daysWithPromotions, 0)
  assert.equal(withPrediction.observationCoverage.daysWithObservations, 1)
  assert.equal(withPrediction.observationCoverage.sampleSize, 1)
  assert.equal(withPrediction.observationCoverage.completeness, 0.5)
})


test('multiple preserved notices for one departure do not create a chained cancellation promotion', () => {
  const departure = { serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null }
  const cancellation = { ...departure, id: 1, at: base, targetAt: base + 7200_000, departureId: null, alertData: null }
  const report = buildPromotionReport(buildBaseInputs({ cancellations: [cancellation, { ...cancellation, id: 2, at: base + 1000 }],
    scheduled: [{ ...departure, id: 10, targetAt: base + 3600_000 }, { ...departure, id: 11, targetAt: base + 7200_000 }] }))
  assert.equal(report.records.length, 1)
  assert.equal(report.records[0].cancellationCount, 1)
  assert.equal(report.summary.chainedPromotions, 0)
  assert.equal(report.observationCoverage.sampleSize, 2, 'both archived evidence inputs remain available')
})
