import assert from 'node:assert/strict'
import { test } from 'node:test'

test('Pollfinity single-flights, backs off, pauses hidden, resumes, and cleans up', async t => {
  const network = new EventTarget()
  const navigator = { onLine: true, connection: network }
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  const timers = new Map()
  let nextTimer = 0
  const window = Object.assign(new EventTarget(), {
    setTimeout(callback, delay) {
      timers.set(++nextTimer, { callback, delay })
      return nextTimer
    },
    clearTimeout(id) { timers.delete(id) },
  })
  for (const [key, value] of Object.entries({ window, navigator, document, __ANDROID_BUILD__: false })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else Reflect.deleteProperty(globalThis, key)
    })
  }
  const { getPollDiagnostics, subscribePoll, kickPoll, refreshPollDiagnostics, setPollfinityForeground } =
    await import('../src/pollfinity.ts')
  const settle = async () => { for (let index = 0; index < 3; index++) await new Promise(resolve => setImmediate(resolve)) }
  const entry = key => getPollDiagnostics().entries.find(item => item.key === key)
  const peekDelay = () => {
    assert.equal(timers.size, 1, 'expected exactly one scheduled timer')
    return [...timers.values()][0].delay
  }
  const fireTimer = () => {
    assert.equal(timers.size, 1, 'expected exactly one scheduled timer')
    const [id, timer] = [...timers][0]
    timers.delete(id)
    timer.callback()
  }

  let failing = false
  let calls = 0
  let unsubscribe = subscribePoll('test/a', {
    intervalMs: 1_000, failureBaseMs: 1_000, maxBackoffMs: 4_000,
    run: async () => { calls++; if (failing) throw new Error('down') },
  })
  t.after(() => unsubscribe?.())
  await settle()
  assert.equal(calls, 1)
  assert.equal(entry('test/a').lastSuccessfulRefresh !== null, true)
  assert.equal(entry('test/a').failures, 0)
  assert.equal(peekDelay(), 1_000)
  const lastSuccess = entry('test/a').lastSuccessfulRefresh
  const failuresBefore = getPollDiagnostics().failedRequests

  failing = true
  for (const delay of [1_000, 2_000, 4_000, 4_000]) {
    fireTimer()
    await settle()
    assert.equal(peekDelay(), delay)
  }
  assert.equal(getPollDiagnostics().failedRequests, failuresBefore + 4)
  assert.equal(entry('test/a').lastSuccessfulRefresh, lastSuccess, 'last success is preserved during failures')
  assert.ok(getPollDiagnostics().averageLatencyMs !== null)

  timers.clear()
  failing = false
  kickPoll('test/a')
  await settle()
  assert.equal(entry('test/a').failures, 0)
  assert.equal(peekDelay(), 1_000)

  let resolvePending
  let dupCalls = 0
  const dupUnsubscribeA = subscribePoll('test/dup', {
    intervalMs: 1_000,
    run: () => { dupCalls++; return new Promise(resolve => { resolvePending = resolve }) },
  })
  const dupUnsubscribeB = subscribePoll('test/dup', {
    intervalMs: 1_000, run: async () => { dupCalls++ },
  })
  const duplicatesBefore = getPollDiagnostics().duplicatesPrevented
  kickPoll('test/dup')
  await settle()
  assert.equal(dupCalls, 1, 'overlapping runs to the same key are prevented')
  assert.ok(getPollDiagnostics().duplicatesPrevented > duplicatesBefore)
  resolvePending()
  await settle()
  dupUnsubscribeA()
  dupUnsubscribeB()
  unsubscribe()
  unsubscribe = undefined
  timers.clear()

  let visCalls = 0
  const visUnsubscribe = subscribePoll('test/vis', {
    intervalMs: 1_000, run: async () => { visCalls++ },
  })
  t.after(() => visUnsubscribe())
  await settle()
  assert.equal(visCalls, 1)
  assert.equal(timers.size, 1)
  document.visibilityState = 'hidden'
  document.dispatchEvent(new Event('visibilitychange'))
  await settle()
  assert.equal(timers.size, 0, 'timers pause while hidden')
  assert.equal(visCalls, 1)
  document.visibilityState = 'visible'
  document.dispatchEvent(new Event('visibilitychange'))
  await settle()
  assert.equal(visCalls, 2, 'resume refreshes immediately')
  assert.equal(timers.size, 1)

  setPollfinityForeground(false)
  assert.equal(timers.size, 0, 'backgrounding pauses timers')
  setPollfinityForeground(true)
  await settle()
  assert.equal(visCalls, 3, 'foreground resume refreshes immediately')

  visUnsubscribe()
  await settle()
  assert.equal(timers.size, 0, 'unsubscribe clears the timer')
  assert.equal(entry('test/vis'), undefined)

  let syncCalls = 0
  const syncUnsubscribe = subscribePoll('test/sync', {
    intervalMs: 1_000, failureBaseMs: 1_000,
    run: () => { syncCalls++; throw new Error('sync failure') },
  })
  t.after(() => syncUnsubscribe())
  await settle()
  assert.equal(syncCalls, 1)
  assert.equal(entry('test/sync').failures, 1)
  assert.equal(peekDelay(), 1_000)
  syncUnsubscribe()
  timers.clear()

  let abortObserved = false
  const failedBeforeAbort = getPollDiagnostics().failedRequests
  const abortUnsubscribe = subscribePoll('test/abort', {
    intervalMs: 1_000,
    run: signal => new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { abortObserved = true; reject(new Error('aborted')) }, { once: true })
    }),
  })
  await settle()
  abortUnsubscribe()
  await settle()
  assert.equal(abortObserved, true, 'unsubscribe aborts the in-flight run')
  assert.equal(getPollDiagnostics().failedRequests, failedBeforeAbort, 'aborted runs are not counted as failures')
  assert.equal(timers.size, 0)

  let netCalls = 0
  let netFailing = true
  const netUnsubscribe = subscribePoll('test/net', {
    intervalMs: 1_000, failureBaseMs: 1_000, maxBackoffMs: 8_000,
    run: async () => { netCalls++; if (netFailing) throw new Error('down') },
  })
  t.after(() => netUnsubscribe())
  await settle()
  assert.equal(netCalls, 1)
  assert.equal(peekDelay(), 1_000)
  netCalls = 0
  network.dispatchEvent(new Event('change'))
  await settle()
  assert.equal(netCalls, 1, 'network change retries immediately instead of waiting out backoff')
  netUnsubscribe()
  timers.clear()

  let sharedCalls = 0
  let sharedFailing = false
  const receivedA = []
  const receivedB = []
  const sharedUnsubscribeA = subscribePoll('test/shared', {
    intervalMs: 1_000,
    run: async () => { sharedCalls++; if (sharedFailing) throw new Error('down'); return sharedCalls },
    onResult: (data, error) => receivedA.push({ data, error }),
  })
  t.after(() => sharedUnsubscribeA())
  await settle()
  assert.equal(sharedCalls, 1)
  assert.deepEqual(receivedA, [{ data: 1, error: null }])
  assert.equal(peekDelay(), 1_000)
  const sharedUnsubscribeB = subscribePoll('test/shared', {
    intervalMs: 500,
    run: async () => { sharedCalls += 100; return -1 },
    onResult: (data, error) => receivedB.push({ data, error }),
  })
  t.after(() => sharedUnsubscribeB())
  await settle()
  assert.equal(sharedCalls, 1, 'second subscriber does not run its own fetch')
  assert.deepEqual(receivedB, [{ data: 1, error: null }], 'late subscriber receives the last broadcast result')
  fireTimer()
  await settle()
  assert.equal(sharedCalls, 2)
  assert.deepEqual(receivedA.at(-1), { data: 2, error: null })
  assert.deepEqual(receivedB.at(-1), { data: 2, error: null })
  assert.equal(peekDelay(), 500, 'schedule uses the shortest subscriber interval')
  sharedFailing = true
  fireTimer()
  await settle()
  assert.equal(receivedA.at(-1).error.message, 'down')
  assert.equal(receivedB.at(-1).error.message, 'down')
  assert.equal(peekDelay(), 500, 'failure backoff uses the shortest subscriber base')
  sharedUnsubscribeA()
  sharedUnsubscribeB()
  timers.clear()

  const { recordApiRequest, getApiDiagnostics } = await import('../src/apiDiagnostics.ts')
  const apiBase = getApiDiagnostics()
  recordApiRequest({ latencyMs: 999, failed: false, aborted: true, at: Date.now() - 120_000 })
  const apiAfterOld = getApiDiagnostics()
  assert.equal(apiAfterOld.requestsPerMinute, apiBase.requestsPerMinute, 'stale API request times are pruned')
  recordApiRequest({ latencyMs: 10, failed: false })
  recordApiRequest({ latencyMs: 20, failed: true })
  const apiAfter = getApiDiagnostics()
  assert.equal(apiAfter.requestsPerMinute, apiAfterOld.requestsPerMinute + 2)
  assert.equal(apiAfter.failedRequests, apiAfterOld.failedRequests + 1)
  assert.equal(apiAfter.averageLatencyMs, 15, 'aborted requests are excluded from latency')
  refreshPollDiagnostics()
  assert.equal(getPollDiagnostics().apiRequestsPerMinute, apiAfter.requestsPerMinute)
  assert.equal(getPollDiagnostics().apiFailedRequests, apiAfter.failedRequests)
  assert.equal(getPollDiagnostics().activeTimers, 0)
})
