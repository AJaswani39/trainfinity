import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { setTimeout as settle } from 'node:timers/promises'
import { test } from 'node:test'
import express from 'express'
import bindings from 'gtfs-realtime-bindings'
import type { transit_realtime } from 'gtfs-realtime-bindings'
import { alertStatus, exactAlertCall } from '../../shared/alerts.ts'
import type { AlertSnapshot, RailAlert } from '../../shared/alerts.ts'
import type { RailSnapshot } from '../../shared/rail.ts'
import type { RailTripIndex } from '../../shared/railTrips.ts'
import { stationKey } from '../../shared/stationNames.ts'
import { HistoryDatabase } from '../history/database.ts'
import { installAlertRoutes, findConflicts } from './service.ts'
import { parseGtfsAlerts, parseGtfsTrips, parseWebsiteAlerts } from './sources.ts'
import { tripCalls, websiteCancellation } from './trips.ts'

const rt = bindings.transit_realtime
const date = '20261212'
const index = JSON.parse(readFileSync(new URL('../../src/data/martaAlertIndex.json', import.meta.url), 'utf8')) as RailTripIndex
const identifiers = Object.keys(index.trips)
const trip = identifiers.find(id => tripCalls(id, date, 'cancellation').length > 3)!
const calls = tripCalls(trip, date, 'cancellation')
const call = calls[0]
const now = call.scheduledDeparture - 180_000
const payload = (entities: transit_realtime.IFeedEntity[], timestamp = now) => rt.FeedMessage.encode({
  header: { gtfsRealtimeVersion: '2.0', timestamp: Math.floor(timestamp / 1000) },
  entity: entities,
}).finish()
const cancellationEntity = { id: 'test-cancel', tripUpdate: {
  trip: { tripId: call.tripId, startDate: date, scheduleRelationship: rt.TripDescriptor.ScheduleRelationship.CANCELED },
} }
const cancelled = parseGtfsTrips(payload([cancellationEntity]), now)[0]
const fixture = (body: string) => `<div class="mini-service-updates__item">
  <span class="mini-service-updates__trigger-label--train"></span><ul><li class="mini-service-updates__alert">
  <div class="mini-service-updates__alert-description">${body}</div>
  <div class="mini-service-updates__alert-description">Expire at: 12/12/2026 06:00 AM</div>
  </li></ul></div>`

test('preserves an official upcoming closure and refuses undated text cancellation matches', () => {
  const closure = parseWebsiteAlerts(fixture('On Sunday, Dec. 13 from 9 a.m. to 12:00 p.m., no trains will service Lindbergh Center. Bus shuttle service will be provided at Arts Center, Lindbergh Center and Lenox. For more information, visit itsmarta.com/railsuspensiondec13.'), now)[0]
  assert.equal(closure.category, 'station closure')
  assert.deepEqual(closure.stations, ['LINDBERGH CENTER'])
  assert.deepEqual(closure.lines, ['GOLD', 'RED'])
  assert.equal(closure.periods[0].start, Date.parse('2026-12-13T14:00:00Z'))
  assert.equal(closure.periods[0].end, Date.parse('2026-12-13T17:00:00Z'))
  assert.equal(alertStatus(closure, now), 'upcoming')
  assert.equal(alertStatus(closure, closure.periods[0].start!), 'active')
  assert.equal(alertStatus(closure, closure.periods[0].end!), 'expired')
  assert.equal(closure.sourceId, null)
  assert.equal(parseWebsiteAlerts(fixture('Gold Line: The 2:41 p.m., southbound departure from Doraville was cancelled.'), now)[0].calls.length, 0)
  assert.throws(() => parseWebsiteAlerts('<html>Maintenance</html>', now))
})

