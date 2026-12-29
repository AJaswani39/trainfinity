import assert from 'node:assert/strict'
import { test } from 'node:test'
import { installFakeDom, settle } from './benchmarkFixtures.mjs'
import { buildQuery } from '../src/history/reportQuery.ts'

test('equivalent report filters share one request and release all polling on collapse', async () => {
  globalThis.__ANDROID_BUILD__ = false
  globalThis.__ANDROID_BACKEND__ = ''
  const dom = installFakeDom()
  const { subscribePoll, getPollDiagnostics, refreshPollDiagnostics } = await import('../src/pollfinity.ts')
  const first = { mode: 'bus', line: '84', from: '', to: '' }
  const second = { line: '84', mode: 'bus' }
  const legacyKeys = new Set([new URLSearchParams(first).toString(), new URLSearchParams(second).toString()])
  assert.equal(legacyKeys.size, 2)
  assert.equal(buildQuery(first), buildQuery(second))
  let requests = 0
  const options = { intervalMs: 60_000, run: async () => { requests++; return { generatedAt: 1 } } }
  const unsubscribes = [first, second].map(params => subscribePoll('history:/api/history/delay?' + buildQuery(params), options))
  await settle()
  assert.equal(requests, 1)
  unsubscribes.forEach(unsubscribe => unsubscribe())
  refreshPollDiagnostics()
  assert.equal(getPollDiagnostics().activePolls, 0)
  dom.restore()
})
