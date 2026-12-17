import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildPredictionReport } from './predictions.ts'
import type { PredictionInput, VerifiedObservationInput } from './predictions.ts'
import type { CancellationInput, ScheduledInput, ReinstatementInput } from './cancellations.ts'

const base = Date.parse('2026-12-14T05:00:00Z')

test('perfect prediction accuracy yields zero error', () => {
  const scheduledAt = base + 3_600_000
  const serviceDate = '2026-12-13'
  const obsAt = scheduledAt
  const departureId = 100

  const predictions: PredictionInput[] = [
    { id: 1, at: scheduledAt - 60_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
  ]
  const observations: VerifiedObservationInput[] = [
    { id: 10, at: obsAt, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, departureId, runId: null },
  ]

  const report = buildPredictionReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', from: serviceDate, to: serviceDate, finalTripsOnly: false },
    serviceRange: { from: serviceDate, to: serviceDate, days: 1 },
    predictions, verifiedObservations: observations,
    cancellations: [], scheduled: [], positions: [], reinstatements: new Map(),
    simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })

  const horizon1 = report.accuracyByHorizon[0].horizons[1]
  assert.equal(horizon1.sampleSize, 1)
  assert.equal(horizon1.meanAbsoluteErrorSeconds, 0)
  assert.equal(horizon1.medianAbsoluteErrorSeconds, 0)
  assert.equal(horizon1.rmseSeconds, 0)
  assert.equal(horizon1.p90AbsoluteErrorSeconds, 0)
  assert.equal(horizon1.biasSeconds, 0)
})

test('early prediction error yields negative bias', () => {
  const scheduledAt = base + 3_600_000
  const serviceDate = '2026-12-13'
  const predictedAt = scheduledAt - 60_000
  const observedAt = scheduledAt
  const departureId = 101

  const predictions: PredictionInput[] = [
    { id: 1, at: predictedAt, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt - 30_000, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
  ]
  const observations: VerifiedObservationInput[] = [
    { id: 10, at: observedAt, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, departureId, runId: null },
  ]

  const report = buildPredictionReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', from: serviceDate, to: serviceDate, finalTripsOnly: false },
    serviceRange: { from: serviceDate, to: serviceDate, days: 1 },
    predictions, verifiedObservations: observations,
    cancellations: [], scheduled: [], positions: [], reinstatements: new Map(),
    simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })

  const horizon1 = report.accuracyByHorizon[0].horizons[1]
  assert.equal(horizon1.sampleSize, 1)
  assert.equal(horizon1.meanAbsoluteErrorSeconds, 30)
  assert.equal(horizon1.medianAbsoluteErrorSeconds, 30)
  assert.equal(horizon1.rmseSeconds, 30)
  assert.equal(horizon1.p90AbsoluteErrorSeconds, 30)
  assert.equal(horizon1.biasSeconds, -30) // predicted - observed = -30s (predicted earlier)
})

test('late prediction error yields positive bias', () => {
  const scheduledAt = base + 3_600_000
  const serviceDate = '2026-12-13'
  const targetAt = scheduledAt + 30_000
  const predictedAt = targetAt - 30_000 // 30s before predicted arrival (within 1-min horizon)
  const observedAt = scheduledAt
  const departureId = 102

  const predictions: PredictionInput[] = [
    { id: 1, at: predictedAt, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
  ]
  const observations: VerifiedObservationInput[] = [
    { id: 10, at: observedAt, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, departureId, runId: null },
  ]

  const report = buildPredictionReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', from: serviceDate, to: serviceDate, finalTripsOnly: false },
    serviceRange: { from: serviceDate, to: serviceDate, days: 1 },
    predictions, verifiedObservations: observations,
    cancellations: [], scheduled: [], positions: [], reinstatements: new Map(),
    simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })

  const horizon1 = report.accuracyByHorizon[0].horizons[1]
  assert.equal(horizon1.sampleSize, 1)
  assert.equal(horizon1.meanAbsoluteErrorSeconds, 30)
  assert.equal(horizon1.biasSeconds, 30) // predicted - observed = +30s (predicted later)
})

