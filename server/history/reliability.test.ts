import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildReliabilityReport, buildTransferConnections, buildCascadingStrandEvents, buildHistoricalRescues, buildServiceWindowReductions, transferModeOf, classifyRisk, marginStats, median, percentile } from './reliability.ts'
import type { CancellationInput, ScheduledInput } from './cancellations.ts'
import type { PromotionReportInputs } from './promotions.ts'
import type { ReliabilityScope, TransferConnection, CascadingStrandEvent, HistoricalRescue, ServiceWindowReduction, DataQualityWarning, MetricSupport } from '../../shared/history.ts'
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
  scope: ReliabilityScope
  serviceRange: { from: string | null; to: string | null; days: number }
  connections: TransferConnection[]
  cascadingEvents: CascadingStrandEvent[]
  rescues: HistoricalRescue[]
  serviceWindowReductions: ServiceWindowReduction[]
  simulatedRecords: number
  openFeedGaps: number
  missingServiceDays: number
}> = {}) {
  const baseScope: ReliabilityScope = {
    mode: 'rail', line: null, direction: null, station: null, destination: null,
    from: null, to: null, transferStation: null, incomingRoute: null, connectingRoute: null,
    transferMode: null, timeOfDay: null, dayOfWeek: null, finalConnectionsOnly: false, evidenceQuality: 'all',
  }
  return {
    generatedAt: base,
    schemaVersion: 7,
    scope: baseScope,
    serviceRange: { from: '2026-12-13', to: '2026-12-13', days: 1 },
    connections: [],
    cascadingEvents: [],
    rescues: [],
    serviceWindowReductions: [],
    simulatedRecords: 0,
    openFeedGaps: 0,
    missingServiceDays: 0,
    ...overrides,
  }
}

function promotionInputs(overrides: Partial<PromotionReportInputs> = {}): PromotionReportInputs {
  const baseScope = { mode: 'rail' as const, line: null, direction: null, station: null, destination: null, from: null, to: null }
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

test('median computes correct median for odd and even arrays', () => {
  assert.equal(median([1, 2, 3]), 2)
  assert.equal(median([1, 2, 3, 4]), 2.5)
  assert.equal(median([]), null)
})

test('percentile computes correct percentiles', () => {
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.1), 1)
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.5), 5)
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9), 9)
  assert.equal(percentile([], 0.1), null)
})

test('marginStats computes correct statistics', () => {
  const stats = marginStats([1000, 2000, 3000, 4000, 5000])
  assert.equal(stats.sampleSize, 5)
  assert.equal(stats.medianMs, 3000)
  assert.equal(stats.p10Ms, 1000)
  assert.equal(stats.minMs, 1000)
  assert.equal(stats.maxMs, 5000)
  assert.equal(stats.negativeCount, 0)
  assert.equal(stats.negativePercent, 0)
})

test('marginStats handles negative margins', () => {
  const stats = marginStats([-5000, -1000, 1000, 2000])
  assert.equal(stats.sampleSize, 4)
  assert.equal(stats.negativeCount, 2)
  assert.equal(stats.negativePercent, 50)
})

test('classifyRisk returns correct classifications', () => {
  assert.equal(classifyRisk(null), 'unknown')
  assert.equal(classifyRisk(-60_000), 'infeasible')
  assert.equal(classifyRisk(-1), 'infeasible')
  assert.equal(classifyRisk(0), 'critical')
  assert.equal(classifyRisk(1000), 'critical')
  assert.equal(classifyRisk(2 * 60_000 - 1), 'critical')
  assert.equal(classifyRisk(2 * 60_000), 'narrow')
  assert.equal(classifyRisk(5 * 60_000 - 1), 'narrow')
  assert.equal(classifyRisk(5 * 60_000), 'narrow')
  assert.equal(classifyRisk(10 * 60_000 - 1), 'narrow')
  assert.equal(classifyRisk(10 * 60_000), 'comfortable')
  assert.equal(classifyRisk(30 * 60_000), 'comfortable')
})

test('transferModeOf returns correct mode strings', () => {
  assert.equal(transferModeOf('rail', 'rail'), 'rail-to-rail')
  assert.equal(transferModeOf('rail', 'bus'), 'rail-to-bus')
  assert.equal(transferModeOf('bus', 'rail'), 'bus-to-rail')
  assert.equal(transferModeOf('bus', 'bus'), 'bus-to-bus')
})

test('buildTransferConnections returns empty array when no transfers possible', () => {
  const scheduled: ScheduledInput[] = [
    { id: 1, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: 1 },
  ]
  const inputs = promotionInputs({ scheduled })
  const connections = buildTransferConnections(scheduled, inputs)
  assert.equal(connections.length, 0)
})

test('buildTransferConnections identifies rail-to-rail transfers at same station', () => {
  const scheduled: ScheduledInput[] = [
    { id: 1, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: 1 },
    { id: 2, targetAt: base + 3_600_000 + 5 * 60_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'RED', direction: 'N', destination: 'NORTH SPRINGS', runId: 2 },
  ]
  const inputs = promotionInputs({ scheduled })
  const connections = buildTransferConnections(scheduled, inputs)
  assert.equal(connections.length, 1)
  assert.equal(connections[0].transferStation, 'FIVE POINTS')
  assert.equal(connections[0].incomingRoute, 'GOLD')
  assert.equal(connections[0].connectingRoute, 'RED')
  assert.equal(connections[0].transferMode, 'rail-to-rail')
  assert.equal(connections[0].scheduledFeasible, true)
})

