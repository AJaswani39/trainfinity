import { historySchemaVersion } from './migrations.ts'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Worker } from 'node:worker_threads'
import { EventEmitter } from 'node:events'
import { HistoryInitializingError } from './startup.ts'
import { HistoryService } from './service.ts'
import type { CoverageReport, DelayReport, StorageReport, HistoryPage, TrendReport } from '../../shared/history.ts'

test('a slow writer remains initializing after a bounded wait and can become ready later', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const worker = new EventEmitter()
  const service = Object.assign(Object.create(HistoryService.prototype), {
    worker, writerReady: false, writerStartedAt: Date.now(), writerStartupProgress: { phase: 'backup', state: 'started' },
  }) as HistoryService
  const probe = service as unknown as { waitForWriter(): Promise<void> }
  const waiting = probe.waitForWriter()
  assert.equal(probe.waitForWriter(), waiting, 'startup waits are shared')
  const rejected = assert.rejects(waiting, error => error instanceof HistoryInitializingError && error.phase === 'backup')
  t.mock.timers.tick(30_001)
  await rejected
  assert.equal(service.startupStatus?.phase, 'backup')
  assert.equal(worker.listenerCount('message'), 0)
  assert.equal(worker.listenerCount('error'), 0)
  assert.equal(worker.listenerCount('exit'), 0)
  const retry = probe.waitForWriter()
  worker.emit('message', { startup: { phase: 'migration', state: 'started' } })
  worker.emit('message', { ready: true })
  await retry
  assert.equal(worker.listenerCount('message'), 0)
})

test('writer startup failures and exits reject immediately and clean up wait listeners', async () => {
  for (const event of ['error', 'exit']) {
    const worker = new EventEmitter()
    const service = Object.assign(Object.create(HistoryService.prototype), { worker, writerReady: false }) as HistoryService
    const waiting = (service as unknown as { waitForWriter(): Promise<void> }).waitForWriter()
    const rejected = assert.rejects(waiting, event === 'error' ? /migration failed/ : /exited during startup/)
    worker.emit(event, event === 'error' ? new Error('migration failed') : 1)
    await rejected
    for (const name of ['message', 'error', 'exit']) assert.equal(worker.listenerCount(name), 0)
  }
})

test('slow overview work is coalesced and cannot block reports or ingestion; shutdown closes every worker', { timeout: 15_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-overview-worker-'))
  const service = new HistoryService(join(directory, 'history.sqlite'), 30, 90_000)
  const keepAlive = setInterval(() => {}, 1000)
  try {
    await service.request({ kind: 'stats' })
    const workers = service as unknown as { overviewWorker: Worker; dashboardWorker: Worker; diagnosticsWorker: Worker; worker: Worker }
    assert.notEqual(workers.overviewWorker, workers.dashboardWorker)
    assert.notEqual(workers.overviewWorker, workers.worker)
    const overview = workers.overviewWorker
    const post = overview.postMessage.bind(overview)
    let held: unknown
    overview.postMessage = message => { held = message }
    const coverage = service.request<CoverageReport>({ kind: 'coverage' })
    assert.equal(service.request({ kind: 'coverage' }), coverage, 'identical cold requests share one job')
    const delay = await service.request<DelayReport>({ kind: 'delay', latestServiceDay: true })
    assert.ok(delay.generatedAt)
    await service.request({ kind: 'stats' })
    assert.ok(held)
    overview.postMessage = post
    post(held)
    assert.equal((await coverage).totals.events, 0)
    await overview.terminate()
    // An overview exit must not take down either of the other workers.
    await service.request({ kind: 'delay', from: '2026-12-12', to: '2026-12-12' })
    await service.request({ kind: 'stats' })
    await service.close()
    assert.equal(workers.overviewWorker, undefined)
    assert.equal(workers.dashboardWorker, undefined)
    assert.equal(workers.worker, undefined)
    assert.equal(workers.diagnosticsWorker, undefined)
  } finally {
    clearInterval(keepAlive)
    await service.close()
    rmSync(directory, { recursive: true, force: true })
  }
})


