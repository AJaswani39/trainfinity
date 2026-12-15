// Benchmarkfinity deterministic fixtures.
// Every generator is seeded: identical inputs on every run, no network, no
// Date.now() inside generated data, and no live MARTA responses. Synthetic
// vehicle/stop data is generated in memory only; nothing here writes to
// Historyfinity (the SQLite scenarios use :memory: or a temp file).

export function mulberry32(seed) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }
}

const lines = ['RED', 'GOLD', 'BLUE', 'GREEN']
const destinations = ['North Springs', 'Airport', 'Indian Creek', 'Hamilton E. Holmes']

// Atlanta bounding box used by the map fixtures.
export const atlantaBox = { south: 33.65, north: 33.95, west: -84.55, east: -84.25 }

export function makeTrains(count, seed = 7) {
  const random = mulberry32(seed)
  return Array.from({ length: count }, (_value, index) => ({
    id: 'bench-train-' + index,
    line: lines[index % lines.length],
    direction: index % 2 ? 'northbound' : 'southbound',
    destination: destinations[index % destinations.length],
    latitude: atlantaBox.south + random() * (atlantaBox.north - atlantaBox.south),
    longitude: atlantaBox.west + random() * (atlantaBox.east - atlantaBox.west),
    observedAt: 1_700_000_000_000,
  }))
}

/** Deterministic next report: every train moves a small fixed step so it is never an unchanged-position duplicate. */
export function moveTrains(trains, stepIndex) {
  const latitudeStep = 0.0004 * ((stepIndex % 5) + 1)
  return trains.map((train, index) => ({
    ...train,
    latitude: train.latitude + latitudeStep * (index % 3 === 0 ? -1 : 1),
    longitude: train.longitude + 0.0003 * (index % 2 ? 1 : -1),
    observedAt: train.observedAt + (stepIndex + 1) * 30_000,
  }))
}

export function makeArrivals(trains, seed = 11) {
  const random = mulberry32(seed)
  return trains.map((train, index) => ({
    id: 'bench-arrival-' + index,
    station: 'BENCH STATION ' + (index % 38),
    line: train.line,
    direction: train.direction,
    destination: train.destination,
    trainId: train.id,
    arrivalAt: train.observedAt + 60_000 + Math.floor(random() * 600_000),
    observedAt: train.observedAt,
    realtime: true,
    delaySeconds: Math.floor(random() * 300) - 60,
  }))
}

export function makeBusVehicles(count, seed = 13) {
  const random = mulberry32(seed)
  return Array.from({ length: count }, (_value, index) => ({
    id: 'bench-bus-' + index,
    label: String(1000 + index),
    routeId: String(1 + (index % 81)),
    tripId: 'bench-trip-' + (index % 120),
    destination: 'Bench destination ' + (index % 20),
    latitude: atlantaBox.south + random() * (atlantaBox.north - atlantaBox.south),
    longitude: atlantaBox.west + random() * (atlantaBox.east - atlantaBox.west),
    observedAt: 1_700_000_000_000,
    serviceDate: '20261212',
    bearing: Math.floor(random() * 360),
  }))
}

/**
 * Bus stops sorted by latitude, as BusMap builds them. With `dense: true` all
 * stops fall inside one small cluster cell, which is the worst case for the
 * latitude-band and viewport passes.
 */
export function makeStops(count, { dense = false, seed = 17 } = {}) {
  const random = mulberry32(seed)
  const stops = Array.from({ length: count }, (_value, index) => ({
    id: 'bench-stop-' + index,
    position: dense
      ? [33.749 + random() * 0.002, -84.388 + random() * 0.002]
      : [atlantaBox.south + random() * (atlantaBox.north - atlantaBox.south),
        atlantaBox.west + random() * (atlantaBox.east - atlantaBox.west)],
    item: 'Bench stop ' + index,
    routes: [String(1 + (index % 81))],
  }))
  return stops.sort((first, second) => first.position[0] - second.position[0])
}

/** Minimal Leaflet-like marker, following the fake-marker pattern in scripts/mapfinity.test.mjs. */
export class FakeMarker {
  constructor(latitude, longitude) {
    this.latlng = {
      lat: latitude,
      lng: longitude,
      distanceTo(other) {
        const radians = Math.PI / 180
        const deltaLat = (other.lat - this.lat) * radians
        const deltaLng = (other.lng - this.lng) * radians
        const a = Math.sin(deltaLat / 2) ** 2
          + Math.cos(this.lat * radians) * Math.cos(other.lat * radians) * Math.sin(deltaLng / 2) ** 2
        return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(a)))
      },
    }
    this.element = {
      style: { setProperty() {} },
      setAttribute() {}, removeAttribute() {}, toggleAttribute() {},
    }
  }

  getLatLng() { return this.latlng }
  setLatLng(value) { this.latlng = value; return this }
  getElement() { return this.element }
}

/**
 * One synthetic Rescuefinity alternative with the exact fields
 * rankRescueAlternatives reads. Legs use unique station ids so hasBacktracking
 * passes unless the caller wants it to fail.
 */
