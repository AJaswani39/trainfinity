import assert from 'node:assert/strict'
import { test } from 'node:test'
import express from 'express'
import { installHistoryRoutes } from './routes.ts'
import type { HistoryService } from './service.ts'

test('report exports preserve the on-screen command and validation for every report', async () => {
  const commands: unknown[] = []
  const app = express()
  installHistoryRoutes(app, { request: async (command: unknown) => { commands.push(command); return { generatedAt: 123, sampleSize: 7 } } } as unknown as HistoryService)
  const server = app.listen(0, '127.0.0.1')
  await new Promise<void>(resolve => server.once('listening', resolve))
  const address = server.address() as { port: number }
  const base = 'http://127.0.0.1:' + address.port
  try {
    for (const kind of ['coverage', 'delay', 'cancellations', 'promotions', 'predictions', 'reliability', 'trends']) {
      const params = 'mode=bus&line=84&station=123&from=2026-12-01&to=2026-12-07&window=7&finalTripsOnly=true&finalConnectionsOnly=true&transferMode=bus-to-bus&evidenceQuality=observed'
      const screen = await fetch(base + '/api/history/' + kind + '?' + params)
      assert.equal(screen.status, 200)
      const expected = commands.at(-1)
      for (const format of ['csv', 'json']) {
        const exported = await fetch(base + '/api/history/export/report?kind=' + kind + '&format=' + format + '&' + params)
        assert.equal(exported.status, 200)
        assert.deepEqual(commands.at(-1), expected, kind + ' export command')
        assert.match(await exported.text(), /123/)
      }
    }
    const summary = await fetch(base + '/api/history/rail-cancellation-summary')
    assert.equal(summary.status, 200)
    assert.deepEqual(commands.at(-1), { kind: 'rail-cancellation-summary' })
    const count = commands.length
    const invalid = await fetch(base + '/api/history/export/report?kind=delay&from=invalid')
    assert.equal(invalid.status, 400)
    assert.equal(commands.length, count)
    for (const kind of ['delay', 'cancellations', 'promotions', 'predictions', 'reliability', 'trends']) {
      for (const query of ['mode=combined', 'from=2026-02-30&to=2026-03-01', 'from=2026-12-03&to=2026-12-01', 'from=2026-12-01junk']) {
        const before = commands.length
        const screen = await fetch(base + '/api/history/' + kind + '?' + query)
        const exported = await fetch(base + '/api/history/export/report?kind=' + kind + '&' + query)
        assert.equal(screen.status, 400, kind + ' invalid screen scope')
        assert.equal(exported.status, 400, kind + ' invalid export scope')
        assert.equal(commands.length, before, 'invalid scope never reaches a worker')
      }
    }
  } finally { await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())) }
})