test('retry after an HTTP timeout waits on the existing job without duplicate worker work', { timeout: 15_000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-report-retry-'))
  const service = new HistoryService(join(directory, 'history.sqlite'), 30, 90_000)
  const keepAlive = setInterval(() => {}, 1000)
  try {
    await service.request({ kind: 'stats' })
    const worker = (service as unknown as { dashboardWorker: Worker }).dashboardWorker
    const post = worker.postMessage.bind(worker)
    const held: unknown[] = []
    worker.postMessage = message => { held.push(message) }
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const command = { kind: 'cancellations', mode: 'rail' } as const
    const first = service.request(command)
    assert.equal(service.request(command), first)
    const expired = assert.rejects(first, /timed out/)
    t.mock.timers.tick(30_001)
    await expired
    const retry = service.request<{ generatedAt: number }>(command)
    assert.notEqual(retry, first)
    assert.equal(service.request(command), retry)
    assert.equal(held.length, 1, 'retry does not enqueue another expensive report')
    t.mock.timers.reset()
    worker.postMessage = post
    post(held[0])
    assert.ok((await retry).generatedAt)
  } finally {
    t.mock.timers.reset()
    await service.close()
    clearInterval(keepAlive)
    rmSync(directory, { recursive: true, force: true })
  }
})


test('expired report cache returns immediately, refreshes once, and stops serving old results at its age limit', { timeout: 15_000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-cache-revalidate-'))
  const service = new HistoryService(join(directory, 'history.sqlite'), 30, 90_000)
  const keepAlive = setInterval(() => {}, 1000)
  try {
    await service.request({ kind: 'stats' })
    const command = { kind: 'delay', mode: 'rail', latestServiceDay: true } as const
    const original = await service.request<DelayReport>(command)
    const worker = (service as unknown as { dashboardWorker: Worker }).dashboardWorker
    const post = worker.postMessage.bind(worker)
    const held: unknown[] = []
    worker.postMessage = message => { held.push(message) }
    const now = Date.now()
    t.mock.timers.enable({ apis: ['Date'], now })
    assert.equal(await service.request(command), original, 'fresh hits do not request work')
    assert.equal(held.length, 0)
    t.mock.timers.setTime(now + 61_000)
    const cached = await service.request<DelayReport>(command)
    assert.equal(cached.generatedAt, original.generatedAt)
    assert.equal(cached.cache?.status, 'refreshing')
    assert.equal(original.cache, undefined, 'cache metadata must not mutate the stored report')
    for (let index = 0; index < 3; index++) await service.request(command)
    assert.equal(held.length, 1, 'concurrent stale hits share one refresh')
    const fresh = service.request<DelayReport>(command, { fresh: true })
    worker.postMessage = post
    post(held[0])
    assert.equal((await fresh).cache, undefined)
    worker.postMessage = message => { held.push(message) }
    t.mock.timers.setTime(now + 61_000 + 300_001)
    let settled = false
    const cold = service.request<DelayReport>(command)
    void cold.then(() => { settled = true }, () => { settled = true })
    await Promise.resolve()
    assert.equal(settled, false, 'over-age cache cannot masquerade as a usable response')
    assert.equal(held.length, 2)
    worker.postMessage = post
    post(held[1])
    assert.equal((await cold).cache, undefined)
  } finally {
    t.mock.timers.reset()
    await service.close()
    clearInterval(keepAlive)
    rmSync(directory, { recursive: true, force: true })
  }
})

test('background report failures are visible and retries are rate limited', { timeout: 15_000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-cache-failure-'))
  const service = new HistoryService(join(directory, 'history.sqlite'), 30, 90_000)
  const keepAlive = setInterval(() => {}, 1000)
  try {
    await service.request({ kind: 'stats' })
    const command = { kind: 'delay', mode: 'rail', latestServiceDay: true } as const
    await service.request(command)
    const worker = (service as unknown as { dashboardWorker: Worker }).dashboardWorker
    const post = worker.postMessage.bind(worker)
    const held: { id: number }[] = []
    worker.postMessage = message => { held.push(message) }
    const now = Date.now()
    t.mock.timers.enable({ apis: ['Date'], now })
    t.mock.timers.setTime(now + 61_000)
    assert.equal((await service.request<DelayReport>(command)).cache?.status, 'refreshing')
    worker.emit('message', { id: held[0].id, failed: true })
    await new Promise<void>(resolve => setImmediate(resolve))
    assert.equal((await service.request<DelayReport>(command)).cache?.status, 'refresh-failed')
    assert.equal(held.length, 1, 'failed refresh is not retried for every request')
    t.mock.timers.setTime(now + 92_000)
    assert.equal((await service.request<DelayReport>(command)).cache?.status, 'refreshing')
    assert.equal(held.length, 2)
    const result = service.request<DelayReport>(command, { fresh: true })
    worker.postMessage = post
    post(held[1])
    assert.equal((await result).cache, undefined)
  } finally {
    t.mock.timers.reset()
    await service.close()
    clearInterval(keepAlive)
    rmSync(directory, { recursive: true, force: true })
  }
})


