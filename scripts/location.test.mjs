import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { boardingCutoff, boardingOptions, findNearby, fixLifetime, locationConfidence, locationConfidenceLabel,
  locationError, readFix, shouldRefreshNearby, straightLineMeters } from '../src/location.ts'

const now = 2_000_000
const raw = { coords: { latitude: 33.75387, longitude: -84.39157, accuracy: 24 }, timestamp: now }

test('accepts a recent location, preserving accuracy, and rejects expired or invalid GPS fixes', () => {
  assert.deepEqual(readFix(raw, now), { point: [33.75387, -84.39157], accuracy: 24, timestamp: now })
  assert.equal(readFix(raw, now + fixLifetime), undefined)
  assert.equal(readFix({ ...raw, coords: { ...raw.coords, latitude: 100 } }, now), undefined)
  assert.equal(readFix({ ...raw, coords: { ...raw.coords, accuracy: NaN } }, now), undefined)
  assert.match(locationError({ code: 1 }), /access denied/)
  assert.match(locationError({ code: 'OS-PLUG-GLOC-0003' }), /access denied/)
  assert.match(locationError({ code: 3 }), /timed out/)
  assert.match(locationError({ code: 'OS-PLUG-GLOC-0007' }), /unavailable/)
})

test('finds official rail and bus stops inside the selected radius and honors wheelchair metadata', () => {
  const data = name => JSON.parse(readFileSync(new URL('../src/data/' + name, import.meta.url), 'utf8'))
  const rail = data('martaRail.json').stations.map(station => ({ ...station, mode: 'rail', point: station.position }))
  const bus = Object.entries(data('martaBusCatalog.json').stops).map(([id, stop]) =>
    ({ id, name: stop[0], mode: 'bus', point: [stop[1], stop[2]], wheelchair: stop[5] }))
  const nearby = findNearby(readFix(raw, now), [...rail, ...bus], 500)
  assert.equal(nearby[0].id, '510015')
  assert.equal(nearby[0].meters, 0)
  assert.ok(nearby.some(stop => stop.mode === 'bus'))
  assert.ok(nearby.every(stop => stop.meters <= 500))
  assert.ok(straightLineMeters([33.75, -84.39], [33.76, -84.39]) > 1110)
  const filtered = boardingOptions(nearby, 'rail/510015', true)
  assert.ok(filtered.length)
  assert.ok(filtered.every(stop => stop.wheelchair === 1 && stop.id !== '510015'))
})

test('refreshes nearby results only after a significant move and preserves serving lines and routes', () => {
  const fix = readFix(raw, now)
  const shifted = (delta, accuracy = raw.coords.accuracy) =>
    readFix({ ...raw, coords: { ...raw.coords, latitude: raw.coords.latitude + delta, accuracy } }, now)
  assert.equal(shouldRefreshNearby(undefined, fix), true)
  assert.equal(shouldRefreshNearby(fix, undefined), true)
  assert.equal(shouldRefreshNearby(fix, shifted(0.0002)), false)
  assert.equal(shouldRefreshNearby(fix, shifted(0.001)), true)
  assert.equal(shouldRefreshNearby(fix, shifted(0, 60)), false)
  assert.equal(shouldRefreshNearby(fix, shifted(0, 500)), true)
  const [rail] = findNearby(fix, [{ id: 'r', name: 'Rail', mode: 'rail', point: [raw.coords.latitude, raw.coords.longitude], lines: ['RED', 'GOLD'] }], 500)
  assert.deepEqual(rail.lines, ['RED', 'GOLD'])
  const [bus] = findNearby(fix, [{ id: 'b', name: 'Bus', mode: 'bus', point: [raw.coords.latitude, raw.coords.longitude], routes: ['1', '2'] }], 500)
  assert.deepEqual(bus.routes, ['1', '2'])
})

test('the estimated initial walk can make a final departure unreachable without changing a manual origin', () => {
  const stop = { id: 'test', name: 'Test', mode: 'rail', point: [33.75687, -84.39157] }
  const [nearby] = findNearby(readFix(raw, now), [stop], 500)
  const departure = now + 5 * 60_000
  assert.equal(boardingCutoff(departure), departure)
  assert.ok(boardingCutoff(departure, nearby) <= now)
  const [withApproximateFix] = findNearby(readFix({ ...raw, coords: { ...raw.coords, accuracy: 500 } }, now), [stop], 500)
  assert.ok(withApproximateFix.walkMs > nearby.walkMs)
})

test('reports location confidence without discarding an approximate fix', () => {
  assert.equal(locationConfidence(24), 'high')
  assert.equal(locationConfidence(120), 'medium')
  assert.equal(locationConfidence(500), 'low')
  assert.equal(locationConfidence(-1), 'low')
  assert.match(locationConfidenceLabel(500), /verify nearby boarding stops/)
  assert.ok(findNearby(readFix({ ...raw, coords: { ...raw.coords, accuracy: 500 } }, now),
    [{ id: 'test', name: 'Test', mode: 'rail', point: [raw.coords.latitude, raw.coords.longitude] }], 500).length)
})
