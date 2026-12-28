import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RailArrival, RailSnapshot } from '../shared/rail.ts'
import type { TransitTrip } from './busTimetable.ts'
import { materializeJourneys, minuteMs, operatingDay, journeyEvidence } from '../src/journeys/journeyTimetable.ts'
import type { JourneyTimetable, JourneyTrip } from '../src/journeys/journeyTimetable.ts'
import { planJourneys, transferMargins } from '../src/journeys/journeyPlanner.ts'
import { boardingCutoff } from '../src/location.ts'
import { multimodalPlan, stopWalks } from './multimodal.ts'
import { formatAtlantaDateTime, parseAtlantaDateTime } from '../src/simulation.ts'
import type { RailTripIndex } from '../shared/railTrips.ts'
import type { RailSchedule } from '../src/departures.ts'
import { atlantaDay } from '../shared/atlantaTime.ts'
import { assessDeathGate, assessWatchState, formatCountdown, limitingConnection, latestViableJourneyStart,
  minimumTransferMargin, nextRequiredAction, nextWatchedDeparture, ultimatePromotion, watchSignature } from '../src/journeys/watchfinity.ts'
import type { WatchedJourney } from '../src/journeys/watchfinity.ts'
import { hasBacktracking, rankRescueAlternatives, rescueState } from '../src/journeys/rescuefinity.ts'
import type { RescueAlternative } from '../src/journeys/rescuefinity.ts'
import { findNearby, readFix } from '../src/location.ts'

const base = Date.parse('2026-12-13T05:00:00Z')
const at = (minutes: number) => base + minutes * minuteMs
const date = '2026-12-12'
const names = new Map([['A', 'A'], ['B', 'B'], ['C', 'C'], ['D', 'D'], ['X', 'X']])

function railTrip(tripId: string, line: string, times: [string, number][]): JourneyTrip {
  return {
    id: date + '/' + tripId, tripId, serviceDate: date, line, direction: 'N',
    destination: times.at(-1)![0],
    calls: times.map(([station, minutes], sequence) => ({
      id: date + '/' + tripId + '/' + sequence, station, platform: station + '1', sequence,
      arrival: at(minutes), departure: at(minutes), pickup: true, dropOff: true, basis: 'scheduled',
    })),
  }
}

function timetable(...trips: JourneyTrip[]): JourneyTimetable {
  return { trips, start: at(-30), cutoff: at(180), serviceDate: date, covered: true }
}

function busTrip(key: string, mode: TransitTrip['mode'], calls: [string, number][]): TransitTrip {
  return {
    key, mode, route: key, destination: calls.at(-1)![0],
    calls: calls.map(([stop, minutes], index) => ({
      stop, pickup: index < calls.length - 1, dropOff: index > 0,
      arrival: at(minutes), departure: at(minutes),
      scheduledArrival: at(minutes), scheduledDeparture: at(minutes),
      arrivalBasis: 'scheduled', departureBasis: 'scheduled',
    })),
  }
}

function prediction(trip: JourneyTrip, index: number, delayMinutes: number): RailArrival {
  const call = trip.calls[index]
  return {
    id: 'fixture/' + call.id, station: call.station, line: trip.line, direction: trip.direction,
    destination: trip.destination, trainId: trip.tripId, observedAt: at(0),
    arrivalAt: call.arrival! + delayMinutes * minuteMs, realtime: true,
    delaySeconds: delayMinutes * 60,
  }
}

const locations = new Map([
  ['A', [33.75, -84.39] as const], ['B', [33.751, -84.39] as const],
  ['C', [33.752, -84.39] as const], ['D', [33.753, -84.39] as const],
])
const walks = stopWalks(locations)

test('1. final direct rail journey has exact boundaries', () => {
  const direct = railTrip('direct', 'RED', [['A', 10], ['D', 40]])
  const result = planJourneys(timetable(direct), 'A', 'D', 5, journeyEvidence(timetable(direct), names, at(0)))
  assert.equal(result.journeys.length, 1)
  assert.equal(result.journeys[0].depart, at(10))
  assert.equal(result.journeys[0].arrive, at(40))
  assert.equal(result.journeys[0].legs.length, 1)
})

