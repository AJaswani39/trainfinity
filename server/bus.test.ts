import { finalBusChanges } from './history/busPromotions.ts'
import { BusReportArchive } from './history/busReports.ts'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import bindings from 'gtfs-realtime-bindings'
import type { BusCatalog, BusTripUpdate, BusVehicle } from '../shared/bus.ts'
import { atlantaDay, serviceDayStart } from '../shared/atlantaTime.ts'
import { tripRecords, vehicleRecords, websiteBusAlerts, websiteReroutes } from './busFeeds.ts'
import { BusTimetable, timedCalls } from './busTimetable.ts'
import type { TransitTrip } from './busTimetable.ts'
import { HistoryDatabase } from './history/database.ts'
import { BusHistory } from './history/busHistory.ts'
import { BusTrendArchive } from './history/busTrend.ts'
import { inferBusStopPassages } from './history/busStopPassage.ts'
import { parseTrendQuery } from './history/trends.ts'
import { multimodalPlan, stopWalks } from './multimodal.ts'

const { transit_realtime: gtfs } = bindings
const base = Date.parse('2026-12-13T04:55:00Z')
const at = (minutes: number) => base + minutes * 60_000
const catalog: BusCatalog = { routes: { '10': ['1', 'Route One'], '20': ['2', 'Route Two'] }, stops: {} }
const clock = (ms: number) => ms / 1000

test('brackets route stop passages only when one vehicle crosses the stop corridor in order', () => {
  const schedule = ['before', 'middle', 'after'].map((stopId, sequence) => ({
    stopId, sequence, arrival: at(sequence), departure: at(sequence),
  }))
  const stops: BusCatalog['stops'] = {
    before: ['Before', 33.748, -84.39, [], null],
    middle: ['Middle', 33.75, -84.39, [], null],
    after: ['After', 33.752, -84.39, [], null],
  }
  const approach = { vehicleId: 'v', at: at(0.5), latitude: 33.749, longitude: -84.39 }
  const depart = { vehicleId: 'v', at: at(1.5), latitude: 33.751, longitude: -84.39 }
  assert.deepEqual(inferBusStopPassages(schedule, [depart, approach], stops), [{
    stopId: 'middle', scheduledAt: at(1), earliestAt: at(0.5), latestAt: at(1.5),
  }])
  assert.deepEqual(inferBusStopPassages(schedule, [approach, { ...depart, at: at(3) }], stops), [])
  assert.deepEqual(inferBusStopPassages(schedule, [approach, { ...depart, vehicleId: 'other' }], stops), [])
  assert.deepEqual(inferBusStopPassages(schedule, [approach, { ...depart, longitude: -84.389 }], stops), [])
  assert.deepEqual(inferBusStopPassages(schedule, [
    { ...approach, latitude: depart.latitude }, { ...depart, latitude: approach.latitude },
  ], stops), [])
  assert.deepEqual(inferBusStopPassages(schedule, [
    approach, depart, { ...approach, at: at(2.5) }, { ...depart, at: at(3.5) },
  ], stops), [])
})

test('validates and deduplicates reported vehicle positions and preserves separate public and feed IDs', () => {
  const vehicle = { vehicle: { id: 'internal', label: '1201' }, trip: { routeId: '10', tripId: 'trip', startDate: '20261212' },
    timestamp: clock(at(0)), position: { latitude: 33.76, longitude: -84.39 } }
  const found = vehicleRecords([
    { id: 'first', vehicle }, { id: 'old', vehicle: { ...vehicle, timestamp: clock(at(-1)) } },
    { id: 'stale', vehicle: { ...vehicle, timestamp: clock(at(-6)), vehicle: { id: 'outdated' } } },
    { id: 'rail', vehicle: { ...vehicle, trip: { routeId: 'rail' } } },
    { id: 'invalid', vehicle: { ...vehicle, position: { latitude: NaN, longitude: -84.39 } } },
  ], at(0), catalog)
  assert.equal(found.length, 1)
  assert.equal(found[0].id, 'internal')
  assert.equal(found[0].label, '1201')
  assert.equal(found[0].bearing, null)
})

