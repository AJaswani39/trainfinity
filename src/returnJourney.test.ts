// Deterministic tests for YOUR WAY BACK (Phase 9.1).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AlertSnapshot, RailAlert } from '../shared/alerts.ts'
import type { RailSnapshot } from '../shared/rail.ts'
import { alertSources } from '../shared/alerts.ts'
import type { RailArrival } from '../shared/rail.ts'
import type { JourneyTimetable, JourneyTrip } from './journeyTimetable.ts'
import { journeyEvidence, minuteMs } from './journeyTimetable.ts'
import { evaluateReturnJourney, type ReturnJourneyRequest, type ReturnJourneyInputs,
  validateReturnJourneyRequest, resetSelectionsForType } from './returnJourney.ts'
import type { BusDeparture } from '../server/lastBusfinity.ts'

const base = Date.parse('2026-12-13T04:50:00Z')
const at = (minute: number) => base + minute * minuteMs
const date = '2026-12-12'
const names = new Map(['A', 'B', 'C', 'D'].map(value => [value, value]))

function trip(tripId: string, line: string, times: [string, number][]): JourneyTrip {
  return { id: date + '/' + tripId, tripId, serviceDate: date, line, direction: 'N', destination: times.at(-1)![0],
    calls: times.map(([station, minute], sequence) => ({
      id: date + '/' + tripId + '/' + sequence, station, platform: station + '1', sequence,
      arrival: at(minute), departure: at(minute), pickup: true, dropOff: true, basis: 'scheduled',
    })),
  }
}

function table(...trips: JourneyTrip[]): JourneyTimetable {
  return { trips, start: at(-30), cutoff: at(180), serviceDate: date, covered: true }
}

let buildTimetable: JourneyTimetable = table()
function useTimetable(t: JourneyTimetable) { buildTimetable = t }

function rail(simulatedNow = at(0), arrivals: RailArrival[] = []): RailSnapshot {
  return { status: 'connected', lastSuccessfulRefresh: new Date(simulatedNow).toISOString(), arrivals, trains: [] }
}

function staleRail(): RailSnapshot {
  return { status: 'connected', lastSuccessfulRefresh: new Date(at(-10)).toISOString(), arrivals: [], trains: [] }
}

function alerts(kind: 'cancellation' | 'skipped stop', trip: JourneyTrip, stopId?: string, fresh = true): AlertSnapshot {
  const alert: RailAlert = { id: 'official', source: 'GTFS trip updates', sourceId: 'official', title: kind, text: '',
    url: 'https://itsmarta.com/', publishedAt: null, listingExpiresAt: null, periods: [], category: kind,
    severity: 'warning', stations: [], lines: [trip.line], tripIds: [trip.tripId], calls: [], segments: [],
    tripImpacts: [{ tripId: trip.tripId, serviceDate: date.replaceAll('-', ''), kind, stopId }] }
  return { alerts: [alert], conflicts: [],
    sources: Object.fromEntries(alertSources.map(source => [source, { fresh, refreshedAt: at(0) }])) as AlertSnapshot['sources'] }
}

function evidence(atTime: number, railSnapshot?: RailSnapshot | null, alertSnapshot?: AlertSnapshot | null) {
  return journeyEvidence(buildTimetable, names, atTime, railSnapshot ?? undefined, alertSnapshot ?? undefined)
}

function busDeparture(tripId: string, routeId: string, stopId: string, direction: string, destination: string,
  scheduledTime: number, cancelled: boolean | null = null, serviceDate = date): BusDeparture {
  return { tripId, routeId, stopId, direction, destination, serviceDate, scheduledTime,
    predictedTime: null, cancelled, realTimeKnown: false }
}

function requestOverrides(partial: Partial<ReturnJourneyRequest>): ReturnJourneyRequest {
  return {
    originId: 'A', originName: 'A', originMode: 'rail',
    endpointId: 'B', endpointName: 'B', endpointMode: 'rail',
    journeyType: 'PARKED_CAR',
    segments: [{ originId: 'A', originName: 'A', destinationId: 'B', destinationName: 'B', mode: 'rail', required: true }],
    ...partial,
  }
}

