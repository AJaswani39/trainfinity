import type { Express } from 'express'
import { alertSources, alertStatus, exactAlertCall, warnsAt } from '../../shared/alerts.ts'
import type { AlertConflict, AlertSnapshot, AlertSource, RailAlert } from '../../shared/alerts.ts'
import { stationKey } from '../../shared/stationNames.ts'
import type { RailSnapshot } from '../../shared/rail.ts'
import type { HistoryService } from '../history/service.ts'
import { reconcileDepartures, scheduledDepartures } from '../../src/departures.ts'
import { alertFeedUrl, parseGtfsAlerts, parseGtfsTrips, parseWebsiteAlerts, tripFeedUrl, website } from './sources.ts'
import { schedule, stationNames } from './trips.ts'

type SourceLoaders = Record<AlertSource, () => Promise<RailAlert[]>>

async function read(url: string, type: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(8_000), redirect: 'error',
    headers: { Accept: type, 'User-Agent': 'Mozilla/5.0 (trainFinity rail alerts)' } })
  if (!response.ok) throw Error('MARTA alert request failed')
  return response
}

const loaders: SourceLoaders = {
  'MARTA website': async () => parseWebsiteAlerts(await (await read(website, 'text/html')).text(), Date.now()),
  'GTFS alerts': async () => parseGtfsAlerts(new Uint8Array(await (await read(alertFeedUrl, 'application/protocol-buffer')).arrayBuffer()), Date.now()),
  'GTFS trip updates': async () => parseGtfsTrips(new Uint8Array(await (await read(tripFeedUrl, 'application/protocol-buffer')).arrayBuffer()), Date.now()),
}

export function findConflicts(alerts: RailAlert[], rail: RailSnapshot | undefined, now: number) {
  if (!rail || rail.status !== 'connected' || now - Date.parse(rail.lastSuccessfulRefresh) > 120_000) return []
  const result = new Map<string, AlertConflict>()
  const byStation = new Map<string, ReturnType<typeof reconcileDepartures>>()
  for (const alert of alerts) {
    if (!alert.calls.length || alertStatus(alert, now) === 'expired') continue
    for (const station of new Set(alert.calls.map(call => call.station))) {
      const record = stationNames.get(station)
      if (!record || !warnsAt(alert, station)) continue
      let departures = byStation.get(station)
      if (!departures) {
        departures = reconcileDepartures(scheduledDepartures(schedule, record.id, now),
          rail.arrivals.filter(row => row.station === station))
        byStation.set(station, departures)
      }
      for (const row of departures) {
        const prediction = row.prediction
        if (!prediction || prediction.arrivalAt <= now || now - prediction.observedAt > 120_000) continue
        const call = exactAlertCall(alert, station, row, stationKey)
        if (!call || alertStatus(alert, call.scheduledDeparture) !== 'active') continue
        result.set(JSON.stringify([alert.id, call.tripId, call.serviceDate, call.station]), {
          alertId: alert.id, call, trainId: prediction.trainId, predictionAt: prediction.arrivalAt,
        })
      }
    }
  }
  return [...result.values()]
}

export function installAlertRoutes(app: Express, ttlMs: number, rail: () => RailSnapshot | undefined,
  history?: HistoryService, readSources: SourceLoaders = loaders) {
  const snapshot: AlertSnapshot = {
    alerts: [], conflicts: [],
    sources: {
      'MARTA website': { fresh: false, refreshedAt: null },
      'GTFS alerts': { fresh: false, refreshedAt: null },
      'GTFS trip updates': { fresh: false, refreshedAt: null },
    },
  }
  const bySource = new Map<AlertSource, RailAlert[]>()
  const observedBySource = new Map<AlertSource, string[]>()
  let pending: Promise<void> | undefined
  let refreshAfter = 0
  let lastComparisonKey = ''

  function compare(now = Date.now()) {
    const live = rail()
    const key = JSON.stringify([live?.lastSuccessfulRefresh, live?.status, snapshot.sources, Math.floor(now / 60_000)])
    if (key === lastComparisonKey) return
    lastComparisonKey = key
    const authoritative = snapshot.alerts.filter(alert => snapshot.sources[alert.source].fresh)
    try {
      snapshot.conflicts = findConflicts(authoritative, live, now)
      if (snapshot.conflicts.length) history?.record({ kind: 'alert-conflicts', at: now, conflicts: snapshot.conflicts })
    } catch {
      snapshot.conflicts = []
      console.warn('MARTA alert reconciliation unavailable')
    }
  }

  function refresh() {
    if (!pending && Date.now() >= refreshAfter) {
      pending = (async () => {
        const results = await Promise.allSettled(alertSources.map(source => readSources[source]()))
        const at = Date.now()
        const samples: Partial<Record<AlertSource, RailAlert[] | null>> = {}
        for (const [index, result] of results.entries()) {
          const source = alertSources[index]
          if (result.status === 'rejected') {
            snapshot.sources[source] = { ...snapshot.sources[source], fresh: false }
            samples[source] = null
            continue
          }
          const incoming = result.value
          const incomingIds = new Set(incoming.map(alert => alert.id))
          observedBySource.set(source, [...incomingIds])
          // Keep already-published planned notices after their listing is scheduled to disappear.
          const retained = (bySource.get(source) ?? []).filter(alert => !incomingIds.has(alert.id) && (
            (alert.listingExpiresAt !== null && alert.listingExpiresAt <= at
              && (alertStatus(alert, at) === 'upcoming' || alert.periods.some(period => period.end !== null && period.end > at)))
            || (alertStatus(alert, at) === 'expired' && alert.periods.some(period => period.end !== null && period.end > at - 86_400_000))
          ))
          bySource.set(source, [...incoming, ...retained])
          samples[source] = incoming
          snapshot.sources[source] = { fresh: true, refreshedAt: at }
        }
        snapshot.alerts = [...bySource.values()].flat()
        snapshot.observedAlertIds = [...observedBySource.values()].flat()
        history?.record({ kind: 'alerts', at, sources: samples })
        lastComparisonKey = ''
        compare(at)
      })().finally(() => {
        refreshAfter = Date.now() + ttlMs
        pending = undefined
      })
    }
    return pending
  }

  async function monitor() {
    await refresh()
    setTimeout(() => void monitor(), Math.max(1, refreshAfter - Date.now())).unref()
  }
  void monitor()

  app.get('/api/alerts', async (_request, response) => {
    response.set('Cache-Control', 'no-store')
    await refresh()
    compare()
    response.json(snapshot)
  })

  return compare
}
