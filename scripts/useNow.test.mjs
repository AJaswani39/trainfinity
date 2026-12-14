import assert from 'node:assert/strict'
import { test } from 'node:test'

test('shared ticker single-flights per interval, pauses hidden, and cleans up', async t => {
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  const intervals = new Map()
  let nextInterval = 0
  const window = Object.assign(new EventTarget(), {
    setInterval(callback, delay) {
      intervals.set(++nextInterval, { callback, delay })
      return nextInterval
    },
    clearInterval(id) { intervals.delete(id) },
  })
  let now = 1_000
  const originals = new Map()
  for (const [key, value] of Object.entries({
    window, document, __SIMULATION_AVAILABLE__: false,
  })) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  }
  const originalNow = Date.now
  Date.now = () => now
  t.after(() => {
    Date.now = originalNow
    for (const [key, original] of originals) {
      if (original) Object.defineProperty(globalThis, key, original)
      else Reflect.deleteProperty(globalThis, key)
    }
  })
  const { subscribeNowTick, getNowTickSnapshot } = await import('../src/useNow.ts')

  let first = 0
  let second = 0
  const unsubscribeFirst = subscribeNowTick(1_000, () => { first++ })
  const unsubscribeSecond = subscribeNowTick(1_000, () => { second++ })
  t.after(() => { unsubscribeFirst(); unsubscribeSecond() })
  assert.equal(intervals.size, 1, 'two subscribers share one interval timer')
  assert.equal(getNowTickSnapshot(1_000), 1_000)
  now = 2_000
  ;[...intervals.values()][0].callback()
  assert.equal(first, 1)
  assert.equal(second, 1)
  assert.equal(getNowTickSnapshot(1_000), 2_000)

  document.visibilityState = 'hidden'
  document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(intervals.size, 0, 'ticker pauses while hidden')
  now = 3_000
  document.visibilityState = 'visible'
  document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(intervals.size, 1, 'ticker restarts on visible')
  assert.equal(first, 2, 'visible publishes the current time immediately')
  assert.equal(getNowTickSnapshot(1_000), 3_000)

  const unsubscribeSlow = subscribeNowTick(30_000, () => {})
  t.after(() => unsubscribeSlow())
  assert.equal(intervals.size, 2, 'a different interval gets its own shared timer')
  unsubscribeSlow()
  assert.equal(intervals.size, 1)

  unsubscribeFirst()
  assert.equal(intervals.size, 1, 'timer survives while a subscriber remains')
  unsubscribeSecond()
  assert.equal(intervals.size, 0, 'last unsubscribe clears the shared timer')
})
