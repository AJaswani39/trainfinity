import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { Worker } from 'node:worker_threads'
import { HistoryService } from './service.ts'
import type { CoverageReport, DelayReport } from '../../shared/history.ts'

test('slow overview work is coalesced and cannot block reports or ingestion; shutdown closes every worker', { timeout: 15_000 }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'trainfinity-overview-worker-'))
  const service = new HistoryService(join(directory, 'history.sqlite'), 30, 90_000)
  const keepAlive = setInterval(() => {}, 1000)
  try {
    await service.request({ kind: 'stats' })
    const workers = service as unknown as { overviewWorker: Worker; dashboardWorker: Worker; worker: Worker }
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
  } finally {
    clearInterval(keepAlive)
    await service.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