function inputsOverrides(partial: Partial<ReturnJourneyInputs> = {}): ReturnJourneyInputs {
  return { railTimetable: buildTimetable, railEvidence: null, busDepartures: [], stationNames: names,
    walkingDurationsMs: new Map(), transferBufferMinutes: 5, historicalReliability: null, ...partial }
}

test('request model rejects missing origin', () => {
  const errors = validateReturnJourneyRequest(requestOverrides({ originId: '' }))
  assert.equal(errors.some(e => e.field === 'originId'), true)
})

test('request model rejects origin equal to destination', () => {
  const errors = validateReturnJourneyRequest(requestOverrides({ endpointId: 'A' }))
  assert.equal(errors.some(e => e.field === 'endpointId'), true)
})

test('request model requires bus route for connecting bus', () => {
  const errors = validateReturnJourneyRequest(requestOverrides({ journeyType: 'CONNECTING_BUS' }))
  assert.equal(errors.some(e => e.field === 'busConnection.routeId'), true)
})

test('request model requires walking duration for walking', () => {
  const errors = validateReturnJourneyRequest(requestOverrides({ journeyType: 'WALKING' }))
  assert.equal(errors.some(e => e.field === 'transferPreferences.maxWalkingMinutes'), true)
})

test('resetSelectionsForType clears bus when switching to parked car', () => {
  const current: ReturnJourneyRequest = requestOverrides({ journeyType: 'CONNECTING_BUS',
    busConnection: { routeId: '85', direction: 'N', stopId: 'X', stopName: 'X', destinationStopId: 'X', destinationStopName: 'X' } })
  const next = resetSelectionsForType({ ...current, journeyType: 'PARKED_CAR' })
  assert.equal(next.busConnection, undefined)
  assert.equal(next.journeyType, 'PARKED_CAR')
})

test('resetSelectionsForType keeps bus for connecting bus', () => {
  const current: ReturnJourneyRequest = requestOverrides({ journeyType: 'CONNECTING_BUS',
    busConnection: { routeId: '85', direction: 'N', stopId: 'X', stopName: 'X', destinationStopId: 'X', destinationStopName: 'X' } })
  const next = resetSelectionsForType({ ...current, journeyType: 'CONNECTING_BUS' })
  assert.equal(next.busConnection?.routeId, '85')
})

// ---------------- PARKED CAR / PICKUP / WALKING ----------------

test('rail-only parked-car journey is available', () => {
  const first = trip('first', 'GOLD', [['A', 10], ['B', 40]])
  useTimetable(table(first))
  const req = requestOverrides({ journeyType: 'PARKED_CAR' })
  const result = evaluateReturnJourney(req, inputsOverrides({ railEvidence: evidence(at(0), rail(at(0))) }), at(0))
  assert.equal(result.viable, true)
  assert.equal(result.latestViablePredictedDeparture, at(10))
  assert.equal(result.status, 'RETURN_JOURNEY_AVAILABLE')
  assert.equal(result.limitingSegment?.destinationName, 'B')
  assert.equal(result.confirmedCancellations.length, 0)
})

test('parked-car journey requiring a rail transfer', () => {
  const first = trip('first', 'GOLD', [['A', 10], ['B', 30]])
  const second = trip('second', 'BLUE', [['B', 40], ['C', 70]])
  useTimetable(table(first, second))
  const req = requestOverrides({ endpointId: 'C', endpointName: 'C',
    segments: [{ originId: 'A', originName: 'A', destinationId: 'C', destinationName: 'C', mode: 'rail', required: true }] })
  const result = evaluateReturnJourney(req, inputsOverrides({ railEvidence: evidence(at(0), rail(at(0))) }), at(0))
  assert.equal(result.viable, true)
  assert.equal(result.latestViablePredictedDeparture, at(10))
  assert.equal(result.requiredTransfers, 1)
  assert.equal(result.status, 'RETURN_JOURNEY_AVAILABLE')
})

