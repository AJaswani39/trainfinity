// Read-only audit harness. Never constructs the ingestion service or starts a collector.
// Usage: node --import tsx scripts/intelligence-retained.mjs <snapshot-path> <output-json>
import { Worker } from 'node:worker_threads'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseTrendQuery } from '../server/history/trends.ts'

const [databasePath, outputPath] = process.argv.slice(2)
if (!databasePath || !outputPath) throw new Error('Provide an isolated snapshot path and output JSON path')
const results = { databasePath: resolve(databasePath), measurements: [], reports: {} }
function reader() {
  const worker = new Worker(new URL('../server/history/worker.mjs', import.meta.url), {
    workerData: { path: resolve(databasePath), retentionDays: 30, gapAfter: 90_000,
      readOnly: true, reportCacheTtl: 60_000 }, execArgv: [],
  })
  let nextId = 0
  const pending = new Map()
  const ready = new Promise((resolveReady, reject) => {
    worker.once('error', reject)
    worker.on('message', message => {
      if (message.ready) resolveReady()
      const item = pending.get(message.id)
      if (!item) return
      clearTimeout(item.timer)
      pending.delete(message.id)
      message.failed ? item.reject(new Error('Read-only report failed')) : item.resolve(message.result)
    })
  })
  return { worker, async request(command) {
    await ready
    return new Promise((resolveResult, reject) => {
      const id = ++nextId
      const timer = setTimeout(() => { pending.delete(id); reject(new Error('Audit report exceeded 120 seconds')) }, 120_000)
      pending.set(id, { resolve: resolveResult, reject, timer })
      worker.postMessage({ id, command, enqueuedAt: Date.now() })
    })
  } }
}
const reports = reader()
const overview = reader()
const archive = reader()
async function measure(name, command, target = reports) {
  const started = performance.now()
  try {
    const value = await target.request(command)
    results.reports[name] = value
    results.measurements.push({ name, ms: Math.round(performance.now() - started), bytes: Buffer.byteLength(JSON.stringify(value)), ok: true })
  } catch (error) {
    results.measurements.push({ name, ms: Math.round(performance.now() - started), ok: false, error: String(error) })
  }
  writeFileSync(outputPath, JSON.stringify(results))
  console.log(JSON.stringify(results.measurements.at(-1)))
}
try {
  await measure('coverage', { kind: 'coverage' }, overview)
  for (const mode of ['rail', 'bus']) {
    for (const kind of ['delay', 'cancellations', 'promotions', 'predictions', 'reliability']) {
      await measure(mode + '/' + kind, { kind, mode, latestServiceDay: true })
    }
    const parsed = parseTrendQuery({ mode, window: '7' })
    if (!parsed.ok) throw new Error(parsed.message)
    await measure(mode + '/trends', { kind: 'trends', query: parsed.query }, overview)
  }
  await measure('history', { kind: 'history', filter: {}, limit: 30 }, archive)
  await measure('stats', { kind: 'stats' }, archive)
  await measure('storage', { kind: 'storage' }, archive)
  await measure('alert-lifecycle', { kind: 'alert-lifecycle', filter: { minimumDuration: 0 } }, archive)
} finally {
  await Promise.all([reports, overview, archive].map(item => item.worker.terminate()))
}