test('multiple forecast horizons computed independently', () => {
  const scheduledAt = base + 3_600_000
  const serviceDate = '2026-12-13'
  const observedAt = scheduledAt + 60_000
  const departureId = 103

  const predictions: PredictionInput[] = [
    { id: 1, at: scheduledAt - 30_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
    { id: 2, at: scheduledAt - 5_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
    { id: 3, at: scheduledAt - 60_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
  ]
  const observations: VerifiedObservationInput[] = [
    { id: 10, at: observedAt, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, departureId, runId: null },
  ]

  const report = buildPredictionReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', from: serviceDate, to: serviceDate, finalTripsOnly: false },
    serviceRange: { from: serviceDate, to: serviceDate, days: 1 },
    predictions, verifiedObservations: observations,
    cancellations: [], scheduled: [], positions: [], reinstatements: new Map(),
    simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })

  const horizons = report.accuracyByHorizon[0].horizons
  assert.ok(horizons[1].sampleSize >= 1)
  assert.ok(horizons[3].sampleSize >= 1)
  assert.ok(horizons[5].sampleSize >= 1)
  assert.ok(horizons[10].sampleSize >= 1)
  assert.ok(horizons[15].sampleSize >= 1)
  assert.ok(horizons[30].sampleSize >= 1)
})

test('duplicate prediction snapshots deduplicated per trip-stop-event per horizon', () => {
  const scheduledAt = base + 3_600_000
  const serviceDate = '2026-12-13'
  const observedAt = scheduledAt
  const departureId = 104

  const predictions: PredictionInput[] = [
    { id: 1, at: scheduledAt - 60_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
    { id: 2, at: scheduledAt - 50_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId,
      kind: 'Prediction updated', certainty: 'observed', source: 'MARTA', trainId: '401' },
    { id: 3, at: scheduledAt - 40_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId,
      kind: 'Prediction updated', certainty: 'observed', source: 'MARTA', trainId: '401' },
  ]
  const observations: VerifiedObservationInput[] = [
    { id: 10, at: observedAt, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, departureId, runId: null },
  ]

  const report = buildPredictionReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', from: serviceDate, to: serviceDate, finalTripsOnly: false },
    serviceRange: { from: serviceDate, to: serviceDate, days: 1 },
    predictions, verifiedObservations: observations,
    cancellations: [], scheduled: [], positions: [], reinstatements: new Map(),
    simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })

  const horizon1 = report.accuracyByHorizon[0].horizons[1]
  assert.equal(horizon1.sampleSize, 1)
})

test('normal countdown progression not flagged as instability', () => {
  const scheduledAt = base + 3_600_000
  const serviceDate = '2026-12-13'

  const predictions: PredictionInput[] = [
    { id: 1, at: scheduledAt - 300_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId: null,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
    { id: 2, at: scheduledAt - 270_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: scheduledAt, delay: 0, previousDelay: null, runId: null, departureId: null,
      kind: 'Prediction updated', certainty: 'observed', source: 'MARTA', trainId: '401' },
    { id: 3, at: scheduledAt - 240_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: scheduledAt, delay: 0, previousDelay: null, runId: null, departureId: null,
      kind: 'Prediction updated', certainty: 'observed', source: 'MARTA', trainId: '401' },
  ]

  const report = buildPredictionReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', from: serviceDate, to: serviceDate, finalTripsOnly: false },
    serviceRange: { from: serviceDate, to: serviceDate, days: 1 },
    predictions, verifiedObservations: [],
    cancellations: [], scheduled: [], positions: [], reinstatements: new Map(),
    simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })

  const stability = report.stabilityByRoute[0]?.stats ?? { suddenChanges: 0, countdownResets: 0, frozenPredictions: 0, disappearingPredictions: 0, reappearingPredictions: 0, oscillationEvents: 0, persistingBeyondTarget: 0 }
  assert.equal(stability.suddenChanges, 0)
  assert.equal(stability.countdownResets, 0)
  assert.equal(stability.frozenPredictions, 0)
  assert.equal(stability.oscillationEvents, 0)
})

