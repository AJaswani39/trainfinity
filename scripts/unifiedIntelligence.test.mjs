import { intelligenceGroups, intelligenceReports, intelligenceHref, parseIntelligenceHash } from '../src/history/intelligenceNavigation.ts'
import { unifiedDefaults } from '../src/history/filterState.ts'
import { ReportResultCache } from '../src/history/reportCache.ts'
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


test('each report has a distinct bookmarkable route and common scope round-trips', () => {
  const filters = { ...unifiedDefaults, mode: 'bus', line: '84', station: '164002', from: '2026-12-01', to: '2026-12-07', latestServiceDay: '', timeOfDay: 'night', reliabilityHour: '9' }
  const links = intelligenceReports.map(report => intelligenceHref(report.id, filters))
  assert.equal(new Set(links).size, intelligenceReports.length)
  assert.equal(intelligenceGroups.length, 4)
  for (const report of intelligenceReports) {
    const restored = parseIntelligenceHash(intelligenceHref(report.id, filters))
    assert.equal(restored.page, report.id)
    assert.equal(restored.matched, true)
    assert.equal(restored.invalid, false)
    assert.deepEqual(restored.filters, filters)
  }
  assert.equal(parseIntelligenceHash('').matched, false)
  assert.equal(parseIntelligenceHash('#/intelligence/unknown').invalid, true)
  assert.equal(parseIntelligenceHash('#/intelligence/unknown').page, 'home')
  assert.equal(parseIntelligenceHash('#network').page, 'coverage')
  assert.equal(parseIntelligenceHash('#/intelligence').page, 'home')
})

test('recent reports are bounded, isolated by backend/scope, and reads do not extend their lifetime', () => {
  const cache = new ReportResultCache(2, 300_000)
  cache.write('backend-a/delay?line=RED', { count: 1 }, 100)
  cache.write('backend-b/delay?line=RED', { count: 2 }, 100)
  assert.equal(cache.read('backend-a/delay?line=GOLD', 101), undefined)
  assert.equal(cache.read('backend-a/delay?line=RED', 101).data.count, 1)
  assert.equal(cache.read('backend-b/delay?line=RED', 101).data.count, 2)
  cache.write('backend-a/delay?line=GOLD', { count: 3 }, 102)
  assert.equal(cache.read('backend-a/delay?line=RED', 103), undefined)
  assert.equal(cache.read('backend-b/delay?line=RED', 299_999).data.count, 2)
  assert.equal(cache.read('backend-b/delay?line=RED', 300_100), undefined)
})

test('a server response pending refresh is not treated as a new minute of fresh data', () => {
  const cache = new ReportResultCache()
  cache.write('fresh', { generatedAt: 100 }, 100)
  assert.equal(cache.read('fresh', 101).freshUntil, 60_100)
  cache.write('cached', { cache: { status: 'refreshing', staleUntil: 500 } }, 100)
  assert.equal(cache.read('cached', 101).freshUntil, 100)
  assert.equal(cache.read('cached', 500), undefined)
})
