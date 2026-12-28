import assert from 'node:assert/strict'
import { test } from 'node:test'
import { evaluateReturnJourney, validateReturnJourneyRequest, resetSelectionsForType } from './returnJourney.ts'
import type { ReturnJourneyRequest, ReturnJourneyInputs } from './returnJourney.ts'
import { journeyEvidence, minuteMs } from './journeyTimetable.ts'
import type { JourneyTrip, JourneyTimetable, JourneyEvidence } from './journeyTimetable.ts'
import { alertSources } from '../../shared/alerts.ts'
import type { AlertSnapshot, RailAlert } from '../../shared/alerts.ts'
import type { MultimodalResult, TransitJourney } from '../../shared/bus.ts'
import { multimodalPlan, scheduledReference, stopWalks } from '../../server/multimodal.ts'
import type { TransitTrip } from '../../server/busTimetable.ts'

const now = Date.parse('2026-12-13T04:50:00Z')
const at = (minutes: number) => now + minutes * minuteMs
const date = '2026-12-12'
const names = new Map(['A', 'B', 'C', 'D'].map(id => [id, 'Stop ' + id]))
const freshAlerts: AlertSnapshot = { alerts: [], conflicts: [], sources: Object.fromEntries(alertSources.map(source =>
  [source, { fresh: true, refreshedAt: now }])) as AlertSnapshot['sources'] }
function trip(id: string, calls: [string, number][]): JourneyTrip {
  return { id: date + '/' + id, tripId: id, serviceDate: date, line: 'RED', direction: 'N', destination: calls.at(-1)![0],
    calls: calls.map(([station, minutes], sequence) => ({ id: date + '/' + id + '/' + sequence,
      station, platform: station, sequence, arrival: at(minutes), departure: at(minutes), pickup: true,
      dropOff: true, basis: 'scheduled' })) }
}
function table(...trips: JourneyTrip[]): JourneyTimetable {
  return { trips, start: at(-90), cutoff: at(180), serviceDate: date, covered: true }
}
function evidence(timetable: JourneyTimetable, alerts = freshAlerts): JourneyEvidence {
  return journeyEvidence(timetable, names, now, { status: 'connected', lastSuccessfulRefresh: new Date(now).toISOString(), arrivals: [] }, alerts)
}
function request(extra: Partial<ReturnJourneyRequest> = {}): ReturnJourneyRequest {
  return { originId: 'A', originName: 'Stop A', originMode: 'rail', endpointId: 'D', endpointName: 'Stop D',
    endpointMode: 'rail', journeyType: 'PARKED_CAR', segments: [], ...extra }
}
function inputs(timetable = table(), extra: Partial<ReturnJourneyInputs> = {}): ReturnJourneyInputs {
  return { railTimetable: timetable, railEvidence: evidence(timetable), stationNames: names,
    walkingDurationsMs: new Map(), transferBufferMinutes: 5, historicalReliability: null, ...extra }
}
function cancel(timetable: JourneyTimetable, canceled: JourneyTrip) {
  const alert: RailAlert = { id: 'official', source: 'GTFS trip updates', sourceId: 'official', title: 'Cancellation',
    text: '', url: '', publishedAt: null, listingExpiresAt: null, periods: [], category: 'cancellation', severity: 'warning',
    stations: [], lines: ['RED'], tripIds: [canceled.tripId], calls: [], segments: [],
    tripImpacts: [{ tripId: canceled.tripId, serviceDate: date.replaceAll('-', ''), kind: 'cancellation' }] }
  return evidence(timetable, { ...freshAlerts, alerts: [alert] })
}
function transit(id: string, mode: 'rail' | 'bus', calls: [string, number][]): TransitTrip {
  return { key: mode + '/' + date + '/' + id, mode, route: mode === 'bus' ? '85' : 'RED', destination: 'A headsign, not a stop ID',
    calls: calls.map(([stop, minutes]) => ({ stop, arrival: at(minutes), departure: at(minutes),
      scheduledArrival: at(minutes), scheduledDeparture: at(minutes), arrivalBasis: 'scheduled', departureBasis: 'scheduled',
      pickup: true, dropOff: true })) }
}
const walks = stopWalks(new Map())
function route(trips: TransitTrip[], adjusted?: TransitTrip[]): MultimodalResult {
  const planned = multimodalPlan(trips, adjusted, trips[0].calls[0].stop, trips.at(-1)!.calls.at(-1)!.stop,
    5 * minuteMs, now, at(-90), at(180), walks)
  const baseline = scheduledReference(trips, trips[0].calls[0].stop, trips.at(-1)!.calls.at(-1)!.stop,
    5 * minuteMs, at(-90), at(180), walks)
  return { ...planned, covered: true, serviceDate: date, cutoff: at(180), calculatedAt: now,
    predictionsFresh: true, railPredictionsFresh: true, alertsFresh: true, alerts: [],
    originalScheduledDepart: Math.max(0, ...[...baseline.values()].map(j => j.depart)),
    revisedFinalDepart: planned.journeys.at(-1)?.depart ?? 0, promotionReason: 'No confirmed schedule change', activeScheduledTrips: trips.length }
}
const busRequest = (extra: Partial<ReturnJourneyRequest> = {}) => request({ journeyType: 'BUS_ONLY', originMode: 'bus', endpointMode: 'bus', ...extra })
const connectedRequest = () => request({ journeyType: 'CONNECTING_BUS', endpointMode: 'bus' })
const evaluateBus = (result: MultimodalResult, req = busRequest(), extra: Partial<ReturnJourneyInputs> = {}, time = now) =>
  evaluateReturnJourney(req, inputs(table(), { railTimetable: null, railEvidence: null, multimodal: result, ...extra }), time)