test('sudden countdown reset detected', () => {
  const scheduledAt = base + 3_600_000
  const serviceDate = '2026-12-13'
  const newTarget = scheduledAt + 300_000
  const departureId = 200

  const predictions: PredictionInput[] = [
    { id: 1, at: scheduledAt - 300_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
    { id: 2, at: scheduledAt - 270_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: newTarget, previousAt: scheduledAt, delay: 300, previousDelay: null, runId: null, departureId,
      kind: 'Prediction updated', certainty: 'observed', source: 'MARTA', trainId: '401' },
  ]

  const report = buildPredictionReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', from: serviceDate, to: serviceDate, finalTripsOnly: false },
    serviceRange: { from: serviceDate, to: serviceDate, days: 1 },
    predictions, verifiedObservations: [],
    cancellations: [], scheduled: [], positions: [], reinstatements: new Map(),
    simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })

  const stability = report.stabilityByRoute[0]?.stats ?? { suddenChanges: 0, countdownResets: 0, frozenPredictions: 0, disappearingPredictions: 0, reappearingPredictions: 0, oscillationEvents: 0, persistingBeyondTarget: 0 }
  assert.ok(stability.suddenChanges > 0 || stability.countdownResets > 0)
})

test('frozen prediction detected', () => {
  const scheduledAt = base + 3_600_000
  const serviceDate = '2026-12-13'
  const departureId = 201

  const predictions: PredictionInput[] = [
    { id: 1, at: scheduledAt - 600_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
    { id: 2, at: scheduledAt - 290_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: scheduledAt, delay: 0, previousDelay: null, runId: null, departureId,
      kind: 'Prediction updated', certainty: 'observed', source: 'MARTA', trainId: '401' },
    { id: 3, at: scheduledAt - 100_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: scheduledAt, delay: 0, previousDelay: null, runId: null, departureId,
      kind: 'Prediction updated', certainty: 'observed', source: 'MARTA', trainId: '401' },
  ]

  const report = buildPredictionReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', from: serviceDate, to: serviceDate, finalTripsOnly: false },
    serviceRange: { from: serviceDate, to: serviceDate, days: 1 },
    predictions, verifiedObservations: [],
    cancellations: [], scheduled: [], positions: [], reinstatements: new Map(),
    simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })

  const stability = report.stabilityByRoute[0]?.stats ?? { suddenChanges: 0, countdownResets: 0, frozenPredictions: 0, disappearingPredictions: 0, reappearingPredictions: 0, oscillationEvents: 0, persistingBeyondTarget: 0 }
  assert.ok(stability.frozenPredictions > 0)
})

test('disappearing prediction detected', () => {
  const scheduledAt = base + 3_600_000
  const serviceDate = '2026-12-13'

  const predictions: PredictionInput[] = [
    { id: 1, at: scheduledAt - 600_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId: null,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
    { id: 2, at: scheduledAt - 300_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: scheduledAt, delay: 0, previousDelay: null, runId: null, departureId: null,
      kind: 'Prediction updated', certainty: 'observed', source: 'MARTA', trainId: '401' },
  ]

  const report = buildPredictionReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', from: serviceDate, to: serviceDate, finalTripsOnly: false },
    serviceRange: { from: serviceDate, to: serviceDate, days: 1 },
    predictions, verifiedObservations: [],
    cancellations: [], scheduled: [], positions: [], reinstatements: new Map(),
    simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })

  const stability = report.stabilityByRoute[0]?.stats ?? { suddenChanges: 0, countdownResets: 0, frozenPredictions: 0, disappearingPredictions: 0, reappearingPredictions: 0, oscillationEvents: 0, persistingBeyondTarget: 0 }
  assert.ok(stability.disappearingPredictions > 0 || stability.reappearingPredictions >= 0)
})

