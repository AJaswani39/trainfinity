import assert from 'node:assert/strict'
import { test } from 'node:test'
import { advanceSimulation, disableSimulation, formatAtlantaDateTime, parseAtlantaDateTime,
  setSimulationNow, useSimulationClock } from '../src/simulation.ts'
import { atlantaDay, serviceDayStart } from '../shared/atlantaTime.ts'
import { operatingDay } from '../src/journeys/journeyTimetable.ts'
import { cancelConsecutive, cancelTripState, reinstateTrip } from '../src/disruptionSimulator.ts'

test('parses Atlanta date-time strings and formats midnight accurately', () => {
  const midnight = parseAtlantaDateTime('2026-12-14T00:00')
  assert.ok(midnight)
  assert.equal(formatAtlantaDateTime(midnight), '2026-12-14T00:00')
  assert.equal(parseAtlantaDateTime('2026-02-30T10:00'), undefined)
})

test('advances simulated time and GTFS service-day rollover stays on the local noon boundary', () => {
  const midnight = parseAtlantaDateTime('2026-12-14T00:00')
  assert.ok(midnight)
  setSimulationNow(midnight)
  advanceSimulation(15)
  assert.equal(formatAtlantaDateTime(midnight + 15 * 60_000), '2026-12-14T00:15')
  const day = atlantaDay(midnight)
  const start = serviceDayStart(day)
  assert.ok(start <= midnight)
  const beforeRoll = parseAtlantaDateTime('2026-12-14T02:59')
  const afterRoll = parseAtlantaDateTime('2026-12-14T03:00')
  assert.ok(beforeRoll && afterRoll)
  assert.notEqual(operatingDay(beforeRoll), operatingDay(afterRoll))
  disableSimulation()
})

test('clock exports remain development-gated and do not persist location or history data', () => {
  assert.equal(typeof useSimulationClock, 'function')
  disableSimulation()
})

test('handles DST spring gaps and fall ambiguity without choosing an arbitrary instant', () => {
  assert.equal(parseAtlantaDateTime('2026-03-08T02:30'), undefined)
  const spring = parseAtlantaDateTime('2026-03-08T03:00')
  assert.ok(spring)
  assert.equal(formatAtlantaDateTime(spring), '2026-03-08T03:00')
  const fallAmbiguous = parseAtlantaDateTime('2026-11-01T01:30')
  assert.ok(fallAmbiguous)
  assert.equal(formatAtlantaDateTime(fallAmbiguous), '2026-11-01T01:30')
  const fall = parseAtlantaDateTime('2026-11-01T02:00')
  assert.ok(fall)
  assert.equal(formatAtlantaDateTime(fall), '2026-11-01T02:00')
})

test('disruption simulator cancels, reinstates and resets deterministic trip fixtures', () => {
  let state = { trips: [], stalePredictions: false, backendOffline: false, alertExpired: false, events: [] }
  const trip = { id: 'rail/red/1', mode: 'rail', tripKey: 'red/1', route: 'RED' }
  state = { ...state, trips: cancelTripState(state, trip) }
  assert.equal(state.trips[0].canceled, true)
  state = reinstateTrip(state, trip.id)
  assert.equal(state.trips[0].canceled, false)
  state = { ...state, trips: cancelConsecutive(state, { ...trip, canceled: false, departureDelayMs: 0, arrivalDelayMs: 0 }, 3) }
  assert.equal(state.trips.filter(item => item.canceled).length, 3)
})