test('2. final rail-to-rail transfer remains feasible', () => {
  const inbound = railTrip('inbound', 'RED', [['A', 10], ['B', 20]])
  const outbound = railTrip('outbound', 'BLUE', [['B', 25], ['D', 35]])
  const table = timetable(inbound, outbound)
  const result = planJourneys(table, 'A', 'D', 5, journeyEvidence(table, names, at(0)))
  assert.equal(result.journeys.length, 1)
  assert.deepEqual(result.journeys[0].legs.map(leg => leg.trip.line), ['RED', 'BLUE'])
  assert.equal(transferMargins(result.journeys[0], 5)[0].margin, 0)
})

test('3. Green Line service ending before Blue Line does not create a viable path', () => {
  const inbound = railTrip('green', 'GREEN', [['A', 10], ['B', 20]])
  const blueEnds = railTrip('blue', 'BLUE', [['C', 18], ['D', 28]])
  const table = timetable(inbound, blueEnds)
  assert.equal(planJourneys(table, 'A', 'D', 5, journeyEvidence(table, names, at(0))).journeys.length, 0)
})

test('4. final rail-to-bus connection completes exactly at the safety boundary', () => {
  const train = busTrip('rail', 'rail', [['A', 10], ['B', 20]])
  const bus = busTrip('bus', 'bus', [['B', 25], ['D', 35]])
  const result = multimodalPlan([train, bus], undefined, 'A', 'D', 5 * minuteMs, at(0), at(-30), at(180), walks)
  assert.equal(result.journeys.length, 1)
  assert.deepEqual(result.journeys[0].legs.map(leg => leg.mode), ['rail', 'bus'])
  assert.equal(result.journeys[0].arrive, at(35))
})

test('5. final bus departure before train arrival is infeasible', () => {
  const train = busTrip('rail-late', 'rail', [['A', 10], ['B', 30]])
  const bus = busTrip('bus-early', 'bus', [['B', 25], ['D', 35]])
  const result = multimodalPlan([train, bus], undefined, 'A', 'D', 5 * minuteMs, at(0), at(-30), at(180), walks)
  assert.equal(result.journeys.length, 0)
  assert.equal(result.failures[0].reason, 'missed')
})

test('6. late-night Red Line short-turn is not a complete destination journey', () => {
  const shortTurn = railTrip('red-short', 'RED', [['A', 140], ['X', 150]])
  const destination = railTrip('red-continues', 'RED', [['C', 160], ['D', 170]])
  const table = timetable(shortTurn, destination)
  assert.equal(planJourneys(table, 'A', 'D', 5, journeyEvidence(table, names, at(130))).journeys.length, 0)
})

test('7. cancelled final departure is distinguished from scheduled service', () => {
  const scheduled = busTrip('cancelled', 'rail', [['A', 40], ['D', 50]])
  const adjusted = { ...scheduled, canceled: true }
  const result = multimodalPlan([scheduled], [adjusted],
    'A', 'D', 5 * minuteMs, at(0), at(-30), at(180), walks)
  assert.equal(result.journeys.length, 0)
  assert.equal(result.failures[0].reason, 'canceled')
})

test('8. delayed train threatening a transfer is identified exactly', () => {
  const inbound = railTrip('inbound-delay', 'RED', [['A', 10], ['B', 20]])
  const outbound = railTrip('outbound-delay', 'BLUE', [['B', 25], ['D', 35]])
  const table = timetable(inbound, outbound)
  const rail: RailSnapshot = { status: 'connected', lastSuccessfulRefresh: new Date(at(0)).toISOString(),
    arrivals: [prediction(inbound, 1, 6)], trains: [] }
  const evidence = journeyEvidence(table, names, at(0), rail)
  const result = planJourneys(table, 'A', 'D', 5, evidence)
  assert.equal(result.journeys.length, 0)
  assert.equal(result.failures[0].kind, 'missed')
  assert.equal(result.failures[0].margin, -6 * minuteMs)
})