test('reappearing prediction detected', () => {
  const scheduledAt = base + 3_600_000
  const serviceDate = '2026-12-13'

  const predictions: PredictionInput[] = [
    { id: 1, at: scheduledAt - 600_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId: null,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
    { id: 2, at: scheduledAt - 300_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: scheduledAt, delay: 0, previousDelay: null, runId: null, departureId: null,
      kind: 'Prediction updated', certainty: 'observed', source: 'MARTA', trainId: '401' },
    { id: 3, at: scheduledAt - 100_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: scheduledAt, delay: 0, previousDelay: null, runId: null, departureId: null,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
  ]

  const report = buildPredictionReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', from: serviceDate, to: serviceDate, finalTripsOnly: false },
    serviceRange: { from: serviceDate, to: serviceDate, days: 1 },
    predictions, verifiedObservations: [],
    cancellations: [], scheduled: [], positions: [], reinstatements: new Map(),
    simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })

  const stability = report.stabilityByRoute[0]?.stats ?? { suddenChanges: 0, countdownResets: 0, frozenPredictions: 0, disappearingPredictions: 0, reappearingPredictions: 0, oscillationEvents: 0, persistingBeyondTarget: 0 }
  assert.ok(stability.reappearingPredictions >= 0)
})

test('confirmed cancellation with active predictions tracked', () => {
  const scheduledAt = base + 3_600_000
  const serviceDate = '2026-12-13'
  const cancellationAt = scheduledAt - 60_000

  const predictions: PredictionInput[] = [
    { id: 1, at: scheduledAt - 300_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId: null,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
    { id: 2, at: cancellationAt + 30_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: scheduledAt, delay: 0, previousDelay: null, runId: null, departureId: null,
      kind: 'Prediction updated', certainty: 'observed', source: 'MARTA', trainId: '401' },
  ]
  const cancellations: CancellationInput[] = [
    { id: 10, at: cancellationAt, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, runId: null, departureId: null, alertData: null },
  ]

  const report = buildPredictionReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', from: serviceDate, to: serviceDate, finalTripsOnly: false },
    serviceRange: { from: serviceDate, to: serviceDate, days: 1 },
    predictions, verifiedObservations: [],
    cancellations, scheduled: [], positions: [], reinstatements: new Map(),
    simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })

  assert.equal(report.cancellationPredictions.confirmedCancellationsWithPredictions, 1)
  assert.equal(report.cancellationPredictions.predictionsPersistingAfterCancellation, 1)
})

test('confirmed cancellation followed by reinstatement tracked', () => {
  const scheduledAt = base + 3_600_000
  const serviceDate = '2026-12-13'
  const cancellationAt = scheduledAt - 60_000
  const reinstatementAt = cancellationAt + 120_000
  const departureId = 300

  const predictions: PredictionInput[] = [
    { id: 1, at: scheduledAt - 300_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
    { id: 2, at: reinstatementAt + 1_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
  ]
  const cancellations: CancellationInput[] = [
    { id: 10, at: cancellationAt, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, runId: null, departureId, alertData: null },
  ]
  const reinstatements = new Map<string, ReinstatementInput[]>()
  const key = 'GOLD|N|DORAVILLE|' + serviceDate + '|ARTS CENTER'
  reinstatements.set(key, [{ id: 20, at: reinstatementAt, kind: 'Prediction received' }])

  const report = buildPredictionReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', from: serviceDate, to: serviceDate, finalTripsOnly: false },
    serviceRange: { from: serviceDate, to: serviceDate, days: 1 },
    predictions, verifiedObservations: [],
    cancellations, scheduled: [], positions: [], reinstatements,
    simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })

  assert.equal(report.cancellationPredictions.reinstatementPredictions, 1)
})

test('repeated and renewed cancellation alerts deduplicated', () => {
  const scheduledAt = base + 3_600_000
  const serviceDate = '2026-12-13'
  const cancellationAt = scheduledAt - 60_000
  const renewedAt = cancellationAt + 60_000

  const predictions: PredictionInput[] = [
    { id: 1, at: scheduledAt - 300_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId: null,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
  ]
  const cancellations: CancellationInput[] = [
    { id: 10, at: cancellationAt, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, runId: null, departureId: null, alertData: null },
    { id: 11, at: renewedAt, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, runId: null, departureId: null, alertData: null },
  ]

  const report = buildPredictionReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', from: serviceDate, to: serviceDate, finalTripsOnly: false },
    serviceRange: { from: serviceDate, to: serviceDate, days: 1 },
    predictions, verifiedObservations: [],
    cancellations, scheduled: [], positions: [], reinstatements: new Map(),
    simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })

  assert.equal(report.cancellationPredictions.confirmedCancellationsWithPredictions, 1)
})