test('uses dated protobuf trip updates, matches exact stop calls and leaves NO_DATA as a fallback', () => {
  const relationships = gtfs.TripUpdate.StopTimeUpdate.ScheduleRelationship
  const trip = { tripId: 't', routeId: '10', startDate: '20261212' }
  const [update, canceled] = tripRecords([{ id: 'live', tripUpdate: { trip, stopTimeUpdate: [
    { stopSequence: 0, stopId: 'A', departure: { time: clock(at(1)) } },
    { stopSequence: 1, stopId: 'wrong', scheduleRelationship: relationships.SKIPPED },
    { stopSequence: 2, stopId: 'C', scheduleRelationship: relationships.NO_DATA },
    { stopSequence: 3, stopId: 'D', scheduleRelationship: relationships.SKIPPED },
  ] } }, { id: 'cancel', tripUpdate: { trip: { ...trip, tripId: 'another',
    scheduleRelationship: gtfs.TripDescriptor.ScheduleRelationship.CANCELED } } }], at(0), catalog)
  assert.equal(canceled.canceled, true)
  const calls = timedCalls([[0, 'A', 0, 0, 1], [1, 'B', 300, 300, 3], [2, 'C', 600, 600, 3], [3, 'D', 900, 900, 2]], at(0), update)
  assert.equal(calls[0].departure, at(1))
  assert.equal(calls[0].departureBasis, 'prediction')
  assert.equal(calls[1].arrivalBasis, 'delay estimate')
  assert.equal(calls[1].skipped, undefined)
  assert.equal(calls[2].arrivalBasis, 'scheduled')
  assert.equal(calls[3].skipped, true)
})

test('rejects ambiguous and implausible bus stop predictions instead of applying them', () => {
  const calls: [number, string, number, number, number][] = [
    [0, 'A', 0, 0, 1], [1, 'B', 300, 300, 3], [2, 'C', 600, 600, 3],
  ]
  const duplicateSequence: BusTripUpdate = { tripId: 't', routeId: '10', serviceDate: '20261212',
    observedAt: at(0), canceled: false, calls: [
      { sequence: 1, stopId: 'B', skipped: false, noData: false, arrival: at(301), departure: at(301),
        arrivalDelay: null, departureDelay: null },
      { sequence: 1, stopId: 'B', skipped: false, noData: false, arrival: at(302), departure: at(302),
        arrivalDelay: null, departureDelay: null },
    ] }
  const ambiguous = timedCalls(calls, at(0), duplicateSequence)
  assert.equal(ambiguous[1].arrivalBasis, 'scheduled')
  assert.equal(ambiguous[1].departureBasis, 'scheduled')

  const impossible: BusTripUpdate = { tripId: 't', routeId: '10', serviceDate: '20261212',
    observedAt: at(0), canceled: false, calls: [
      { sequence: 1, stopId: 'B', skipped: false, noData: false, arrival: at(180), departure: at(180),
        arrivalDelay: null, departureDelay: null },
    ] }
  const rejected = timedCalls(calls, at(0), impossible)
  assert.equal(rejected[1].arrivalBasis, 'scheduled')
  assert.equal(rejected[1].departure, at(5))
})

test('applies a synthetic bus delay without a stop or sequence match', () => {
  const calls: [number, string, number, number, number][] = [
    [0, 'A', 0, 0, 1], [1, 'B', 300, 300, 3], [2, 'C', 600, 600, 3],
  ]
  const synthetic: BusTripUpdate = { tripId: 't', routeId: '10', serviceDate: '20261212',
    observedAt: at(0), canceled: false, calls: [
      { sequence: null, stopId: null, skipped: false, noData: false, arrival: null, departure: null,
        arrivalDelay: 300, departureDelay: 300 },
    ] }
  const timed = timedCalls(calls, at(0), synthetic)
  assert.equal(timed[0].departure, at(5))
  assert.equal(timed[1].departure, at(10))
  assert.equal(timed[2].departure, at(15))
  assert.equal(timed[0].departureBasis, 'prediction')
})

test('parses empty official listings and date-bounded route advisories without inferring cancellations', () => {
  const empty = `<div class="mini-service-updates__item"><b class="mini-service-updates__trigger-label--bus">Bus Alerts</b>
    <li class="mini-service-updates__alert"><p>No service advisories at this time</p></li></div>`
  assert.deepEqual(websiteBusAlerts(empty, at(0), catalog), [])
  const rows = websiteReroutes(`<ul><li role="tabpanel" aria-labelledby="tab-1">
    <p><b>REROUTE ADVISORY:</b> Routes #1 and #2</p><p>WHEN: December 12, 2026</p><hr>
    <p>REROUTE ADVISORY: Route #999</p></li><li role="tabpanel" aria-labelledby="tab-2"></li></ul>`, catalog)
  assert.equal(rows.length, 1)
  assert.deepEqual(rows[0].routes, ['10', '20'])
  assert.ok(rows[0].endsAt! > base)
  assert.ok(rows[0].startsAt! < base)
})