test('slow storage and coverage cannot block ingestion or bus trends; diagnostics recover independently', { timeout: 20_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-diagnostics-isolation-'))
  const service = new HistoryService(join(directory, 'history.sqlite'), 30, 90_000)
  const keepAlive = setInterval(() => {}, 1000)
  try {
    await service.request({ kind: 'stats' })
    const workers = service as unknown as { diagnosticsWorker: Worker; overviewWorker: Worker; dashboardWorker: Worker; worker: Worker }
    assert.equal(new Set([workers.diagnosticsWorker, workers.overviewWorker, workers.dashboardWorker, workers.worker]).size, 4)
    const diagnostics = workers.diagnosticsWorker
    const overview = workers.overviewWorker
    const postDiagnostics = diagnostics.postMessage.bind(diagnostics)
    const postOverview = overview.postMessage.bind(overview)
    let heldStorage: unknown
    let heldCoverage: unknown
    diagnostics.postMessage = message => { heldStorage = message }
    overview.postMessage = message => { heldCoverage = message }
    const storage = service.request<StorageReport>({ kind: 'storage', fresh: true })
    const coverage = service.request<CoverageReport>({ kind: 'coverage' })
    assert.ok(heldStorage)
    assert.ok(heldCoverage)
    const at = Date.parse('2020-01-13T04:59:50Z')
    service.record({ kind: 'success', at, data: { trains: [], arrivals: [{
      id: 'ingestion-test', station: 'FIVE POINTS', line: 'RED', direction: 'N', destination: 'North Springs',
      trainId: '401', arrivalAt: at + 60_000, observedAt: at, realtime: true, delaySeconds: 0,
    }] } })
    const history = await service.request<HistoryPage>({ kind: 'history', filter: {}, limit: 1 })
    assert.ok(history.events.length > 0, 'samples persist while both expensive readers are held')
    const busTrend = await service.request<TrendReport>({ kind: 'trends', query: { mode: 'bus', window: 7 } })
    assert.equal(busTrend.scope.mode, 'bus', 'bus trends do not wait for coverage')
    diagnostics.postMessage = postDiagnostics
    overview.postMessage = postOverview
    postDiagnostics(heldStorage)
    postOverview(heldCoverage)
    assert.equal((await storage).schemaVersion, historySchemaVersion)
    assert.ok((await coverage).totals.events > 0)
    const writer = workers.worker
    await diagnostics.terminate()
    const recovered = await service.request<StorageReport>({ kind: 'storage', fresh: true })
    assert.equal(recovered.schemaVersion, historySchemaVersion)
    assert.notEqual(workers.diagnosticsWorker, diagnostics)
    assert.equal(workers.worker, writer, 'recovery does not restart ingestion')
    await service.close()
    assert.equal(workers.diagnosticsWorker, undefined)
  } finally {
    await service.close()
    clearInterval(keepAlive)
    rmSync(directory, { recursive: true, force: true })
  }
})


test('a full report-worker queue does not consume diagnostics or coverage capacity', { timeout: 20_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-worker-capacity-'))
  const service = new HistoryService(join(directory, 'history.sqlite'), 30, 90_000)
  const keepAlive = setInterval(() => {}, 1000)
  try {
    await service.request({ kind: 'stats' })
    const worker = (service as unknown as { dashboardWorker: Worker }).dashboardWorker
    const post = worker.postMessage.bind(worker)
    worker.postMessage = () => {}
    const held = Array.from({ length: 8 }, (_, index) => service.request({ kind: 'delay', mode: 'bus', line: String(index) }))
    const completion = Promise.allSettled(held)
    await assert.rejects(service.request({ kind: 'delay', mode: 'bus', line: 'overflow' }), /queue is full/)
    assert.equal((await service.request<StorageReport>({ kind: 'storage', fresh: true })).schemaVersion, historySchemaVersion)
    assert.equal((await service.request<CoverageReport>({ kind: 'coverage' })).totals.events, 0)
    await service.request({ kind: 'history', filter: {}, limit: 1 })
    worker.postMessage = post
    await service.close()
    assert.equal((await completion).length, 8)
  } finally {
    await service.close()
    clearInterval(keepAlive)
    rmSync(directory, { recursive: true, force: true })
  }
})