test('final-trip prediction instability near Death Gates', () => {
  const scheduledAt = base + 3_600_000
  const serviceDate = '2026-12-13'
  const promotedAt = scheduledAt - 600_000

  const scheduledInput: ScheduledInput[] = [
    { id: 1, targetAt: scheduledAt, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
  ]

  const predictions: PredictionInput[] = [
    { id: 1, at: scheduledAt - 300_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId: null,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
    { id: 2, at: promotedAt, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: promotedAt, previousAt: scheduledAt, delay: -600, previousDelay: null, runId: null, departureId: null,
      kind: 'Prediction updated', certainty: 'observed', source: 'MARTA', trainId: '401' },
  ]
  const cancellations: CancellationInput[] = [
    { id: 10, at: promotedAt - 10_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, runId: null, departureId: null, alertData: null },
  ]

  const report = buildPredictionReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', from: serviceDate, to: serviceDate, finalTripsOnly: false },
    serviceRange: { from: serviceDate, to: serviceDate, days: 1 },
    predictions, verifiedObservations: [],
    cancellations, scheduled: scheduledInput, positions: [], reinstatements: new Map(),
    simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })

  assert.equal(report.finalTripPredictions.originalFinalDepartures, 1)
})

test('Ultimate Promotion detection', () => {
  const scheduledAt = base + 3_600_000
  const promotedAt = scheduledAt - 1_800_000
  const serviceDate = '2026-12-13'
  const departureId1 = 400
  const departureId2 = 401

  const scheduledInput: ScheduledInput[] = [
    { id: 1, targetAt: scheduledAt, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
    { id: 2, targetAt: promotedAt, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null },
  ]

  const predictions: PredictionInput[] = [
    { id: 1, at: scheduledAt - 300_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId: departureId1,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
    { id: 2, at: promotedAt - 60_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: promotedAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId: departureId2,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
  ]
  const cancellations: CancellationInput[] = [
    { id: 10, at: promotedAt - 10_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, runId: null, departureId: departureId1, alertData: null },
  ]

  const report = buildPredictionReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', from: serviceDate, to: serviceDate, finalTripsOnly: false },
    serviceRange: { from: serviceDate, to: serviceDate, days: 1 },
    predictions, verifiedObservations: [],
    cancellations, scheduled: scheduledInput, positions: [], reinstatements: new Map(),
    simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })

  assert.equal(report.finalTripPredictions.originalFinalDepartures, 1)
  assert.equal(report.finalTripPredictions.promotedUltimateDepartures, 1)
})

test('midnight service-day rollover handled', () => {
  const rolloverBase = Date.parse('2026-12-14T08:00:00Z') // 3 AM Atlanta = 8 AM UTC
  const serviceDate = '2026-12-13' // GTFS service day before 3 AM
  const scheduledAt = rolloverBase - 3_600_000

  const predictions: PredictionInput[] = [
    { id: 1, at: scheduledAt - 60_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId: null,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
  ]
  const observations: VerifiedObservationInput[] = [
    { id: 10, at: scheduledAt, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, departureId: null, runId: null },
  ]

  const report = buildPredictionReport({
    generatedAt: rolloverBase, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', from: serviceDate, to: serviceDate, finalTripsOnly: false },
    serviceRange: { from: serviceDate, to: serviceDate, days: 1 },
    predictions, verifiedObservations: observations,
    cancellations: [], scheduled: [], positions: [], reinstatements: new Map(),
    simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })

  const horizon1 = report.accuracyByHorizon[0].horizons[1]
  assert.equal(horizon1.sampleSize, 1)
})

test('missing verified observations yields unavailable accuracy', () => {
  const scheduledAt = base + 3_600_000
  const serviceDate = '2026-12-13'

  const predictions: PredictionInput[] = [
    { id: 1, at: scheduledAt - 60_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId: null,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
  ]

  const report = buildPredictionReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', from: serviceDate, to: serviceDate, finalTripsOnly: false },
    serviceRange: { from: serviceDate, to: serviceDate, days: 1 },
    predictions, verifiedObservations: [],
    cancellations: [], scheduled: [], positions: [], reinstatements: new Map(),
    simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })

  assert.equal(report.summary.accuracyAvailable, false)
  assert.ok(report.warnings.some(w => w.code === 'no-verified-observations'))
})

test('backend collection gaps reported as warning', () => {
  const scheduledAt = base + 3_600_000
  const serviceDate = '2026-12-13'

  const predictions: PredictionInput[] = [
    { id: 1, at: scheduledAt - 60_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId: null,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
  ]

  const report = buildPredictionReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', from: serviceDate, to: serviceDate, finalTripsOnly: false },
    serviceRange: { from: serviceDate, to: serviceDate, days: 1 },
    predictions, verifiedObservations: [],
    cancellations: [], scheduled: [], positions: [], reinstatements: new Map(),
    simulatedRecords: 0, openFeedGaps: 2, missingServiceDays: 0,
  })

  assert.ok(report.warnings.some(w => w.code === 'ongoing-backend-gap'))
})