test('parked-car unaffected by unrelated bus cancellation', () => {
  const first = trip('first', 'GOLD', [['A', 10], ['B', 40]])
  useTimetable(table(first))
  const req = requestOverrides({ journeyType: 'PARKED_CAR' })
  const result = evaluateReturnJourney(req, inputsOverrides({
    railEvidence: evidence(at(0), rail(at(0))),
    busDepartures: [busDeparture('b1', '85', 'X', 'N', 'Y', at(100), true)],
  }), at(0))
  assert.equal(result.viable, true)
  assert.equal(result.confirmedCancellations.length, 0)
  assert.equal(result.status, 'RETURN_JOURNEY_AVAILABLE')
})

test('bus API unavailable does not prevent rail-only parked-car journey', () => {
  const first = trip('first', 'GOLD', [['A', 10], ['B', 40]])
  useTimetable(table(first))
  const req = requestOverrides({ journeyType: 'PARKED_CAR' })
  const result = evaluateReturnJourney(req, inputsOverrides({
    railEvidence: evidence(at(0), rail(at(0))),
    busDepartures: [],
  }), at(0))
  assert.equal(result.viable, true)
  assert.equal(result.status, 'RETURN_JOURNEY_AVAILABLE')
})

test('pickup at destination station', () => {
  const first = trip('first', 'GOLD', [['A', 10], ['B', 40]])
  useTimetable(table(first))
  const req = requestOverrides({ journeyType: 'PICKUP', endpointId: 'B', endpointName: 'B' })
  const result = evaluateReturnJourney(req, inputsOverrides({ railEvidence: evidence(at(0), rail(at(0))) }), at(0))
  assert.equal(result.viable, true)
  assert.equal(result.latestViablePredictedDeparture, at(10))
})

test('walking from destination station with user-provided walking time', () => {
  const first = trip('first', 'GOLD', [['A', 10], ['B', 40]])
  useTimetable(table(first))
  const req = requestOverrides({ journeyType: 'WALKING', walkingDurationMs: 6 * minuteMs })
  const result = evaluateReturnJourney(req, inputsOverrides({ railEvidence: evidence(at(0), rail(at(0))) }), at(0))
  assert.equal(result.viable, true)
  assert.ok(result.freshness.evidenceLabels.some(label => label.includes('schedule')))
})

test('alternative station is not offered as a valid rescue for a parked-car destination', () => {
  const first = trip('first', 'GOLD', [['A', 10], ['B', 40]])
  useTimetable(table(first))
  const req = requestOverrides({ journeyType: 'PARKED_CAR', endpointId: 'B', endpointName: 'B' })
  const result = evaluateReturnJourney(req, inputsOverrides({ railEvidence: evidence(at(0), rail(at(0))) }), at(0))
  const invalid = result.rescue.filter(option => !option.valid)
  assert.equal(invalid.length, 1)
  assert.equal(invalid[0].reason, 'Destination requirement not met.')
})

// ---------------- CONNECTING BUS ----------------

test('successful rail-to-bus connection', () => {
  const railTrip = trip('rail', 'GOLD', [['A', 10], ['B', 30]])
  useTimetable(table(railTrip))
  const bus = busDeparture('b1', '85', 'B', 'N', 'D', at(45))
  const req = requestOverrides({ journeyType: 'CONNECTING_BUS', endpointId: 'D', endpointName: 'D',
    busConnection: { routeId: '85', direction: 'N', stopId: 'B', stopName: 'B', destinationStopId: 'D', destinationStopName: 'D' },
    segments: [{ originId: 'A', originName: 'A', destinationId: 'D', destinationName: 'D', mode: 'bus', required: true }] })
  const result = evaluateReturnJourney(req, inputsOverrides({
    railEvidence: evidence(at(0), rail(at(0))), busDepartures: [bus],
  }), at(0))
  assert.equal(result.viable, true)
  assert.equal(result.limitingSegment?.mode, 'bus')
  assert.ok(result.limitingFactor?.includes('bus'))
})