test('collapses repeated website bus notices and preserves notices with different links', () => {
  const row = (path: string) => `<li class="mini-service-updates__alert">
    <p class="mini-service-updates__alert-description"><a href="/${path}">Route 1 is delayed.</a></p></li>`
  const first = row('route1-advisory')
  const second = row('route1-update')
  const html = (rows: string) => `<div class="mini-service-updates__item">
    <span class="mini-service-updates__trigger-label--bus"></span><ul>${rows}</ul></div>`
  assert.deepEqual(websiteBusAlerts(html(first + first), at(0), catalog), websiteBusAlerts(html(first), at(0), catalog))
  const alerts = websiteBusAlerts(html(first + first + second), at(0), catalog)
  assert.equal(alerts.length, 2)
  assert.equal(new Set(alerts.map(alert => alert.id)).size, 2)
  assert.equal(new Set(alerts.map(alert => alert.url)).size, 2)
})

function trip(key: string, mode: TransitTrip['mode'], calls: [string, number][]): TransitTrip {
  return { key, mode, route: key, destination: calls.at(-1)![0], calls: calls.map(([stop, minute], i) => ({
    stop, pickup: i < calls.length - 1, dropOff: i > 0, arrival: at(minute), departure: at(minute),
    scheduledArrival: at(minute), scheduledDeparture: at(minute), arrivalBasis: 'scheduled', departureBasis: 'scheduled',
  })) }
}

const walks = stopWalks(new Map([
  ['rail-hub', [33.75, -84.38]], ['bus-hub', [33.7509, -84.38]], ['crossing', [33.8, -84.4]],
]))
const train = trip('red', 'rail', [['airport', 0], ['rail-hub', 10]])
const late = trip('later red', 'rail', [['airport', 6], ['rail-hub', 16]])
const bus = trip('bus 1', 'bus', [['bus-hub', 18], ['crossing', 24]])
const last = trip('bus 2', 'bus', [['crossing', 30], ['destination', 42]])

test('finds a rail-to-bus-to-bus itinerary, applies walking and identifies the connection missed by a later train', () => {
  const result = multimodalPlan([train, late, bus, last], undefined,
    'airport', 'destination', 5 * 60_000, at(-1), at(-50), at(160), walks)
  assert.equal(result.journeys.length, 1)
  assert.deepEqual(result.journeys[0].legs.map(leg => leg.tripKey), ['red', 'bus 1', 'bus 2'])
  assert.equal(result.journeys[0].legs[1].walkMs, 150_000)
  assert.equal(result.journeys[0].arrive, at(42))
  assert.equal(result.laterBoardings.length, 2)
  assert.equal(result.failures[0].connection?.route, 'bus 1')
  assert.equal(result.failures[0].deficitMs, 330_000)
})

test('supports bus-to-rail and bus-to-bus journeys through the same search', () => {
  const reverseBus = trip('bus 9', 'bus', [['crossing', 1], ['bus-hub', 5]])
  const reverseTrain = trip('gold', 'rail', [['rail-hub', 15], ['airport', 20]])
  const options = [reverseBus, reverseTrain, bus, last]
  const plan = (origin: string, destination: string) =>
    multimodalPlan(options, undefined, origin, destination, 5 * 60_000, at(-1), at(-50), at(160), walks)
  assert.deepEqual(plan('crossing', 'airport').journeys[0].legs.map(leg => leg.mode), ['bus', 'rail'])
  assert.deepEqual(plan('bus-hub', 'destination').journeys[0].legs.map(leg => leg.mode), ['bus', 'bus'])
})