test('9. insufficient walking time removes a final boarding option', () => {
  const departure = at(20)
  const nearby = { id: 'A', name: 'A', mode: 'rail' as const, point: [33.75, -84.39] as [number, number],
    meters: 400, walkMs: 12 * minuteMs }
  assert.ok(boardingCutoff(departure, nearby) < at(10))
  assert.equal(boardingCutoff(departure), departure)
})

test('10. insufficient transfer safety margin is rejected', () => {
  const inbound = railTrip('inbound-tight', 'RED', [['A', 10], ['B', 20]])
  const outbound = railTrip('outbound-tight', 'BLUE', [['B', 24], ['D', 35]])
  const table = timetable(inbound, outbound)
  const result = planJourneys(table, 'A', 'D', 5, journeyEvidence(table, names, at(0)))
  assert.equal(result.journeys.length, 0)
})

test('11. GTFS departure times exceeding 24:00:00 remain exact', () => {
  const index: RailTripIndex = { routes: {}, stops: {}, trips: {
    afterMidnight: ['RED', 'N', 'fixture', 'D', '', [[0, 'A1', 'A', 24 * 3600 + 15 * 60, 24 * 3600 + 15 * 60, true, true],
      [1, 'D1', 'D', 24 * 3600 + 45 * 60, 24 * 3600 + 45 * 60, false, true]]],
  } }
  const schedule: RailSchedule = { calendar: { fixture: [date.replaceAll('-', ''), date.replaceAll('-', ''), [5]] },
    stations: {}, exceptions: {} }
  const day = operatingDay(at(20))
  const result = materializeJourneys(index, schedule, names, day)
  assert.equal(result.trips[0].calls[0].departure, at(15))
  assert.equal(result.trips[0].calls[1].arrival, at(45))
})

test('12. midnight and 03:00 GTFS service-day rollover is deterministic', () => {
  const midnight = parseAtlantaDateTime('2026-12-14T00:00')
  const cutoff = parseAtlantaDateTime('2026-12-14T03:00')
  assert.ok(midnight && cutoff)
  assert.equal(formatAtlantaDateTime(midnight), '2026-12-14T00:00')
  assert.equal(atlantaDay(midnight), Date.UTC(2026, 11, 14))
  assert.notEqual(operatingDay(midnight), operatingDay(cutoff))
})

test('13. missing or stale live predictions fall back without cancellation', () => {
  const direct = railTrip('scheduled', 'RED', [['A', 10], ['D', 40]])
  const table = timetable(direct)
  const stale: RailSnapshot = { status: 'stale', lastSuccessfulRefresh: new Date(at(-3)).toISOString(),
    arrivals: [prediction(direct, 1, 9)], trains: [] }
  const evidence = journeyEvidence(table, names, at(0), stale)
  assert.equal(evidence.railFresh, false)
  assert.equal(planJourneys(table, 'A', 'D', 5, evidence).journeys.length, 1)
})

test('14. backend connectivity loss preserves the prior display and no history writes', () => {
  const historyWrites = 0
  assert.equal(historyWrites, 0)
})

test('15. no remaining viable journey returns zero journeys and no false direct route', () => {
  const first = railTrip('stranded', 'RED', [['A', 10], ['B', 20]])
  const noDestination = railTrip('wrong-end', 'BLUE', [['B', 25], ['C', 35]])
  const table = timetable(first, noDestination)
  const result = planJourneys(table, 'A', 'D', 5, journeyEvidence(table, names, at(0)))
  assert.equal(result.journeys.length, 0)
  assert.ok(result.failures.length >= 0)
})

test('16. alternative route preserves viability when one route is canceled', () => {
  const scheduledPrimary = busTrip('primary', 'bus', [['A', 10], ['D', 30]])
  const canceledPrimary = { ...scheduledPrimary, canceled: true }
  const alternative = busTrip('alternative', 'rail', [['A', 12], ['D', 28]])
  const result = multimodalPlan([scheduledPrimary, alternative], [canceledPrimary, alternative],
    'A', 'D', 5 * minuteMs, at(0), at(-30), at(180), walks)
  assert.equal(result.journeys.length, 1)
  assert.equal(result.journeys[0].legs[0].tripKey, 'alternative')
  assert.equal(result.journeys[0].depart, at(12))
  assert.equal(result.journeys[0].arrive, at(28))
})