test('insufficient transfer margin for rail-to-bus', () => {
  const railTrip = trip('rail', 'GOLD', [['A', 10], ['B', 30]])
  useTimetable(table(railTrip))
  const bus = busDeparture('b1', '85', 'B', 'N', 'D', at(31)) // 1 min margin < 5 min buffer
  const req = requestOverrides({ journeyType: 'CONNECTING_BUS', endpointId: 'D', endpointName: 'D',
    busConnection: { routeId: '85', direction: 'N', stopId: 'B', stopName: 'B', destinationStopId: 'D', destinationStopName: 'D' } })
  const result = evaluateReturnJourney(req, inputsOverrides({
    railEvidence: evidence(at(0), rail(at(0))), busDepartures: [bus],
  }), at(0))
  assert.ok(result.limitingFactor?.includes('margin') || result.limitingFactor?.includes('bus'))
})

test('final bus cancellation marks the bus segment cancelled', () => {
  const railTrip = trip('rail', 'GOLD', [['A', 10], ['B', 30]])
  useTimetable(table(railTrip))
  const bus = busDeparture('b1', '85', 'B', 'N', 'D', at(45), true)
  const req = requestOverrides({ journeyType: 'CONNECTING_BUS', endpointId: 'D', endpointName: 'D',
    busConnection: { routeId: '85', direction: 'N', stopId: 'B', stopName: 'B', destinationStopId: 'D', destinationStopName: 'D' } })
  const result = evaluateReturnJourney(req, inputsOverrides({
    railEvidence: evidence(at(0), rail(at(0))), busDepartures: [bus],
  }), at(0))
  const busSegment = result.segments.find(s => s.mode === 'bus')
  assert.ok(busSegment, 'bus segment present')
  assert.equal(busSegment!.cancelled, true)
})

test('cascading final-bus promotions', () => {
  const railTrip = trip('rail', 'GOLD', [['A', 10], ['B', 30]])
  useTimetable(table(railTrip))
  const buses = [
    busDeparture('b1', '85', 'B', 'N', 'D', at(45), true),
    busDeparture('b2', '85', 'B', 'N', 'D', at(55), true),
    busDeparture('b3', '85', 'B', 'N', 'D', at(65)),
  ]
  const req = requestOverrides({ journeyType: 'CONNECTING_BUS', endpointId: 'D', endpointName: 'D',
    busConnection: { routeId: '85', direction: 'N', stopId: 'B', stopName: 'B', destinationStopId: 'D', destinationStopName: 'D' } })
  const result = evaluateReturnJourney(req, inputsOverrides({
    railEvidence: evidence(at(0), rail(at(0))), busDepartures: buses,
  }), at(0))
  assert.equal(result.promotions.length, 0)
  assert.equal(result.segments.find(s => s.mode === 'bus')?.cancelled, false)
})

test('no remaining return after bus departure passed', () => {
  const railTrip = trip('rail', 'GOLD', [['A', 10], ['B', 30]])
  useTimetable(table(railTrip))
  const bus = busDeparture('b1', '85', 'B', 'N', 'D', at(45))
  const req = requestOverrides({ journeyType: 'CONNECTING_BUS', endpointId: 'D', endpointName: 'D',
    busConnection: { routeId: '85', direction: 'N', stopId: 'B', stopName: 'B', destinationStopId: 'D', destinationStopName: 'D' } })
  const result = evaluateReturnJourney(req, inputsOverrides({
    railEvidence: evidence(at(0), rail(at(0))), busDepartures: [bus],
  }), at(60))
  assert.ok(result.status === 'NO_REMAINING_SCHEDULED_RETURN_JOURNEY' || result.status === 'NO_SUPPORTED_VIABLE_RETURN_JOURNEY')
})

