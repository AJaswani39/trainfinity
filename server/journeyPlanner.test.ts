import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { alertSources } from '../shared/alerts.ts'
import type { AlertSnapshot, RailAlert } from '../shared/alerts.ts'
import { atlantaDay } from '../shared/atlantaTime.ts'
import type { RailArrival, RailSnapshot } from '../shared/rail.ts'
import type { RailTripIndex } from '../shared/railTrips.ts'
import type { RailSchedule } from '../src/departures.ts'
import { planJourneys, transferMargins } from '../src/journeys/journeyPlanner.ts'
import { journeyEvidence, materializeJourneys, minuteMs, operatingDay } from '../src/journeys/journeyTimetable.ts'
import type { JourneyTimetable, JourneyTrip } from '../src/journeys/journeyTimetable.ts'
import { railStations } from '../src/railNetwork.ts'

const base = Date.parse('2026-12-13T04:50:00Z')
const at = (minute: number) => base + minute * minuteMs
const date = '2026-12-12'
const names = new Map(['A', 'B', 'C', 'D', 'E'].map(value => [value, value]))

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

const first = trip('first', 'GOLD', [['A', 0], ['B', 10]])
const next = trip('next', 'BLUE', [['B', 15], ['C', 25]])
const connector = trip('last', 'GREEN', [['C', 30], ['D', 40]])
const stranded = trip('stranded', 'GOLD', [['A', 6], ['B', 16]])

test('finds the last complete journey with two transfers, and identifies the later train that strands riders', () => {
  const earlier = trip('early', 'RED', [['A', -5], ['B', 8]])
  const timetable = table(first, next, connector, stranded, earlier)
  const result = planJourneys(timetable, 'A', 'D', 5, journeyEvidence(timetable, names, at(-10)))
  assert.deepEqual(result.journeys.map(journey => journey.depart), [at(-5), at(0)])
  const final = result.journeys.at(-1)!
  assert.deepEqual(final.legs.map(leg => leg.trip.line), ['GOLD', 'BLUE', 'GREEN'])
  assert.equal(final.arrive, at(40))
  assert.deepEqual(transferMargins(final, 5).map(transfer => [transfer.station, transfer.margin]), [['B', 0], ['C', 0]])
  assert.equal(result.departures.some(departure => departure.depart === at(6)), true)
  assert.equal(result.failures.find(failure => failure.trip.id === stranded.id)?.connection?.trip.id, next.id)
  assert.equal(planJourneys(timetable, 'A', 'D', 6, journeyEvidence(timetable, names, at(-10))).journeys.length, 0)
})

test('uses a direct reverse trip and cannot board or alight at a restricted call', () => {
  const reverse = trip('reverse', 'RED', [['D', 1], ['C', 10], ['A', 25]])
  const timetable = table(reverse)
  const evidence = journeyEvidence(timetable, names, at(0))
  assert.equal(planJourneys(timetable, 'D', 'A', 5, evidence).journeys[0].legs.length, 1)
  assert.equal(planJourneys(timetable, 'A', 'D', 5, evidence).journeys.length, 0)
  reverse.calls[1].dropOff = false
  reverse.calls[1].pickup = false
  assert.equal(planJourneys(timetable, 'D', 'C', 5, evidence).journeys.length, 0)
  assert.equal(planJourneys(timetable, 'C', 'A', 5, evidence).departures.length, 0)
  assert.equal(planJourneys(timetable, 'D', 'A', 5, evidence).journeys.length, 1)
})

function predictions(...arrivals: RailArrival[]): RailSnapshot {
  return { status: 'connected', lastSuccessfulRefresh: new Date(at(0)).toISOString(), arrivals, trains: [] }
}

function prediction(trip: JourneyTrip, index: number, delay: number, trainId: string = trip.id): RailArrival {
  const call = trip.calls[index]
  return { id: 'prediction/' + call.id, station: call.station, line: trip.line, direction: trip.direction, destination: trip.destination,
    trainId, observedAt: at(0), arrivalAt: call.arrival! + delay * minuteMs, realtime: true, delaySeconds: delay * 60 }
}

test('diagnoses a missed last transfer from a matched delay and falls back when the live sample is stale', () => {
  const timetable = table(first, next, connector)
  const rail = predictions(prediction(first, 1, 3))
  const evidence = journeyEvidence(timetable, names, at(0), rail)
  const result = planJourneys(timetable, 'A', 'D', 5, evidence)
  assert.equal(result.journeys.length, 0)
  assert.equal(result.failures[0].station, 'B')
  assert.equal(result.failures[0].margin, -3 * minuteMs)
  const stale = journeyEvidence(timetable, names, at(3), rail)
  assert.equal(stale.railFresh, false)
  assert.equal(planJourneys(timetable, 'A', 'D', 5, stale).journeys.length, 1)
})

test('shows a tightened but viable transfer and does not give extra boarding time from a carried delay', () => {
  const inbound = trip('inbound', 'RED', [['A', 0], ['B', 10]])
  const outbound = trip('outbound', 'BLUE', [['E', 5], ['B', 18], ['C', 28]])
  const timetable = table(inbound, outbound)
  const evidence = journeyEvidence(timetable, names, at(0), predictions(prediction(inbound, 1, 2), prediction(outbound, 0, 4)))
  const [journey] = planJourneys(timetable, 'A', 'C', 5, evidence).journeys
  assert.equal(journey.legs[1].depart, at(18))
  assert.equal(journey.legs[1].arrive, at(32))
  assert.equal(journey.legs[1].arrivalBasis, 'delay estimate')
  assert.equal(transferMargins(journey, 5)[0].threatened, true)
})