test('buildTransferConnections identifies rail-to-bus transfers', () => {
  const scheduled: ScheduledInput[] = [
    { id: 1, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: 1 },
    { id: 2, targetAt: base + 3_600_000 + 5 * 60_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'bus-1', direction: 'N', destination: 'AIRPORT', runId: 2 },
  ]
  const inputs = promotionInputs({ scheduled })
  const connections = buildTransferConnections(scheduled, inputs)
  assert.equal(connections.length, 1)
  assert.equal(connections[0].transferMode, 'rail-to-bus')
})

test('buildTransferConnections identifies bus-to-rail transfers', () => {
  const scheduled: ScheduledInput[] = [
    { id: 1, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'bus-1', direction: 'N', destination: 'AIRPORT', runId: 1 },
    { id: 2, targetAt: base + 3_600_000 + 5 * 60_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: 2 },
  ]
  const inputs = promotionInputs({ scheduled })
  const connections = buildTransferConnections(scheduled, inputs)
  assert.equal(connections.length, 1)
  assert.equal(connections[0].transferMode, 'bus-to-rail')
})

test('buildTransferConnections identifies bus-to-bus transfers', () => {
  const scheduled: ScheduledInput[] = [
    { id: 1, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'bus-1', direction: 'N', destination: 'AIRPORT', runId: 1 },
    { id: 2, targetAt: base + 3_600_000 + 5 * 60_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'bus-2', direction: 'N', destination: 'DORAVILLE', runId: 2 },
  ]
  const inputs = promotionInputs({ scheduled })
  const connections = buildTransferConnections(scheduled, inputs)
  assert.equal(connections.length, 1)
  assert.equal(connections[0].transferMode, 'bus-to-bus')
})

test('buildTransferConnections calculates negative margin for insufficient transfer time', () => {
  const scheduled: ScheduledInput[] = [
    { id: 1, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: 1 },
    { id: 2, targetAt: base + 3_600_000 + 1 * 60_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'RED', direction: 'N', destination: 'NORTH SPRINGS', runId: 2 },
  ]
  const inputs = promotionInputs({ scheduled })
  const connections = buildTransferConnections(scheduled, inputs)
  assert.equal(connections.length, 1)
  assert.ok(connections[0].scheduledMarginMs < 0)
  assert.equal(connections[0].scheduledFeasible, false)
})

test('buildTransferConnections marks final connections correctly', () => {
  const scheduled: ScheduledInput[] = [
    // GOLD line final trip at FIVE POINTS (last departure of GOLD at this station)
    { id: 1, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: 1 },
    // RED line connecting trip at FIVE POINTS (after GOLD arrival)
    { id: 2, targetAt: base + 3_600_000 + 10 * 60_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'RED', direction: 'N', destination: 'NORTH SPRINGS', runId: 2 },
    // Another GOLD trip earlier at FIVE POINTS (not final)
    { id: 3, targetAt: base + 3_600_000 - 30 * 60_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: 3 },
  ]
  const inputs = promotionInputs({ scheduled })
  const connections = buildTransferConnections(scheduled, inputs)
  // The final GOLD trip at FIVE POINTS (id=1) connects to RED
  const finalConn = connections.find(c => c.incomingRoute === 'GOLD' && c.incomingDestination === 'DORAVILLE' && c.transferStation === 'FIVE POINTS' && c.incomingScheduledArrival === base + 3_600_000)
  assert.ok(finalConn)
  assert.equal(finalConn.finalConnection, true)
})