test('confirmed cancellation, a skipped terminal and a rail delay can each break the final bus journey', () => {
  const scheduled = [train, bus, last]
  const delayed = { ...train, calls: [train.calls[0], { ...train.calls[1], arrival: at(12), arrivalBasis: 'prediction' as const }] }
  const skip = { ...last, calls: [last.calls[0], { ...last.calls[1], skipped: true }] }
  for (const [adjusted, reason, missedRoute] of [
    [[train, bus, { ...last, canceled: true }], 'canceled', 'bus 2'],
    [[train, bus, skip], 'skipped', 'bus 2'],
    [[delayed, bus, last], 'missed', 'bus 1'],
  ] as const) {
    const result = multimodalPlan(scheduled, [...adjusted], 'airport', 'destination', 5 * 60_000, at(-1), at(-50), at(160), walks)
    assert.equal(result.journeys.length, 0)
    assert.equal(result.failures[0].reason, reason)
    assert.equal(result.failures[0].connection?.route, missedRoute)
  }
})

test('materializes published bus trips and respects GTFS service-day rollover', () => {
  const timetable = new BusTimetable()
  const day = atlantaDay(at(0))
  const start = serviceDayStart(day)
  const publicRoute = Object.entries(timetable.catalog.routes).find(([, [route]]) => route === '119')?.[0]
  assert.ok(publicRoute)
  assert.ok(timetable.geometry(publicRoute)?.shapes.length)
  assert.equal(timetable.covered(day), true)
  const samples = [...timetable.trips(day, start + 24 * 3600_000, start + 27 * 3600_000, [])]
  const rollover = samples.find(trip => trip.key.startsWith('bus/20261212/') &&
    trip.calls.some(call => call.departure !== null && call.departure >= start + 24 * 3600_000))
  assert.ok(rollover)
  const [,, tripId] = rollover.key.split('/')
  const update: BusTripUpdate = { tripId, serviceDate: '20261213', routeId: null, canceled: true, observedAt: at(0), calls: [] }
  const [matched] = timetable.historyUpdates([{ ...update, serviceDate: '20261212' }])
  assert.deepEqual(matched.scheduledCalls.map(call => call.departure), rollover.calls.map(call => call.scheduledDeparture))
  assert.equal([...timetable.trips(day, start + 24 * 3600_000, start + 27 * 3600_000, [update])]
    .find(trip => trip.key === rollover.key)?.canceled, undefined)
})

