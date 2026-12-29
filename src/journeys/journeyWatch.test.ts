import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TransitJourney, MultimodalResult } from '../../shared/bus.ts'
import { evaluateReturnJourney } from './returnJourney.ts'
import type { ReturnJourneyInputs, ReturnJourneyRequest } from './returnJourney.ts'
import { createWatchedJourney, itineraryIdentity, updateJourneyWatch } from './journeyWatch.ts'

const now = Date.parse('2026-12-28T01:00:00Z')
const minute = 60000
const request: ReturnJourneyRequest = { journeyType: 'BUS_ONLY', originId: 'A', originName: 'Origin', originMode: 'bus',
  endpointId: 'D', endpointName: 'Destination', endpointMode: 'bus', segments: [] }
function trip(id: string, depart = now + 10 * minute): TransitJourney {
  return { depart, arrive: depart + 20 * minute, legs: [{ tripKey: 'bus/2026-12-27/' + id, mode: 'bus', route: '85', destination: 'Terminal',
    from: 'bus/A', to: 'bus/D', depart, arrive: depart + 20 * minute, scheduledDepart: now + 10 * minute,
    scheduledArrive: now + 30 * minute, departureBasis: 'prediction', arrivalBasis: 'prediction', walkMs: 0 }] }
}
function evaluation(itineraries: TransitJourney[], fresh = true, at = now) {
  const result: MultimodalResult = { covered: true, calculatedAt: at, serviceDate: '2026-12-27', cutoff: at + 3 * 3600000,
    predictionsFresh: fresh, alertsFresh: fresh, railPredictionsFresh: false, journeys: itineraries,
    laterBoardings: [], failures: [], alerts: [], originalScheduledDepart: now + 10 * minute,
    revisedFinalDepart: itineraries.at(-1)?.depart ?? 0, promotionReason: 'No confirmed schedule change', activeScheduledTrips: 2 }
  const inputs: ReturnJourneyInputs = { multimodal: result, railTimetable: null, railEvidence: null,
    stationNames: new Map([['bus/A', 'Origin'], ['bus/D', 'Destination']]), walkingDurationsMs: new Map(),
    transferBufferMinutes: 5, historicalReliability: null }
  return evaluateReturnJourney(request, inputs, at)
}

test('watch identity survives changing predictions but distinguishes other trips and alighting stops', () => {
  assert.equal(itineraryIdentity(trip('selected')), itineraryIdentity(trip('selected', now + 15 * minute)))
  assert.notEqual(itineraryIdentity(trip('selected')), itineraryIdentity(trip('other')))
  const changed = trip('selected'); changed.legs[0].to = 'bus/C'
  assert.notEqual(itineraryIdentity(trip('selected')), itineraryIdentity(changed))
})
test('watch request and full itinerary are retained, with an honest boarding deadline', () => {
  const selected = trip('selected')
  const watched = createWatchedJourney(evaluation([selected, trip('later', now + 40 * minute)]), selected, 5)
  assert.equal(watched.request?.endpointId, 'D')
  assert.equal(watched.depart, selected.depart)
  assert.equal(watched.revisedFinalDepart, selected.depart, 'later alternatives must not extend this itinerary boarding deadline')
  assert.equal(watched.legs[0].fromId, 'bus/A')
  assert.equal(watched.legs[0].toId, 'bus/D')
})
test('prediction refresh updates the same watched trip without selecting another itinerary', () => {
  const current = createWatchedJourney(evaluation([trip('selected')]), trip('selected'), 5)
  const changed = trip('selected', now + 15 * minute)
  const update = updateJourneyWatch(current, evaluation([changed, trip('other', now + 40 * minute)]))
  assert.equal(update.journey.signature, current.signature)
  assert.equal(update.journey.depart, changed.depart)
  assert.equal(update.journey.departureDeadlineChangeMs, 5 * minute)
  assert.equal(update.journey.feasible, true)
  assert.equal(update.alternatives.length, 1)
  assert.equal(update.alternatives[0].journey.request?.endpointId, 'D')
})
test('cancelled or unavailable selected trip is not silently replaced by an available alternative', () => {
  const current = createWatchedJourney(evaluation([trip('selected')]), trip('selected'), 5)
  const update = updateJourneyWatch(current, evaluation([trip('alternative', now + 20 * minute)]))
  assert.equal(update.journey.signature, current.signature)
  assert.equal(update.journey.feasible, false)
  assert.equal(update.state, 'RESCUE AVAILABLE')
  assert.equal(update.alternatives[0].journey.destination, 'Destination')
  assert.notEqual(update.alternatives[0].signature, current.signature)
})
test('an elapsed boarding window is not evidence that the passenger boarded', () => {
  const current = createWatchedJourney(evaluation([trip('selected')]), trip('selected'), 5)
  const update = updateJourneyWatch(current, evaluation([trip('selected')], true, now + 11 * minute))
  assert.equal(update.journey.feasible, false)
  assert.equal(update.alternatives.length, 0)
  assert.equal(update.state, 'NO VIABLE ALTERNATIVE FOUND')
})
test('stale evidence makes the watched trip and its alternatives unverified', () => {
  const current = createWatchedJourney(evaluation([trip('selected')]), trip('selected'), 5)
  const update = updateJourneyWatch(current, evaluation([trip('alternative')], false))
  assert.equal(update.state, 'UNVERIFIED')
  assert.equal(update.journey.liveFresh, false)
  assert.equal(update.alternatives[0].liveFresh, false)
})
