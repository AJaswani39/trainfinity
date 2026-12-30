// Chromium navigation regression using the real components and retained-report replay.
// These checks do not measure live API or SQL latency.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

const require = createRequire(import.meta.url)
const { chromium } = require(resolve('.trainfinity/browser-tools/node_modules/playwright'))
const origin = process.env.INTELLIGENCE_QA_ORIGIN || 'http://localhost:5173'
const output = resolve('output/playwright/intelligence-navigation')
const harness = resolve('.trainfinity/navigation')
await Promise.all([mkdir(output, { recursive: true }), mkdir(harness, { recursive: true })])
await writeFile(resolve(harness, 'harness.html'), `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<script type="module" src="/@vite/client"></script><script type="module">import R from '/@react-refresh';R.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;</script></head>
<body style="overflow:auto;height:auto;padding:12px"><div id="root"></div><script type="module">
import React,{useState} from 'react';import {createRoot} from 'react-dom/client';import {Provider} from 'react-redux';
import {store} from '/src/store.ts';import Dashboard from '/src/history/IntelligenceDashboard.tsx';import {getPollDiagnostics} from '/src/pollfinity.ts';import '/src/index.css';import '/src/App.css';
window.qa={paths:[],getPoll:getPollDiagnostics};function Harness(){const [active,setActive]=useState(true);return React.createElement(Provider,{store},React.createElement('button',{onClick:()=>setActive(value=>!value)},'Toggle dashboard activity'),React.createElement(Dashboard,{active,onPath:id=>qa.paths.push(id)}));}
createRoot(document.getElementById('root')).render(React.createElement(Harness));</script></body></html>`)
const retained = JSON.parse(await readFile(resolve('.trainfinity/phase932/retained.json'), 'utf8'))
const checks = []
const requests = []
const errors = []
let holdRed = false
let releaseRed
const browser = await chromium.launch({ executablePath: process.env.INTELLIGENCE_QA_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'America/New_York' })
await context.route('**/api/**', async route => {
  const url = new URL(route.request().url())
  requests.push({ path: url.pathname, params: Object.fromEntries(url.searchParams) })
  if (url.pathname === '/api/health') return route.fulfill({ status: 204, headers: { 'X-Trainfinity-Health': '1' } })
  if (url.pathname === '/api/history/export/report') return route.fulfill({ status: 200, headers: { 'Content-Disposition': 'attachment; filename="report.json"' }, body: '{"replay":true}' })
  const kind = url.pathname.replace('/api/history/', '')
  const key = ['coverage', 'stats', 'storage', 'alert-lifecycle'].includes(kind) ? kind
    : url.pathname === '/api/history' ? 'history' : (url.searchParams.get('mode') || 'rail') + '/' + kind
  let data = structuredClone(retained.reports[key])
  if (url.pathname === '/api/rail') data = { trains: [], arrivals: [], status: 'connected', refreshedAt: new Date().toISOString(), lastSuccessfulRefresh: new Date().toISOString(), positionsStale: false }
  if (url.pathname === '/api/alerts') data = { alerts: [], conflicts: [], sources: Object.fromEntries(['MARTA website', 'GTFS alerts', 'GTFS trip updates'].map(source => [source, { fresh: true, refreshedAt: Date.now() }])) }
  if (kind === 'rail-cancellation-summary') data = { generatedAt: Date.now(), byRoute: retained.reports['rail/cancellations'].byRoute }
  if (kind === 'stats') data.generatedAt = Date.now()
  if (kind === 'delay') {
    data.warnings.push({ code: 'qa-scope', severity: 'info', message: 'QA response scope ' + (url.searchParams.get('line') || 'all') })
    if (holdRed && url.searchParams.get('line') === 'RED') await new Promise(resolveRed => { releaseRed = resolveRed })
  }
  try { await route.fulfill({ status: data ? 200 : 503, contentType: 'application/json', body: JSON.stringify(data || {}) }) }
  catch (error) { if (!/closed|cancel|intercept|handled/i.test(String(error))) throw error }
})
// Avoid external map-tile or other third-party calls during full-app checks.
await context.route('**/*', route => new URL(route.request().url()).origin === new URL(origin).origin ? route.fallback() : route.abort())
const page = await context.newPage()
page.setDefaultTimeout(15000)
page.on('pageerror', error => errors.push(error.message))
const path = '/.trainfinity/navigation/harness.html'
const count = endpoint => requests.filter(request => request.path === endpoint).length
const scope = () => page.locator('#intelligence-filters')
const follow = async (title, report) => {
  await page.getByRole('navigation', { name: 'Intelligence reports' }).getByRole('link', { name: title, exact: true }).click()
  if (report) await page.locator(`[data-report="${report}"]`).waitFor()
}
const apply = () => scope().getByRole('button', { name: 'Apply filters', exact: true }).click()
const latest = endpoint => requests.filter(request => request.path === endpoint).at(-1)?.params
async function check(name, run) { await run(); checks.push(name); console.log('PASS ' + name) }
let failure
try {
  await page.goto(origin + path)
  await page.getByRole('heading', { name: 'Explore intelligence', exact: true }).waitFor()
  await check('landing page groups reports without starting analytics requests', async () => {
    assert.equal(await page.locator('.intelligence-group-card').count(), 4)
    assert.equal(await page.locator('[data-report]').count(), 0)
    assert.equal(requests.filter(request => request.path.startsWith('/api/history')).length, 0)
  })
  await check('one selected report loads and common scope follows navigation and browser Back', async () => {
    await follow('Delays', 'delay')
    await page.getByText('QA response scope all', { exact: false }).waitFor()
    await scope().getByRole('combobox', { name: 'Mode', exact: true }).selectOption('bus')
    await scope().getByLabel('Bus route', { exact: true }).fill('84')
    await apply()
    await page.getByText('QA response scope 84', { exact: false }).waitFor()
    assert.match(page.url(), /performance\/delays/)
    const delayCount = count('/api/history/delay')
    await follow('Prediction accuracy', 'prediction')
    await page.locator('.prediction-dashboard').waitFor()
    assert.equal(latest('/api/history/predictions').mode, 'bus')
    assert.equal(latest('/api/history/predictions').line, '84')
    assert.equal(await page.locator('.delay-dashboard').count(), 0)
    assert.equal(count('/api/history/reliability'), 0)
    await page.goBack()
    await page.locator('[data-report="delay"] .delay-dashboard').waitFor()
    assert.equal(await scope().getByRole('combobox', { name: 'Mode', exact: true }).inputValue(), 'bus')
    assert.equal(await scope().getByLabel('Bus route', { exact: true }).inputValue(), '84')
    assert.equal(count('/api/history/delay'), delayCount, 'fresh recent result avoids another immediate request')
    await page.reload()
    await page.locator('[data-report="delay"] .delay-dashboard').waitFor()
    assert.equal(await scope().getByLabel('Bus route', { exact: true }).inputValue(), '84')
  })
  await check('report-specific controls stay on their relevant pages', async () => {
    assert.equal(await page.getByLabel('Atlanta hour', { exact: true }).count(), 0)
    await follow('Connection reliability', 'reliability')
    await scope().getByLabel('Atlanta hour', { exact: true }).waitFor()
    await follow('Historical trends', 'trends')
    await scope().getByRole('combobox', { name: 'Time of day', exact: true }).waitFor()
    assert.equal(await scope().getByLabel('Atlanta hour', { exact: true }).count(), 0)
  })
  await check('live alerts and cancellation history are independently mounted', async () => {
    const before = count('/api/alerts')
    await follow('Cancellation history', 'cancellations')
    await page.locator('.cancellation-dashboard').waitFor()
    assert.equal(count('/api/alerts'), before)
    const cancellations = count('/api/history/cancellations')
    await follow('Live alerts', 'alerts')
    await page.getByRole('region', { name: 'Service alerts', exact: true }).waitFor()
    assert.equal(await page.locator('.cancellation-dashboard').count(), 0)
    assert.equal(count('/api/history/cancellations'), cancellations)
  })
  await check('archive and storage are separate pages', async () => {
    const storage = count('/api/history/storage')
    await follow('Service archive', 'archive')
    await page.locator('.history-timeline').waitFor()
    assert.equal(count('/api/history/storage'), storage)
    await follow('Storage', 'storage')
    await page.getByText('Total database size', { exact: false }).waitFor()
    assert.equal(await page.locator('.history-timeline').count(), 0)
    assert.equal(count('/api/history/storage'), storage + 1)
  })
  await check('pausing a report releases its polling and resuming restores recent content', async () => {
    await follow('Delays', 'delay')
    await page.locator('.delay-dashboard').waitFor()
    const before = count('/api/history/delay')
    await page.getByRole('button', { name: 'Toggle dashboard activity', exact: true }).click()
    assert.equal(await page.locator('.delay-dashboard').count(), 0)
    assert.equal(await page.evaluate(() => qa.getPoll().entries.filter(entry => entry.key.startsWith('history:')).length), 0)
    await page.getByRole('button', { name: 'Toggle dashboard activity', exact: true }).click()
    await page.locator('.delay-dashboard').waitFor()
    assert.equal(count('/api/history/delay'), before)
  })
  await check('late responses cannot replace a newer filter scope', async () => {
    await scope().getByRole('combobox', { name: 'Mode', exact: true }).selectOption('rail')
    await scope().getByRole('combobox', { name: 'Line / route', exact: true }).selectOption('RED')
    holdRed = true
    const started = page.waitForRequest(request => request.url().includes('/api/history/delay?') && new URL(request.url()).searchParams.get('line') === 'RED')
    await apply(); await started
    await scope().getByRole('combobox', { name: 'Line / route', exact: true }).selectOption('GOLD')
    await apply()
    await page.getByText('QA response scope GOLD', { exact: false }).waitFor()
    releaseRed?.()
    assert.equal(await page.getByText('QA response scope RED', { exact: false }).count(), 0)
    assert.equal(latest('/api/history/delay').line, 'GOLD')
    holdRed = false
  })
  await check('leaving the workspace retains shared scope for the next visit', async () => {
    const before = count('/api/history/delay')
    await page.getByRole('button', { name: 'Back to live map', exact: true }).click()
    await page.getByRole('heading', { name: 'Explore intelligence', exact: true }).waitFor()
    await follow('Delays', 'delay')
    await page.locator('.delay-dashboard').waitFor()
    assert.equal(await scope().getByRole('combobox', { name: 'Line / route', exact: true }).inputValue(), 'GOLD')
    assert.equal(count('/api/history/delay'), before)
  })
  await check('WebView back intent follows report history and has a safe deep-link fallback', async () => {
    await follow('Prediction accuracy', 'prediction')
    await page.evaluate(async () => (await import('/src/history/intelligenceLocation.ts')).backIntelligence())
    await page.locator('[data-report="delay"]').waitFor()
    await page.evaluate(() => history.replaceState(null, '', location.href))
    await page.evaluate(async () => (await import('/src/history/intelligenceLocation.ts')).backIntelligence())
    await page.getByRole('heading', { name: 'Explore intelligence', exact: true }).waitFor()
    assert.equal(await page.locator('[data-report]').count(), 0)
    await follow('Delays', 'delay')
  })
  await check('desktop, tablet and narrow mobile navigation fit and select one report', async () => {
    await page.screenshot({ path: resolve(output, 'desktop.png'), fullPage: true })
    for (const width of [768, 390, 320]) {
      await page.setViewportSize({ width, height: 900 })
      const chooser = page.getByRole('combobox', { name: 'Choose a report', exact: true })
      await chooser.waitFor()
      await chooser.selectOption('prediction')
      await page.locator('[data-report="prediction"]').waitFor()
      const fit = await page.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth }))
      assert.ok(fit.scroll <= fit.width + 1, JSON.stringify(fit))
      assert.equal(await page.locator('[data-report]').count(), 1)
      await page.screenshot({ path: resolve(output, `mobile-${width}.png`), fullPage: true })
    }
  })
  await check('full app opens report deep links and restores map/workspace with Back and Forward', async () => {
    const shell = await context.newPage()
    shell.on('pageerror', error => errors.push(error.message))
    try {
      const nav = shell.getByRole('navigation', { name: 'Main navigation' })
      await shell.goto(origin + '/#/intelligence/performance/delays?mode=rail&line=GOLD')
      await shell.locator('#intelligence-workspace [data-report="delay"]').waitFor()
      assert.equal(await shell.locator('.main-map').isVisible(), false)
      await shell.locator('.intelligence-main .intelligence-back').click()
      await shell.getByRole('heading', { name: 'Explore intelligence', exact: true }).waitFor()
      await shell.getByRole('button', { name: 'Back to live map', exact: true }).click()
      await shell.locator('.main-map').waitFor({ state: 'visible' })
      const mapBox = await shell.locator('.main-map').boundingBox()
      const navBox = await nav.boundingBox()
      assert.ok(navBox.y >= mapBox.y + mapBox.height, 'navigation is directly below the map')
      await shell.goBack()
      await shell.getByRole('heading', { name: 'Explore intelligence', exact: true }).waitFor()
      await shell.goForward()
      await shell.locator('.main-map').waitFor({ state: 'visible' })
      await nav.getByRole('link', { name: 'Intelligence', exact: true }).click()
      await shell.getByRole('navigation', { name: 'Intelligence reports' }).getByRole('link', { name: 'Delays', exact: true }).click()
      await shell.locator('[data-report="delay"]').waitFor()
      assert.equal(await shell.locator('#intelligence-filters').getByRole('combobox', { name: 'Line / route', exact: true }).inputValue(), 'GOLD')
      await shell.setViewportSize({ width: 390, height: 844 })
      await shell.getByRole('combobox', { name: 'Choose a report', exact: true }).waitFor()
      await nav.getByRole('link', { name: 'Departures', exact: true }).click()
      await shell.locator('main[data-page="departures"]').waitFor()
      assert.equal(await shell.locator('.main-map').isVisible(), false)
      await shell.goBack()
      await shell.locator('[data-report="delay"]').waitFor()
      await shell.screenshot({ path: resolve(output, 'full-app-mobile.png'), fullPage: true })
    } finally { await shell.close() }
  })
  await check('app pages isolate content, preserve selections and return station actions to the map', async () => {
    const shell = await context.newPage()
    shell.on('pageerror', error => errors.push(error.message))
    const shellHistoryRequests = []
    shell.on('request', request => {
      if (new URL(request.url()).pathname.startsWith('/api/history')) shellHistoryRequests.push(request.url())
    })
    try {
      const nav = shell.getByRole('navigation', { name: 'Main navigation' })
      await shell.goto(origin + '/')
      await shell.locator('.leaflet-container').waitFor()
      assert.equal(await shell.locator('#transit-sheet').isVisible(), false)
      await nav.getByRole('link', { name: 'Departures', exact: true }).click()
      await shell.getByRole('combobox', { name: 'Rail station', exact: true }).selectOption({ index: 1 })
      await shell.locator('.rail-board-group').waitFor()
      const chosen = await shell.getByRole('combobox', { name: 'Rail station', exact: true }).inputValue()
      await nav.getByRole('link', { name: 'Nearby', exact: true }).click()
      await shell.getByRole('heading', { name: 'Nearby stops', exact: true }).waitFor()
      assert.equal(await shell.locator('.rail-board-group').count(), 0)
      await nav.getByRole('link', { name: 'Journey planner', exact: true }).click()
      await shell.locator('.your-way-back').waitFor()
      await nav.getByRole('link', { name: 'Settings', exact: true }).click()
      await shell.getByRole('radio', { name: 'Raw reported positions', exact: true }).check()
      await nav.getByRole('link', { name: 'Departures', exact: true }).click()
      assert.equal(await shell.getByRole('combobox', { name: 'Rail station', exact: true }).inputValue(), chosen)
      await shell.getByRole('button', { name: 'Show station on map', exact: true }).click()
      await shell.locator('.main-map').waitFor({ state: 'visible' })
      await nav.getByRole('link', { name: 'Settings', exact: true }).click()
      assert.ok(await shell.getByRole('radio', { name: 'Raw reported positions', exact: true }).isChecked())
      await shell.reload()
      await shell.getByRole('heading', { name: 'Settings', exact: true }).waitFor()
      assert.ok(await shell.getByRole('radio', { name: 'Raw reported positions', exact: true }).isChecked())
      assert.equal(await shell.locator('.main-map').isVisible(), false)
      assert.deepEqual(shellHistoryRequests, [], 'unrelated report tabs must not affect this page-isolation check')
      await shell.screenshot({ path: resolve(output, 'app-settings-desktop.png'), fullPage: true })
    } finally { await shell.close() }
  })
  await check('all app pages fit desktop, tablet and phone widths with one horizontal navigation row', async () => {
    const shell = await context.newPage()
    shell.on('pageerror', error => errors.push(error.message))
    try {
      const nav = shell.getByRole('navigation', { name: 'Main navigation' })
      for (const width of [1440, 768, 390, 320]) {
        await shell.setViewportSize({ width, height: 900 })
        await shell.goto(origin + '/')
        await shell.locator('.leaflet-container').waitFor()
        for (const title of ['Map', 'Departures', 'Nearby', 'Journey planner', 'Settings', 'Intelligence']) {
          await nav.getByRole('link', { name: title, exact: true }).click()
          if (title === 'Intelligence') await shell.getByRole('heading', { name: 'Explore intelligence', exact: true }).waitFor()
          if (title === 'Journey planner') await shell.locator('.your-way-back').waitFor()
          const fit = await shell.evaluate(() => ({ width: innerWidth, scroll: document.documentElement.scrollWidth,
            tops: [...document.querySelectorAll('.app-navigation a')].map(link => link.getBoundingClientRect().top) }))
          assert.ok(fit.scroll <= fit.width + 1, JSON.stringify({ title, ...fit }))
          assert.equal(new Set(fit.tops).size, 1)
          assert.equal(await shell.locator('.main-map').isVisible(), title === 'Map')
          assert.equal(await nav.locator('[aria-current="page"]').count(), 1)
        }
        await nav.getByRole('link', { name: 'Map', exact: true }).click()
        await shell.screenshot({ path: resolve(output, `app-map-${width}.png`), fullPage: true })
      }
    } finally { await shell.close() }
  })
  await check('final-service evidence availability is independent of change counts and old cached reports cannot imply zero coverage', async () => {
    const shell = await context.newPage()
    shell.on('pageerror', error => errors.push(error.message))
    const data = structuredClone(retained.reports['bus/promotions'])
    data.observationCoverage = { totalServiceDays: 2, daysWithPromotions: 0, daysWithObservations: 1, sampleSize: 40, completeness: 0.5 }
    try {
      await shell.route('**/api/history/promotions?*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) }))
      await shell.goto(origin + '/#/intelligence/disruptions/final-service?mode=bus&latestServiceDay=1')
      const evidence = shell.locator('.promotion-metric').filter({ hasText: 'Feed evidence availability' })
      await evidence.waitFor()
      assert.match(await evidence.innerText(), /1 \/ 2 days/)
      assert.match(await evidence.innerText(), /50% of days, 40 archived trip updates/)
      const changes = shell.locator('.promotion-metric').filter({ hasText: 'Days with final-service changes' })
      assert.match(await changes.innerText(), /0/)
      await shell.getByText('A day with feed evidence does not imply full-day collection or verified vehicle operation.', { exact: false }).waitFor()
      await shell.screenshot({ path: resolve(output, 'final-service-evidence.png'), fullPage: true })
      delete data.observationCoverage.daysWithObservations
      await shell.reload()
      await shell.getByText('Unavailable in this cached report', { exact: true }).waitFor()
    } finally { await shell.close() }
  })
  await check('cancellation history displays separate notice versions and one affected departure', async () => {
    const shell = await context.newPage()
    shell.on('pageerror', error => errors.push(error.message))
    const data = structuredClone(retained.reports['rail/cancellations'])
    const at = Date.parse('2026-12-30T14:00:00Z')
    const record = { id: 90001, at, alertId: 'first-notice', alertTitle: 'First instruction', alertText: 'Original cancellation instruction.',
      alertUrl: null, evidenceUrl: null, tripId: 'qa-trip', serviceDate: '2026-12-30', station: 'ARTS CENTER', line: 'GOLD', direction: 'N',
      destination: 'DORAVILLE', scheduledArrival: at + 60000, scheduledDeparture: at + 60000, type: 'full-trip', shortTurn: false,
      finalTrip: false, tripSpecific: true, duplicates: 0, reinstated: false, reinstatedAt: null, noticeSource: 'GTFS trip updates',
      lastObservedAt: at, observations: [{ id: 90001, at }] }
    data.records = [record, { ...record, id: 90002, at: at + 30000, alertId: 'second-notice', alertTitle: 'Updated instruction',
      alertText: 'Reissued cancellation instruction.', lastObservedAt: at + 30000, observations: [{ id: 90002, at: at + 30000 }] }]
    data.summary = { ...data.summary, confirmed: 1, noticeCount: 2, fullTrip: 1, partialTrip: 0, finalTrip: 0 }
    const group = { cancellations: 1, notices: 2, fullTrip: 1, partialTrip: 0, finalTrip: 0 }
    data.byRoute = [{ ...group, label: 'GOLD' }]; data.byStation = [{ ...group, label: 'ARTS CENTER' }]
    data.byDirection = [{ ...group, label: 'N' }]; data.byHour = [{ ...group, label: '09:00' }]; data.byDayOfWeek = [{ ...group, label: 'Wednesday' }]
    data.generatedAt = at; data.scope.from = '2026-12-30'; data.scope.to = '2026-12-30'
    data.serviceRange = { from: '2026-12-30', to: '2026-12-30', days: 1 }
    data.summary.rate = 1 / data.summary.scheduledDepartures
    data.warnings = []; data.metricSupport = []
    data.finalTrips = []; data.reinstatements = []; data.consecutiveSequences = []
    try {
      await shell.route('**/api/history/cancellations?*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) }))
      await shell.goto(origin + '/#/intelligence/disruptions/cancellations?mode=rail&latestServiceDay=1')
      const notices = shell.locator('.coverage-metric').filter({ hasText: 'Cancellation notices / versions' })
      await notices.waitFor()
      assert.match(await notices.locator('.coverage-metric-value').innerText(), /^2$/)
      const affected = shell.locator('.coverage-metric').filter({ hasText: 'Affected scheduled departures' })
      assert.match(await affected.locator('.coverage-metric-value').innerText(), /^1$/)
      const evidence = shell.locator('section.cancellation-section').filter({ has: shell.getByRole('heading', { name: 'Cancellation records and evidence', exact: true }) })
      assert.equal(await evidence.locator('tbody tr').count(), 2)
      assert.match(await evidence.locator('tbody tr').nth(0).innerText(), /9:00:00/)
      assert.match(await evidence.locator('tbody tr').nth(1).innerText(), /9:00:30/)
      await evidence.getByText('Original cancellation instruction.', { exact: true }).waitFor()
      await evidence.getByText('Reissued cancellation instruction.', { exact: true }).waitFor()
      await shell.setViewportSize({ width: 390, height: 844 })
      assert.ok(await shell.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      await shell.screenshot({ path: resolve(output, 'cancellation-notice-versions.png'), fullPage: true })
    } finally { await shell.close() }
  })
  await check('bus cancellation history shows terminal directions, destinations and named stops without merging opposite directions', async () => {
    const shell = await context.newPage()
    shell.on('pageerror', error => errors.push(error.message))
    const keyWarnings = []
    shell.on('console', message => { if (/Encountered two children with the same key/.test(message.text())) keyWarnings.push(message.text()) })
    const data = structuredClone(retained.reports['bus/cancellations'])
    const at = Date.parse('2026-12-30T14:35:00Z')
    const outbound = 'Toward DAVIDSON PKWY @ DAVIDSON CIR E'
    const inbound = 'Toward CHURCH ST @ TOWN CENTER DR'
    const record = { id: 91001, at, alertId: null, alertTitle: null, alertText: null, alertUrl: null, evidenceUrl: null,
      tripId: 'qa-outbound-1', serviceDate: '2026-12-30', station: 'Named boarding stop', stationId: '120084',
      line: 'Battle Creek Road', direction: outbound, destination: 'Davidson Pky', directionBasis: 'matched-timetable',
      scheduledArrival: at + 60000, scheduledDeparture: at + 60000, type: 'full-trip', shortTurn: false, finalTrip: false,
      tripSpecific: true, duplicates: 0, reinstated: false, reinstatedAt: null }
    data.records = [record, { ...record, id: 91002, tripId: 'qa-outbound-2' },
      { ...record, id: 91003, tripId: 'qa-inbound-1', direction: inbound, destination: 'Riverdale Twn Ctr' },
      { ...record, id: 91004, tripId: 'qa-inbound-2', direction: inbound, destination: 'Riverdale Twn Ctr' },
      { ...record, stationId: '99973730', station: 'Another named stop', type: 'partial-trip' },
      { ...record, id: 91999, tripId: 'unmatched', direction: 'Unknown', destination: 'Unknown', directionBasis: 'unavailable',
        directionUnavailableReason: 'Trip ID is not present in the bundled timetable.' }]
    data.summary = { ...data.summary, confirmed: 6, fullTrip: 5, partialTrip: 1, sequences: 2, finalTrip: 0 }
    data.consecutiveSequences = [
      { line: record.line, direction: outbound, destination: record.destination, station: record.station, stationId: record.stationId,
        from: at, to: at + 1000, trips: 2, records: [91001, 91002] },
      { line: record.line, direction: inbound, destination: 'Riverdale Twn Ctr', station: 'Another named stop', stationId: '99973730',
        from: at, to: at + 1000, trips: 2, records: [91003, 91004] }]
    data.finalTrips = []; data.reinstatements = []; data.warnings = []; data.metricSupport = []
    try {
      await shell.route('**/api/history/cancellations?*', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) }))
      await shell.goto(origin + '/#/intelligence/disruptions/cancellations?mode=bus&latestServiceDay=1')
      const sequences = shell.locator('section.cancellation-section').filter({ has: shell.getByRole('heading', { name: 'Consecutive cancellation events', exact: true }) })
      await sequences.getByText(outbound, { exact: true }).waitFor()
      await sequences.getByText(inbound, { exact: true }).waitFor()
      assert.equal(await sequences.locator('tbody tr').count(), 2)
      assert.equal(await sequences.getByText('120084', { exact: true }).count(), 0)
      await sequences.getByText('Another named stop', { exact: true }).waitFor()
      const evidence = shell.locator('section.cancellation-section').filter({ has: shell.getByRole('heading', { name: 'Cancellation records and evidence', exact: true }) })
      assert.equal(await evidence.locator('tbody tr').count(), 6)
      await evidence.getByText('Trip ID is not present in the bundled timetable.', { exact: true }).waitFor()
      await shell.setViewportSize({ width: 390, height: 844 })
      assert.ok(await shell.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      await shell.screenshot({ path: resolve(output, 'bus-terminal-directions.png'), fullPage: true })
      assert.deepEqual(keyWarnings, [])
    } finally { await shell.close() }
  })
  assert.deepEqual(errors, [])
} catch (error) { failure = String(error.stack || error); console.error(error); process.exitCode = 1; await page.screenshot({ path: resolve(output, 'failure.png'), fullPage: true }); await writeFile(resolve(output, 'failure.html'), await page.content()) }
finally {
  releaseRed?.()
  await writeFile(resolve(output, 'report.json'), JSON.stringify({ checks, requests, errors, failure,
    note: 'Chromium UI checks with retained-report replay and staged delayed responses; not live backend timing.' }, null, 2))
  await browser.close()
}