export function makeRescueAlternative(index, { complete = true, seed = 19 } = {}) {
  const random = mulberry32(seed + index)
  const base = 1_700_000_000_000 + index * 60_000
  const legs = [
    { tripKey: 'bench/' + index + '/a', mode: 'rail', route: 'RED', from: 'A' + index, to: 'B' + index,
      depart: base, arrive: base + 600_000, departureBasis: 'scheduled', arrivalBasis: 'scheduled' },
    { tripKey: 'bench/' + index + '/b', mode: 'rail', route: 'BLUE', from: 'B' + index, to: 'C' + index,
      depart: base + 660_000, arrive: base + 1_200_000, departureBasis: 'scheduled', arrivalBasis: 'scheduled' },
  ]
  return {
    signature: 'bench-rescue-' + index,
    complete,
    minimumMarginMs: Math.floor(random() * 3_600_000),
    walkMs: Math.floor(random() * 600_000),
    liveFresh: true,
    alertsFresh: true,
    deadGateStart: base + 7_200_000,
    journey: {
      mode: 'rail',
      signature: 'bench-rescue-' + index,
      origin: 'A' + index,
      destination: 'C' + index,
      depart: base,
      arrive: base + 1_200_000,
      originWalkMs: 0,
      bufferMinutes: 5,
      legs,
      transfers: [{ station: 'B' + index, windowMs: 600_000, marginMs: 300_000, threatened: false }],
      feasible: true,
      cosmicSilence: false,
      liveFresh: true,
      alertsFresh: true,
      calculatedAt: base,
      originalScheduledDepart: base,
      revisedFinalDepart: base,
      departureDeadlineChangeMs: 0,
      promotionReason: 'No confirmed schedule change',
      affectedDestination: 'C' + index,
      latestJourneyStart: base,
      previousLatestJourneyStart: base,
      limitingConnection: 'B' + index,
      previousDeadlineReason: 'No confirmed schedule change',
    },
  }
}

/** Virtual clock + fake window/document/navigator for Pollfinity, connectivity, and useNow. */
export function installFakeDom() {
  const clock = {
    now: 0,
    nextId: 0,
    timers: new Map(),
    setTimeout(callback, delay = 0) {
      const id = ++this.nextId
      this.timers.set(id, { callback, delay, due: this.now + Math.max(0, delay), interval: 0 })
      return id
    },
    setInterval(callback, delay = 0) {
      const id = ++this.nextId
      this.timers.set(id, { callback, delay, due: this.now + Math.max(1, delay), interval: delay })
      return id
    },
    clearTimeout(id) { this.timers.delete(id) },
    clearInterval(id) { this.timers.delete(id) },
    get pending() { return this.timers.size },
    delays() { return [...this.timers.values()].map(timer => timer.delay) },
    async advance(milliseconds) {
      const target = this.now + milliseconds
      for (;;) {
        let nextId
        let nextTimer
        for (const [id, timer] of this.timers) {
          if (timer.due <= target && (!nextTimer || timer.due < nextTimer.due
            || timer.due === nextTimer.due && id < nextId)) {
            nextId = id
            nextTimer = timer
          }
        }
        if (!nextTimer) break
        this.now = nextTimer.due
        if (nextTimer.interval > 0) nextTimer.due = this.now + nextTimer.interval
        else this.timers.delete(nextId)
        nextTimer.callback()
        await settle()
      }
      this.now = target
      await settle()
    },
  }
  const window = Object.assign(new EventTarget(), {
    setTimeout: (callback, delay) => clock.setTimeout(callback, delay),
    clearTimeout: id => clock.clearTimeout(id),
    setInterval: (callback, delay) => clock.setInterval(callback, delay),
    clearInterval: id => clock.clearInterval(id),
  })
  const connection = new EventTarget()
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible', hidden: false })
  const navigator = { onLine: true, connection, userAgent: 'Benchmarkfinity', hardwareConcurrency: 8 }
  const saved = new Map()
  for (const [key, value] of Object.entries({ window, document, navigator })) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  }
  // TrainMotion drives Leaflet through requestAnimationFrame; collect frames
  // instead of running them so update cost is measured without a display.
  const frames = new Map()
  let nextFrame = 0
  const savedRaf = {
    request: Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame'),
    cancel: Object.getOwnPropertyDescriptor(globalThis, 'cancelAnimationFrame'),
  }
  globalThis.requestAnimationFrame = callback => { frames.set(++nextFrame, callback); return nextFrame }
  globalThis.cancelAnimationFrame = id => { frames.delete(id) }
  return {
    clock, window, document, navigator, connection, frames,
    pumpFrame(timestamp = performance.now()) {
      const pending = [...frames.values()]
      frames.clear()
      for (const callback of pending) callback(timestamp)
    },
    restore() {
      for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor)
        else Reflect.deleteProperty(globalThis, key)
      }
      if (savedRaf.request) Object.defineProperty(globalThis, 'requestAnimationFrame', savedRaf.request)
      else Reflect.deleteProperty(globalThis, 'requestAnimationFrame')
      if (savedRaf.cancel) Object.defineProperty(globalThis, 'cancelAnimationFrame', savedRaf.cancel)
      else Reflect.deleteProperty(globalThis, 'cancelAnimationFrame')
    },
  }
}

export const settle = async () => {
  for (let index = 0; index < 4; index++) await new Promise(resolve => setImmediate(resolve))
}