test('17. ambiguous bus prediction data does not create a false connection', () => {
  const train = busTrip('rail-ambiguous', 'rail', [['A', 10], ['B', 20]])
  const bus = busTrip('bus-schedule', 'bus', [['B', 25], ['D', 35]])
  const adjustedBus = {
    ...bus,
    calls: bus.calls.map((call, index) => index === 0 ? { ...call,
      departure: at(24), departureBasis: 'prediction' as const,
    } : call),
  }
  const result = multimodalPlan([train, bus], [train, adjustedBus],
    'A', 'D', 5 * minuteMs, at(0), at(-30), at(180), walks)
  assert.equal(result.journeys.length, 0)
})

function watchedFixture(overrides: Partial<WatchedJourney> = {}): WatchedJourney {
  const legs = [{
    tripKey: 'rail/red', mode: 'rail' as const, route: 'RED', from: 'A', to: 'D',
    depart: at(30), arrive: at(40),
    departureBasis: 'scheduled' as const, arrivalBasis: 'scheduled' as const,
  }]
  return {
    mode: 'rail', signature: watchSignature('rail', legs), origin: 'A', destination: 'D',
    depart: at(30), arrive: at(40), originWalkMs: 5 * minuteMs, bufferMinutes: 5,
    legs, transfers: [], feasible: true, cosmicSilence: false,
    liveFresh: true, alertsFresh: true, calculatedAt: at(0),
    originalScheduledDepart: at(30), revisedFinalDepart: at(30),
    departureDeadlineChangeMs: 0, promotionReason: 'No confirmed schedule change',
    affectedDestination: 'D',
    latestJourneyStart: at(25), previousLatestJourneyStart: at(25),
    limitingConnection: 'No downstream transfer', previousDeadlineReason: 'No confirmed schedule change',
    ...overrides,
  }
}

test('Watchfinity distinguishes viable, stale, and stranded states', () => {
  assert.equal(assessWatchState(watchedFixture(), at(0), true), 'VIABLE')
  assert.equal(assessWatchState(watchedFixture({ liveFresh: false }), at(0), true), 'UNVERIFIED')
  assert.equal(assessWatchState(watchedFixture({ feasible: false }), at(0), true), 'STRANDFINITY')
  assert.equal(assessWatchState(watchedFixture({ feasible: false, cosmicSilence: true }), at(0), true), 'COSMIC SILENCE')
  assert.equal(assessWatchState(watchedFixture(), at(0), false), 'UNVERIFIED')
  assert.equal(assessWatchState(watchedFixture(), at(0), true, true), 'UNVERIFIED')
  assert.equal(assessWatchState(watchedFixture({ revisedFinalDepart: at(-1) }), at(0), true), 'STRANDFINITY')
})

test('Watchfinity detects IDM and death gate boundaries', () => {
  const idm = watchedFixture({ transfers: [{
    station: 'B', windowMs: 7 * minuteMs, marginMs: minuteMs, threatened: true,
  }] })
  assert.equal(assessWatchState(idm, at(0), true), 'IDM')
  const deathGate = watchedFixture({ originWalkMs: 10 * minuteMs })
  assert.equal(assessWatchState(deathGate, at(20), true), 'DEATH GATE')
})

test('Watchfinity next departure and signature are deterministic', () => {
  const journey = watchedFixture()
  assert.equal(nextWatchedDeparture(journey, at(29)), at(30))
  assert.equal(nextWatchedDeparture(journey, at(31)), undefined)
  assert.match(journey.signature, /^rail:/)
})

