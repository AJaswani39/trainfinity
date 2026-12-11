import express from 'express'
import type { RailData, RailSnapshot } from '../shared/rail.ts'

export function createApp(loadRail: () => Promise<RailData>, ttlMs: number, pollSeconds: number) {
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
          const rail = await loadRail()
          const refreshedAt = new Date().toISOString()
          snapshot = { ...rail, trains: rail.trains ?? snapshot?.trains ?? [],
            positionsStale: rail.trains === null, status: 'connected', lastSuccessfulRefresh: refreshedAt,
            lastSuccessfulPositionRefresh: rail.trains === null ? snapshot?.lastSuccessfulPositionRefresh : refreshedAt,
          }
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