test('archives changed bus evidence and stores a matched timetable once per trip and service date', () => {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-bus-history-'))
  const path = join(directory, 'history.sqlite')
  const history = new BusHistory(path, 1)
  try {
    const update = { tripId: 'trip', serviceDate: '20261212', routeId: '10', observedAt: at(0), canceled: false,
      calls: [], scheduledCalls: [{ sequence: 1, stopId: 'stop', arrival: at(5), departure: at(6) }] }
    history.record(at(0), [], [update])
    history.record(at(1), [], [{ ...update, observedAt: at(1) }])
    history.record(at(2), [], [{ ...update, observedAt: at(2), canceled: true }])
    const read = new DatabaseSync(path, { readOnly: true })
    try {
      const rows = read.prepare('SELECT evidence FROM trip_updates ORDER BY observed_at').all()
      assert.deepEqual(rows.map(row => JSON.parse(String(row.evidence)).canceled), [false, true])
      assert.equal(read.prepare('SELECT count(*) AS n FROM trip_schedules').get()?.n, 1)
      history.record(at(2_880), [], [])
      assert.equal(read.prepare('SELECT count(*) AS n FROM trip_updates').get()?.n, 0)
      assert.equal(read.prepare('SELECT count(*) AS n FROM trip_schedules').get()?.n, 0)
    } finally { read.close() }
  } finally {
    history.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('bus trends use archived predictions and explicit trip and stop statuses without inferring arrivals', () => {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-bus-trends-'))
  const path = join(directory, 'history.sqlite')
  const history = new BusHistory(path, 30)
  try {
    const scheduledCalls = [{ sequence: 1, stopId: '100', departure: at(6), arrival: at(5) }]
    const call = { sequence: 1, stopId: '100', skipped: false, noData: false,
      arrival: null, departure: at(9), arrivalDelay: null, departureDelay: null }
    const sample = { tripId: 'trip', serviceDate: '20261212', routeId: 'test-route', observedAt: at(0),
      canceled: false, scheduledCalls, calls: [call] }
    history.record(at(0), [], [sample])
    history.record(at(1), [], [{ ...sample, observedAt: at(1), calls: [{ ...call, departure: at(10) }] }])
    history.record(at(2), [], [{ ...sample, observedAt: at(2), canceled: true, calls: [] }])
    history.record(at(3), [], [{ ...sample, tripId: 'skip', observedAt: at(3), calls: [{ ...call, skipped: true }] }])
    const parsed = parseTrendQuery({ mode: 'bus', from: '2026-12-12', to: '2026-12-12', station: '100', line: 'TEST-ROUTE' })
    assert.ok(parsed.ok)
    const report = new BusTrendArchive(path).report(parsed.query)
    assert.equal(report.currentCoverage.inferredArrivals, 0)
    assert.equal(report.currentCoverage.comparable, false)
    assert.equal(report.currentCoverage.predictions, 1)
    assert.deepEqual(report.metrics.map(metric => [metric.id, metric.current.value]), [
      ['bus-delay-predicted-median', 4], ['bus-cancellation-count', 1], ['bus-skipped-stop-count', 1],
    ])
    assert.ok(report.metrics.every(metric => metric.previous.value === null))
  } finally {
    history.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('keeps only observed bus positions and applies retention and the bus write budget', () => {
  const options = { path: ':memory:', retentionDays: 1, gapAfter: 90_000 }
  const vehicle: BusVehicle = { id: 'v', label: 'v', routeId: '10', tripId: 'trip', destination: null,
    latitude: 33.75, longitude: -84.39, observedAt: at(0), serviceDate: '20261212', bearing: null }
  const db = new HistoryDatabase(options)
  const capped = new HistoryDatabase({ ...options, storageBudgetBytes: 4096 })
  try {
    db.recordBusPositions(at(0), [vehicle, vehicle])
    db.recordBusPositions(at(1), [{ ...vehicle, observedAt: at(1) }])
    db.recordBusPositions(at(2), [{ ...vehicle, latitude: 33.8, observedAt: at(2) }])
    assert.equal(db.stats().busPositions, 2)
    db.recordBusPositions(at(3000), [])
    assert.equal(db.stats().busPositions, 0)
    capped.recordBusPositions(at(0), [vehicle])
    assert.equal(capped.stats().busPositions, 0)
  } finally { db.close(); capped.close() }
})

test('bus positions are attributed to the 3am Atlanta service date, not the GTFS start date', () => {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-bus-service-date-'))
  const path = join(directory, 'history.sqlite')
  const vehicle: BusVehicle = { id: 'v', label: 'v', routeId: '10', tripId: 'trip', destination: null,
    latitude: 33.75, longitude: -84.39, observedAt: at(0), serviceDate: '20261213', bearing: null }
  const db = new HistoryDatabase({ path, retentionDays: 1, gapAfter: 90_000 })
  try {
    db.recordBusPositions(at(0), [vehicle])
    db.close()
    const raw = new DatabaseSync(path, { readOnly: true })
    try {
      const row = raw.prepare('SELECT service_date FROM bus_positions').get() as { service_date: string } | undefined
      assert.equal(row?.service_date, '2026-12-12')
    } finally { raw.close() }
  } finally { rmSync(directory, { recursive: true, force: true }) }
})

test('bus positions are recorded independently of a rail monitor lease', () => {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-bus-lease-'))
  const path = join(directory, 'history.sqlite')
  const vehicle: BusVehicle = { id: 'v', label: 'v', routeId: '10', tripId: 'trip', destination: null,
    latitude: 33.75, longitude: -84.39, observedAt: at(0), serviceDate: '20261212', bearing: null }
  let db = new HistoryDatabase({ path, retentionDays: 1, gapAfter: 90_000 })
  db.close()
  const raw = new DatabaseSync(path)
  try {
    raw.prepare(`INSERT INTO monitor_state(id,last_attempt,last_success,healthy,owner_pid,lease_until)
      VALUES(1, ?, ?, 1, ?, ?) ON CONFLICT(id) DO UPDATE SET owner_pid=excluded.owner_pid,lease_until=excluded.lease_until`)
      .run(at(-1), at(-1), 999999, at(100))
  } finally { raw.close() }
  db = new HistoryDatabase({ path, retentionDays: 1, gapAfter: 90_000 })
  try {
    db.recordBusPositions(at(0), [vehicle])
    assert.equal(db.stats().busPositions, 1)
  } finally {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('history stats and coverage read the authoritative bus position archive', () => {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-bus-stats-'))
  const path = join(directory, 'history.sqlite')
  const vehicle: BusVehicle = { id: 'v', label: 'v', routeId: '10', tripId: 'trip', destination: null,
    latitude: 33.75, longitude: -84.39, observedAt: at(0), serviceDate: '20261212', bearing: null }
  const history = new HistoryDatabase({ path, retentionDays: 1, gapAfter: 90_000 })
  const archive = new BusHistory(path + '.bus.sqlite', 1)
  try {
    archive.record(at(0), [vehicle], [])
    assert.equal(history.stats().busPositions, 1)
  } finally {
    archive.close()
    history.close()
    rmSync(directory, { recursive: true, force: true })
  }
})


test('final bus comparison excludes midday cancellations, isolates destinations and handles cascading and tied departures', () => {
  const call = (tripId: string, departure: number, destination = 'A', stopId = 'stop') =>
    ({ tripId, departure, routeId: 'route', destination, direction: `Toward ${destination}`, stopId })
  const schedule = [call('morning', 9), call('early', 22), call('final', 23), call('other-way', 24, 'B')]
  assert.deepEqual(finalBusChanges(schedule, new Set(['morning'])), [])
  const [change] = finalBusChanges(schedule, new Set(['final']))
  assert.equal(change.original.tripId, 'final')
  assert.equal(change.revised.tripId, 'early')
  assert.deepEqual(finalBusChanges(schedule, new Set(['morning', 'early', 'final'])), [])
  assert.equal(finalBusChanges(schedule, new Set(['early', 'final']))[0].revised.tripId, 'morning')
  assert.deepEqual(finalBusChanges([...schedule, call('tie', 23)], new Set(['final'])), [])
  assert.equal(finalBusChanges([...schedule, call('branch', 25, 'A', 'different-stop')], new Set(['final']))[0].revised.tripId, 'early')
})

test('bus promotions use full active timetable, retain after-midnight times and exclude unmatched evidence and skipped-only trips', () => {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-final-bus-'))
  const path = join(directory, 'history.sqlite')
  const history = new BusHistory(path, 30)
  try {
    const timetable = new BusTimetable()
    const serviceDate = '2026-12-12'
    const schedule = timetable.promotionSchedule(serviceDate)
    const start = serviceDayStart(Date.parse(serviceDate + 'T00:00:00Z'))
    assert.ok(schedule.some(call => call.departure >= start + 24 * 3600_000))
    const finals = new Map<string, typeof schedule[number]>()
    for (const call of schedule) {
      const key = JSON.stringify([call.routeId, call.direction, call.destination, call.stopId])
      if (!finals.has(key) || finals.get(key)!.departure < call.departure) finals.set(key, call)
    }
    const candidate = [...finals.values()].find(call => finalBusChanges(schedule, new Set([call.tripId])).length > 0)!
    assert.ok(candidate)
    const update: BusTripUpdate = { tripId: candidate.tripId, routeId: candidate.routeId, serviceDate: '20261212',
      observedAt: start + 3600_000, canceled: true, calls: [] }
    const [matched] = timetable.historyUpdates([update])
    history.record(update.observedAt, [], [matched])
    const archive = new BusReportArchive(path)
    const report = archive.promotions({ from: serviceDate, to: serviceDate })
    assert.ok(report.records.length > 0)
    assert.ok(report.records.every(record => record.departureDeadlineChangeMs < 0 && record.destination !== 'Unknown' && record.direction.startsWith('Toward ') && !record.shortTurn))
    assert.ok(report.records.some(record => record.originalScheduledDeparture === candidate.departure))
    history.record(update.observedAt + 1, [], [{ ...matched, observedAt: update.observedAt + 1, canceled: false,
      calls: [{ sequence: 1, stopId: candidate.stopId, skipped: true, noData: false, arrival: null, departure: null, arrivalDelay: null, departureDelay: null }] }])
    assert.equal(archive.promotions({ from: serviceDate, to: serviceDate }).records.length, 0)
    history.record(update.observedAt + 2, [], [{ ...matched, tripId: 'unmatched', observedAt: update.observedAt + 2 }])
    const unverified = archive.promotions({ from: serviceDate, to: serviceDate })
    assert.equal(unverified.records.length, 0)
    assert.ok(unverified.warnings.some(warning => warning.code === 'unverified-bus-cancellation'))
  } finally {
    history.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
