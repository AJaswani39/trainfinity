import assert from 'node:assert/strict'
import { test } from 'node:test'

const ll = (lat, lng) => ({
  lat, lng,
  distanceTo(other) {
    const radians = Math.PI / 180
    const dLat = (other.lat - lat) * radians
    const dLng = (other.lng - lng) * radians
    const a = Math.sin(dLat / 2) ** 2
      + Math.cos(lat * radians) * Math.cos(other.lat * radians) * Math.sin(dLng / 2) ** 2
    return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(a)))
  },
})

class FakeMarker {
  constructor(lat, lng) {
    this.latlng = ll(lat, lng)
    this.element = {
      style: { setProperty() {} },
      setAttribute() {}, removeAttribute() {}, toggleAttribute() {},
    }
  }
  getLatLng() { return this.latlng }
  setLatLng(value) { this.latlng = value; return this }
  getElement() { return this.element }
}

test('Mapfinity viewport filtering, zoom-adaptive clustering, motion pause, diagnostics', async t => {
  const frames = new Map()
  let nextFrame = 0
  const originalRaf = globalThis.requestAnimationFrame
  const originalCancel = globalThis.cancelAnimationFrame
  globalThis.requestAnimationFrame = callback => { frames.set(++nextFrame, callback); return nextFrame }
  globalThis.cancelAnimationFrame = id => { frames.delete(id) }
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document })
  t.after(() => {
    globalThis.requestAnimationFrame = originalRaf
    globalThis.cancelAnimationFrame = originalCancel
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument)
    else Reflect.deleteProperty(globalThis, 'document')
  })

  const { filterViewport } = await import('../src/mapViewport.ts')
  const { busClusterSize, busStopClusterCell, busStopMinZoom, busVehicleClusterCell,
    clusterPointsEqual, latitudeBand } = await import('../src/busMapLayout.ts')
  const { TrainMotion, bindTrainMotionVisibility } = await import('../src/trainMotion.ts')
  const { countLeafletLayers, getMapDiagnosticsSnapshot, recordMapMetrics, recordMarkerUpdate,
    setMapDiagnosticsEnabled } = await import('../src/mapDiagnostics.ts')

  const bounds = { contains: ([lat, lng]) => lat >= 33.7 && lat <= 33.8 && lng >= -84.5 && lng <= -84.3 }
  const trains = [
    { id: 'in', latitude: 33.75, longitude: -84.4 },
    { id: 'out', latitude: 34.5, longitude: -84.4 },
  ]
  assert.deepEqual(filterViewport(trains, train => [train.latitude, train.longitude], bounds)
    .map(train => train.id), ['in'])
  assert.deepEqual(filterViewport(trains, train => [train.latitude, train.longitude], bounds,
    train => train.id === 'out').map(train => train.id), ['in', 'out'],
  'selected offscreen train is preserved')

  assert.ok(busStopClusterCell(14, false) > busStopClusterCell(16, false))
  assert.equal(busStopClusterCell(17, false), 0, 'stops uncluster at high zoom')
  assert.ok(busStopMinZoom(true) > busStopMinZoom(false), 'compact layouts declutter stops later')
  assert.ok(busVehicleClusterCell(10, false) > busVehicleClusterCell(12, false))
  assert.equal(busVehicleClusterCell(14, false), 0, 'vehicles uncluster at high zoom')
  assert.ok(busClusterSize(true, 'stop') < busClusterSize(false, 'stop'))

  const stops = Array.from({ length: 500 }, (_, index) => ({
    id: 's' + index, lat: 33 + index * 0.0037,
  })).sort((a, b) => a.lat - b.lat)
  for (const [south, north] of [[33.1, 33.4], [33.0, 33.001], [40, 41], [33, 35]]) {
    assert.deepEqual(
      latitudeBand(stops, stop => stop.lat, south, north).map(stop => stop.id),
      stops.filter(stop => stop.lat >= south && stop.lat <= north).map(stop => stop.id),
      'latitude band matches brute force for ' + south + '..' + north)
  }
  assert.equal(clusterPointsEqual([[1, 2], [3, 4]], [[1, 2], [3, 4]]), true)
  assert.equal(clusterPointsEqual([[1, 2]], [[1, 3]]), false)
  assert.equal(clusterPointsEqual([[1, 2]], [[1, 2], [3, 4]]), false)

  const motion = new TrainMotion()
  const marker = new FakeMarker(33.75, -84.388)
  const report = latitude => ({
    id: '1', latitude, longitude: -84.388, line: 'RED', direction: 'S',
  })
  motion.update(marker, report(33.75), true, '#fa6675')
  assert.equal(motion.activeAnimations, 0)
  motion.update(marker, report(33.7545), true, '#fa6675')
  assert.equal(motion.activeAnimations, 1, 'nearby move starts one interpolation')
  assert.equal(frames.size, 1)
  const pendingFrame = [...frames.values()][0]

  motion.setPaused(true)
  assert.equal(frames.size, 0, 'pausing cancels the animation frame')
  pendingFrame(performance.now() + 5_000)
  assert.equal(marker.getLatLng().lat, 33.75, 'paused animation does not extrapolate to the target')
  assert.equal(motion.activeAnimations, 0, 'paused transitions do not count as running animations')

  motion.setPaused(false)
  assert.equal(frames.size, 1, 'resuming restarts the animation frame')
  const [[resumeId, resumeFrame]] = [...frames]
  frames.delete(resumeId)
  resumeFrame(performance.now() + 1_300)
  assert.equal(marker.getLatLng().lat, 33.7545, 'resumed animation reaches the reported position')
  assert.equal(motion.activeAnimations, 0)

  motion.setPaused(true)
  motion.update(marker, report(33.759), true, '#fa6675')
  assert.equal(marker.getLatLng().lat, 33.759, 'updates while paused snap to the reported position')
  assert.equal(motion.activeAnimations, 0)
  motion.setPaused(false)

  motion.setViewport(point => point.lat >= 33.75)
  motion.update(marker, report(33.76), true, '#fa6675')
  assert.equal(motion.activeAnimations, 1)
  motion.setViewport(() => false)
  assert.equal(motion.activeAnimations, 0, 'panning away cancels a buffered animation')
  assert.equal(marker.getLatLng().lat, 33.76, 'the retained marker snaps to its latest report')
  assert.equal(frames.size, 0, 'offscreen work releases the shared frame')
  motion.update(marker, report(33.761), true, '#fa6675')
  assert.equal(motion.activeAnimations, 0, 'a new offscreen report skips interpolation')
  assert.equal(marker.getLatLng().lat, 33.761)

  const unbind = bindTrainMotionVisibility(motion)
  document.visibilityState = 'hidden'
  document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(motion.isPaused, true)
  document.visibilityState = 'visible'
  document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(motion.isPaused, false)
  unbind()
  motion.remove('1')
  assert.equal(motion.trackedVehicles, 0, 'remove clears tracked state')

  setMapDiagnosticsEnabled(true)
  recordMapMetrics({ totalTrains: 40, renderedTrains: 12, offscreenTrains: 28, activeAnimations: 3 })
  recordMarkerUpdate(2.5)
  recordMarkerUpdate(1.25)
  const metrics = getMapDiagnosticsSnapshot()
  assert.equal(metrics.renderedTrains, 12)
  assert.equal(metrics.lastMarkerUpdateMs, 1.25)
  assert.equal(metrics.maxMarkerUpdateMs, 2.5)
  assert.equal(metrics.markerUpdates, 2)
  assert.equal(countLeafletLayers({ eachLayer: fn => { fn({}); fn({}); fn({}) } }), 3)
})
