import express from 'express'
import type { RailSnapshot, Train } from '../shared/rail.ts'

export function createApp(loadTrains: () => Promise<Train[]>, ttlMs: number, pollSeconds: number) {
  const app = express()
  app.disable('x-powered-by')
  let snapshot: RailSnapshot | undefined
  let refreshAfter = 0
  let refresh: Promise<void> | undefined
  let failed = false

  app.get('/api/rail', async (_request, response) => {
    response.set('Cache-Control', 'no-store')
    response.set('X-Rail-Poll-Seconds', String(pollSeconds))
    if (!refresh && Date.now() >= refreshAfter) {
      refresh = (async () => {
        try {
          const trains = await loadTrains()
          snapshot = { trains, status: 'connected', lastSuccessfulRefresh: new Date().toISOString() }
          failed = false
        } catch {
          failed = true
        }
      })().finally(() => {
        refreshAfter = Date.now() + ttlMs
        refresh = undefined
      })
    }
    await refresh
    if (!snapshot) {
      response.status(503).json({ status: 'unavailable', message: 'MARTA rail feed is unavailable.' })
      return
    }
    response.json({ ...snapshot, status: failed ? 'stale' : 'connected' })
  })

  return app
}
