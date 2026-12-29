import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BusCatalog } from '../../shared/bus.ts'
import { buildReturnJourneyRequest, returnJourneyPath, isReturnJourneyForm } from './returnJourneyForm.ts'
import type { ReturnJourneyForm } from './returnJourneyForm.ts'
import { initialDisruptionState } from '../disruptionSimulator.ts'
const names = new Map([['rail-station', 'Rail Station']])
const catalog: BusCatalog = { routes: { internal: ['85', 'Route'] }, stops: {
  'boarding-stop': ['Boarding Stop', 33.7, -84.3, ['internal'], null] as [string, number, number, string[], null],
  'final-stop': ['Final Stop', 33.8, -84.3, ['internal'], null] as [string, number, number, string[], null],
} }
const form: ReturnJourneyForm = { originId: 'rail-station', destinationId: 'final-stop',
  journeyType: 'CONNECTING_BUS', busRoute: 'internal', walkingMinutes: '' }
test('connecting bus request preserves actual station/stop IDs and lets the planner choose transfers', () => {
  const request = buildReturnJourneyRequest(form, names, catalog)
  assert.equal(request.originName, 'Rail Station')
  assert.equal(request.endpointName, 'Final Stop')
  assert.equal(request.originMode, 'rail')
  assert.equal(request.endpointMode, 'bus')
  assert.equal(request.busConnection, undefined)
  const path = returnJourneyPath(request, 7)!
  assert.ok(path.startsWith('/api/bus/journeys?'))
  const params = new URL(path, 'https://example.test').searchParams
  assert.equal(params.get('origin'), 'rail/rail-station')
  assert.equal(params.get('destination'), 'bus/final-stop')
  assert.equal(params.get('buffer'), '7')
  assert.equal(params.has('route'), false, 'route is a stop-search filter, not a fabricated headsign match')
  assert.equal(params.has('direction'), false)
  assert.equal(params.has('mode'), false)
})
test('bus-only sends bus endpoints and a server-enforced bus-only search', () => {
  const request = buildReturnJourneyRequest({ ...form, originId: 'boarding-stop', journeyType: 'BUS_ONLY' }, names, catalog)
  const params = new URL(returnJourneyPath(request, 5)!, 'https://example.test').searchParams
  assert.equal(params.get('mode'), 'bus-only')
  assert.equal(params.get('origin'), 'bus/boarding-stop')
  assert.equal(params.get('destination'), 'bus/final-stop')
  assert.equal(request.originName, 'Boarding Stop')
})
test('rail requests never poll the multimodal endpoint and empty/same-stop bus requests do not poll', () => {
  const rail = buildReturnJourneyRequest({ ...form, journeyType: 'PARKED_CAR' }, names, catalog)
  assert.equal(returnJourneyPath(rail, 5), null)
  const bus = buildReturnJourneyRequest({ ...form, originId: '', journeyType: 'BUS_ONLY' }, names, catalog)
  assert.equal(returnJourneyPath(bus, 5), null)
  assert.equal(returnJourneyPath({ ...bus, originId: 'final-stop' }, 5), null)
})
test('simulation metadata reaches the planning endpoint without a history upload', () => {
  const request = buildReturnJourneyRequest(form, names, catalog)
  const params = new URL(returnJourneyPath(request, 5, { now: 1234, disruptions: initialDisruptionState })!, 'https://example.test').searchParams
  assert.equal(params.get('simulation'), '1')
  assert.equal(params.get('now'), '1234')
  assert.deepEqual(JSON.parse(params.get('disruptionState')!), initialDisruptionState)
})

test('saved planner intent survives JSON serialization and rejects malformed stored data', () => {
  assert.equal(isReturnJourneyForm(JSON.parse(JSON.stringify(form))), true)
  for (const value of [null, [], {}, { ...form, journeyType: 'unknown' }, { ...form, originId: 42 },
    { ...form, destinationId: 'x'.repeat(101) }]) assert.equal(isReturnJourneyForm(value), false)
})
