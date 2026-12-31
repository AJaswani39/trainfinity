import assert from 'node:assert/strict'
import { test } from 'node:test'

test('history initialization is distinct from failures in reports and exports', async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, '__ANDROID_BUILD__')
  Object.defineProperty(globalThis, '__ANDROID_BUILD__', { configurable: true, value: false })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, '__ANDROID_BUILD__', original)
    else Reflect.deleteProperty(globalThis, '__ANDROID_BUILD__')
  })
  let body = JSON.stringify({ code: 'history-initializing' })
  t.mock.method(globalThis, 'fetch', async () => new Response(body, { status: 503 }))
  const { fetchJson, downloadReport } = await import('../src/transitApi.ts')
  await assert.rejects(fetchJson('/api/history/storage'), /History is initializing/)
  await assert.rejects(downloadReport('coverage', 'json', {}), /History is initializing/)
  body = JSON.stringify({ code: 'trend-unavailable' })
  await assert.rejects(fetchJson('/api/history/trends'), /HTTP 503/)
  body = 'not JSON'
  await assert.rejects(fetchJson('/api/history/storage'), /HTTP 503/)
})

test('health polling backs off, recovers, and restarts after a network change', async t => {
  const network = new EventTarget()
  const navigator = { onLine: true, connection: network }
  const timers = new Map()
  let nextTimer = 0
  let unsubscribe
  t.after(() => unsubscribe?.())
  const window = Object.assign(new EventTarget(), {
    setTimeout(callback, delay) {
      timers.set(++nextTimer, { callback, delay })
      return nextTimer
    },
    clearTimeout(id) { timers.delete(id) },
  })
  for (const [key, value] of Object.entries({ window, navigator, document: new EventTarget(), __ANDROID_BUILD__: false })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  let reachable = false
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    if (!reachable) throw new TypeError('network unavailable')
    return new Response(null, { status: 204, headers: { 'X-Trainfinity-Health': '1' } })
  })
  const { connectionSnapshot, subscribeConnectivity, testBackendConnection, setAppForeground } =
    await import('../src/connectivity.ts')
  unsubscribe = subscribeConnectivity(() => {})
  const settle = () => new Promise(resolve => setImmediate(resolve))
  await settle()
  const firstEpoch = connectionSnapshot().epoch
  for (const delay of [2000, 4000, 8000, 16000, 32000, 60000, 60000]) {
    assert.equal(connectionSnapshot().status, 'backend-unavailable')
    assert.equal(timers.size, 1)
    const [id, timer] = [...timers][0]
    assert.equal(timer.delay, delay)
    timers.delete(id)
    timer.callback()
    await settle()
  }
  reachable = true
  testBackendConnection()
  await settle()
  assert.equal(connectionSnapshot().status, 'connected')
  assert.ok(connectionSnapshot().latencyMs !== undefined)
  assert.equal(connectionSnapshot().epoch, firstEpoch + 1)

  navigator.onLine = false
  window.dispatchEvent(new Event('offline'))
  assert.equal(connectionSnapshot().status, 'offline')
  assert.equal(timers.size, 0)
  navigator.onLine = true
  window.dispatchEvent(new Event('online'))
  await settle()
  assert.equal(connectionSnapshot().status, 'connected')

  const beforeChange = fetch.mock.callCount()
  network.dispatchEvent(new Event('change'))
  await settle()
  assert.equal(fetch.mock.callCount(), beforeChange + 1)
  setAppForeground(false)
  assert.equal(connectionSnapshot().status, 'paused')
  assert.equal(timers.size, 0)
  setAppForeground(true)
  await settle()
  assert.equal(connectionSnapshot().status, 'connected')
})