test('matches dated GTFS cancellations and skipped stops, leaving broad suspensions unconfirmed', () => {
  assert.equal(cancelled.category, 'cancellation')
  assert.ok(cancelled.calls.length > 0)
  assert.equal(exactAlertCall(cancelled, call.station, { ...call, scheduledArrival: call.scheduledArrival ?? undefined }, stationKey)?.tripId, call.tripId)
  assert.equal(exactAlertCall(cancelled, call.station, { ...call, scheduledArrival: call.scheduledArrival ?? undefined,
    scheduledDeparture: call.scheduledDeparture + 60_000 }, stationKey), undefined)
  assert.equal(exactAlertCall({ ...cancelled, calls: [call, { ...call, tripId: 'ambiguous' }] }, call.station,
    { ...call, scheduledArrival: call.scheduledArrival ?? undefined }, stationKey), undefined)
  const { NO_SERVICE } = rt.Alert.Effect
  const routeId = Object.keys(index.routes)[0]
  const encoded = payload([{ id: 'line', alert: { effect: NO_SERVICE, informedEntity: [{ routeId }] } },
    { id: 'trip', alert: { effect: NO_SERVICE, informedEntity: [{ trip: { tripId: call.tripId, startDate: date } }] } }])
  const [line, trip] = parseGtfsAlerts(encoded, now)
  assert.equal(line.calls.length, 0)
  assert.equal(line.severity, 'severe')
  assert.ok(trip.calls.length)
  assert.throws(() => parseGtfsAlerts(payload([], now - 1_000_000), now))
  const skipped = parseGtfsTrips(payload([{ id: 'skip', tripUpdate: {
    trip: { tripId: call.tripId, startDate: date },
    stopTimeUpdate: [{ stopSequence: 1, scheduleRelationship: rt.TripUpdate.StopTimeUpdate.ScheduleRelationship.SKIPPED }],
  } }]), now)[0]
  assert.equal(skipped.category, 'skipped stop')
  assert.equal(skipped.calls.length, 1)
  assert.ok(skipped.calls.every(row => row.kind === 'skipped stop'))
  const knownTextCall = websiteCancellation(call.station, call.line, call.direction, call.scheduledDeparture)
  assert.ok(knownTextCall.length)
})

test('detects a unique prediction conflict and records alert lifecycle under retention', () => {
  const estimated = (call.scheduledArrival ?? call.scheduledDeparture) + 30_000
  const rail: RailSnapshot = { status: 'connected', lastSuccessfulRefresh: new Date(now).toISOString(), trains: [],
    arrivals: [{ id: 'live', station: call.station, line: call.line, direction: call.direction, destination: call.destination,
      trainId: 'test', observedAt: now, arrivalAt: estimated, realtime: true, delaySeconds: 30 }] }
  const conflicts = findConflicts([cancelled], rail, now)
  assert.equal(conflicts.length, 1)
  assert.equal(findConflicts([cancelled], { ...rail, status: 'stale' }, now).length, 0)
  const db = new HistoryDatabase({ path: ':memory:', retentionDays: 30, gapAfter: 90_000 })
  try {
    db.recordAlerts(now, { 'GTFS trip updates': [cancelled] })
    db.recordAlerts(now + 1, { 'GTFS trip updates': [cancelled, { ...cancelled, id: 'overlap' }] })
    db.recordAlertConflicts(now + 2, conflicts)
    db.recordAlertConflicts(now + 3, conflicts)
    db.recordAlerts(now + 4, { 'GTFS trip updates': [{ ...cancelled, title: 'Changed' }] })
    db.recordAlerts(now + 5, {})
    assert.equal(db.history({}, 100).events.filter(event => event.kind === 'Alert withdrawn').length, 0)
    db.recordAlerts(now + 6, { 'GTFS trip updates': [] })
    assert.equal(db.history({}, 100).events.filter(event => event.kind === 'Alert withdrawn').length, 1)
    db.recordAlerts(now + 7, { 'GTFS trip updates': null })
    db.recordAlerts(now + 8, { 'GTFS trip updates': [] })
    const rows = db.history({}, 100).events
    assert.equal(rows.filter(event => event.kind === 'Confirmed cancellation').length, 3 * cancelled.calls.length,
      'the original notice, overlapping notice and modified version each retain their cancellation evidence')
    assert.equal(rows.filter(event => event.kind === 'Prediction-alert conflict').length, 1)
    assert.equal(rows.filter(event => event.kind === 'Alert modified').length, 1)
    assert.equal(rows.filter(event => event.kind === 'Alert withdrawn').length, 1)
    assert.ok(db.history({ station: call.station, line: call.line }, 30).events.some(event => event.alert))
    db.start(now + 31 * 86_400_000)
    assert.equal(db.stats().events, 0)
  } finally { db.close() }
})

test('retains cached alerts on source failure without claiming a clear feed', async () => {
  const app = express()
  let failed = false
  const alert: RailAlert = { ...cancelled, source: 'MARTA website', periods: [] }
  installAlertRoutes(app, 100, () => undefined, undefined, {
    'MARTA website': async () => { if (failed) throw Error('fixture unavailable'); return [alert] },
    'GTFS alerts': async () => [],
    'GTFS trip updates': async () => [],
  })
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const get = async () => (await (await fetch('http://127.0.0.1:' + address.port + '/api/alerts')).json()) as AlertSnapshot
    const good = await get()
    failed = true
    await settle(140)
    const stale = await get()
    assert.deepEqual(stale.alerts, good.alerts)
    assert.equal(stale.sources['MARTA website'].fresh, false)
    assert.equal(stale.sources['GTFS alerts'].fresh, true)
  } finally { server.close() }
})
