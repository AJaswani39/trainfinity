import { BusFinalSchedule, finalBusChanges } from './history/busPromotions.ts'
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

test('calendar-inactive advance cancellations are explained once and remain excluded from final-service changes', t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-31T16:00:00Z') })
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-bus-calendar-warning-'))
  const path = join(directory, 'bus.sqlite')
  const history = new BusHistory(path, 30)
  try {
    const timetable = new BusTimetable()
    const update = { tripId: '12384379', routeId: '30130', serviceDate: '20270101',
      observedAt: Date.now(), canceled: true, calls: [] }
    const [inactive] = timetable.historyUpdates([update])
    assert.equal(inactive.scheduledCalls.length, 0)
    const metadata = timetable.describeHistoryTrip(inactive)
    assert.equal(metadata.reasonCode, 'service-date-inactive')
    assert.match(metadata.reason!, /2027-01-01/)
    assert.equal(metadata.direction, 'Unknown')
    const [active] = timetable.historyUpdates([{ ...update, serviceDate: '20261231' }])
    assert.ok(active.scheduledCalls.length > 0)
    assert.equal(timetable.describeHistoryTrip(active).basis, 'matched-timetable')
    history.record(Date.now(), [], [inactive])
    const archive = new BusReportArchive(path)
    const scheduleBuild = t.mock.method(BusTimetable.prototype, 'promotionSchedule')
    const report = archive.promotions({ latestServiceDay: true })
    assert.equal(scheduleBuild.mock.callCount(), 0, 'inactive cancellations never build a full-day schedule')
    scheduleBuild.mock.restore()
    assert.equal(report.scope.from, '2027-01-01', 'latest selection still uses the newest archived service date')
    assert.equal(report.summary.totalPromotions, 0)
    assert.equal(report.warnings.filter(warning => warning.code === 'bus-service-date-inactive').length, 1)
    assert.match(report.warnings.find(warning => warning.code === 'bus-service-date-inactive')!.message, /not scheduled to operate.*2027-01-01/)
    assert.ok(report.warnings.some(warning => warning.code === 'future-bus-service-date' && warning.severity === 'info'))
    assert.ok(!report.warnings.some(warning => ['bus-direction-unmatched', 'unverified-bus-cancellation'].includes(warning.code)))
    const cancellations = archive.cancellations({ latestServiceDay: true })
    assert.equal(cancellations.records.length, 1, 'feed cancellation remains available in the archive')
    assert.equal(cancellations.records[0].direction, 'Unknown')
    t.mock.timers.setTime(Date.parse('2027-01-01T16:00:00Z'))
    assert.ok(!archive.cancellations({ latestServiceDay: true }).warnings.some(warning => warning.code === 'future-bus-service-date'))
  } finally {
    history.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('bus promotions skip full schedules for empty days, non-canceled trips and unmatched cancellations', t => {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-bus-promotion-skip-'))
  const path = join(directory, 'bus.sqlite')
  const history = new BusHistory(path, 30)
  try {
    const timetable = new BusTimetable()
    const [active] = timetable.historyUpdates([{ tripId: '12384379', routeId: '30130', serviceDate: '20261231',
      observedAt: base, canceled: false, calls: [] }])
    assert.equal(timetable.describeHistoryTrip(active).basis, 'matched-timetable')
    const scheduleBuild = t.mock.method(BusTimetable.prototype, 'promotionSchedule')
    const archive = new BusReportArchive(path)
    const empty = archive.promotions({ from: '2026-12-31', to: '2026-12-31' })
    assert.equal(empty.summary.totalPromotions, 0)
    history.record(base, [], [active, { ...active, tripId: 'missing-trip', canceled: true, scheduledCalls: [] }])
    const report = archive.promotions({ from: '2026-12-31', to: '2026-12-31' })
    assert.equal(scheduleBuild.mock.callCount(), 0)
    assert.equal(report.summary.totalPromotions, 0)
    assert.equal(report.observationCoverage.sampleSize, 2)
    assert.ok(report.warnings.some(warning => warning.code === 'bus-direction-unmatched'))
    assert.ok(report.warnings.some(warning => warning.code === 'unverified-bus-cancellation' && warning.message.includes('missing-trip')))
    assert.ok(report.warnings.some(warning => warning.code === 'no-bus-promotion-data'))
  } finally {
    history.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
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

test('bus reports share published finals without caching cancellation evidence or corrected archive schedules', t => {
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
    const scheduleBuild = t.mock.method(BusTimetable.prototype, 'promotionSchedule')
    const report = archive.promotions({ from: serviceDate, to: serviceDate })
    assert.ok(report.records.length > 0)
    assert.ok(report.records.every(record => record.departureDeadlineChangeMs < 0 && record.destination !== 'Unknown' && record.direction.startsWith('Toward ') && !record.shortTurn))
    assert.ok(report.records.some(record => record.originalScheduledDeparture === candidate.departure))
    archive.cancellations({ from: serviceDate, to: serviceDate })
    archive.prediction({ from: serviceDate, to: serviceDate })
    archive.reliability({ from: serviceDate, to: serviceDate })
    assert.equal(scheduleBuild.mock.callCount(), 1, 'all four reports share one published service day')
    history.record(update.observedAt + 1, [], [{ ...matched, observedAt: update.observedAt + 1, canceled: false,
      calls: [{ sequence: 1, stopId: candidate.stopId, skipped: true, noData: false, arrival: null, departure: null, arrivalDelay: null, departureDelay: null }] }])
    assert.equal(archive.promotions({ from: serviceDate, to: serviceDate }).records.length, 0)
    history.record(update.observedAt + 2, [], [{ ...matched, tripId: 'unmatched', observedAt: update.observedAt + 2 }])
    const unverified = archive.promotions({ from: serviceDate, to: serviceDate })
    assert.equal(unverified.records.length, 0)
    assert.ok(unverified.warnings.some(warning => warning.code === 'unverified-bus-cancellation'))
    history.record(update.observedAt + 3, [], [{ ...matched, observedAt: update.observedAt + 3 }])
    assert.ok(archive.promotions({ from: serviceDate, to: serviceDate }).records.length > 0, 'a new cancellation is evaluated against the cached schedule')
    history.record(update.observedAt + 4, [], [{ ...matched, observedAt: update.observedAt + 4,
      scheduledCalls: matched.scheduledCalls.map(call => ({ ...call, departure: call.departure === null ? null : call.departure + 1000 })) }])
    const corrected = archive.promotions({ from: serviceDate, to: serviceDate })
    assert.equal(corrected.records.length, 0, 'a changed archived schedule is verified again')
    assert.ok(corrected.warnings.some(warning => warning.code === 'unverified-bus-cancellation'))
    assert.equal(scheduleBuild.mock.callCount(), 1)
  } finally {
    history.close()
    rmSync(directory, { recursive: true, force: true })
  }
})

test('published final schedules retain one day and do not cache oversized days', t => {
  const call = { tripId: 'trip', routeId: 'route', destination: 'Terminal', direction: 'Toward Terminal', stopId: 'stop', departure: 1 }
  let opportunities = 1
  const build = t.mock.method(BusTimetable.prototype, 'promotionSchedule', () => Array.from({ length: opportunities }, () => call))
  const archive = new BusReportArchive(':memory:') as unknown as { publishedFinals(date: string): BusFinalSchedule }
  const first = archive.publishedFinals('2026-12-12')
  assert.equal(archive.publishedFinals('2026-12-12'), first)
  archive.publishedFinals('2026-12-13')
  assert.notEqual(archive.publishedFinals('2026-12-12'), first, 'switching dates evicts the previous day')
  assert.equal(build.mock.callCount(), 3)
  opportunities = 400_001
  const oversized = archive.publishedFinals('2026-12-14')
  assert.notEqual(archive.publishedFinals('2026-12-14'), oversized, 'oversized days remain usable but are not retained')
  assert.equal(build.mock.callCount(), 5)
})

test('reused published groups recompute changes for each cancellation set without mutating the timetable', () => {
  const call = (tripId: string, departure: number) => ({ tripId, departure, routeId: 'R', destination: 'Terminal', direction: 'Toward Terminal', stopId: 'A' })
  const schedule = [call('morning', 10), call('early', 20), call('last', 25), call('tie', 25)]
  const before = structuredClone(schedule)
  const published = new BusFinalSchedule(schedule)
  for (const ids of [['last', 'tie'], ['last'], ['early', 'last', 'tie'], [], ['last', 'tie']]) {
    const canceled = new Set(ids)
    assert.deepEqual(published.changes(canceled), finalBusChanges(schedule, canceled))
  }
  assert.deepEqual(schedule, before)
})


test('published bus finals respect boarding stop, destination, route, ties and overnight service independently of collected trips', () => {
  const call = (tripId: string, departure: number, stopId = 'A', destination = 'Terminal', routeId = 'R') =>
    ({ tripId, departure, stopId, destination, routeId, direction: 'Toward ' + destination })
  const schedule = [call('midday', 12), call('last', 25), call('tie', 25), call('branch', 13, 'B'),
    call('other-destination', 11, 'A', 'Other'), call('other-route', 10, 'A', 'Terminal', 'Other')]
  const published = new BusFinalSchedule(schedule)
  const trip = (tripId: string) => ({ tripId, routeId: schedule.find(call => call.tripId === tripId)!.routeId,
    scheduledCalls: schedule.filter(call => call.tripId === tripId).map(call => ({ stopId: call.stopId, departure: call.departure })) })
  assert.equal(published.isFinalTrip(trip('midday')), false)
  for (const id of ['last', 'tie', 'branch', 'other-destination', 'other-route']) assert.equal(published.isFinalTrip(trip(id)), true, id)
  assert.equal(published.isFinalTrip(trip('branch'), stop => stop === 'A'), false)
  assert.equal(published.isFinalTrip({ ...trip('last'), routeId: 'wrong' }), false)
  assert.equal(published.isFinalTrip({ ...trip('last'), scheduledCalls: [{ stopId: 'A', departure: 24 }] }), false)
  assert.equal(published.isFinalTrip({ tripId: 'unknown', routeId: 'R', scheduledCalls: [] }), false)
  assert.deepEqual(finalBusChanges(schedule, new Set(['last'])), [])
})

test('a canceled latest-collected bus is not a final trip when later published service was never collected; evidence availability is independent of changes', () => {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-bus-final-classification-'))
  const path = join(directory, 'history.sqlite')
  const history = new BusHistory(path, 30)
  try {
    const timetable = new BusTimetable()
    const serviceDate = '2026-12-12'
    const start = serviceDayStart(Date.parse(serviceDate + 'T00:00:00Z'))
    const schedule = timetable.promotionSchedule(serviceDate)
    const published = new BusFinalSchedule(schedule)
    const candidates = new Map<string, typeof schedule>()
    for (const call of schedule) {
      const calls = candidates.get(call.tripId) ?? []
      calls.push(call); candidates.set(call.tripId, calls)
    }
    const early = [...candidates.values()].find(calls => !published.isFinalTrip({ tripId: calls[0].tripId,
      routeId: calls[0].routeId, scheduledCalls: calls.map(call => ({ stopId: call.stopId, departure: call.departure })) }))![0]
    assert.ok(early)
    const update: BusTripUpdate = { tripId: early.tripId, routeId: early.routeId, serviceDate: '20261212',
      observedAt: start + 3600_000, canceled: true, calls: [] }
    const [matched] = timetable.historyUpdates([update])
    history.record(update.observedAt, [], [matched])
    const archive = new BusReportArchive(path)
    const params = { from: serviceDate, to: serviceDate }
    const cancellations = archive.cancellations(params)
    assert.equal(cancellations.summary.confirmed, 1)
    assert.equal(cancellations.summary.finalTrip, 0)
    assert.equal(cancellations.finalTrips.length, 0)
    assert.equal(cancellations.byRoute[0].finalTrip, 0)
    assert.equal(archive.cancellations({ ...params, station: early.stopId }).summary.finalTrip, 0)
    assert.equal(archive.prediction({ ...params, finalTripsOnly: true }).finalTripPredictions.originalFinalDepartures, 0)
    const unchanged = archive.promotions(params)
    assert.equal(unchanged.summary.totalPromotions, 0)
    assert.deepEqual(unchanged.observationCoverage, { totalServiceDays: 1, daysWithPromotions: 0,
      daysWithObservations: 1, sampleSize: 1, completeness: 1 })
    const range = archive.promotions({ from: serviceDate, to: '2026-12-13' })
    assert.equal(range.observationCoverage.completeness, 0.5)
    assert.equal(range.observationCoverage.daysWithObservations, 1)
    assert.equal(archive.promotions({ from: '2026-12-13', to: '2026-12-13' }).observationCoverage.sampleSize, 0)
    const final = [...candidates.values()].find(calls => calls[0].routeId === early.routeId
      && finalBusChanges(schedule, new Set([calls[0].tripId])).length > 0)![0]
    assert.ok(final)
    const [finalMatched] = timetable.historyUpdates([{ ...update, tripId: final.tripId }])
    history.record(update.observedAt, [], [finalMatched])
    const changed = archive.cancellations(params)
    assert.equal(changed.summary.confirmed, 2)
    assert.equal(changed.summary.finalTrip, 1)
    assert.equal(changed.finalTrips[0].tripId, final.tripId)
    assert.ok(archive.promotions(params).records.length > 0)
    assert.equal(archive.prediction(params).finalTripPredictions.originalFinalDepartures, 1)
    // A historical schedule mismatch remains a cancellation, but cannot prove a published final trip.
    const [unmatched] = timetable.historyUpdates([{ ...update, tripId: 'unknown-final', observedAt: update.observedAt + 1 }])
    history.record(update.observedAt + 1, [], [unmatched])
    assert.equal(archive.cancellations(params).summary.confirmed, 3)
    assert.equal(archive.cancellations(params).summary.finalTrip, 1)
  } finally {
    history.close()
    rmSync(directory, { recursive: true, force: true })
  }
})


test('bus reports reuse one saved schedule across updates without losing latest evidence or grouped prediction statistics', () => {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-bus-report-schedule-'))
  const path = join(directory, 'history.sqlite')
  const history = new BusHistory(path, 30)
  try {
    const scheduledCalls = [1, 2].map(sequence => ({ sequence, stopId: 'qa-stop-' + sequence,
      arrival: base + sequence * 60_000, departure: base + sequence * 60_000 }))
    const update = (observedAt: number, delay: number) => ({ tripId: 'qa-trip', routeId: 'qa-route', serviceDate: '20261212',
      observedAt, canceled: false, scheduledCalls, calls: scheduledCalls.map(call => ({ sequence: call.sequence, stopId: call.stopId,
        arrival: null, departure: call.departure + delay * 1000, arrivalDelay: null, departureDelay: delay, noData: false, skipped: false })) })
    history.record(base, [], [update(base, 300)])
    history.record(base + 1000, [], [update(base + 1000, 60)])
    const archive = new BusReportArchive(path)
    const params = { from: '2026-12-12', to: '2026-12-12' }
    const report = archive.delay(params)
    assert.equal(report.summary.predicted.sampleSize, 2)
    assert.equal(report.summary.predicted.median, 60)
    assert.equal(report.byLine[0].predicted.sampleSize, 2)
    assert.equal(report.byStation.length, 2)
    assert.ok(report.byStation.every(group => group.predicted.sampleSize === 1 && group.predicted.min === 60 && group.predicted.max === 60))
    assert.equal(report.lastCollectedAt, base + 1000)
    assert.equal(archive.promotions(params).observationCoverage.sampleSize, 2)
    const changed = update(base + 2000, 120)
    changed.scheduledCalls = scheduledCalls.map(call => ({ ...call, arrival: call.arrival + 30_000, departure: call.departure + 30_000 }))
    history.record(base + 2000, [], [changed])
    // A later saved timetable correction must be re-read, not hidden by a process-local cache.
    assert.equal(archive.delay(params).summary.predicted.median, 90)
    assert.equal(archive.promotions(params).observationCoverage.sampleSize, 3)
  } finally { history.close(); rmSync(directory, { recursive: true, force: true }) }
})


test('bus history metadata requires matching trip, route, active day and complete saved stop times', () => {
  const timetable = new BusTimetable()
  const serviceDate = '20261212'
  const call = timetable.promotionSchedule('2026-12-12')[0]
  const [matched] = timetable.historyUpdates([{ tripId: call.tripId, routeId: call.routeId, serviceDate, observedAt: base, canceled: true, calls: [] }])
  const metadata = timetable.describeHistoryTrip(matched)
  assert.equal(metadata.basis, 'matched-timetable')
  assert.ok(metadata.direction.startsWith('Toward '))
  assert.notEqual(metadata.destination, 'Unknown')
  assert.deepEqual(timetable.describeHistoryTrip({ ...matched, serviceDate: '2026-12-12' }), metadata)
  for (const invalid of [
    { ...matched, tripId: 'missing-trip' }, { ...matched, routeId: 'wrong-route' }, { ...matched, serviceDate: '19000101' },
    { ...matched, scheduledCalls: [] }, { ...matched, scheduledCalls: matched.scheduledCalls.slice(1) },
    { ...matched, scheduledCalls: matched.scheduledCalls.map((row, index) => index ? row : { ...row, departure: (row.departure ?? 0) + 1000 }) },
  ]) {
    const result = timetable.describeHistoryTrip(invalid)
    assert.equal(result.basis, 'unavailable')
    assert.equal(result.direction, 'Unknown')
    assert.ok(result.reason)
  }
})

test('bus cancellation sequences separate opposite directions and resolve stop names without rewriting archived evidence', () => {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-bus-direction-'))
  const path = join(directory, 'history.sqlite')
  const history = new BusHistory(path, 30)
  try {
    const timetable = new BusTimetable()
    const day = '2026-12-12'
    const routeId = Object.entries(timetable.catalog.routes).find(([, route]) => route[1] === 'Battle Creek Road')![0]
    const schedule = timetable.promotionSchedule(day).filter(call => call.routeId === routeId)
    const directions = new Map<string, Set<string>>()
    for (const call of schedule) {
      const trips = directions.get(call.direction) ?? new Set<string>()
      trips.add(call.tripId); directions.set(call.direction, trips)
    }
    assert.equal(directions.size, 2)
    const selected = [...directions].flatMap(([direction, ids]) => [...ids].slice(0, 2).map(tripId => ({ tripId, direction })))
    assert.equal(selected.length, 4)
    const matched = timetable.historyUpdates(selected.map(({ tripId }, index) => ({ tripId, routeId, serviceDate: '20261212',
      observedAt: base + index * 1000, canceled: true, calls: [] })))
    history.record(base + 4000, [], matched)
    const archive = new BusReportArchive(path)
    const params = { from: day, to: day }
    const report = archive.cancellations(params)
    assert.equal(report.summary.confirmed, 4)
    assert.equal(report.consecutiveSequences.length, 2)
    assert.ok(report.consecutiveSequences.every(sequence => sequence.trips === 2 && sequence.direction.startsWith('Toward ')))
    assert.ok(report.records.every(record => record.directionBasis === 'matched-timetable' && record.destination !== 'Unknown'))
    assert.equal(report.byDirection.length, 2)
    for (const direction of directions.keys()) {
      const filtered = archive.cancellations({ ...params, direction })
      assert.equal(filtered.records.length, 2)
      assert.ok(filtered.records.every(record => record.direction === direction))
      assert.equal(filtered.scope.direction, direction)
    }
    const connections = archive.reliability(params)
    assert.ok(connections.summary.totalConnectionsAnalyzed > 0)
    const directedConnections = [...directions.keys()].map(direction => archive.reliability({ ...params, direction }))
    assert.equal(directedConnections.reduce((sum, report) => sum + report.summary.totalConnectionsAnalyzed, 0), connections.summary.totalConnectionsAnalyzed)
    assert.ok(directedConnections.every(report => report.scope.direction?.startsWith('Toward ')))
    // A real skipped boarding stop is displayed by name, while the ID remains available for identity/filtering.
    const trip = matched[0]
    const stop = trip.scheduledCalls.find(call => call.departure !== null && timetable.catalog.stops[call.stopId])!
    const skip = { ...trip, observedAt: base + 5000, canceled: false,
      calls: [{ sequence: stop.sequence, stopId: stop.stopId, skipped: true, noData: false, arrival: null, departure: null, arrivalDelay: null, departureDelay: null }] }
    history.record(base + 5000, [], [skip])
    const record = archive.cancellations(params).records.find(record => record.tripId === trip.tripId)!
    assert.equal(record.station, timetable.catalog.stops[stop.stopId][0])
    assert.equal(record.stationId, stop.stopId)
    assert.equal(record.direction, selected[0].direction)
    // Unknown trips remain individually visible and are not pooled into a made-up direction sequence.
    history.record(base + 6000, [], ['missing-a', 'missing-b'].map(tripId => ({ ...matched[1], tripId, observedAt: base + 6000 })))
    const withUnknown = archive.cancellations(params)
    assert.equal(withUnknown.records.filter(record => record.direction === 'Unknown').length, 2)
    assert.ok(withUnknown.warnings.some(warning => warning.code === 'bus-direction-unmatched'))
    assert.equal(withUnknown.consecutiveSequences.some(sequence => sequence.direction === 'Unknown'), false)
    const raw = new DatabaseSync(path, { readOnly: true })
    try {
      const saved = JSON.parse(String(raw.prepare('SELECT calls FROM trip_schedules WHERE trip_id=?').get(trip.tripId)!.calls))
      assert.ok(saved.some((call: { stopId: string }) => call.stopId === stop.stopId))
    } finally { raw.close() }
  } finally { history.close(); rmSync(directory, { recursive: true, force: true }) }
})


test('bus delay and prediction breakdowns use verified terminal labels and direction scope', () => {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-bus-direction-metrics-'))
  const path = join(directory, 'history.sqlite')
  const history = new BusHistory(path, 30)
  try {
    const timetable = new BusTimetable()
    const routeId = Object.entries(timetable.catalog.routes).find(([, route]) => route[1] === 'Battle Creek Road')![0]
    const day = '2026-12-12'
    const chosen = new Map<string, string>()
    for (const call of timetable.promotionSchedule(day).filter(call => call.routeId === routeId)) if (!chosen.has(call.direction)) chosen.set(call.direction, call.tripId)
    const updates = timetable.historyUpdates([...chosen.values()].map(tripId => ({ tripId, routeId, serviceDate: '20261212',
      observedAt: base, canceled: false, calls: [] }))).map(update => {
      const stop = update.scheduledCalls.find(call => call.departure !== null)!
      return { ...update, observedAt: stop.departure! - 60000, calls: [{ sequence: stop.sequence, stopId: stop.stopId,
        departure: stop.departure! + 30000, arrival: null, departureDelay: 30, arrivalDelay: null, noData: false, skipped: false }] }
    })
    history.record(Math.max(...updates.map(update => update.observedAt)), [], updates)
    const archive = new BusReportArchive(path)
    const params = { from: day, to: day }
    const delay = archive.delay(params)
    const prediction = archive.prediction(params)
    assert.deepEqual(new Set(delay.byDirection.map(group => group.label)), new Set(chosen.keys()))
    assert.deepEqual(new Set(prediction.accuracyByDirection.map(group => group.label)), new Set(chosen.keys()))
    assert.equal(delay.summary.predicted.sampleSize, 2)
    for (const direction of chosen.keys()) {
      assert.deepEqual(archive.delay({ ...params, direction }).byDirection.map(group => group.label), [direction])
      assert.deepEqual(archive.prediction({ ...params, direction }).accuracyByDirection.map(group => group.label), [direction])
    }
  } finally { history.close(); rmSync(directory, { recursive: true, force: true }) }
})