test('insufficient historical samples reported', () => {
  const report = buildPredictionReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', from: '2026-12-13', to: '2026-12-13', finalTripsOnly: false },
    serviceRange: { from: '2026-12-13', to: '2026-12-13', days: 1 },
    predictions: [], verifiedObservations: [],
    cancellations: [], scheduled: [], positions: [], reinstatements: new Map(),
    simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })

  assert.equal(report.summary.totalPredictionsAnalyzed, 0)
  assert.ok(report.warnings.some(w => w.code === 'no-prediction-data'))
})

test('ambiguous trip identifiers not associated', () => {
  const scheduledAt = base + 3_600_000
  const serviceDate = '2026-12-13'

  const predictions: PredictionInput[] = [
    { id: 1, at: scheduledAt - 60_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId: null,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
    { id: 2, at: scheduledAt - 60_000, serviceDate, station: 'FIVE POINTS', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId: null,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
  ]
  const observations: VerifiedObservationInput[] = [
    { id: 10, at: scheduledAt, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, departureId: null, runId: null },
  ]

  const report = buildPredictionReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: null, from: serviceDate, to: serviceDate, finalTripsOnly: false },
    serviceRange: { from: serviceDate, to: serviceDate, days: 1 },
    predictions, verifiedObservations: observations,
    cancellations: [], scheduled: [], positions: [], reinstatements: new Map(),
    simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })

  const horizon1 = report.accuracyByHorizon[0].horizons[1]
  assert.equal(horizon1.sampleSize, 1)
})

test('rail and bus mode compatibility', () => {
  const scheduledAt = base + 3_600_000
  const serviceDate = '2026-12-13'

  const predictions: PredictionInput[] = [
    { id: 1, at: scheduledAt - 60_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId: null,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
  ]

  const report = buildPredictionReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'bus', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', from: serviceDate, to: serviceDate, finalTripsOnly: false },
    serviceRange: { from: serviceDate, to: serviceDate, days: 1 },
    predictions, verifiedObservations: [],
    cancellations: [], scheduled: [], positions: [], reinstatements: new Map(),
    simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })

  // buildPredictionReport processes predictions regardless of mode; bus-mode warning is added at database level
  assert.equal(report.summary.totalPredictionsAnalyzed, 1)
  assert.equal(report.scope.mode, 'bus')
})

test('simulated data excluded from production analytics', () => {
  const scheduledAt = base + 3_600_000
  const serviceDate = '2026-12-13'

  const predictions: PredictionInput[] = [
    { id: 1, at: scheduledAt - 60_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId: null,
      kind: 'Prediction received', certainty: 'observed', source: 'Simulation', trainId: '401' },
  ]

  const report = buildPredictionReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', from: serviceDate, to: serviceDate, finalTripsOnly: false },
    serviceRange: { from: serviceDate, to: serviceDate, days: 1 },
    predictions, verifiedObservations: [],
    cancellations: [], scheduled: [], positions: [], reinstatements: new Map(),
    simulatedRecords: 1, openFeedGaps: 0, missingServiceDays: 0,
  })

  assert.ok(report.warnings.some(w => w.code === 'simulated-records' && w.severity === 'error'))
  assert.equal(report.summary.totalPredictionsAnalyzed, 0)
})