for (const type of ['PARKED_CAR', 'PICKUP', 'WALKING'] as const) {
  test(type + ' preserves the required destination and uses the latest complete rail itinerary', () => {
    const t = table(trip('early', [['A', 10], ['D', 30]]), trip('late', [['A', 40], ['D', 60]]))
    const r = evaluateReturnJourney(request({ journeyType: type, walkingDurationMs: type === 'WALKING' ? minuteMs : undefined }), inputs(t), now)
    assert.equal(r.viable, true)
    assert.equal(r.status, 'RETURN_JOURNEY_AVAILABLE')
    assert.equal(r.latestViablePredictedDeparture, at(40))
    assert.equal(r.segments.length, 1, 'alternatives must not become consecutive required segments')
    assert.equal(r.segments[0].destinationId, 'D')
    assert.equal(r.rescue[0].earlierDeparture, at(10))
  })
}
test('five-minute buffer rejects a one-minute transfer during planning', () => {
  const t = table(trip('inbound', [['A', 10], ['B', 20]]), trip('outbound', [['B', 21], ['D', 40]]))
  const r = evaluateReturnJourney(request(), inputs(t), now)
  assert.equal(r.viable, false)
  assert.equal(r.status, 'NO_SUPPORTED_VIABLE_RETURN_JOURNEY')
  assert.equal(r.latestViablePredictedDeparture, null)
  assert.deepEqual(r.segments, [])
})
test('exact buffer boundary is feasible; increasing it rejects the connection', () => {
  const t = table(trip('in', [['A', 10], ['B', 20]]), trip('out', [['B', 25], ['D', 40]]))
  const r = evaluateReturnJourney(request(), inputs(t), now)
  assert.equal(r.viable, true)
  assert.equal(r.transferMargins[0].marginMs, 0)
  assert.equal(r.requiredTransfers, 1)
  assert.equal(r.segments[1].depart, at(25))
  assert.equal(evaluateReturnJourney(request(), inputs(t, { transferBufferMinutes: 6 }), now).viable, false)
})
test('a cancelled final train promotes the surviving earlier train without invalidating it', () => {
  const earlier = trip('early', [['A', 10], ['D', 30]])
  const later = trip('late', [['A', 40], ['D', 60]])
  const t = table(earlier, later)
  const r = evaluateReturnJourney(request(), inputs(t, { railEvidence: cancel(t, later) }), now)
  assert.equal(r.viable, true)
  assert.equal(r.status, 'RETURN_JOURNEY_AVAILABLE')
  assert.equal(r.latestViableScheduledDeparture, at(40))
  assert.equal(r.latestViablePredictedDeparture, at(10))
  assert.equal(r.promotions.length, 1)
  assert.equal(r.promotions[0].departureDeadlineChangeMs, -30 * minuteMs)
  assert.equal(r.segments[0].cancelled, false)
})
test('cancelling an earlier alternative leaves the final train unchanged', () => {
  const earlier = trip('early', [['A', 10], ['D', 30]])
  const later = trip('late', [['A', 40], ['D', 60]])
  const t = table(earlier, later)
  const r = evaluateReturnJourney(request(), inputs(t, { railEvidence: cancel(t, earlier) }), now)
  assert.equal(r.viable, true)
  assert.equal(r.latestViablePredictedDeparture, at(40))
  assert.deepEqual(r.promotions, [])
})
test('cancelled downstream required leg prevents a complete itinerary', () => {
  const onward = trip('out', [['B', 30], ['D', 50]])
  const t = table(trip('in', [['A', 10], ['B', 20]]), onward)
  const r = evaluateReturnJourney(request(), inputs(t, { railEvidence: cancel(t, onward) }), now)
  assert.equal(r.viable, false)
  assert.equal(r.status, 'NO_SUPPORTED_VIABLE_RETURN_JOURNEY')
  assert.equal(r.confirmedCancellations.length, 1)
})
test('missing or stale rail/alerts produces unknown status without discarding scheduled feasibility', () => {
  const t = table(trip('t', [['A', 10], ['D', 30]]))
  for (const flag of ['railFresh', 'alertsFresh'] as const) {
    const ev = { ...evidence(t), [flag]: false }
    const r = evaluateReturnJourney(request(), inputs(t, { railEvidence: ev }), now)
    assert.equal(r.viable, true)
    assert.equal(r.status, 'RETURN_JOURNEY_STATUS_UNKNOWN')
    assert.equal(r.deathGate, 'REMAINING OPERATIONAL STATUS UNKNOWN')
    assert.equal(r.freshness.predictionsFresh, false)
  }
})
test('stale evidence never confirms the final opportunity missed, including at the deadline', () => {
  const t = table(trip('t', [['A', 1], ['D', 30]]))
  const r = evaluateReturnJourney(request(), inputs(t, { railEvidence: { ...evidence(t), railFresh: false } }), at(2))
  assert.equal(r.status, 'RETURN_JOURNEY_STATUS_UNKNOWN')
  assert.equal(r.deathGate, 'REMAINING OPERATIONAL STATUS UNKNOWN')
  assert.equal(r.viable, false)
})
test('past departures cannot remain viable and passed schedule is not a confirmed cancellation', () => {
  const t = table(trip('t', [['A', -10], ['D', 20]]))
  const r = evaluateReturnJourney(request(), inputs(t), now)
  assert.equal(r.viable, false)
  assert.equal(r.latestViablePredictedDeparture, null)
  assert.equal(r.status, 'NO_REMAINING_SCHEDULED_RETURN_JOURNEY')
  assert.equal(r.deathGate, 'SCHEDULED FINAL OPPORTUNITY PASSED')
  assert.deepEqual(r.confirmedCancellations, [])
})
test('uncovered timetable fails closed', () => {
  const r = evaluateReturnJourney(request(), inputs({ ...table(), covered: false }), now)
  assert.equal(r.status, 'INSUFFICIENT_DATA')
})
test('post-midnight trip retains GTFS service date', () => {
  const t = table(trip('overnight', [['A', 20], ['D', 40]]))
  const r = evaluateReturnJourney(request(), inputs(t), now)
  assert.equal(r.serviceDate, '2026-12-12')
  assert.equal(r.latestViablePredictedDeparture, at(20))
})
test('rail does not depend on unavailable bus results', () => {
  const t = table(trip('t', [['A', 10], ['D', 30]]))
  assert.equal(evaluateReturnJourney(request(), inputs(t, { multimodalFailed: true }), now).status, 'RETURN_JOURNEY_AVAILABLE')
})
test('requested departure cannot restore elapsed trains', () => {
  const t = table(trip('t', [['A', -10], ['D', 30]]))
  assert.equal(evaluateReturnJourney(request({ requestedDeparture: at(-20) }), inputs(t), now).viable, false)
})
test('bus-only journey needs no rail timetable or rail freshness', () => {
  const r = evaluateBus(route([transit('bus', 'bus', [['bus/A', 10], ['bus/D', 40]])]))
  assert.equal(r.viable, true)
  assert.equal(r.status, 'RETURN_JOURNEY_AVAILABLE')
  assert.equal(r.segments[0].originId, 'A')
  assert.equal(r.segments[0].destinationId, 'D')
  assert.equal(r.segments[0].arrive, at(40))
  assert.equal(r.freshness.busFresh, true)
})
test('rail-to-bus uses different station and stop IDs and actual timeline', () => {
  const trips = [transit('rail', 'rail', [['rail/A', 10], ['rail/B', 30]]),
    transit('bus', 'bus', [['bus/C', 40], ['bus/D', 70]])]
  const linked = stopWalks(new Map([['rail/B', [33.75, -84.39]], ['bus/C', [33.7501, -84.39]]]))
  const plan = multimodalPlan(trips, undefined, 'rail/A', 'bus/D', 5 * minuteMs, now, at(-90), at(180), linked)
  const result = { ...route([trips[0]]), journeys: plan.journeys, originalScheduledDepart: at(10) }
  const r = evaluateBus(result, connectedRequest())
  assert.equal(r.viable, true)
  assert.equal(r.segments.length, 2)
  assert.equal(r.segments[0].destinationId, 'B')
  assert.equal(r.segments[1].originId, 'C')
  assert.equal(r.segments[1].destinationName, 'Stop D')
  assert.equal(r.segments[1].arrive, at(70))
  assert.equal(r.transferMargins[0].marginMs, 4 * minuteMs)
})
test('full-day bus result supports a final departure beyond the two-hour board horizon', () => {
  const result = route([transit('early', 'bus', [['bus/A', 10], ['bus/D', 30]]),
    transit('final', 'bus', [['bus/A', 150], ['bus/D', 170]])])
  const r = evaluateBus(result)
  assert.equal(r.latestViablePredictedDeparture, at(150))
  assert.deepEqual(r.remainingEligibleDepartures, [at(10), at(150)])
})
test('cached bus results expire both freshness and past departures', () => {
  const result = route([transit('bus', 'bus', [['bus/A', 1], ['bus/D', 30]])])
  const r = evaluateBus(result, busRequest(), {}, at(3))
  assert.equal(r.viable, false)
  assert.equal(r.latestViablePredictedDeparture, null)
  assert.equal(r.freshness.busFresh, false)
  assert.equal(r.status, 'RETURN_JOURNEY_STATUS_UNKNOWN')
})
test('transport failure downgrades a retained bus result immediately', () => {
  const r = evaluateBus(route([transit('bus', 'bus', [['bus/A', 10], ['bus/D', 30]])]), busRequest(), { multimodalFailed: true })
  assert.equal(r.viable, true)
  assert.equal(r.status, 'RETURN_JOURNEY_STATUS_UNKNOWN')
  assert.equal(r.freshness.busFresh, false)
})
test('scheduled rows alone are not proof of fresh bus evidence', () => {
  const result = route([transit('bus', 'bus', [['bus/A', 10], ['bus/D', 30]])])
  result.predictionsFresh = false
  assert.equal(evaluateBus(result).status, 'RETURN_JOURNEY_STATUS_UNKNOWN')
})
test('bus-only rejects a rail itinerary and a wrong final stop', () => {
  const result = route([transit('rail', 'rail', [['rail/A', 10], ['rail/D', 30]])])
  assert.equal(evaluateBus(result).viable, false)
  result.journeys = route([transit('bus', 'bus', [['bus/A', 10], ['bus/C', 30]])]).journeys
  assert.equal(evaluateBus(result).viable, false)
})
test('a malformed negative transfer in a result is not accepted', () => {
  const result = route([transit('bus', 'bus', [['bus/A', 10], ['bus/D', 30]])])
  const first = result.journeys[0].legs[0]
  const bad: TransitJourney = { depart: at(10), arrive: at(50), legs: [ { ...first, to: 'bus/B' },
    { ...first, from: 'bus/B', depart: at(31), arrive: at(50) } ] }
  result.journeys = [bad]
  assert.equal(evaluateBus(result).viable, false)
})
test('bus cancellation promotes a complete earlier itinerary', () => {
  const trips = [transit('early', 'bus', [['bus/A', 10], ['bus/D', 30]]),
    transit('late', 'bus', [['bus/A', 40], ['bus/D', 60]])]
  const result = route(trips, [trips[0], { ...trips[1], canceled: true }])
  const r = evaluateBus(result)
  assert.equal(r.viable, true)
  assert.equal(r.latestViablePredictedDeparture, at(10))
  assert.equal(r.promotions.length, 1)
  assert.equal(r.promotions[0].revisedFinalDepart, at(10))
})
test('missing bus result and invalid modes fail closed', () => {
  assert.equal(evaluateReturnJourney(busRequest(), inputs(), now).status, 'INSUFFICIENT_DATA')
  assert.ok(validateReturnJourneyRequest(busRequest({ originMode: 'rail' })).length)
  assert.ok(validateReturnJourneyRequest(connectedRequest()).length === 0, 'planner selects the connecting bus')
})
test('walking duration must be present, finite and nonnegative', () => {
  for (const walkingDurationMs of [undefined, NaN, Infinity, -minuteMs]) {
    assert.ok(validateReturnJourneyRequest(request({ journeyType: 'WALKING', walkingDurationMs })).length)
  }
})
test('request validation and type reset preserve required endpoint', () => {
  assert.ok(validateReturnJourneyRequest(request({ originId: '' })).length)
  assert.ok(validateReturnJourneyRequest(request({ endpointId: 'A' })).length)
  assert.ok(validateReturnJourneyRequest(request({ requestedDeparture: NaN })).length)
  const r = resetSelectionsForType(request({ busConnection: { routeId: '85', stopId: 'B', stopName: 'B', destinationStopId: 'D', destinationStopName: 'D' } }))
  assert.equal(r.busConnection, undefined)
  assert.equal(r.endpointId, 'D')
})