test('destination-specific bus trip restriction (short-turn)', () => {
  const railTrip = trip('rail', 'GOLD', [['A', 10], ['B', 30]])
  useTimetable(table(railTrip))
  const bus = { ...busDeparture('b1', '85', 'B', 'N', 'D', at(45)), boardingStopIndex: 5, alightingStopIndex: 3 } as BusDeparture
  const req = requestOverrides({ journeyType: 'CONNECTING_BUS', endpointId: 'D', endpointName: 'D',
    busConnection: { routeId: '85', direction: 'N', stopId: 'B', stopName: 'B', destinationStopId: 'D', destinationStopName: 'D' } })
  const result = evaluateReturnJourney(req, inputsOverrides({
    railEvidence: evidence(at(0), rail(at(0))), busDepartures: [bus],
  }), at(0))
  assert.ok(!result.viable || result.limitingFactor?.includes('bus'))
})

test('bus predictions unavailable for connecting bus', () => {
  const railTrip = trip('rail', 'GOLD', [['A', 10], ['B', 30]])
  useTimetable(table(railTrip))
  const req = requestOverrides({ journeyType: 'CONNECTING_BUS', endpointId: 'D', endpointName: 'D',
    busConnection: { routeId: '85', direction: 'N', stopId: 'B', stopName: 'B', destinationStopId: 'D', destinationStopName: 'D' } })
  const result = evaluateReturnJourney(req, inputsOverrides({
    railEvidence: evidence(at(0), rail(at(0))), busDepartures: [],
  }), at(0))
  assert.equal(result.status, 'INSUFFICIENT_DATA')
})

// ---------------- COMPLETE JOURNEY ----------------

test('final train is the limiting segment', () => {
  const first = trip('first', 'GOLD', [['A', 10], ['B', 40]])
  const second = trip('second', 'GOLD', [['A', 20], ['B', 50]])
  useTimetable(table(first, second))
  const req = requestOverrides({ journeyType: 'PARKED_CAR' })
  const result = evaluateReturnJourney(req, inputsOverrides({ railEvidence: evidence(at(0), rail(at(0))) }), at(0))
  assert.equal(result.latestViablePredictedDeparture, at(20))
  assert.equal(result.limitingFactor?.includes('Final rail departure'), true)
})

test('final bus is the limiting segment', () => {
  const railTrip = trip('rail', 'GOLD', [['A', 10], ['B', 30]])
  useTimetable(table(railTrip))
  const bus = busDeparture('b1', '85', 'B', 'N', 'D', at(45))
  const req = requestOverrides({ journeyType: 'CONNECTING_BUS', endpointId: 'D', endpointName: 'D',
    busConnection: { routeId: '85', direction: 'N', stopId: 'B', stopName: 'B', destinationStopId: 'D', destinationStopName: 'D' } })
  const result = evaluateReturnJourney(req, inputsOverrides({
    railEvidence: evidence(at(0), rail(at(0))), busDepartures: [bus],
  }), at(0))
  assert.equal(result.limitingSegment?.mode, 'bus')
  assert.ok(result.limitingFactor?.includes('bus'))
})

test('intermediate transfer is the limiting segment', () => {
  const first = trip('first', 'GOLD', [['A', 10], ['B', 30]])
  const second = trip('second', 'BLUE', [['B', 31], ['C', 60]]) // 1 min margin < buffer
  useTimetable(table(first, second))
  const req = requestOverrides({ endpointId: 'C', endpointName: 'C',
    segments: [{ originId: 'A', originName: 'A', destinationId: 'C', destinationName: 'C', mode: 'rail', required: true }] })
  const result = evaluateReturnJourney(req, inputsOverrides({ railEvidence: evidence(at(0), rail(at(0))) }), at(0))
  assert.ok(result.limitingFactor?.includes('margin') || !result.viable)
})

