import assert from 'node:assert/strict'
import { test } from 'node:test'

test('Renderfinity selector stability, structural sharing, and diagnostics counters', async t => {
  Object.defineProperty(globalThis, '__ANDROID_BUILD__', { configurable: true, value: false })
  Object.defineProperty(globalThis, '__ANDROID_BACKEND__', { configurable: true, value: '' })
  t.after(() => {
    Reflect.deleteProperty(globalThis, '__ANDROID_BUILD__')
    Reflect.deleteProperty(globalThis, '__ANDROID_BACKEND__')
  })
  const {
    store, refreshRail, selectRailArrivals, selectRailTrains,
    selectRailSnapshot, selectRailPending,
  } = await import('../src/store.ts')
  const { shareBusSnapshot } = await import('../src/useBus.ts')
  const { getRenderDiagnostics, recordCalculation, recordProfilerRender, setRenderDiagnosticsEnabled } =
    await import('../src/renderDiagnostics.ts')
  setRenderDiagnosticsEnabled(true)

  const train = (id, latitude) => ({
    id, line: 'RED', direction: 'southbound', destination: 'Airport',
    latitude, longitude: -84.4, observedAt: 1_000,
  })
  const arrival = id => ({
    id, station: 'NORTH AVE', line: 'RED', direction: 'southbound', destination: 'Airport',
    trainId: '1', arrivalAt: 2_000, observedAt: 1_000, realtime: true, delaySeconds: 0,
  })
  const snapshot = (trains, arrivals) => ({
    trains, arrivals, status: 'connected', lastSuccessfulRefresh: '2026-01-01T00:00:00Z',
  })
  const fulfill = payload => store.dispatch({
    type: refreshRail.fulfilled.type,
    payload: { snapshot: payload, pollSeconds: 30, epoch: 1 },
    meta: { arg: undefined, requestId: 'test', requestStatus: 'fulfilled' },
  })

  fulfill(snapshot([train('1', 33.75), train('2', 33.8)], [arrival('a1')]))
  const firstTrains = selectRailTrains(store.getState())
  const firstArrivals = selectRailArrivals(store.getState())
  assert.equal(firstTrains.length, 2)
  const trainsRecomputations = selectRailTrains.recomputations()
  const arrivalsRecomputations = selectRailArrivals.recomputations()

  store.dispatch({ type: refreshRail.pending.type, meta: { arg: undefined, requestId: 't2', requestStatus: 'pending' } })
  assert.equal(selectRailPending(store.getState()), true)
  assert.equal(selectRailTrains(store.getState()), firstTrains, 'pending toggle keeps trains identity')
  assert.equal(selectRailTrains.recomputations(), trainsRecomputations, 'pending toggle does not recompute trains selector')
  assert.equal(selectRailArrivals.recomputations(), arrivalsRecomputations, 'pending toggle does not recompute arrivals selector')

  fulfill(snapshot([train('1', 33.75), train('2', 33.81)], [arrival('a1')]))
  const state = store.getState()
  const secondTrains = selectRailTrains(state)
  assert.notEqual(secondTrains, firstTrains, 'moved train produces a new trains array')
  assert.equal(secondTrains[0], firstTrains[0], 'unmoved train object is reused so its memo holds')
  assert.notEqual(secondTrains[1], firstTrains[1])
  assert.equal(selectRailArrivals(state), firstArrivals, 'unchanged arrivals array is reused across polls')
  assert.equal(selectRailSnapshot(state).arrivals, firstArrivals)

  const previousBus = {
    vehicles: [
      { id: 'b1', label: '1001', routeId: '1', latitude: 33.7, longitude: -84.4 },
      { id: 'b2', label: '1002', routeId: '1', latitude: 33.8, longitude: -84.4 },
    ],
    alerts: [{ id: 'al1', text: 'Notice' }],
    positions: { at: 1_000, fresh: true },
  }
  const sameBus = shareBusSnapshot(previousBus, structuredClone(previousBus))
  assert.equal(sameBus, previousBus, 'identical bus snapshot reuses the previous object')
  const movedNext = structuredClone(previousBus)
  movedNext.vehicles[1].latitude = 33.81
  const movedBus = shareBusSnapshot(previousBus, movedNext)
  assert.notEqual(movedBus, previousBus)
  assert.equal(movedBus.vehicles[0], previousBus.vehicles[0], 'unmoved bus object is reused')
  assert.notEqual(movedBus.vehicles[1], previousBus.vehicles[1])
  assert.equal(movedBus.alerts, previousBus.alerts, 'unchanged bus alerts array is reused')
  assert.equal(movedBus.positions, previousBus.positions, 'equal status objects are reused')

  const before = getRenderDiagnostics()
  recordCalculation('planJourneys')
  recordProfilerRender('journeys', 3.5)
  const after = getRenderDiagnostics()
  assert.equal(after.calculations.find(item => item.name === 'planJourneys')?.count,
    (before.calculations.find(item => item.name === 'planJourneys')?.count ?? 0) + 1)
  assert.equal(after.sections.find(item => item.id === 'journeys')?.renders,
    (before.sections.find(item => item.id === 'journeys')?.renders ?? 0) + 1)
  assert.ok(after.selectors.some(item => item.name === 'railTrains' && item.recomputations >= trainsRecomputations))
})