test('rejects ambiguous live matches instead of using them for connection timing', () => {
  const parallel = trip('parallel', 'GOLD', [['A', 0], ['B', 10]])
  const timetable = table(first, parallel, next)
  const evidence = journeyEvidence(timetable, names, at(0), predictions(prediction(first, 1, 12)))
  assert.equal(evidence.timing.size, 0)
  assert.equal(planJourneys(timetable, 'A', 'C', 5, evidence).journeys.length, 2)
})

function alerts(kind: 'cancellation' | 'skipped stop', trip: JourneyTrip, stopId?: string, fresh = true): AlertSnapshot {
  const alert: RailAlert = { id: 'official', source: 'GTFS trip updates', sourceId: 'official', title: kind, text: '',
    url: 'https://itsmarta.com/', publishedAt: null, listingExpiresAt: null, periods: [], category: kind,
    severity: 'warning', stations: [], lines: [trip.line], tripIds: [trip.tripId], calls: [], segments: [],
    tripImpacts: [{ tripId: trip.tripId, serviceDate: date.replaceAll('-', ''), kind, stopId }],
  }
  return { alerts: [alert], conflicts: [],
    sources: Object.fromEntries(alertSources.map(source => [source, { fresh, refreshedAt: at(0) }])) as AlertSnapshot['sources'] }
}

test('blocks dated cancellations and terminal skips, while stale or wrong-service-date alerts do not suppress journeys', () => {
  const timetable = table(first, next, connector)
  for (const [kind, stop, expected] of [['cancellation', undefined, 'canceled'], ['skipped stop', 'D1', 'skipped']] as const) {
    const feed = alerts(kind, connector, stop)
    const result = planJourneys(timetable, 'A', 'D', 5, journeyEvidence(timetable, names, at(0), undefined, feed))
    assert.equal(result.journeys.length, 0)
    assert.equal(result.failures[0].kind, expected)
    assert.equal(result.failures[0].connection?.trip.id, connector.id)
    feed.alerts[0].tripImpacts![0].serviceDate = '20261213'
    assert.equal(planJourneys(timetable, 'A', 'D', 5, journeyEvidence(timetable, names, at(0), undefined, feed)).journeys.length, 1)
  }
  assert.equal(planJourneys(timetable, 'A', 'D', 5, journeyEvidence(timetable, names, at(0), undefined,
    alerts('cancellation', connector, undefined, false))).journeys.length, 1)
})

test('honors GTFS calendar exceptions, after-midnight trips and coverage boundaries', () => {
  const index: RailTripIndex = { routes: {}, stops: {}, trips: {
    midnight: ['RED', 'N', 'holiday', 'D', '', [[0, 'A1', 'A', 24 * 3600 + 60, 24 * 3600 + 60, true, true],
      [1, 'D1', 'D', 24 * 3600 + 600, 24 * 3600 + 600, false, true]]],
  } }
  const schedule: RailSchedule = { calendar: {}, stations: {}, exceptions: { '20261212/holiday': true } }
  const day = operatingDay(at(20))
  assert.equal(day, atlantaDay(base))
  assert.notEqual(day, atlantaDay(at(20)))
  const timetable = materializeJourneys(index, schedule, names, day)
  assert.equal(timetable.trips[0].serviceDate, date)
  assert.equal(timetable.trips[0].calls[0].departure, at(11))
  assert.equal(timetable.trips[0].calls[1].arrival, at(20))
  assert.equal(materializeJourneys(index, schedule, names, operatingDay(at(250))).covered, false)
  const crossingIndex: RailTripIndex = { routes: {}, stops: {}, trips: {
    overnight: ['RED', 'N', 'holiday', 'D', '', [[0, 'A1', 'A', 3600, 3600, true, true],
      [1, 'D1', 'D', 4200, 4200, false, true]]],
  } }
  const nextDayOnly: RailSchedule = { calendar: {}, stations: {}, exceptions: { '20261213/holiday': true } }
  const priorDay = materializeJourneys(crossingIndex, nextDayOnly, names, day)
  assert.equal(priorDay.trips.length, 1)
  assert.equal(priorDay.trips[0].serviceDate, '2026-12-13')
  assert.equal(priorDay.covered, false)
})

test('routes across the official MARTA timetable in both directions with a complete transfer', () => {
  const read = (name: string) => JSON.parse(readFileSync(new URL('../src/data/' + name + '.json', import.meta.url), 'utf8'))
  const stations = new Map(railStations.map(station => [station.id, station.name]))
  const day = operatingDay(Date.parse('2026-12-13T02:00:00Z'))
  const timetable = materializeJourneys(read('martaAlertIndex'), read('martaSchedule'), stations, day)
  const evidence = journeyEvidence(timetable, stations, at(0))
  const name = (text: string) => railStations.find(station => station.name.startsWith(text))!.id
  for (const [origin, destination] of [[name('AIRPORT'), name('INDIAN CREEK')], [name('INDIAN CREEK'), name('AIRPORT')]]) {
    const last = planJourneys(timetable, origin, destination, 5, evidence).journeys.at(-1)
    assert.ok(last)
    assert.ok(last.legs.length > 1)
    assert.equal(last.legs[0].from.station, origin)
    assert.equal(last.legs.at(-1)?.to.station, destination)
    assert.ok(transferMargins(last, 5).every(transfer => transfer.margin >= 0))
  }
})
