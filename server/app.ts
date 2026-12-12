import express from 'express'
import type { RailData, RailSnapshot } from '../shared/rail.ts'
import type { HistoryService } from './history/service.ts'
import { installHistoryRoutes } from './history/routes.ts'
import { installAlertRoutes } from './alerts/service.ts'

export function createApp(loadRail: () => Promise<RailData>, ttlMs: number, pollSeconds: number, history?: HistoryService, alertsTtlMs?: number) {
  const app = express()
  app.disable('x-powered-by')
  let snapshot: RailSnapshot | undefined
  let refreshAfter = 0
  let refresh: Promise<void> | undefined
  let failed = false
  const compareAlerts = alertsTtlMs === undefined ? undefined : installAlertRoutes(app, alertsTtlMs,
    () => snapshot && { ...snapshot, status: failed ? 'stale' : snapshot.status }, history)

  function refreshRail() {
    if (!refresh && Date.now() >= refreshAfter) {
      refresh = (async () => {
        try {
          const rail = await loadRail()
          const at = Date.now()
          const refreshedAt = new Date(at).toISOString()
          snapshot = { ...rail, trains: rail.trains ?? snapshot?.trains ?? [],
            positionsStale: rail.trains === null, status: 'connected', lastSuccessfulRefresh: refreshedAt,
            lastSuccessfulPositionRefresh: rail.trains === null ? snapshot?.lastSuccessfulPositionRefresh : refreshedAt,
          }
          failed = false
          history?.record({ kind: 'success', at, data: rail })
          if (compareAlerts) setImmediate(() => compareAlerts(at))
        } catch {
          failed = true
          history?.record({ kind: 'failure', at: Date.now() })
          if (compareAlerts) setImmediate(() => compareAlerts())
        }
      })().finally(() => {
        refreshAfter = Date.now() + ttlMs
        refresh = undefined
      })
    }
    return refresh
  }

  if (history) {
    installHistoryRoutes(app, history)
    async function monitor() {
      await refreshRail()
      setTimeout(() => void monitor(), Math.max(pollSeconds * 1000, refreshAfter - Date.now())).unref()
    }
    void monitor()
  }

  app.get('/api/rail', async (_request, response) => {
    response.set('Cache-Control', 'no-store')
    response.set('X-Rail-Poll-Seconds', String(pollSeconds))
    await refreshRail()
    if (!snapshot) {
      response.status(503).json({ status: 'unavailable', message: 'MARTA rail feed is unavailable.' })
      return
    }
    response.json({ ...snapshot, status: failed ? 'stale' : 'connected' })
  })

  return app
}