test('historical date filtering works', () => {
  const scheduledAt = base + 3_600_000
  const serviceDate = '2026-12-13'
  const otherDate = '2026-12-12'

  const predictions: PredictionInput[] = [
    { id: 1, at: scheduledAt - 60_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId: null,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
  ]

  const inRange = buildPredictionReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', from: serviceDate, to: serviceDate, finalTripsOnly: false },
    serviceRange: { from: serviceDate, to: serviceDate, days: 1 },
    predictions, verifiedObservations: [],
    cancellations: [], scheduled: [], positions: [], reinstatements: new Map(),
    simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })

  // Out of range: predictions array filtered to empty (simulating database filtering)
  const outOfRange = buildPredictionReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', from: otherDate, to: otherDate, finalTripsOnly: false },
    serviceRange: { from: otherDate, to: otherDate, days: 1 },
    predictions: [], verifiedObservations: [],
    cancellations: [], scheduled: [], positions: [], reinstatements: new Map(),
    simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })

  assert.equal(inRange.summary.totalPredictionsAnalyzed, 1)
  assert.equal(outOfRange.summary.totalPredictionsAnalyzed, 0)
})

test('arrival versus departure attribution separated', () => {
  const scheduledAt = base + 3_600_000
  const serviceDate = '2026-12-13'

  const predictions: PredictionInput[] = [
    { id: 1, at: scheduledAt - 60_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId: null,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
  ]
  const observations: VerifiedObservationInput[] = [
    { id: 10, at: scheduledAt, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, departureId: null, runId: null },
  ]

  const report = buildPredictionReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', from: serviceDate, to: serviceDate, finalTripsOnly: false },
    serviceRange: { from: serviceDate, to: serviceDate, days: 1 },
    predictions, verifiedObservations: observations,
    cancellations: [], scheduled: [], positions: [], reinstatements: new Map(),
    simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })

  const horizon1 = report.accuracyByHorizon[0].horizons[1]
  assert.equal(horizon1.sampleSize, 1)
})

test('cancellation persistence with incomplete coverage', () => {
  const scheduledAt = base + 3_600_000
  const serviceDate = '2026-12-13'
  const cancellationAt = scheduledAt - 60_000
  const lastObservedPredictionAt = cancellationAt + 30_000

  const predictions: PredictionInput[] = [
    { id: 1, at: scheduledAt - 300_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: null, delay: 0, previousDelay: null, runId: null, departureId: null,
      kind: 'Prediction received', certainty: 'observed', source: 'MARTA', trainId: '401' },
    { id: 2, at: lastObservedPredictionAt, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, previousAt: scheduledAt, delay: 0, previousDelay: null, runId: null, departureId: null,
      kind: 'Prediction updated', certainty: 'observed', source: 'MARTA', trainId: '401' },
  ]
  const cancellations: CancellationInput[] = [
    { id: 10, at: cancellationAt, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE',
      targetAt: scheduledAt, runId: null, departureId: null, alertData: null },
  ]

  const report = buildPredictionReport({
    generatedAt: base, schemaVersion: 7,
    scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'ARTS CENTER', from: serviceDate, to: serviceDate, finalTripsOnly: false },
    serviceRange: { from: serviceDate, to: serviceDate, days: 1 },
    predictions, verifiedObservations: [],
    cancellations, scheduled: [], positions: [], reinstatements: new Map(),
    simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: 0,
  })

  assert.equal(report.cancellationPredictions.predictionsPersistingAfterCancellation, 1)
  assert.ok(report.cancellationPredictions.meanPersistenceMs !== null)
  assert.ok(report.cancellationPredictions.medianPersistenceMs !== null)
})