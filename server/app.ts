import express from 'express'
import cors from 'cors'
import { androidOrigin } from '../shared/backendOrigin.ts'
import type { RailData, RailSnapshot } from '../shared/rail.ts'
import type { HistoryService } from './history/service.ts'
import { installHistoryRoutes } from './history/routes.ts'
import { installAlertRoutes } from './alerts/service.ts'
import { installBusRoutes } from './busRoutes.ts'

export function createApp(loadRail: () => Promise<RailData>, ttlMs: number, pollSeconds: number, history?: HistoryService,
  alertsTtlMs?: number, busTtlMs?: number) {
  const app = express()
  app.disable('x-powered-by')
  app.use('/api', cors({ origin: (origin, callback) => callback(null, origin === androidOrigin), methods: ['GET', 'HEAD'],
    exposedHeaders: ['X-Rail-Poll-Seconds', 'X-Trainfinity-Health'] }))
  app.get('/api/health', (_request, response) => response.set({ 'Cache-Control': 'no-store', 'X-Trainfinity-Health': '1' }).status(204).end())
  let snapshot: RailSnapshot | undefined
  let refreshAfter = 0
  let refresh: Promise<void> | undefined
  let failed = false
  const rail = () => snapshot && { ...snapshot, status: failed ? 'stale' as const : snapshot.status }
  const alertRoutes = alertsTtlMs === undefined ? undefined : installAlertRoutes(app, alertsTtlMs, rail, history)
  const compareAlerts = alertRoutes?.compare
  if (busTtlMs !== undefined) installBusRoutes(app, busTtlMs, alertsTtlMs ?? 120_000, rail, () => alertRoutes?.snapshot(), history)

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
        } catch (error) { console.error(error)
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