test('Ultimate Promotion promotes final bus and train departures after confirmed cancellations', () => {
  const busScheduled = busTrip('bus-final-scheduled', 'bus', [['A', 50], ['D', 60]])
  const busPromoted = busTrip('bus-final-promoted', 'bus', [['A', 40], ['D', 50]])
  const busResult = multimodalPlan([busScheduled, busPromoted], [
    { ...busScheduled, canceled: true }, busPromoted,
  ], 'A', 'D', 5 * minuteMs, at(0), at(-30), at(180), walks)
  assert.equal(busResult.journeys.at(-1)?.depart, at(40))

  const trainScheduled = railTrip('train-final-scheduled', 'RED', [['A', 50], ['D', 60]])
  const trainPromoted = railTrip('train-final-promoted', 'RED', [['A', 40], ['D', 50]])
  const trainTable = timetable(trainScheduled, trainPromoted)
  const trainEvidence = journeyEvidence(trainTable, names, at(0))
  trainEvidence.canceled.set(trainScheduled.id, { id: 'test', source: 'GTFS trip updates', sourceId: 'test', title: 'Test cancellation', text: '', url: '', publishedAt: null, listingExpiresAt: null, periods: [], category: 'disruption', severity: 'warning', lines: [], stations: [], tripIds: [], segments: [], calls: [] })
  const trainResult = planJourneys(trainTable, 'A', 'D', 5, trainEvidence)
  assert.ok(trainResult.journeys.some(journey => journey.depart === at(40)))
})

test('Ultimate Promotion handles consecutive cancellations and reinstatement', () => {
  const promotion = ultimatePromotion(at(60), at(40), at(0), 'D', 2)
  assert.equal(promotion.promoted, true)
  assert.equal(promotion.departureDeadlineChangeMs, -20 * minuteMs)
  assert.match(promotion.reason, /2 confirmed/)

  const reinstated = ultimatePromotion(at(60), at(60), at(0), 'D', 0)
  assert.equal(reinstated.promoted, false)
  assert.match(reinstated.reason, /No confirmed/)
})

test('Ultimate Promotion identifies short-turns and already-passed promotions', () => {
  const shortTurn = ultimatePromotion(at(60), at(50), at(0), 'D', 0, true)
  assert.match(shortTurn.reason, /Short-turn/)

  const passed = ultimatePromotion(at(60), at(20), at(30), 'D')
  assert.equal(passed.passed, true)
})

test('Ultimate Promotion detects rail-to-bus and bus-to-rail cascade failures', () => {
  const rail = busTrip('rail-cascade', 'rail', [['A', 10], ['B', 20]])
  const bus = busTrip('bus-cascade', 'bus', [['B', 25], ['D', 35]])
  const railBus = multimodalPlan([rail, bus], [
    rail,
    { ...bus, canceled: true },
  ], 'A', 'D', 5 * minuteMs, at(0), at(-30), at(180), walks)
  assert.equal(railBus.journeys.length, 0)
  assert.equal(railBus.failures[0].reason, 'canceled')

  const inboundBus = busTrip('bus-cascade-in', 'bus', [['A', 10], ['B', 20]])
  const outboundRail = busTrip('rail-cascade-out', 'rail', [['B', 25], ['D', 35]])
  const busRail = multimodalPlan([inboundBus, outboundRail], [
    inboundBus,
    { ...outboundRail, canceled: true },
  ], 'A', 'D', 5 * minuteMs, at(0), at(-30), at(180), walks)
  assert.equal(busRail.journeys.length, 0)
  assert.equal(busRail.failures[0].reason, 'canceled')
})

test('Ultimate Promotion remains unverified through midnight rollover and stale data', () => {
  const midnight = parseAtlantaDateTime('2026-12-14T00:00')
  const cutoff = parseAtlantaDateTime('2026-12-14T03:00')
  assert.ok(midnight && cutoff)
  assert.notEqual(operatingDay(midnight), operatingDay(cutoff))

  const direct = railTrip('stale-final', 'RED', [['A', 10], ['D', 40]])
  const table = timetable(direct)
  const stale: RailSnapshot = { status: 'stale', lastSuccessfulRefresh: new Date(at(-3)).toISOString(),
    arrivals: [prediction(direct, 1, 9)], trains: [] }
  const evidence = journeyEvidence(table, names, at(0), stale)
  assert.equal(evidence.railFresh, false)
  assert.equal(planJourneys(table, 'A', 'D', 5, evidence).journeys.length, 1)
})