test('a final bus makes an earlier rail departure the latest complete return', () => {
  const trips = [transit('early-rail', 'rail', [['rail/A', 10], ['rail/B', 30]]),
    transit('later-rail', 'rail', [['rail/A', 20], ['rail/B', 45]]),
    transit('final-bus', 'bus', [['rail/B', 40], ['bus/D', 70]])]
  const result = route(trips)
  const r = evaluateBus(result, connectedRequest())
  assert.equal(r.viable, true)
  assert.equal(r.latestViablePredictedDeparture, at(10))
  assert.equal(r.segments[1].depart, at(40))
  assert.equal(r.segments[1].arrive, at(70))
  assert.deepEqual(r.remainingEligibleDepartures, [at(10)])
})
test('cascading cancellations retain identities when routes and destination labels coincide', () => {
  const first = trip('first', [['A', 10], ['D', 30]])
  const later = trip('later', [['A', 40], ['D', 60]])
  const final = trip('final', [['A', 70], ['D', 90]])
  const t = table(first, later, final)
  const ev = cancel(t, later)
  ev.canceled.set(final.id, ev.canceled.get(later.id)!)
  const r = evaluateReturnJourney(request(), inputs(t, { railEvidence: ev }), now)
  assert.equal(r.viable, true)
  assert.equal(r.confirmedCancellations.length, 2)
  assert.equal(r.promotions[0].reason, '2 confirmed consecutive cancellations')
  assert.equal(r.latestViablePredictedDeparture, at(10))
})

test('an earlier cancellation does not turn a changed final prediction into a cancellation promotion', () => {
  const earlier = trip('early', [['A', 10], ['D', 30]])
  const final = trip('final', [['A', 40], ['D', 60]])
  const t = table(earlier, final)
  const ev = cancel(t, earlier)
  ev.timing.set(final.calls[0].id, { arrival: at(39), departure: at(39), basis: 'prediction' })
  const r = evaluateReturnJourney(request(), inputs(t, { railEvidence: ev }), now)
  assert.equal(r.viable, true)
  assert.equal(r.latestViablePredictedDeparture, at(39))
  assert.deepEqual(r.promotions, [])
})
