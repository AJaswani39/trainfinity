import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatMs, heapSlope, median, percentile, retainedCheck, summarize } from './benchmarkStats.mjs'
import {
  FakeMarker, installFakeDom, makeStops, makeTrains, moveTrains, settle,
} from './benchmarkFixtures.mjs'

globalThis.__ANDROID_BUILD__ = false
globalThis.__ANDROID_BACKEND__ = ''
globalThis.__SIMULATION_AVAILABLE__ = false

test('Benchmarkfinity statistics: median, p95, worst-case, and formatting are exact', () => {
  assert.equal(median([3, 1, 2]), 2)
  assert.equal(median([4, 1, 3, 2]), 2.5)
  assert.equal(median([]), null)
  assert.equal(percentile([1, 2, 3, 4], 0.95), 4)
  assert.deepEqual(summarize([10, 2, 30, 20]), {
    n: 4, minMs: 2, medianMs: 15, p95Ms: 30, maxMs: 30, meanMs: 15.5,
  })
  assert.deepEqual(summarize([]), { n: 0, minMs: null, medianMs: null, p95Ms: null, maxMs: null, meanMs: null })
  assert.match(formatMs(summarize([5])), /median 5 ms/)
  assert.equal(formatMs(summarize([])), 'no samples')
  assert.deepEqual(retainedCheck('x', 3, 3), { label: 'x', baseline: 3, after: 3, leaked: false, delta: 0 })
  assert.equal(retainedCheck('x', 3, 4).leaked, true)
  assert.equal(heapSlope([100, 130, 160]).growthPerSampleBytes, 30)
  assert.equal(heapSlope([100]), null)
})

test('deterministic fixtures: identical seeds give identical fleets, stops stay sorted', () => {
  assert.deepEqual(makeTrains(10), makeTrains(10))
  assert.notDeepEqual(makeTrains(10), makeTrains(10, 99))
  const stops = makeStops(500, { dense: true })
  assert.equal(stops.length, 500)
  for (let index = 1; index < stops.length; index++) {
    assert.ok(stops[index - 1].position[0] <= stops[index].position[0])
  }
  const moved = moveTrains(makeTrains(3), 0)
  assert.notEqual(moved[0].latitude, makeTrains(3)[0].latitude)
})

test('Pollfinity benchmark harness: virtual-clock counts, hidden pause, and cleanup', async () => {
  const dom = installFakeDom()
  try {
    const { getPollDiagnostics, subscribePoll } = await import('../src/pollfinity.ts')
    let calls = 0
    const unsubscribe = subscribePoll('bench/test', {
      intervalMs: 10_000,
      run: async () => { calls++ },
    })
    await settle()
    await dom.clock.advance(60_000)
    // Immediate first run plus one per interval inside the window (inclusive end).
    assert.equal(calls, 7)
    dom.document.visibilityState = 'hidden'
    dom.document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    assert.equal(dom.clock.pending, 0)
    await dom.clock.advance(60_000)
    assert.equal(calls, 7)
    dom.document.visibilityState = 'visible'
    dom.document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    assert.equal(calls, 8)
    unsubscribe()
    await settle()
    assert.equal(getPollDiagnostics().entries.length, 0)
    assert.equal(dom.clock.pending, 0)
  } finally {
    dom.restore()
  }
})

test('selector benchmark invariants: unrelated work adds no recomputations, identity is stable', async () => {
  const { store, refreshRail, selectRailArrivals, selectRailTrains, setTripDisruption } = await import('../src/store.ts')
  const train = (id, latitude) => ({
    id, line: 'RED', direction: 'southbound', destination: 'Airport',
    latitude, longitude: -84.4, observedAt: 1_700_000_000_000,
  })
  const fulfill = trains => store.dispatch({
    type: refreshRail.fulfilled.type,
    payload: {
      snapshot: { trains, arrivals: [], status: 'connected', lastSuccessfulRefresh: '2026-01-01T00:00:00Z' },
      pollSeconds: 30, epoch: 1,
    },
    meta: { arg: undefined, requestId: 'bench-test', requestStatus: 'fulfilled' },
  })
  const read = () => {
    selectRailTrains(store.getState())
    selectRailArrivals(store.getState())
    return {
      trains: selectRailTrains.recomputations(),
      arrivals: selectRailArrivals.recomputations(),
    }
  }
  fulfill([train('bench-test-1', 33.75)])
  const first = read()
  assert.deepEqual(read(), first)
  store.dispatch(setTripDisruption({
    id: 'bench/test', mode: 'rail', tripKey: 'bench', route: 'RED',
    canceled: true, departureDelayMs: 0, arrivalDelayMs: 0,
  }))
  assert.deepEqual(read(), first)
  const beforeIdentical = selectRailTrains(store.getState())
  fulfill([train('bench-test-1', 33.75)])
  const afterIdentical = read()
  // The selector input is the whole snapshot object, so a new snapshot object
  // recomputes the (trivial) result function exactly once — but shareById
  // keeps the returned array reference identical, preventing re-renders.
  assert.equal(afterIdentical.trains, first.trains + 1)
  assert.equal(selectRailTrains(store.getState()), beforeIdentical)
})