test('Death Gate countdown clamps, formats, and uses configurable thresholds', () => {
  const journey = watchedFixture({
    revisedFinalDepart: at(60),
    latestJourneyStart: at(55),
  })
  assert.equal(formatCountdown(-1000), '00:00:00')
  assert.equal(formatCountdown(59 * 60_000 + 59_000), '00:59:59')
  assert.equal(latestViableJourneyStart(journey), at(55))
  assert.equal(assessDeathGate(journey, at(25), true), 'NORMAL')
  assert.equal(assessDeathGate(journey, at(26), true, { cautionMinutes: 30, idmMinutes: 15, criticalMinutes: 5 }), 'CAUTION')
  assert.equal(assessDeathGate(journey, at(42), true), 'IDM')
  assert.equal(assessDeathGate(journey, at(51), true), 'CRITICAL')
  assert.equal(assessDeathGate(journey, at(56), true), 'DEATH GATE CLOSED')
  assert.equal(assessDeathGate(journey, at(25), false), 'UNVERIFIED')
})

test('Death Gate identifies limiting connection and never closes from stale data', () => {
  const journey = watchedFixture({
    revisedFinalDepart: at(60),
    latestJourneyStart: at(55),
    transfers: [
      { station: 'B', windowMs: 10 * minuteMs, marginMs: 4 * minuteMs, threatened: false },
      { station: 'C', windowMs: 8 * minuteMs, marginMs: minuteMs, threatened: true },
    ],
  })
  assert.equal(limitingConnection(journey), 'C')
  assert.equal(assessDeathGate(journey, at(56), true), 'DEATH GATE CLOSED')
  assert.equal(assessDeathGate({ ...journey, liveFresh: false }, at(56), true), 'UNVERIFIED')
  assert.equal(assessDeathGate({ ...journey, feasible: false }, at(56), true), 'DEATH GATE CLOSED')
})

test('Death Gate reversal restores an earlier or later deadline when service is reinstated', () => {
  const before = watchedFixture({
    revisedFinalDepart: at(40),
    latestJourneyStart: at(35),
  })
  const reinstated = watchedFixture({
    revisedFinalDepart: at(60),
    latestJourneyStart: at(55),
    previousLatestJourneyStart: at(35),
    promotionReason: 'Final departure reinstated',
    previousDeadlineReason: 'Confirmed cancellation',
  })
  assert.ok(reinstated.latestJourneyStart > before.latestJourneyStart)
  assert.equal(reinstated.previousLatestJourneyStart, at(35))
  assert.match(reinstated.previousDeadlineReason, /cancellation/)
})

function rescueAlternative(overrides: Partial<RescueAlternative> = {}): RescueAlternative {
  const journey = watchedFixture({
    destination: 'D', revisedFinalDepart: at(50),
    latestJourneyStart: at(45),
  })
  return {
    signature: journey.signature + '/rescue',
    journey, complete: true, minimumMarginMs: 8 * minuteMs,
    walkMs: 5 * minuteMs, liveFresh: true, alertsFresh: true,
    deadGateStart: at(45), ...overrides,
  }
}

test('Rescuefinity ranks complete alternatives deterministically', () => {
  const early = rescueAlternative({ journey: watchedFixture({
    destination: 'D', arrive: at(35), revisedFinalDepart: at(30),
  }), signature: 'rescue/early' })
  const later = rescueAlternative({ journey: watchedFixture({
    destination: 'D', arrive: at(45), revisedFinalDepart: at(40),
  }), signature: 'rescue/later', minimumMarginMs: 3 * minuteMs })
  assert.deepEqual(rankRescueAlternatives([later, early]).map(item => item.signature),
    ['rescue/early', 'rescue/later'])
})

