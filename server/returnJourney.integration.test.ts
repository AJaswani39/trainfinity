import assert from 'node:assert/strict'
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { test } from 'node:test'
import { createApp } from './app.ts'
import type { MultimodalResult } from '../shared/bus.ts'
import { BusTimetable } from './busTimetable.ts'
import { operatingDay } from '../src/journeys/journeyTimetable.ts'
import { atlantaInstant, dayMs } from '../shared/atlantaTime.ts'

test('old clients cannot ingest advisories, skipped stops, synthetic or claimed cancellations', async () => {
  const app = createApp(async () => ({ trains: [], arrivals: [] }), 1000, 30, undefined, undefined, 30000)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const base = 'http://127.0.0.1:' + address.port
    for (const status of ['alert-affected', 'skipped', 'canceled']) {
      const response = await fetch(base + '/api/bus/cancellations', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify([{ id: 'untrusted', status, scheduled: Date.now(), simulated: true }]) })
      assert.equal(response.status, 410)
      assert.deepEqual(await response.json(), { message: 'Client cancellation ingestion has been retired.' })
    }
    for (const mode of ['anything', 'bus-only']) {
      const response = await fetch(base + '/api/bus/journeys?' + new URLSearchParams({ origin: 'rail/1', destination: 'bus/1', mode }))
      assert.equal(response.status, 400)
    }
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())) }
})

test('real bus worker returns full-day bus-only itineraries and the true latest scheduled reference', { timeout: 60000 }, async () => {
  const now = Date.parse('2026-12-12T15:00:00Z')
  const day = operatingDay(now)
  const cutoff = atlantaInstant(day + dayMs, 3 * 3600)!
  const timetable = new BusTimetable()
  const trip = [...timetable.trips(day, now, cutoff, [])].find(trip => trip.calls.length > 3 &&
    trip.calls[0].pickup && trip.calls[0].departure! > now && trip.calls.at(-1)!.dropOff)
  assert.ok(trip)
  const origin = trip.calls[0].stop
  const destination = trip.calls.at(-1)!.stop
  const worker = new Worker(new URL('./busWorker.mjs', import.meta.url), { execArgv: [] })
  try {
    const response = once(worker, 'message')
    worker.postMessage({ id: 1, command: { kind: 'journeys', origin, destination, busOnly: true, buffer: 5,
      evidence: { now, updates: [], predictions: { fresh: true, at: now }, alerts: [] }, busAlertsFresh: true } })
    const [message] = await response as [{ id: number; failed?: boolean; result: MultimodalResult }]
    assert.equal(message.failed, undefined)
    const result = message.result
    assert.equal(result.covered, true)
    assert.equal(result.alertsFresh, true, 'bus-only freshness must not require rail feed evidence')
    assert.ok(result.journeys.length)
    assert.ok(result.journeys.every(journey => journey.legs.every(leg => leg.mode === 'bus')))
    assert.ok(result.journeys.every(journey => journey.legs[0].from === origin && journey.legs.at(-1)!.to === destination))
    assert.ok(result.journeys.some(journey => journey.depart > now + 2 * 3600000), 'search spans beyond the stop-board horizon')
    assert.equal(result.originalScheduledDepart, Math.max(...result.journeys.map(journey => journey.depart)),
      'reverse-scan insertion order must not make the earliest departure the scheduled final')
    assert.equal(result.serviceDate, '2026-12-12')
  } finally { await worker.terminate() }
})
