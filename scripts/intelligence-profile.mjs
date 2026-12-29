// Development Chromium profiles with retained-report replay; not production HTTP/SQL timings.
// Run after intelligence-browser.mjs. For before/after comparisons preserve the old src/shared
// and its harness under .trainfinity/phase932/baseline before editing production sources.
import { createRequire } from 'node:module'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
const require = createRequire(import.meta.url)
const { chromium } = require(resolve('.trainfinity/browser-tools/node_modules/playwright'))
const directory = resolve('.trainfinity/phase932')
const retained = JSON.parse(await readFile(resolve(directory, 'retained.json'), 'utf8'))
const origin = process.env.INTELLIGENCE_QA_ORIGIN || 'http://localhost:5173'
const browser = await chromium.launch({ executablePath: process.env.INTELLIGENCE_QA_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
const results = []
try {
  for (const version of ['before', 'after']) for (const count of [1, 3, 9]) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
    const page = await context.newPage()
    page.setDefaultTimeout(30000)
    const requests = []
    await page.route('**/api/**', async route => {
      const url = new URL(route.request().url())
      requests.push({ path: url.pathname, params: Object.fromEntries(url.searchParams) })
      if (url.pathname === '/api/health') return route.fulfill({ status: 204, headers: { 'X-Trainfinity-Health': '1' } })
      const kind = url.pathname.replace('/api/history/', '')
      let key = ['coverage', 'stats', 'storage', 'alert-lifecycle'].includes(kind) ? kind : (url.searchParams.get('mode') || 'rail') + '/' + kind
      if (url.pathname === '/api/history') key = 'history'
      let data = retained.reports[key]
      if (url.pathname === '/api/alerts') data = { alerts: [], conflicts: [], sources: Object.fromEntries(['MARTA website', 'GTFS alerts', 'GTFS trip updates'].map(source => [source, { fresh: true, refreshedAt: Date.now() }])) }
      await route.fulfill({ status: data ? 200 : 503, contentType: 'application/json', body: JSON.stringify(data || {}) })
    })
    const url = origin + '/.trainfinity/phase932/' + (version === 'before' ? 'baseline.html' : 'harness.html')
    await page.goto(url); await page.locator('.coverage-dashboard').waitFor({ state: 'attached' }); await page.waitForLoadState('networkidle')
    await page.evaluate(() => localStorage.setItem('trainfinity:intelligence-dashboard:open-sections', JSON.stringify({ coverage: true })))
    requests.length = 0
    await page.reload(); await page.locator('.coverage-dashboard').waitFor({ state: 'attached' }); await page.waitForLoadState('networkidle')
    const readySelectors = ['.coverage-dashboard', '.prediction-dashboard', '.reliability-dashboard', '.delay-dashboard', '.cancellation-dashboard', '.promotion-dashboard', '.trend-generated', '.storage-overview', '.ttl-incident']
    for (let index = 1; index < count; index++) {
      await page.locator('.intelligence-dashboard > details').nth(index).locator(':scope > summary').click()
      await page.locator(readySelectors[index]).first().waitFor({ state: 'attached' })
    }
    await page.waitForTimeout(250)
    await page.waitForLoadState('networkidle')
    const trace = await page.evaluate(() => ({ commits: [...qa.commits], longTasks: [...qa.longTasks], responses: performance.getEntriesByType('resource').filter(entry => entry.name.includes('/api/')).map(entry => ({ path: new URL(entry.name).pathname, ms: entry.duration })) }))
    const initialRequests = [...requests]
    const cdp = await context.newCDPSession(page)
    await cdp.send('HeapProfiler.collectGarbage'); await cdp.send('Performance.enable')
    const heapBytes = (await cdp.send('Performance.getMetrics')).metrics.find(metric => metric.name === 'JSHeapUsedSize').value
    await cdp.detach()
    const beforeNoop = await page.evaluate(() => qa.commits.length)
    await page.locator('.intelligence-dashboard > form button[type=submit]').click()
    const noopCommits = await page.evaluate(() => qa.commits.length) - beforeNoop
    let rapidScopeRequests
    if (count === 9) {
      const start = requests.length
      for (const line of ['RED', 'GOLD', 'BLUE']) {
        await page.locator('.intelligence-dashboard > form select').nth(1).selectOption(line)
        await page.locator('.intelligence-dashboard > form button[type=submit]').press('Enter')
      }
      await page.waitForTimeout(250); await page.waitForLoadState('networkidle')
      rapidScopeRequests = requests.slice(start).filter(item => item.path.startsWith('/api/history'))
    }
    await page.getByRole('button', { name: 'Toggle dashboard activity' }).click()
    await page.waitForLoadState('networkidle')
    const prefix = version === 'before' ? '/.trainfinity/phase932/baseline/src/pollfinity.ts' : '/src/pollfinity.ts'
    const remainingPolls = await page.evaluate(async path => { const polls = await import(path); polls.refreshPollDiagnostics(); return polls.getPollDiagnostics().entries }, prefix)
    const inactiveStart = await page.evaluate(() => qa.commits.length)
    await page.waitForTimeout(2200)
    const inactiveCommits = await page.evaluate(() => qa.commits.length) - inactiveStart
    const result = { version, count, initialRequests, ...trace, heapBytes, noopCommits, remainingPolls, inactiveCommits, inactiveWindowMs: 2200, rapidScopeRequests }
    results.push(result)
    await writeFile(resolve(directory, 'profiles-final.json'), JSON.stringify({ browserVersion: browser.version(), note: 'Single style-matched development traces, warmed modules, fresh context per case, real component with retained-report replay. Heap is post-GC JavaScript heap, not process RAM.', results }, null, 2))
    console.log(JSON.stringify({ version, count, requests: initialRequests.length, commits: trace.commits.length, renderMs: Math.round(trace.commits.reduce((sum, entry) => sum + entry.actualDuration, 0)), heapBytes, remainingPolls: remainingPolls.length, inactiveCommits, rapidScopeRequests: rapidScopeRequests?.length }))
    await context.close()
  }
} finally { await browser.close() }
