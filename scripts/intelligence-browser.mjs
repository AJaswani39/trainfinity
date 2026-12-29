// Browser regression against the real dashboard, with explicit retained-report replay.
// Requires a Vite server, retained.json from intelligence-retained.mjs, and a local Playwright install.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { access, readFile, writeFile, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

const require = createRequire(import.meta.url)
const { chromium } = require(resolve('.trainfinity/browser-tools/node_modules/playwright'))
const origin = process.env.INTELLIGENCE_QA_ORIGIN || 'http://localhost:5173'
const output = resolve('.trainfinity/phase932')
await mkdir(output, { recursive: true })
const baselineAvailable = !process.argv.includes('--current-only') && await access(resolve(output, 'baseline.html')).then(() => true, () => false)
const comparisonVersions = baselineAvailable ? ['before', 'after'] : ['after']
// Development-only test mount, outside the shipped app, exercising the real component.
await writeFile(resolve(output, 'harness.html'), `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<script type="module" src="/@vite/client"></script><script type="module">import R from '/@react-refresh';R.injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;window.__vite_plugin_react_preamble_installed__=true;</script></head>
<body style="overflow:auto;height:auto;padding:12px"><div id="root"></div><script type="module">
import React,{Profiler,useState} from 'react';import {createRoot} from 'react-dom/client';import {Provider} from 'react-redux';
import {store} from '/src/store.ts';import Dashboard from '/src/history/IntelligenceDashboard.tsx';import '/src/index.css';import '/src/App.css';
window.qa={commits:[],longTasks:[],paths:[]};new PerformanceObserver(list=>qa.longTasks.push(...list.getEntries().map(e=>({start:e.startTime,duration:e.duration})))).observe({type:'longtask',buffered:true});
function Harness(){const [active,setActive]=useState(true);return React.createElement(Provider,{store},React.createElement('button',{onClick:()=>setActive(v=>!v)},'Toggle dashboard activity'),React.createElement(Profiler,{id:'intelligence',onRender:(id,phase,actualDuration)=>qa.commits.push({phase,actualDuration,at:performance.now()})},React.createElement(Dashboard,{active,onPath:id=>qa.paths.push(id)})));}
createRoot(document.getElementById('root')).render(React.createElement(Harness));</script></body></html>`)
const retained = JSON.parse(await readFile(resolve(output, 'retained.json'), 'utf8'))
const checks = []
const requests = []
const errors = []
let failure
let delayOld = false
let releaseOld
let failDelay = false
let emptyArchive = false
let delayArchivePagination = false
let releaseArchivePagination
const browser = await chromium.launch({ executablePath: process.env.INTELLIGENCE_QA_BROWSER || 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true })
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, timezoneId: 'America/New_York' })
async function replay(route) {
  const url = new URL(route.request().url())
  requests.push({ path: url.pathname, params: Object.fromEntries(url.searchParams) })
  if (url.pathname === '/api/health') return route.fulfill({ status: 204, headers: { 'X-Trainfinity-Health': '1' } })
  if (url.pathname === '/api/history/export/report') return route.fulfill({ status: 200, headers: { 'Content-Disposition': 'attachment; filename="report.json"' }, body: '{"replay":true}' })
  const kind = url.pathname.replace('/api/history/', '')
  let key = ['coverage', 'stats', 'storage', 'alert-lifecycle'].includes(kind) ? kind : (url.searchParams.get('mode') || 'rail') + '/' + kind
  if (url.pathname === '/api/history') key = 'history'
  let data = structuredClone(retained.reports[key])
  if (url.pathname === '/api/alerts') data = { alerts: [], conflicts: [], sources: Object.fromEntries(['MARTA website', 'GTFS alerts', 'GTFS trip updates'].map(source => [source, { fresh: true, refreshedAt: Date.now() }])) }
  if (kind === 'delay') {
    if (failDelay) return route.fulfill({ status: 503, body: '{}' })
    data.warnings.push({ code: 'qa-scope', severity: 'info', message: 'QA response scope ' + (url.searchParams.get('line') || 'all') })
    if (delayOld && url.searchParams.get('line') === 'RED') await new Promise(resolveOld => { releaseOld = resolveOld })
  }
  if (kind === 'alert-lifecycle') data.next = url.searchParams.get('offset') === '20' ? null : 20
  if (url.pathname === '/api/history' && emptyArchive) data = { events: [], next: null }
  if (url.pathname === '/api/history' && url.searchParams.has('before') && delayArchivePagination) {
    data = { events: [{ ...data.events[0], id: 912345678, destination: 'QA obsolete pagination page' }], next: null }
    await new Promise(resolvePage => { releaseArchivePagination = resolvePage })
  }
  try { return await route.fulfill({ status: data ? 200 : 503, contentType: 'application/json', body: JSON.stringify(data || {}) }) }
  catch (error) { if (!/closed|cancel|intercept|handled/i.test(String(error))) throw error }
}
await context.route('**/api/**', replay)
const page = await context.newPage()
page.setDefaultTimeout(8000)
page.on('pageerror', error => errors.push(error.message))
const shared = () => page.locator('#intelligence-filters')
const apply = () => shared().getByRole('button', { name: 'Apply filters', exact: true }).click()
const settle = async () => {
  // Scope requests deliberately wait 150 ms; networkidle alone can already be satisfied.
  await page.waitForTimeout(250)
  await page.waitForFunction(() => ![...document.querySelectorAll('.intelligence-dashboard > details[open] [role="status"]')]
    .some(element => /^Loading /i.test(element.textContent || '')), undefined, { timeout: 30000 })
  await page.waitForLoadState('networkidle')
}
const latest = path => requests.filter(item => item.path === path && (path !== '/api/history/cancellations'
  || item.params.latestServiceDay === '1' || item.params.from || item.params.to)).at(-1)?.params