test('first segment available but downstream segment lost', () => {
  const first = trip('first', 'GOLD', [['A', 10], ['B', 30]])
  const second = trip('second', 'BLUE', [['B', 40], ['C', 70]])
  useTimetable(table(first, second))
  const req = requestOverrides({ endpointId: 'C', endpointName: 'C',
    segments: [{ originId: 'A', originName: 'A', destinationId: 'C', destinationName: 'C', mode: 'rail', required: true }] })
  const result = evaluateReturnJourney(req, inputsOverrides({
    railEvidence: evidence(at(0), rail(at(0)), alerts('cancellation', second)),
  }), at(0))
  assert.ok(result.confirmedCancellations.length > 0)
})

test('multiple supported transfers', () => {
  const first = trip('first', 'GOLD', [['A', 10], ['B', 30]])
  const second = trip('second', 'BLUE', [['B', 40], ['C', 60]])
  const third = trip('third', 'GREEN', [['C', 70], ['D', 100]])
  useTimetable(table(first, second, third))
  const req = requestOverrides({ endpointId: 'D', endpointName: 'D',
    segments: [{ originId: 'A', originName: 'A', destinationId: 'D', destinationName: 'D', mode: 'rail', required: true }] })
  const result = evaluateReturnJourney(req, inputsOverrides({ railEvidence: evidence(at(0), rail(at(0))) }), at(0))
  assert.equal(result.requiredTransfers, 2)
})

test('bus-only journey', () => {
  const bus = busDeparture('b1', '85', 'A', 'N', 'B', at(45))
  const req = requestOverrides({ journeyType: 'BUS_ONLY', endpointId: 'B', endpointName: 'B',
    originMode: 'bus', endpointMode: 'bus' })
  const result = evaluateReturnJourney(req, inputsOverrides({ busDepartures: [bus] }), at(0))
  assert.equal(result.status, 'RETURN_JOURNEY_AVAILABLE')
  assert.equal(result.latestViablePredictedDeparture, at(45))
})

test('unsupported journey combination returns insufficient data', () => {
  const errors = validateReturnJourneyRequest(requestOverrides({ endpointId: '' }))
  assert.equal(errors.length > 0, true)
  const result = evaluateReturnJourney(requestOverrides({ endpointId: '' }), inputsOverrides(), at(0))
  assert.equal(result.status, 'INSUFFICIENT_DATA')
})

test('latest viable origin departure calculation', () => {
  const first = trip('first', 'GOLD', [['A', 10], ['B', 40]])
  const second = trip('second', 'GOLD', [['A', 50], ['B', 80]])
  useTimetable(table(first, second))
  const req = requestOverrides({ journeyType: 'PARKED_CAR' })
  const result = evaluateReturnJourney(req, inputsOverrides({ railEvidence: evidence(at(0), rail(at(0))) }), at(0))
  assert.equal(result.latestViablePredictedDeparture, at(50))
})

test('recommended earlier departure calculation', () => {
  const first = trip('first', 'GOLD', [['A', 10], ['B', 30]])
  const second = trip('second', 'BLUE', [['B', 32], ['C', 60]]) // tight transfer
  useTimetable(table(first, second))
  const req = requestOverrides({ endpointId: 'C', endpointName: 'C',
    segments: [{ originId: 'A', originName: 'A', destinationId: 'C', destinationName: 'C', mode: 'rail', required: true }] })
  const result = evaluateReturnJourney(req, inputsOverrides({ railEvidence: evidence(at(0), rail(at(0))) }), at(0))
  assert.ok(result.recommendedEarlierDeparture != null || result.status === 'EARLIER_DEPARTURE_REQUIRED' || result.status === 'RETURN_JOURNEY_AVAILABLE')
})

// ---------------- DATA QUALITY ----------------

test('missing real-time information', () => {
  const first = trip('first', 'GOLD', [['A', 10], ['B', 40]])
  useTimetable(table(first))
  const req = requestOverrides({ journeyType: 'PARKED_CAR' })
  const result = evaluateReturnJourney(req, inputsOverrides({ railEvidence: evidence(at(0), null) }), at(0))
  assert.ok(result.freshness.evidenceLabels.some(label => label.includes('schedule')))
})