test('buildTransferConnections detects ultimate promotion on final connection', () => {
  const scheduled: ScheduledInput[] = [
    // GOLD line final trip at FIVE POINTS (last departure)
    { id: 1, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: 1 },
    // Earlier GOLD trip at FIVE POINTS (not final)
    { id: 2, targetAt: base + 3_600_000 - 30 * 60_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: 2 },
    // RED line connecting trip at FIVE POINTS
    { id: 3, targetAt: base + 3_600_000 + 10 * 60_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'RED', direction: 'N', destination: 'NORTH SPRINGS', runId: 3 },
  ]
  // Cancel the final GOLD trip
  const cancellations: CancellationInput[] = [
    { id: 10, at: base, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', targetAt: base + 3_600_000, runId: 1, departureId: null, alertData: null },
  ]
  const inputs = promotionInputs({ scheduled, cancellations })
  const connections = buildTransferConnections(scheduled, inputs)
  const finalConn = connections.find(c => c.finalConnection && c.incomingRoute === 'GOLD' && c.transferStation === 'FIVE POINTS')
  assert.ok(finalConn)
  assert.equal(finalConn.ultimatePromotion, true)
  // Reduction is 30 minutes (from base+3_600_000 to base+3_600_000-30*60_000)
  assert.equal(finalConn.serviceWindowReductionMs, 30 * 60_000)
})

test('buildCascadingStrandEvents detects cascading failures', () => {
  const scheduled: ScheduledInput[] = [
    // GOLD line trips at FIVE POINTS - first is incoming, second is final (cancelled)
    { id: 1, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: 1 },
    { id: 2, targetAt: base + 7_200_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: 1 },
    // RED line trips at FIVE POINTS - first is connecting (cancelled), second is later (also cancelled)
    { id: 3, targetAt: base + 7_200_000 + 5 * 60_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'RED', direction: 'N', destination: 'NORTH SPRINGS', runId: 2 },
    { id: 4, targetAt: base + 7_200_000 + 20 * 60_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'RED', direction: 'N', destination: 'NORTH SPRINGS', runId: 2 },
  ]
  // Cancel both final trips
  const cancellations: CancellationInput[] = [
    { id: 10, at: base, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', targetAt: base + 7_200_000, runId: 1, departureId: null, alertData: null },
    { id: 11, at: base, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'RED', direction: 'N', destination: 'NORTH SPRINGS', targetAt: base + 7_200_000 + 20 * 60_000, runId: 2, departureId: null, alertData: null },
  ]
  const inputs = promotionInputs({ scheduled, cancellations })
  const connections = buildTransferConnections(scheduled, inputs)
  const events = buildCascadingStrandEvents(connections, scheduled, inputs)
  assert.ok(events.length >= 1)
  const cascade = events.find(e => e.incomingRoute === 'GOLD' && e.connectingRoute === 'RED')
  assert.ok(cascade)
  assert.equal(cascade.cascadingFailure, true)
  assert.equal(cascade.confirmedCancellation, true)
  assert.equal(cascade.noAlternativeJourney, true)
})

test('buildHistoricalRescues identifies alternative routes', () => {
  const scheduled: ScheduledInput[] = [
    { id: 1, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: 1 },
    { id: 2, targetAt: base + 3_600_000 + 5 * 60_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'RED', direction: 'N', destination: 'NORTH SPRINGS', runId: 2 },
    { id: 3, targetAt: base + 3_600_000 + 15 * 60_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'BLUE', direction: 'E', destination: 'INDIAN CREEK', runId: 3 },
  ]
  const connections: TransferConnection[] = [
    { id: 1, serviceDate: '2026-12-13', transferStation: 'FIVE POINTS', incomingRoute: 'GOLD', incomingMode: 'rail', incomingDirection: 'N', incomingDestination: 'DORAVILLE', incomingTripId: null, incomingScheduledArrival: base + 3_600_000, incomingPredictedArrival: null, incomingObservedArrival: null, connectingRoute: 'RED', connectingMode: 'rail', connectingDirection: 'N', connectingDestination: 'NORTH SPRINGS', connectingTripId: null, connectingScheduledDeparture: base + 3_600_000 + 5 * 60_000, connectingPredictedDeparture: null, connectingObservedDeparture: null, requiredTransferTimeMs: 3 * 60_000, boardingBufferMs: 2 * 60_000, scheduledMarginMs: 0, predictedMarginMs: null, observedMarginMs: null, scheduledFeasible: true, predictedFeasible: null, observedFeasible: false, finalConnection: false, ultimatePromotion: false, chainedPromotion: false, retroactiveDeathGate: false, cascadingFailure: false, deathGateReversal: false, confirmedReinstatement: false, transferMode: 'rail-to-rail', serviceWindowReductionMs: null },
  ]
  const rescues = buildHistoricalRescues(connections, scheduled)
  assert.equal(rescues.length, 1)
  assert.equal(rescues[0].alternativeRoute, 'BLUE')
  assert.equal(rescues[0].additionalTravelTimeMs, 10 * 60_000)
  assert.ok(rescues[0].reconstructedFromHistory)
  assert.ok(!rescues[0].identifiedInRealTime)
})

test('buildHistoricalRescues returns no alternative when none exists', () => {
  const scheduled: ScheduledInput[] = [
    { id: 1, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: 1 },
    { id: 2, targetAt: base + 3_600_000 + 5 * 60_000, serviceDate: '2026-12-13', station: 'FIVE POINTS', line: 'RED', direction: 'N', destination: 'NORTH SPRINGS', runId: 2 },
  ]
  const connections: TransferConnection[] = [
    { id: 1, serviceDate: '2026-12-13', transferStation: 'FIVE POINTS', incomingRoute: 'GOLD', incomingMode: 'rail', incomingDirection: 'N', incomingDestination: 'DORAVILLE', incomingTripId: null, incomingScheduledArrival: base + 3_600_000, incomingPredictedArrival: null, incomingObservedArrival: null, connectingRoute: 'RED', connectingMode: 'rail', connectingDirection: 'N', connectingDestination: 'NORTH SPRINGS', connectingTripId: null, connectingScheduledDeparture: base + 3_600_000 + 5 * 60_000, connectingPredictedDeparture: null, connectingObservedDeparture: null, requiredTransferTimeMs: 3 * 60_000, boardingBufferMs: 2 * 60_000, scheduledMarginMs: 0, predictedMarginMs: null, observedMarginMs: null, scheduledFeasible: true, predictedFeasible: null, observedFeasible: false, finalConnection: false, ultimatePromotion: false, chainedPromotion: false, retroactiveDeathGate: false, cascadingFailure: false, deathGateReversal: false, confirmedReinstatement: false, transferMode: 'rail-to-rail', serviceWindowReductionMs: null },
  ]
  const rescues = buildHistoricalRescues(connections, scheduled)
  assert.equal(rescues.length, 1)
  assert.equal(rescues[0].alternativeRoute, null)
  assert.equal(rescues[0].alternativeJourneySignature, 'none')
})

test('buildServiceWindowReductions captures promotion reductions', () => {
  const scheduled: ScheduledInput[] = [
    { id: 1, targetAt: base + 3_600_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: 1 },
    { id: 2, targetAt: base + 7_200_000, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: 1 },
  ]
  const cancellations: CancellationInput[] = [
    { id: 10, at: base, serviceDate: '2026-12-13', station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', targetAt: base + 7_200_000, runId: 1, departureId: null, alertData: null },
  ]
  const inputs = promotionInputs({ scheduled, cancellations })
  const reductions = buildServiceWindowReductions(inputs)
  assert.equal(reductions.length, 1)
  assert.equal(reductions[0].route, 'GOLD')
  assert.equal(reductions[0].reductionMs, 3_600_000)
  assert.equal(reductions[0].promotionCount, 1)
  assert.equal(reductions[0].chained, false)
})

test('buildReliabilityReport returns empty report when no connections', () => {
  const report = buildReliabilityReport(buildBaseInputs())
  assert.equal(report.summary.totalConnectionsAnalyzed, 0)
  assert.equal(report.summary.scheduledFeasible, 0)
  assert.equal(report.summary.observedFeasible, 0)
  assert.ok(report.warnings.some((w: DataQualityWarning) => w.code === 'no-connection-data'))
})

test('buildReliabilityReport computes correct summary with connections', () => {
  const connections: TransferConnection[] = [
    { id: 1, serviceDate: '2026-12-13', transferStation: 'FIVE POINTS', incomingRoute: 'GOLD', incomingMode: 'rail', incomingDirection: 'N', incomingDestination: 'DORAVILLE', incomingTripId: null, incomingScheduledArrival: base + 3_600_000, incomingPredictedArrival: null, incomingObservedArrival: null, connectingRoute: 'RED', connectingMode: 'rail', connectingDirection: 'N', connectingDestination: 'NORTH SPRINGS', connectingTripId: null, connectingScheduledDeparture: base + 3_600_000 + 10 * 60_000, connectingPredictedDeparture: null, connectingObservedDeparture: null, requiredTransferTimeMs: 3 * 60_000, boardingBufferMs: 2 * 60_000, scheduledMarginMs: 5 * 60_000, predictedMarginMs: null, observedMarginMs: null, scheduledFeasible: true, predictedFeasible: null, observedFeasible: null, finalConnection: false, ultimatePromotion: false, chainedPromotion: false, retroactiveDeathGate: false, cascadingFailure: false, deathGateReversal: false, confirmedReinstatement: false, transferMode: 'rail-to-rail', serviceWindowReductionMs: null },
  ]
  const report = buildReliabilityReport(buildBaseInputs({ connections }))
  assert.equal(report.summary.totalConnectionsAnalyzed, 1)
  assert.equal(report.summary.scheduledFeasible, 1)
  assert.equal(report.summary.medianScheduledMarginMs, 5 * 60_000)
  assert.equal(report.summary.negativeScheduledMargins, 0)
})

test('buildReliabilityReport filters by transfer station', () => {
  const connections: TransferConnection[] = [
    { id: 1, serviceDate: '2026-12-13', transferStation: 'FIVE POINTS', incomingRoute: 'GOLD', incomingMode: 'rail', incomingDirection: 'N', incomingDestination: 'DORAVILLE', incomingTripId: null, incomingScheduledArrival: base + 3_600_000, incomingPredictedArrival: null, incomingObservedArrival: null, connectingRoute: 'RED', connectingMode: 'rail', connectingDirection: 'N', connectingDestination: 'NORTH SPRINGS', connectingTripId: null, connectingScheduledDeparture: base + 3_600_000 + 10 * 60_000, connectingPredictedDeparture: null, connectingObservedDeparture: null, requiredTransferTimeMs: 3 * 60_000, boardingBufferMs: 2 * 60_000, scheduledMarginMs: 5 * 60_000, predictedMarginMs: null, observedMarginMs: null, scheduledFeasible: true, predictedFeasible: null, observedFeasible: null, finalConnection: false, ultimatePromotion: false, chainedPromotion: false, retroactiveDeathGate: false, cascadingFailure: false, deathGateReversal: false, confirmedReinstatement: false, transferMode: 'rail-to-rail', serviceWindowReductionMs: null },
    { id: 2, serviceDate: '2026-12-13', transferStation: 'ARTS CENTER', incomingRoute: 'GOLD', incomingMode: 'rail', incomingDirection: 'N', incomingDestination: 'DORAVILLE', incomingTripId: null, incomingScheduledArrival: base + 3_600_000, incomingPredictedArrival: null, incomingObservedArrival: null, connectingRoute: 'BLUE', connectingMode: 'rail', connectingDirection: 'E', connectingDestination: 'INDIAN CREEK', connectingTripId: null, connectingScheduledDeparture: base + 3_600_000 + 10 * 60_000, connectingPredictedDeparture: null, connectingObservedDeparture: null, requiredTransferTimeMs: 3 * 60_000, boardingBufferMs: 2 * 60_000, scheduledMarginMs: 5 * 60_000, predictedMarginMs: null, observedMarginMs: null, scheduledFeasible: true, predictedFeasible: null, observedFeasible: null, finalConnection: false, ultimatePromotion: false, chainedPromotion: false, retroactiveDeathGate: false, cascadingFailure: false, deathGateReversal: false, confirmedReinstatement: false, transferMode: 'rail-to-rail', serviceWindowReductionMs: null },
  ]
  const scope: ReliabilityScope = { mode: 'rail', line: null, direction: null, station: null, destination: null, from: null, to: null, transferStation: 'FIVE POINTS', incomingRoute: null, connectingRoute: null, transferMode: null, timeOfDay: null, dayOfWeek: null, finalConnectionsOnly: false, evidenceQuality: 'all' }
  const report = buildReliabilityReport(buildBaseInputs({ connections, scope }))
  assert.equal(report.summary.totalConnectionsAnalyzed, 1)
  assert.equal(report.connectionsByTransferStation.length, 1)
  assert.equal(report.connectionsByTransferStation[0].label, 'FIVE POINTS')
})

test('buildReliabilityReport filters by transfer mode', () => {
  const connections: TransferConnection[] = [
    { id: 1, serviceDate: '2026-12-13', transferStation: 'FIVE POINTS', incomingRoute: 'GOLD', incomingMode: 'rail', incomingDirection: 'N', incomingDestination: 'DORAVILLE', incomingTripId: null, incomingScheduledArrival: base + 3_600_000, incomingPredictedArrival: null, incomingObservedArrival: null, connectingRoute: 'RED', connectingMode: 'rail', connectingDirection: 'N', connectingDestination: 'NORTH SPRINGS', connectingTripId: null, connectingScheduledDeparture: base + 3_600_000 + 10 * 60_000, connectingPredictedDeparture: null, connectingObservedDeparture: null, requiredTransferTimeMs: 3 * 60_000, boardingBufferMs: 2 * 60_000, scheduledMarginMs: 5 * 60_000, predictedMarginMs: null, observedMarginMs: null, scheduledFeasible: true, predictedFeasible: null, observedFeasible: null, finalConnection: false, ultimatePromotion: false, chainedPromotion: false, retroactiveDeathGate: false, cascadingFailure: false, deathGateReversal: false, confirmedReinstatement: false, transferMode: 'rail-to-rail', serviceWindowReductionMs: null },
    { id: 2, serviceDate: '2026-12-13', transferStation: 'FIVE POINTS', incomingRoute: 'bus-1', incomingMode: 'bus', incomingDirection: 'N', incomingDestination: 'AIRPORT', incomingTripId: null, incomingScheduledArrival: base + 3_600_000, incomingPredictedArrival: null, incomingObservedArrival: null, connectingRoute: 'GOLD', connectingMode: 'rail', connectingDirection: 'N', connectingDestination: 'DORAVILLE', connectingTripId: null, connectingScheduledDeparture: base + 3_600_000 + 10 * 60_000, connectingPredictedDeparture: null, connectingObservedDeparture: null, requiredTransferTimeMs: 3 * 60_000, boardingBufferMs: 2 * 60_000, scheduledMarginMs: 5 * 60_000, predictedMarginMs: null, observedMarginMs: null, scheduledFeasible: true, predictedFeasible: null, observedFeasible: null, finalConnection: false, ultimatePromotion: false, chainedPromotion: false, retroactiveDeathGate: false, cascadingFailure: false, deathGateReversal: false, confirmedReinstatement: false, transferMode: 'bus-to-rail', serviceWindowReductionMs: null },
  ]
  const scope: ReliabilityScope = { mode: 'rail', line: null, direction: null, station: null, destination: null, from: null, to: null, transferStation: null, incomingRoute: null, connectingRoute: null, transferMode: 'rail-to-rail', timeOfDay: null, dayOfWeek: null, finalConnectionsOnly: false, evidenceQuality: 'all' }
  const report = buildReliabilityReport(buildBaseInputs({ connections, scope }))
  assert.equal(report.summary.totalConnectionsAnalyzed, 1)
  assert.equal(report.connectionsByTransferMode.length, 1)
  assert.equal(report.connectionsByTransferMode[0].mode, 'rail-to-rail')
})

test('buildReliabilityReport filters by final connections only', () => {
  const connections: TransferConnection[] = [
    { id: 1, serviceDate: '2026-12-13', transferStation: 'FIVE POINTS', incomingRoute: 'GOLD', incomingMode: 'rail', incomingDirection: 'N', incomingDestination: 'DORAVILLE', incomingTripId: null, incomingScheduledArrival: base + 3_600_000, incomingPredictedArrival: null, incomingObservedArrival: null, connectingRoute: 'RED', connectingMode: 'rail', connectingDirection: 'N', connectingDestination: 'NORTH SPRINGS', connectingTripId: null, connectingScheduledDeparture: base + 3_600_000 + 10 * 60_000, connectingPredictedDeparture: null, connectingObservedDeparture: null, requiredTransferTimeMs: 3 * 60_000, boardingBufferMs: 2 * 60_000, scheduledMarginMs: 5 * 60_000, predictedMarginMs: null, observedMarginMs: null, scheduledFeasible: true, predictedFeasible: null, observedFeasible: null, finalConnection: true, ultimatePromotion: false, chainedPromotion: false, retroactiveDeathGate: false, cascadingFailure: false, deathGateReversal: false, confirmedReinstatement: false, transferMode: 'rail-to-rail', serviceWindowReductionMs: null },
    { id: 2, serviceDate: '2026-12-13', transferStation: 'FIVE POINTS', incomingRoute: 'GOLD', incomingMode: 'rail', incomingDirection: 'N', incomingDestination: 'DORAVILLE', incomingTripId: null, incomingScheduledArrival: base + 3_600_000, incomingPredictedArrival: null, incomingObservedArrival: null, connectingRoute: 'BLUE', connectingMode: 'rail', connectingDirection: 'E', connectingDestination: 'INDIAN CREEK', connectingTripId: null, connectingScheduledDeparture: base + 3_600_000 + 10 * 60_000, connectingPredictedDeparture: null, connectingObservedDeparture: null, requiredTransferTimeMs: 3 * 60_000, boardingBufferMs: 2 * 60_000, scheduledMarginMs: 5 * 60_000, predictedMarginMs: null, observedMarginMs: null, scheduledFeasible: true, predictedFeasible: null, observedFeasible: null, finalConnection: false, ultimatePromotion: false, chainedPromotion: false, retroactiveDeathGate: false, cascadingFailure: false, deathGateReversal: false, confirmedReinstatement: false, transferMode: 'rail-to-rail', serviceWindowReductionMs: null },
  ]
  const scope: ReliabilityScope = { mode: 'rail', line: null, direction: null, station: null, destination: null, from: null, to: null, transferStation: null, incomingRoute: null, connectingRoute: null, transferMode: null, timeOfDay: null, dayOfWeek: null, finalConnectionsOnly: true, evidenceQuality: 'all' }
  const report = buildReliabilityReport(buildBaseInputs({ connections, scope }))
  assert.equal(report.summary.totalConnectionsAnalyzed, 1)
  assert.ok(report.connectionsByTransferStation[0].connections === 1)
})

test('buildReliabilityReport reports simulated records as error', () => {
  const report = buildReliabilityReport(buildBaseInputs({ simulatedRecords: 3 }))
  assert.ok(report.warnings.some((w: DataQualityWarning) => w.code === 'simulated-records' && w.severity === 'error'))
})

test('buildReliabilityReport reports ongoing backend gaps as warning', () => {
  const report = buildReliabilityReport(buildBaseInputs({ openFeedGaps: 2 }))
  assert.ok(report.warnings.some((w: DataQualityWarning) => w.code === 'ongoing-backend-gap' && w.severity === 'warning'))
})

test('buildReliabilityReport reports missing service days as warning', () => {
  const report = buildReliabilityReport(buildBaseInputs({ missingServiceDays: 1 }))
  assert.ok(report.warnings.some((w: DataQualityWarning) => w.code === 'service-days-missing' && w.severity === 'warning'))
})

test('buildReliabilityReport includes observation coverage', () => {
  const connections: TransferConnection[] = [
    { id: 1, serviceDate: '2026-12-13', transferStation: 'FIVE POINTS', incomingRoute: 'GOLD', incomingMode: 'rail', incomingDirection: 'N', incomingDestination: 'DORAVILLE', incomingTripId: null, incomingScheduledArrival: base + 3_600_000, incomingPredictedArrival: null, incomingObservedArrival: null, connectingRoute: 'RED', connectingMode: 'rail', connectingDirection: 'N', connectingDestination: 'NORTH SPRINGS', connectingTripId: null, connectingScheduledDeparture: base + 3_600_000 + 10 * 60_000, connectingPredictedDeparture: null, connectingObservedDeparture: null, requiredTransferTimeMs: 3 * 60_000, boardingBufferMs: 2 * 60_000, scheduledMarginMs: 5 * 60_000, predictedMarginMs: null, observedMarginMs: null, scheduledFeasible: true, predictedFeasible: null, observedFeasible: null, finalConnection: false, ultimatePromotion: false, chainedPromotion: false, retroactiveDeathGate: false, cascadingFailure: false, deathGateReversal: false, confirmedReinstatement: false, transferMode: 'rail-to-rail', serviceWindowReductionMs: null },
  ]
  const report = buildReliabilityReport(buildBaseInputs({ connections, scope: { mode: 'rail', line: 'GOLD', direction: 'N', station: 'FIVE POINTS', destination: null, from: '2026-12-13', to: '2026-12-13', transferStation: null, incomingRoute: null, connectingRoute: null, transferMode: null, timeOfDay: null, dayOfWeek: null, finalConnectionsOnly: false, evidenceQuality: 'all' } }))
  assert.ok(report.observationCoverage.totalServiceDays > 0)
  assert.ok(report.observationCoverage.daysWithConnections >= 0)
  assert.ok(report.observationCoverage.sampleSize >= 0)
  assert.ok(report.observationCoverage.completeness >= 0 && report.observationCoverage.completeness <= 1)
})

test('Historical reliability calculates observed rates correctly', () => {
  const connections: TransferConnection[] = [
    { id: 1, serviceDate: '2026-12-13', transferStation: 'FIVE POINTS', incomingRoute: 'GOLD', incomingMode: 'rail', incomingDirection: 'N', incomingDestination: 'DORAVILLE', incomingTripId: null, incomingScheduledArrival: base + 3_600_000, incomingPredictedArrival: null, incomingObservedArrival: base + 3_600_000, connectingRoute: 'RED', connectingMode: 'rail', connectingDirection: 'N', connectingDestination: 'NORTH SPRINGS', connectingTripId: null, connectingScheduledDeparture: base + 3_600_000 + 10 * 60_000, connectingPredictedDeparture: null, connectingObservedDeparture: base + 3_600_000 + 10 * 60_000, requiredTransferTimeMs: 3 * 60_000, boardingBufferMs: 2 * 60_000, scheduledMarginMs: 5 * 60_000, predictedMarginMs: null, observedMarginMs: 5 * 60_000, scheduledFeasible: true, predictedFeasible: null, observedFeasible: true, finalConnection: false, ultimatePromotion: false, chainedPromotion: false, retroactiveDeathGate: false, cascadingFailure: false, deathGateReversal: false, confirmedReinstatement: false, transferMode: 'rail-to-rail', serviceWindowReductionMs: null },
    { id: 2, serviceDate: '2026-12-13', transferStation: 'FIVE POINTS', incomingRoute: 'GOLD', incomingMode: 'rail', incomingDirection: 'N', incomingDestination: 'DORAVILLE', incomingTripId: null, incomingScheduledArrival: base + 3_600_000 + 3_600_000, incomingPredictedArrival: null, incomingObservedArrival: base + 3_600_000 + 3_600_000, connectingRoute: 'RED', connectingMode: 'rail', connectingDirection: 'N', connectingDestination: 'NORTH SPRINGS', connectingTripId: null, connectingScheduledDeparture: base + 3_600_000 + 3_600_000 + 2 * 60_000, connectingPredictedDeparture: null, connectingObservedDeparture: base + 3_600_000 + 3_600_000 + 2 * 60_000, requiredTransferTimeMs: 3 * 60_000, boardingBufferMs: 2 * 60_000, scheduledMarginMs: -1 * 60_000, predictedMarginMs: null, observedMarginMs: -1 * 60_000, scheduledFeasible: false, predictedFeasible: null, observedFeasible: false, finalConnection: false, ultimatePromotion: false, chainedPromotion: false, retroactiveDeathGate: false, cascadingFailure: false, deathGateReversal: false, confirmedReinstatement: false, transferMode: 'rail-to-rail', serviceWindowReductionMs: null },
  ]
  const report = buildReliabilityReport(buildBaseInputs({ connections }))
  assert.equal(report.historicalReliability.observedFeasibleCount, 1)
  assert.equal(report.historicalReliability.observedInfeasibleCount, 1)
  assert.equal(report.historicalReliability.observedFeasibleRate, 0.5)
  assert.equal(report.historicalReliability.observedInfeasibleRate, 0.5)
  assert.equal(report.historicalReliability.sampleSize, 2)
})

test('Historical reliability evidence quality is insufficient when samples < 10', () => {
  const connections: TransferConnection[] = [
    { id: 1, serviceDate: '2026-12-13', transferStation: 'FIVE POINTS', incomingRoute: 'GOLD', incomingMode: 'rail', incomingDirection: 'N', incomingDestination: 'DORAVILLE', incomingTripId: null, incomingScheduledArrival: base + 3_600_000, incomingPredictedArrival: null, incomingObservedArrival: base + 3_600_000, connectingRoute: 'RED', connectingMode: 'rail', connectingDirection: 'N', connectingDestination: 'NORTH SPRINGS', connectingTripId: null, connectingScheduledDeparture: base + 3_600_000 + 10 * 60_000, connectingPredictedDeparture: null, connectingObservedDeparture: base + 3_600_000 + 10 * 60_000, requiredTransferTimeMs: 3 * 60_000, boardingBufferMs: 2 * 60_000, scheduledMarginMs: 5 * 60_000, predictedMarginMs: null, observedMarginMs: 5 * 60_000, scheduledFeasible: true, predictedFeasible: null, observedFeasible: true, finalConnection: false, ultimatePromotion: false, chainedPromotion: false, retroactiveDeathGate: false, cascadingFailure: false, deathGateReversal: false, confirmedReinstatement: false, transferMode: 'rail-to-rail', serviceWindowReductionMs: null },
  ]
  const report = buildReliabilityReport(buildBaseInputs({ connections }))
  assert.equal(report.historicalReliability.evidenceQuality, 'insufficient')
})

test('Historical reliability evidence quality is sparse when samples >= 10 but < 30', () => {
  const connections: TransferConnection[] = Array.from({ length: 15 }, (_, i) => ({
    id: i + 1, serviceDate: '2026-12-13', transferStation: 'FIVE POINTS', incomingRoute: 'GOLD', incomingMode: 'rail' as const, incomingDirection: 'N', incomingDestination: 'DORAVILLE', incomingTripId: null, incomingScheduledArrival: base + 3_600_000 + i * 60_000, incomingPredictedArrival: null, incomingObservedArrival: base + 3_600_000 + i * 60_000, connectingRoute: 'RED', connectingMode: 'rail' as const, connectingDirection: 'N', connectingDestination: 'NORTH SPRINGS', connectingTripId: null, connectingScheduledDeparture: base + 3_600_000 + i * 60_000 + 10 * 60_000, connectingPredictedDeparture: null, connectingObservedDeparture: base + 3_600_000 + i * 60_000 + 10 * 60_000, requiredTransferTimeMs: 3 * 60_000, boardingBufferMs: 2 * 60_000, scheduledMarginMs: 5 * 60_000, predictedMarginMs: null, observedMarginMs: 5 * 60_000, scheduledFeasible: true, predictedFeasible: null, observedFeasible: true, finalConnection: false, ultimatePromotion: false, chainedPromotion: false, retroactiveDeathGate: false, cascadingFailure: false, deathGateReversal: false, confirmedReinstatement: false, transferMode: 'rail-to-rail', serviceWindowReductionMs: null,
  }))
  const report = buildReliabilityReport(buildBaseInputs({ connections }))
  assert.equal(report.historicalReliability.evidenceQuality, 'sparse')
})

test('Historical reliability evidence quality is sufficient when samples >= 30', () => {
  const connections: TransferConnection[] = Array.from({ length: 30 }, (_, i) => ({
    id: i + 1, serviceDate: '2026-12-13', transferStation: 'FIVE POINTS', incomingRoute: 'GOLD', incomingMode: 'rail' as const, incomingDirection: 'N', incomingDestination: 'DORAVILLE', incomingTripId: null, incomingScheduledArrival: base + 3_600_000 + i * 60_000, incomingPredictedArrival: null, incomingObservedArrival: base + 3_600_000 + i * 60_000, connectingRoute: 'RED', connectingMode: 'rail' as const, connectingDirection: 'N', connectingDestination: 'NORTH SPRINGS', connectingTripId: null, connectingScheduledDeparture: base + 3_600_000 + i * 60_000 + 10 * 60_000, connectingPredictedDeparture: null, connectingObservedDeparture: base + 3_600_000 + i * 60_000 + 10 * 60_000, requiredTransferTimeMs: 3 * 60_000, boardingBufferMs: 2 * 60_000, scheduledMarginMs: 5 * 60_000, predictedMarginMs: null, observedMarginMs: 5 * 60_000, scheduledFeasible: true, predictedFeasible: null, observedFeasible: true, finalConnection: false, ultimatePromotion: false, chainedPromotion: false, retroactiveDeathGate: false, cascadingFailure: false, deathGateReversal: false, confirmedReinstatement: false, transferMode: 'rail-to-rail', serviceWindowReductionMs: null,
  }))
  const report = buildReliabilityReport(buildBaseInputs({ connections }))
  assert.equal(report.historicalReliability.evidenceQuality, 'sufficient')
})

test('Risk classification counts are computed correctly', () => {
  const connections: TransferConnection[] = [
    { id: 1, serviceDate: '2026-12-13', transferStation: 'FIVE POINTS', incomingRoute: 'GOLD', incomingMode: 'rail', incomingDirection: 'N', incomingDestination: 'DORAVILLE', incomingTripId: null, incomingScheduledArrival: base + 3_600_000, incomingPredictedArrival: null, incomingObservedArrival: base + 3_600_000, connectingRoute: 'RED', connectingMode: 'rail', connectingDirection: 'N', connectingDestination: 'NORTH SPRINGS', connectingTripId: null, connectingScheduledDeparture: base + 3_600_000 + 20 * 60_000, connectingPredictedDeparture: null, connectingObservedDeparture: base + 3_600_000 + 20 * 60_000, requiredTransferTimeMs: 3 * 60_000, boardingBufferMs: 2 * 60_000, scheduledMarginMs: 15 * 60_000, predictedMarginMs: null, observedMarginMs: 15 * 60_000, scheduledFeasible: true, predictedFeasible: null, observedFeasible: true, finalConnection: false, ultimatePromotion: false, chainedPromotion: false, retroactiveDeathGate: false, cascadingFailure: false, deathGateReversal: false, confirmedReinstatement: false, transferMode: 'rail-to-rail', serviceWindowReductionMs: null },
    { id: 2, serviceDate: '2026-12-13', transferStation: 'FIVE POINTS', incomingRoute: 'GOLD', incomingMode: 'rail', incomingDirection: 'N', incomingDestination: 'DORAVILLE', incomingTripId: null, incomingScheduledArrival: base + 3_600_000 + 3_600_000, incomingPredictedArrival: null, incomingObservedArrival: base + 3_600_000 + 3_600_000, connectingRoute: 'RED', connectingMode: 'rail', connectingDirection: 'N', connectingDestination: 'NORTH SPRINGS', connectingTripId: null, connectingScheduledDeparture: base + 3_600_000 + 3_600_000 + 4 * 60_000, connectingPredictedDeparture: null, connectingObservedDeparture: base + 3_600_000 + 3_600_000 + 4 * 60_000, requiredTransferTimeMs: 3 * 60_000, boardingBufferMs: 2 * 60_000, scheduledMarginMs: -1 * 60_000, predictedMarginMs: null, observedMarginMs: -1 * 60_000, scheduledFeasible: false, predictedFeasible: null, observedFeasible: false, finalConnection: false, ultimatePromotion: false, chainedPromotion: false, retroactiveDeathGate: false, cascadingFailure: false, deathGateReversal: false, confirmedReinstatement: false, transferMode: 'rail-to-rail', serviceWindowReductionMs: null },
  ]
  const report = buildReliabilityReport(buildBaseInputs({ connections }))
  assert.equal(report.riskClassificationCounts.comfortable, 1)
  assert.equal(report.riskClassificationCounts.infeasible, 1)
  assert.equal(report.riskClassificationCounts.narrow, 0)
  assert.equal(report.riskClassificationCounts.critical, 0)
  assert.equal(report.riskClassificationCounts.unknown, 0)
})

test('buildReliabilityReport includes metric support', () => {
  const report = buildReliabilityReport(buildBaseInputs())
  assert.ok(report.metricSupport.length > 0)
  assert.ok(report.metricSupport.some((m: MetricSupport) => m.metric === 'Scheduled transfer feasibility'))
  assert.ok(report.metricSupport.some((m: MetricSupport) => m.metric === 'Observed transfer feasibility'))
  assert.ok(report.metricSupport.some((m: MetricSupport) => m.metric === 'Cascading journey failures (Strandfinity)'))
})

test('HistoryDatabase.reliabilityReport integrates with database', async () => {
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

    const report = db.reliabilityReport({ from: serviceDate, to: serviceDate, line: 'GOLD', direction: 'N', station: 'ARTS CENTER' })
    assert.ok(report.summary.totalConnectionsAnalyzed >= 0)
    assert.ok(report.metricSupport.length > 0)
  } finally { db.close() }
})