async function check(name, run) {
  if (process.argv.includes('--timers-only') && !/diagnostic polling|debounce window/.test(name)) return
  await run(); checks.push(name); console.log('PASS ' + name)
}
try {
  await page.goto(origin + '/.trainfinity/phase932/harness.html')
  await settle()
  await check('nine named navigation targets open, focus and preserve report rendering', async () => {
    const links = page.getByRole('navigation', { name: 'Intelligence sections' }).getByRole('link')
    assert.equal(await links.count(), 9)
    for (let index = 0; index < 9; index++) {
      const link = links.nth(index)
      const id = await link.getAttribute('aria-controls')
      await link.click()
      await page.waitForFunction(id => document.activeElement === document.querySelector('#' + id + ' > summary'), id)
      assert.equal(await page.locator('#' + id).getAttribute('open'), '')
    }
    await settle()
    assert.equal(await page.locator('.intelligence-dashboard > details[open]').count(), 9)
    assert.equal(await page.getByText('Something went wrong', { exact: false }).count(), 0)
  })
  await check('keyboard summary toggle and return-to-filters focus', async () => {
    const summary = page.locator('#delays > summary')
    await summary.focus(); await page.keyboard.press('Space')
    assert.equal(await page.locator('#delays').getAttribute('open'), null)
    await page.keyboard.press('Enter'); await settle()
    await page.locator('#delays .intelligence-back').click()
    await page.waitForFunction(() => document.activeElement === document.querySelector('#intelligence-filters select'))
  })
  await check('shared line, inclusive dates, category and exact-hour project to supported reports', async () => {
    await shared().locator('select').nth(1).selectOption('GOLD')
    await shared().locator('input[type=date]').nth(0).fill('2026-12-01')
    await shared().locator('input[type=date]').nth(1).fill('2026-12-03')
    await shared().getByLabel('Time of day (Trends)').selectOption('morning')
    await shared().getByLabel('Atlanta hour (Reliability)').fill('0')
    await apply(); await settle()
    for (const kind of ['delay', 'cancellations', 'promotions', 'predictions', 'reliability', 'trends']) {
      const query = latest('/api/history/' + kind)
      assert.equal(query.line, 'GOLD'); assert.equal(query.from, '2026-12-01'); assert.equal(query.to, '2026-12-03')
      assert.equal(query.latestServiceDay, undefined)
    }
    assert.equal(latest('/api/history/reliability').timeOfDay, '0')
    assert.equal(latest('/api/history/trends').timeOfDay, 'morning')
    assert.equal(latest('/api/history/delay').timeOfDay, undefined)
    assert.equal(latest('/api/history/coverage').line, undefined)
  })
  await check('section-specific prediction, reliability, promotion, trend, archive and lifecycle controls', async () => {
    await page.locator('#prediction').getByLabel('Final trips only').check()
    await page.locator('#prediction').getByRole('button', { name: 'Apply filters', exact: true }).click(); await settle()
    assert.equal(latest('/api/history/predictions').finalTripsOnly, 'true')
    await page.locator('#connection').getByLabel('Evidence Quality').selectOption('observed')
    await page.locator('#connection').getByLabel('Transfer Mode').selectOption('rail-to-rail')
    await page.locator('#connection').getByLabel('Final connections only').check()
    await page.locator('#connection').getByRole('button', { name: 'Apply filters', exact: true }).click(); await settle()
    assert.equal(latest('/api/history/reliability').evidenceQuality, 'observed')
    assert.equal(latest('/api/history/reliability').finalConnectionsOnly, 'true')
    await page.locator('#final').getByLabel('Destination').selectOption('DORAVILLE')
    await page.locator('#final').getByRole('button', { name: 'Apply filters', exact: true }).click(); await settle()
    assert.equal(latest('/api/history/promotions').destination, 'DORAVILLE')
    await page.locator('#trends').getByRole('combobox', { name: /^Window/ }).selectOption('14')
    await page.locator('#trends').getByRole('combobox', { name: /^Day of week/ }).selectOption('Monday')
    await page.locator('#trends').getByRole('button', { name: 'Apply filters', exact: true }).click(); await settle()
    assert.equal(latest('/api/history/trends').window, '14'); assert.equal(latest('/api/history/trends').dayOfWeek, 'Monday')
    await page.locator('#archive').getByLabel('Destination').fill('DORAVILLE')
    await page.locator('#archive').getByLabel('Service date').fill('2026-12-01')
    await page.locator('#archive').getByRole('button', { name: 'Apply filters', exact: true }).click(); await settle()
    assert.equal(latest('/api/history').date, '2026-12-01')
    assert.equal(latest('/api/history').destination, 'DORAVILLE')
    await page.locator('#lifecycle').getByLabel('Observed span').selectOption('30'); await settle()
    assert.equal(latest('/api/history/alert-lifecycle').minutes, '30')
  })
  await check('date bounds and unsupported trend ranges do not send rejected report jobs', async () => {
    await shared().locator('input[type=date]').nth(1).fill('2026-11-30')
    assert.equal(await shared().locator('button[type=submit]').isDisabled(), true)
    await shared().locator('input[type=date]').nth(1).fill('')
    const before = requests.filter(item => item.path === '/api/history/trends').length
    await apply(); await settle()
    assert.equal(requests.filter(item => item.path === '/api/history/trends').length, before)
    assert.match(await page.locator('#trends').innerText(), /requires both start and end dates/)
    await shared().locator('input[type=date]').nth(0).fill('')
    await apply(); await settle()
    assert.equal(latest('/api/history/delay').latestServiceDay, '1')
  })
  await check('pagination resets when shared scope changes', async () => {
    await page.locator('#archive').getByRole('button', { name: 'Earlier events', exact: true }).click(); await settle()
    assert.ok(latest('/api/history').before)
    await page.locator('#lifecycle').getByRole('button', { name: 'More incidents', exact: true }).click(); await settle()
    assert.equal(latest('/api/history/alert-lifecycle').offset, '20')
    await shared().locator('select').nth(1).selectOption('BLUE'); await apply(); await settle()
    assert.equal(latest('/api/history').before, undefined)
    assert.equal(latest('/api/history/alert-lifecycle').offset, '0')
  })
  await check('rail-to-bus clears shared and specialized filters; combined aggregate is unavailable', async () => {
    await page.locator('#connection').getByLabel('Incoming Route').selectOption('RED')
    await page.locator('#connection').getByRole('button', { name: 'Apply filters', exact: true }).click(); await settle()
    await shared().locator('select').nth(0).selectOption('bus')
    await shared().getByLabel('Bus route', { exact: true }).fill('84')
    await shared().getByLabel('Bus stop ID', { exact: true }).fill('123')
    await apply(); await settle()
    for (const kind of ['delay', 'cancellations', 'promotions', 'predictions', 'reliability', 'trends']) assert.equal(latest('/api/history/' + kind).mode, 'bus')
    assert.equal(latest('/api/history/reliability').incomingRoute, undefined)
    assert.equal(latest('/api/history/reliability').transferMode, undefined)
    assert.equal(latest('/api/history/reliability').line, '84')
    assert.match(await page.locator('#connection').innerText(), /not observed boarding outcomes or confidence scores/)
    assert.equal(await page.locator('#connection').getByText('Modeled connection sample quality', { exact: true }).count(), 1)
    assert.equal(await page.locator('#connection').getByText('Median transfer margin (predicted)', { exact: true }).count(), 1)
    assert.equal(latest('/api/history').line, undefined)
    assert.equal(latest('/api/history/alert-lifecycle').line, '')
    assert.equal(await shared().locator('option[value=combined]').isDisabled(), true)
    await shared().locator('select').nth(0).selectOption('rail'); await apply(); await settle()
    assert.equal(latest('/api/history/delay').line, undefined)
    assert.equal(latest('/api/history/delay').station, undefined)
  })
  await check('bus evidence quality remains selectable and reaches the reliability report', async () => {
    await shared().locator('select').nth(0).selectOption('bus')
    await shared().getByLabel('Bus route', { exact: true }).fill('84')
    await shared().getByLabel('Bus stop ID', { exact: true }).fill('123')
    await apply(); await settle()
    assert.equal(latest('/api/history/reliability').mode, 'bus')
    const evidence = page.locator('#connection').getByLabel('Evidence Quality')
    await evidence.selectOption('all')
    assert.equal(await page.locator('#connection').getByLabel('Transfer Mode').locator('option[value=rail-to-rail]').isDisabled(), true)
    await page.locator('#connection').getByRole('button', { name: 'Apply filters', exact: true }).click()
    await settle()
    assert.equal(latest('/api/history/reliability').evidenceQuality, 'all')
    assert.match(await page.locator('#connection').innerText(), /No observed feasibility data available/)
    await shared().locator('select').nth(0).selectOption('rail')
    await apply(); await settle()
  })
  await check('old delayed report never replaces a newer scope and old data disappears during loading', async () => {
    delayOld = true
    const oldRequest = page.waitForRequest(request => request.url().includes('/api/history/delay?') && new URL(request.url()).searchParams.get('line') === 'RED')
    await shared().locator('select').nth(1).selectOption('RED'); await apply(); await oldRequest
    assert.equal(await page.locator('#delays .delay-dashboard').count(), 0)
    assert.match(await page.locator('#delays').innerText(), /Loading delay report/)
    await shared().locator('select').nth(1).selectOption('GOLD'); await apply()
    await page.locator('#delays').getByText('QA response scope GOLD').waitFor()
    releaseOld(); delayOld = false; await settle()
    assert.equal(await page.locator('#delays').getByText('QA response scope RED').count(), 0)
  })
  await check('archive pagination rejects obsolete responses even after returning to the same scope', async () => {
    delayArchivePagination = true
    const older = page.waitForRequest(request => new URL(request.url()).pathname === '/api/history' && new URL(request.url()).searchParams.has('before'))
    await page.locator('#archive').getByRole('button', { name: 'Earlier events', exact: true }).click(); await older
    await shared().locator('select').nth(1).selectOption('BLUE'); await apply(); await settle()
    await shared().locator('select').nth(1).selectOption('GOLD'); await apply(); await settle()
    releaseArchivePagination(); delayArchivePagination = false; await settle()
    assert.equal(await page.locator('#archive').getByText('QA obsolete pagination page', { exact: false }).count(), 0)
    assert.equal(await page.locator('#archive .history-timeline > li').count(), retained.reports.history.events.length)
  })
  await check('failed same-scope refresh preserves data with an explicit stale warning', async () => {
    failDelay = true
    await page.evaluate(async () => {
      const polls = await import('/src/pollfinity.ts')
      polls.refreshPollDiagnostics()
      for (const entry of polls.getPollDiagnostics().entries) if (entry.key.startsWith('history:/api/history/delay?')) polls.kickPoll(entry.key)
    })
    await page.locator('#delays').getByRole('alert').filter({ hasText: 'may be stale' }).waitFor()
    assert.equal(await page.locator('#delays .delay-dashboard').count(), 1)
    failDelay = false
  })
  await check('archive empty state and complete inactive subscription cleanup', async () => {
    emptyArchive = true
    await shared().locator('select').nth(1).selectOption('BLUE'); await apply(); await settle()
    await page.locator('#archive').getByText('No history matches these filters.', { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Toggle dashboard activity' }).click(); await settle()
    const active = await page.evaluate(async () => { const polls = await import('/src/pollfinity.ts'); polls.refreshPollDiagnostics(); return polls.getPollDiagnostics().entries })
    assert.deepEqual(active, [])
    await page.getByRole('button', { name: 'Toggle dashboard activity' }).click(); await settle()
    await page.getByRole('button', { name: 'Collapse all sections' }).click(); await settle()
    assert.equal(await page.locator('.intelligence-dashboard > details[open]').count(), 0)
  })
  await check('desktop and mobile app viewports, scrolling, filters and focus', async () => {
    for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }, { width: 320, height: 740 }]) {
      const mobile = viewport.width < 1000
      const testContext = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile, timezoneId: 'Pacific/Honolulu' })
      await testContext.route('**/api/**', replay)
      const screen = await testContext.newPage(); screen.setDefaultTimeout(8000)
      screen.on('pageerror', error => errors.push(error.message))
      await screen.goto(origin); await screen.waitForLoadState('domcontentloaded')
      if (mobile) await screen.locator('#mobile-view-more').click()
      await screen.locator('details[data-panel=more] > summary').filter({ hasText: /^Intelligence Dashboard$/ }).click()
      await screen.locator('#intelligence-filters').waitFor()
      if (mobile) await screen.getByRole('button', { name: 'Expand panel', exact: true }).click()
      if (mobile) assert.equal(await screen.getByRole('button', { name: 'Close panel', exact: true }).evaluate(element => {
        const box = element.getBoundingClientRect()
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
        return element === hit || element.contains(hit)
      }), true, 'expanded sheet close button must not be covered by map refresh')
      await screen.locator('#intelligence-filters').scrollIntoViewIfNeeded()
      await screen.screenshot({ path: resolve(output, 'after-' + viewport.width + '-filters.png'), scale: 'css' })
      const sections = screen.getByRole('navigation', { name: 'Intelligence sections' }).getByRole('link')
      for (let index = 0; index < 9; index++) await sections.nth(index).click()
      await screen.waitForTimeout(250); await screen.waitForLoadState('networkidle')
      assert.equal(await screen.locator('.intelligence-dashboard > details[open]').count(), 9)
      await screen.locator('#connection > summary').scrollIntoViewIfNeeded()
      await screen.screenshot({ path: resolve(output, 'after-' + viewport.width + '-dense.png'), scale: 'css' })
      await screen.getByRole('navigation', { name: 'Intelligence sections' }).getByRole('link', { name: 'Delays', exact: true }).click()
      await screen.locator('#delays .intelligence-back').click()
      await screen.waitForFunction(() => document.activeElement === document.querySelector('#intelligence-filters select'))
      const fit = await screen.evaluate(() => ({ viewport: innerWidth, width: document.documentElement.scrollWidth, controls: [...document.querySelectorAll('#intelligence-filters input, #intelligence-filters select')].map(element => element.getBoundingClientRect().toJSON()) }))
      assert.ok(fit.width <= fit.viewport, JSON.stringify(fit))
      assert.ok(fit.controls.every(box => box.x >= 0 && box.right <= fit.viewport))
      await screen.screenshot({ path: resolve(output, 'after-' + viewport.width + '-navigation.png'), scale: 'css' })
      await testContext.close()
    }
  })
  await check('archive diagnostic polling is bounded and collapsed storage suspends its subscription', async () => {
    const measurements = []
    for (const version of comparisonVersions) {
      const diagnosticContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
      await diagnosticContext.route('**/api/**', replay)
      await diagnosticContext.addInitScript(() => localStorage.setItem('trainfinity:intelligence-dashboard:open-sections', JSON.stringify({ archive: true })))
      const diagnosticPage = await diagnosticContext.newPage(); diagnosticPage.setDefaultTimeout(15000)
      await diagnosticPage.clock.install({ time: new Date('2026-12-29T16:00:00Z') })
      await diagnosticPage.clock.pauseAt(new Date('2026-12-29T16:00:01Z'))
      const start = requests.length
      await diagnosticPage.goto(origin + '/.trainfinity/phase932/' + (version === 'before' ? 'baseline.html' : 'harness.html'))
      for (let index = 0; index < 40; index++) {
        await diagnosticPage.clock.fastForward(100); await diagnosticPage.waitForTimeout(50)
        if (await diagnosticPage.locator('.storage-overview').getByText(/^Total database size/).count()) break
      }
      await diagnosticPage.locator('.storage-overview').getByText(/^Total database size/).waitFor()
      for (let index = 0; index < 2; index++) { await diagnosticPage.clock.fastForward(31000); await diagnosticPage.waitForTimeout(100) }
      const diagnosticRequests = requests.slice(start)
      const stats = diagnosticRequests.filter(item => item.path === '/api/history/stats').length
      const storage = diagnosticRequests.filter(item => item.path === '/api/history/storage').length
      await diagnosticPage.locator('.storage-overview > summary').press('Enter')
      await diagnosticPage.waitForTimeout(100)
      const beforeCollapseWindow = requests.filter(item => item.path === '/api/history/storage').length
      await diagnosticPage.clock.fastForward(61000); await diagnosticPage.waitForTimeout(100)
      const collapsedStorageRequests = requests.filter(item => item.path === '/api/history/storage').length - beforeCollapseWindow
      measurements.push({ version, virtualWindowMs: 62000, stats, storage, collapsedStorageRequests })
      await diagnosticContext.close()
    }
    const before = measurements.find(item => item.version === 'before')
    const after = measurements.find(item => item.version === 'after')
    if (before) { assert.equal(before.stats, 3); assert.equal(before.storage, 3) }
    assert.equal(after.stats, 2); assert.equal(after.storage, 2)
    assert.equal(after.collapsedStorageRequests, 0)
    await writeFile(resolve(output, 'diagnostic-polling.json'), JSON.stringify(measurements, null, 2))
  })
  await check('rapid scopes within the debounce window coalesce before report dispatch', async () => {
    const measurements = []
    for (const version of comparisonVersions) {
      const rapidContext = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
      await rapidContext.route('**/api/**', replay)
      await rapidContext.addInitScript(() => localStorage.setItem('trainfinity:intelligence-dashboard:open-sections', JSON.stringify({ delay: true })))
      const rapidPage = await rapidContext.newPage(); rapidPage.setDefaultTimeout(15000)
      await rapidPage.clock.install({ time: new Date('2026-12-29T16:00:00Z') })
      await rapidPage.clock.pauseAt(new Date('2026-12-29T16:00:01Z'))
      await rapidPage.goto(origin + '/.trainfinity/phase932/' + (version === 'before' ? 'baseline.html' : 'harness.html'))
      await rapidPage.locator('.intelligence-dashboard').waitFor(); await rapidPage.waitForTimeout(100)
      for (let index = 0; index < 40; index++) {
        await rapidPage.clock.fastForward(100); await rapidPage.waitForTimeout(50)
        if (await rapidPage.locator('.delay-dashboard').count()) break
      }
      await rapidPage.locator('.delay-dashboard').waitFor()
      const start = requests.filter(item => item.path === '/api/history/delay').length
      for (const line of ['RED', 'GOLD', 'BLUE']) {
        await rapidPage.locator('.intelligence-dashboard > form select').nth(1).selectOption(line)
        await rapidPage.locator('.intelligence-dashboard > form button[type=submit]').press('Enter')
        await rapidPage.clock.fastForward(10); await rapidPage.waitForTimeout(50)
      }
      await rapidPage.clock.fastForward(200); await rapidPage.waitForTimeout(100)
      const dispatched = requests.filter(item => item.path === '/api/history/delay').length - start
      measurements.push({ version, dispatched, scopeSpacingVirtualMs: 10, flushVirtualMs: 200 })
      await rapidContext.close()
    }
    const before = measurements.find(item => item.version === 'before')
    if (before) assert.equal(before.dispatched, 3)
    assert.equal(measurements.find(item => item.version === 'after').dispatched, 1)
    await writeFile(resolve(output, 'rapid-scopes-virtual.json'), JSON.stringify(measurements, null, 2))
  })
  assert.deepEqual(errors, [])
} catch (error) {
  failure = String(error)
  throw error
} finally {
  await writeFile(resolve(output, process.argv.includes('--timers-only') ? 'timer-regression.json' : 'browser-regression.json'), JSON.stringify({ checks, requests, errors, failure, baselineAvailable, comparisons: baselineAvailable ? 'before/after' : 'current only; baseline comparisons unavailable or explicitly skipped', note: 'Actual Chromium interactions; retained-report replay plus explicitly staged failures, delays and empty pages. Not live HTTP/SQL timings.' }, null, 2))
  await browser.close()
}