test('TrainMotion benchmark harness: remove-all retains nothing', async () => {
  const dom = installFakeDom()
  try {
    const { TrainMotion } = await import('../src/trainMotion.ts')
    const motion = new TrainMotion()
    const trains = makeTrains(25)
    const markers = trains.map(train => new FakeMarker(train.latitude, train.longitude))
    trains.forEach((train, index) => motion.update(markers[index], train, true, '#fa6675'))
    dom.pumpFrame(performance.now() + 2_000)
    moveTrains(trains, 2).forEach((train, index) => motion.update(markers[index], train, true, '#fa6675'))
    motion.setPaused(true)
    assert.equal(motion.activeAnimations, 0)
    motion.setPaused(false)
    dom.pumpFrame(performance.now() + 5_000)
    trains.forEach(train => motion.remove(train.id))
    assert.equal(motion.trackedVehicles, 0)
    assert.equal(motion.activeAnimations, 0)
  } finally {
    dom.restore()
  }
})

test('SQLite benchmark guard: simulated payloads never enter Historyfinity', async () => {
  const { HistoryDatabase } = await import('../server/history/database.ts')
  const db = new HistoryDatabase({ path: ':memory:', retentionDays: 30, gapAfter: 90_000 })
  try {
    const base = Date.parse('2020-01-13T04:59:50Z')
    const train = {
      id: '401', line: 'RED', direction: 'N', destination: 'North Springs',
      latitude: 33.75387, longitude: -84.39157, observedAt: base,
    }
    db.success(base + 1, { trains: [train], arrivals: [] })
    assert.equal(db.stats().positions, 1)
    db.success(base + 31_000, { simulated: true, trains: [{ ...train, simulated: true, latitude: 33.9 }], arrivals: [] })
    assert.equal(db.stats().positions, 1)
    const report = db.storageReport(true)
    assert.ok(report.tables.some(table => table.name === 'positions' && table.records === 1))
  } finally {
    db.close()
  }
})

test('stationKey memoization preserves normalization and aliases', async () => {
  const { stationKey } = await import('../shared/stationNames.ts')
  assert.equal(stationKey('North Avenue'), 'NORTH AVENUE')
  assert.equal(stationKey('Omni Dome Station'), 'SEC DISTRICT')
  assert.equal(stationKey('inman park/reynoldstown'), 'INMAN PARK REYNOLDSTOWN')
  // Exercise the bounded-cache clear path (512 entries) and confirm results stay exact.
  for (let index = 0; index < 600; index++) stationKey('Bench Unique ' + index)
  assert.equal(stationKey('North Avenue'), 'NORTH AVENUE')
})

test('history alert-document probe uses the events_alert_data partial index', async () => {
  const { DatabaseSync } = await import('node:sqlite')
  const { migrate } = await import('../server/history/migrations.ts')
  const db = new DatabaseSync(':memory:')
  try {
    migrate(db)
    assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='events_alert_data'").get())
    const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT id FROM events e
      WHERE e.alert_data IS NOT NULL
        AND (e.station=? OR EXISTS (SELECT 1 FROM json_each(e.alert_data,'$.stations') WHERE value=?))
      ORDER BY e.id DESC LIMIT 101`).all('NORTH AVE', 'NORTH AVE')
    assert.ok(plan.some(row => String(row.detail).includes('events_alert_data')),
      'expected partial index in plan: ' + plan.map(row => row.detail).join('; '))
  } finally {
    db.close()
  }
})

test('service-day rollover benchmark invariants: 03:00 boundary and DST parsing', async () => {
  const { operatingDay } = await import('../src/journeys/journeyTimetable.ts')
  const { parseAtlantaDateTime } = await import('../src/simulation.ts')
  const before = parseAtlantaDateTime('2026-12-14T02:59')
  const after = parseAtlantaDateTime('2026-12-14T03:00')
  assert.ok(before !== undefined && after !== undefined && after > before)
  assert.notEqual(operatingDay(before), operatingDay(after))
  assert.equal(parseAtlantaDateTime('2026-03-08T02:30'), undefined)
  assert.notEqual(parseAtlantaDateTime('2026-11-01T01:30'), undefined)
})