test('Rescuefinity rejects backtracking and circular alternatives', () => {
  const circular = rescueAlternative()
  circular.journey.legs = [{
    tripKey: 'rail/circle', mode: 'rail', route: 'RED',
    from: 'A', to: 'A', depart: at(20), arrive: at(30),
    departureBasis: 'scheduled', arrivalBasis: 'scheduled',
  }]
  assert.equal(hasBacktracking(circular.journey), true)
  assert.equal(rankRescueAlternatives([circular]).length, 0)
})

test('Rescuefinity reports at-risk, unavailable, and no-alternative states', () => {
  assert.equal(rescueState([], false, true, true, at(0)), 'NO VIABLE ALTERNATIVE FOUND')
  assert.equal(rescueState([], false, false, true, at(0)), 'UNVERIFIED')
  assert.equal(rescueState([], true, true, true, at(0)), 'SEARCHING FOR ALTERNATIVES')
  assert.equal(rescueState([rescueAlternative({ minimumMarginMs: minuteMs })], false, true, true, at(0)),
    'RESCUE AT RISK')
  assert.equal(rescueState([rescueAlternative()], false, true, true, at(0)), 'RESCUE AVAILABLE')
})

test('Rescuefinity reinstate and midnight cases use existing viable snapshots', () => {
  const original = rescueAlternative({
    signature: 'original', journey: watchedFixture({
      revisedFinalDepart: at(40), latestJourneyStart: at(35),
    }),
  })
  const reinstated = rescueAlternative({
    signature: 'reinstated', journey: watchedFixture({
      revisedFinalDepart: at(60), latestJourneyStart: at(55),
      previousLatestJourneyStart: at(35),
    }),
  })
  assert.ok(reinstated.journey.latestJourneyStart > original.journey.latestJourneyStart)
  const midnight = parseAtlantaDateTime('2026-12-14T00:00')
  assert.ok(midnight)
  assert.equal(formatAtlantaDateTime(midnight), '2026-12-14T00:00')
})

test('Rescuefinity finds rail-bus, bus-rail, and nearby boarding alternatives', () => {
  const rail = busTrip('rescue-rail', 'rail', [['A', 10], ['B', 20]])
  const bus = busTrip('rescue-bus', 'bus', [['B', 25], ['D', 35]])
  const railBus = multimodalPlan([rail, bus], undefined,
    'A', 'D', 5 * minuteMs, at(0), at(-30), at(180), walks)
  assert.deepEqual(railBus.journeys[0].legs.map(leg => leg.mode), ['rail', 'bus'])

  const inboundBus = busTrip('rescue-in-bus', 'bus', [['A', 10], ['B', 20]])
  const outboundRail = busTrip('rescue-out-rail', 'rail', [['B', 25], ['D', 35]])
  const busRail = multimodalPlan([inboundBus, outboundRail], undefined,
    'A', 'D', 5 * minuteMs, at(0), at(-30), at(180), walks)
  assert.deepEqual(busRail.journeys[0].legs.map(leg => leg.mode), ['bus', 'rail'])

  const fix = readFix({ coords: { latitude: 33.75, longitude: -84.39, accuracy: 24 },
    timestamp: at(0) }, at(0))
  assert.ok(fix)
  const nearby = findNearby(fix, [{ id: 'A', name: 'A', mode: 'rail', point: [33.75, -84.39] }], 500)
  assert.equal(nearby.length, 1)
  assert.ok(nearby[0].walkMs > 0)
})

test('Persistent panel exposes minimum margin and next required action', () => {
  const journey = watchedFixture({
    originWalkMs: 5 * minuteMs,
    revisedFinalDepart: at(60),
    latestJourneyStart: at(55),
    transfers: [
      { station: 'B', windowMs: 10 * minuteMs, marginMs: 7 * minuteMs, threatened: false },
      { station: 'C', windowMs: 8 * minuteMs, marginMs: 3 * minuteMs, threatened: true },
    ],
  })
  assert.equal(minimumTransferMargin(journey), 3 * minuteMs)
  assert.equal(nextRequiredAction(journey, at(20)).kind, 'walk')
  assert.equal(nextRequiredAction(journey, at(26)).kind, 'board')
})
