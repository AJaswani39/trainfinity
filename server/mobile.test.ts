import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { androidOrigin, validateBackend } from '../shared/backendOrigin.ts'
import { createApp } from './app.ts'

test('Android backend configuration accepts only an HTTPS origin without credentials', () => {
  assert.equal(validateBackend(' https://transit.example.test:8443/ '), 'https://transit.example.test:8443')
  for (const input of ['http://10.0.2.2:3001', androidOrigin, 'https://a.test/path', 'https://a.test/?key=demo',
    'https://user:pass@a.test', 'https://a.test/#fragment', '']) {
    assert.equal(validateBackend(input), undefined)
  }
})

test('Express allows the Android WebView to read health and the existing rail polling header', async () => {
  const app = createApp(async () => ({ trains: [], arrivals: [] }), 1000, 30)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const base = 'http://127.0.0.1:' + address.port
    const health = await fetch(base + '/api/health', { headers: { Origin: androidOrigin } })
    assert.equal(health.status, 204)
    assert.equal(health.headers.get('x-trainfinity-health'), '1')
    assert.equal(await health.text(), '')
    assert.equal(health.headers.get('access-control-allow-origin'), androidOrigin)
    assert.equal(health.headers.get('cache-control'), 'no-store')
    const rail = await fetch(base + '/api/rail', { headers: { Origin: androidOrigin } })
    assert.equal(rail.headers.get('access-control-expose-headers'), 'X-Rail-Poll-Seconds,X-Trainfinity-Health')
    assert.equal(rail.headers.get('x-rail-poll-seconds'), '30')
    const other = await fetch(base + '/api/health', { headers: { Origin: 'https://other.example.test' } })
    assert.equal(other.headers.get('access-control-allow-origin'), null)
  } finally { server.close() }
})

test('backend health is independent of upstream availability and never fetches MARTA', async () => {
  let calls = 0
  const app = createApp(async () => {
    calls += 1
    throw new Error('upstream unavailable')
  }, 1000, 30)
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const base = 'http://127.0.0.1:' + address.port
    assert.equal((await fetch(base + '/api/health', { method: 'HEAD' })).status, 204)
    assert.equal(calls, 0)
    const rail = await fetch(base + '/api/rail')
    assert.equal(rail.status, 503)
    assert.deepEqual(await rail.json(), { status: 'unavailable', message: 'MARTA rail feed is unavailable.' })
    assert.equal((await fetch(base + '/api/health')).status, 204)
    assert.equal(calls, 1)
  } finally { server.close() }
})