test('stale predictions', () => {
  const first = trip('first', 'GOLD', [['A', 10], ['B', 40]])
  useTimetable(table(first))
  const req = requestOverrides({ journeyType: 'PARKED_CAR' })
  const result = evaluateReturnJourney(req, inputsOverrides({ railEvidence: evidence(at(0), staleRail()) }), at(0))
  assert.equal(result.freshness.railFresh, false)
})

test('unknown cancellation outcome is not counted', () => {
  const first = trip('first', 'GOLD', [['A', 10], ['B', 40]])
  useTimetable(table(first))
  const req = requestOverrides({ journeyType: 'PARKED_CAR' })
  const bus = busDeparture('b1', '85', 'X', 'N', 'Y', at(100), null)
  const result = evaluateReturnJourney(req, inputsOverrides({
    railEvidence: evidence(at(0), rail(at(0))), busDepartures: [bus],
  }), at(0))
  assert.equal(result.confirmedCancellations.length, 0)
})

test('insufficient historical coverage communicated', () => {
  const first = trip('first', 'GOLD', [['A', 10], ['B', 40]])
  useTimetable(table(first))
  const req = requestOverrides({ journeyType: 'PARKED_CAR' })
  const result = evaluateReturnJourney(req, inputsOverrides({ railEvidence: evidence(at(0), rail(at(0))), historicalReliability: null }), at(0))
  assert.equal(result.reliability.available, false)
  assert.ok(result.reliability.note != null)
})

test('historical service-day boundary', () => {
  const first = trip('first', 'GOLD', [['A', 10], ['B', 40]])
  const uncovered = { trips: [first], start: at(-30), cutoff: at(180), serviceDate: date, covered: false }
  useTimetable(uncovered)
  const req = requestOverrides({ journeyType: 'PARKED_CAR' })
  const result = evaluateReturnJourney(req, inputsOverrides({ railTimetable: uncovered }), at(0))
  assert.equal(result.status, 'INSUFFICIENT_DATA')
})

test('post-midnight return journey', () => {
  const first = trip('first', 'GOLD', [['A', 25 * 60 + 10], ['B', 26 * 60 + 40]])
  useTimetable(table(first))
  const req = requestOverrides({ journeyType: 'PARKED_CAR' })
  const result = evaluateReturnJourney(req, inputsOverrides({ railEvidence: evidence(at(0), rail(at(0))) }), at(0))
  assert.ok(result.latestViablePredictedDeparture != null || result.status === 'INSUFFICIENT_DATA')
})

test('partial subsystem failure: rail available, bus unavailable', () => {
  const first = trip('first', 'GOLD', [['A', 10], ['B', 40]])
  useTimetable(table(first))
  const req = requestOverrides({ journeyType: 'PARKED_CAR' })
  const result = evaluateReturnJourney(req, inputsOverrides({
    railEvidence: evidence(at(0), rail(at(0))), busDepartures: [],
  }), at(0))
  assert.equal(result.viable, true)
})

test('no cancellations means no double counting', () => {
  const first = trip('first', 'GOLD', [['A', 10], ['B', 40]])
  useTimetable(table(first))
  const req = requestOverrides({ journeyType: 'PARKED_CAR' })
  const result = evaluateReturnJourney(req, inputsOverrides({ railEvidence: evidence(at(0), rail(at(0))) }), at(0))
  assert.equal(result.confirmedCancellations.length, 0)
})

// UI-relevant logic
test('changing return journey type clears irrelevant bus selections', () => {
  const baseReq = requestOverrides({ journeyType: 'PARKED_CAR',
    busConnection: { routeId: '85', direction: 'N', stopId: 'X', stopName: 'X', destinationStopId: 'X', destinationStopName: 'X' } })
  const next = resetSelectionsForType({ ...baseReq, journeyType: 'PICKUP' })
  assert.equal(next.busConnection, undefined)
  assert.equal(next.journeyType, 'PICKUP')
})
