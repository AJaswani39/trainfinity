import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import type { Express } from 'express'
import type { AlertSnapshot } from '../shared/alerts.ts'
import type { BusAlert, BusHistoryUpdate, BusSnapshot, BusTripUpdate, BusVehicle, MultimodalResult } from '../shared/bus.ts'
import type { RailSnapshot } from '../shared/rail.ts'
import { railStations } from '../src/railNetwork.ts'
import type { BusCommand } from './busWorker.ts'
import { getBusAlerts, getBusUpdates, getBusVehicles, getWebsiteBusAlerts } from './busFeeds.ts'
import { readBusCatalog } from './busTimetable.ts'
import type { HistoryService } from './history/service.ts'
import type { DisruptionState } from '../src/disruptionSimulator.ts'

function cached<T>(interval: number, read: () => Promise<{ at: number; data: T[]; fresh?: boolean }>) {
  let value: { at: number | null; data: T[]; fresh: boolean } = { at: null, data: [], fresh: false }
  let next = 0
  let pending: Promise<typeof value> | undefined
  return () => {
    if (pending) return pending
    if (Date.now() < next) return Promise.resolve(value)
    pending = read().then(({ at, data, fresh = true }) => {
      value = { at, data, fresh }
      return value
    }).catch(() => {
      value = { ...value, fresh: false }
      return value
    }).finally(() => { next = Date.now() + interval; pending = undefined })
    return pending
  }
}

class BusJobs {
  private worker?: Worker
  private pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  private id = 0

  private start() {
    const worker = new Worker(new URL('./busWorker.mjs', import.meta.url), { execArgv: [] })
    this.worker = worker
    worker.on('message', ({ id, result, failed }: { id: number; result: unknown; failed?: boolean }) => {
      const request = this.pending.get(id)
      this.pending.delete(id)
      if (failed) request?.reject(new Error('Bus timetable query failed'))
      else request?.resolve(result)
    })
    const lost = () => {
      if (this.worker !== worker) return
      this.worker = undefined
      for (const request of this.pending.values()) request.reject(new Error('Bus timetable worker unavailable'))
      this.pending.clear()
    }
    worker.on('error', lost)
    worker.on('exit', lost)
    worker.unref()
    return worker
  }

  request<T>(command: BusCommand): Promise<T> {
    if (this.pending.size >= 12) return Promise.reject(new Error('Bus timetable worker is busy'))
    const worker = this.worker ?? this.start()
    const id = ++this.id
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: result => resolve(result as T), reject })
      worker.postMessage({ id, command })
    })
  }
}

export function installBusRoutes(app: Express, ttl: number, alertsTtl: number,
  rail: () => RailSnapshot | undefined, railAlerts: () => AlertSnapshot | undefined, history?: HistoryService,
  broadcast?: (event: string, data: unknown) => void) {
  const catalog = readBusCatalog()
  const catalogPath = fileURLToPath(new URL('../src/data/martaBusCatalog.json', import.meta.url))
  const disruptionSimulationAllowed =
    process.env.TRAINFINITY_DISRUPTION_SIMULATION === 'true'
    || process.env.NODE_ENV === 'development'
  const railIds = new Set(railStations.map(station => station.id))
  const jobs = new BusJobs()
  const router = new BusJobs()
  const vehicles = cached(ttl, () => getBusVehicles(catalog))
  const updates = cached<BusTripUpdate>(ttl, () => getBusUpdates(catalog))
  const officialAlerts = cached<BusAlert>(alertsTtl, () => getBusAlerts(catalog))
  const siteAlerts = cached<BusAlert>(alertsTtl, () => getWebsiteBusAlerts(catalog))
  const cachedPlans = new Map<string, Promise<MultimodalResult>>()
  let planBucket = 0
  let enriched: { at: number | null; request: Promise<BusVehicle[]> } | undefined

  if (history) {
    let lastPositionsAt: number | null = null
    let lastUpdatesAt: number | null = null
    const collect = async () => {
      try {
        const [positions, predictions] = await Promise.all([vehicles(), updates()])
        const newPositions = positions.fresh && positions.at !== null && positions.at !== lastPositionsAt
        const newUpdates = predictions.fresh && predictions.at !== null && predictions.at !== lastUpdatesAt
        const [observed, scheduled] = await Promise.allSettled([
          newPositions && positions.data.length
            ? jobs.request<BusVehicle[]>({ kind: 'enrich', vehicles: positions.data })
            : Promise.resolve([]),
          newUpdates && predictions.data.length
            ? jobs.request<BusHistoryUpdate[]>({ kind: 'history-updates', updates: predictions.data })
            : Promise.resolve([]),
        ])
        if (observed.status === 'rejected') console.warn('Bus history position enrichment failed', observed.reason)
        if (scheduled.status === 'rejected') console.warn('Bus history timetable matching failed', scheduled.reason)
        const savedPositions = observed.status === 'fulfilled' ? observed.value : []
        const savedUpdates = scheduled.status === 'fulfilled' ? scheduled.value : []
        if (savedPositions.length || savedUpdates.length) {
          history.record({ kind: 'bus-sample', at: Date.now(), vehicles: savedPositions, updates: savedUpdates })
          broadcast?.('bus', { at: Date.now(), vehicles: savedPositions.length, updates: savedUpdates.length })
        }
        if (newPositions && savedPositions.length && positions.at !== null) {
          history.record({ kind: 'bus-positions', at: positions.at, vehicles: savedPositions })
          broadcast?.('bus', { at: positions.at, vehicles: savedPositions.length })
        }
        if (newPositions && observed.status === 'fulfilled') lastPositionsAt = positions.at
        if (newUpdates && scheduled.status === 'fulfilled') lastUpdatesAt = predictions.at
      } catch (error) {
        console.warn('Bus history sampling failed', error)
      } finally {
        setTimeout(() => void collect(), Math.max(60_000, ttl)).unref()
      }
    }
    void collect()
  }

  async function evidence(simulated = false, simulatedNow = Date.now(), disruptionState?: DisruptionState) {
    const [predictions, gtfs, website] = await Promise.all([updates(), officialAlerts(), siteAlerts()])
    const alerts = [...gtfs.data, ...website.data]
    const now = simulated ? simulatedNow : Date.now()
    const stale = !!disruptionState?.stalePredictions || !!disruptionState?.backendOffline
    const syntheticUpdates: BusTripUpdate[] = (disruptionState?.trips ?? [])
      .filter(disruption => disruption.mode === 'bus')
      .map(disruption => {
        const parts = disruption.tripKey.split('/')
        const tripId = parts.at(-1) ?? disruption.tripKey
        const serviceDate = parts.length >= 3
          ? parts[1] : new Date(now).toISOString().slice(0, 10).replaceAll('-', '')
        return {
          tripId, routeId: disruption.route, serviceDate, observedAt: now,
          consecutiveCount: disruption.consecutiveCount,
          canceled: disruption.canceled,
          calls: [{
            sequence: null,
            stopId: disruption.shortTurnStation ?? null,
            skipped: !!disruption.shortTurnStation,
            noData: false,
            arrival: disruption.arrivalDelayMs ? now + disruption.arrivalDelayMs : null,
            departure: disruption.departureDelayMs ? now + disruption.departureDelayMs : null,
            arrivalDelay: disruption.arrivalDelayMs ? disruption.arrivalDelayMs / 1000 : null,
            departureDelay: disruption.departureDelayMs ? disruption.departureDelayMs / 1000 : null,
          }],
        }
      })
    const liveUpdates = stale ? [] : predictions.fresh ? predictions.data : []
    const simulatedAlerts = disruptionState?.alertExpired || disruptionState?.backendOffline ? [] : alerts
    return { now,
      updates: simulated ? syntheticUpdates : liveUpdates,
      predictions: { at: stale || simulated ? null : predictions.at, fresh: simulated ? !stale : predictions.fresh },
      alerts: simulated ? simulatedAlerts : alerts,
      gtfsAlerts: { at: simulated ? null : gtfs.at,
        fresh: simulated ? !disruptionState?.alertExpired && !disruptionState?.backendOffline : gtfs.fresh },
      websiteAlerts: { at: simulated ? null : website.at,
        fresh: simulated ? !disruptionState?.alertExpired && !disruptionState?.backendOffline : website.fresh } }
  }

  app.get('/api/bus/catalog', (_request, response) => response.sendFile(catalogPath, { maxAge: 3_600_000 }))

  // Retire old clients' uploads: only server-observed feed evidence enters history.
  app.post('/api/bus/cancellations', (_request, response) => {
    response.status(410).json({ message: 'Client cancellation ingestion has been retired.' })
  })

  app.get('/api/bus', async (_request, response) => {
    const [positions, results] = await Promise.all([vehicles(), evidence()])
    if (!enriched || enriched.at !== positions.at) {
      const request = positions.data.length ? jobs.request<BusVehicle[]>({ kind: 'enrich', vehicles: positions.data })
        .catch(() => positions.data.filter(vehicle => vehicle.routeId)) : Promise.resolve([])
      enriched = { at: positions.at, request: request.then(data => {
        if (positions.at !== null && positions.fresh) {
          history?.record({ kind: 'bus-positions', at: positions.at, vehicles: data })
          broadcast?.('bus', { at: positions.at, vehicles: data.length })
        }
        return data
      }) }
    }
    const snapshot: BusSnapshot = {
      vehicles: await enriched.request, alerts: results.alerts, predictions: results.predictions,
      positions: { at: positions.at, fresh: positions.fresh },
      websiteAlerts: results.websiteAlerts, gtfsAlerts: results.gtfsAlerts,
    }
    response.set('Cache-Control', 'no-store').json(snapshot)
  })

  app.get('/api/bus/routes/:route', async (request, response) => {
    if (!Object.hasOwn(catalog.routes, request.params.route)) { response.sendStatus(404); return }
    try {
      response.set('Cache-Control', 'public, max-age=3600')
        .json(await jobs.request({ kind: 'geometry', route: request.params.route }))
    } catch (error) { console.error(error); response.status(503).json({ message: 'Bus route geometry unavailable.' }) }
  })

  app.get('/api/bus/stops/:stop', async (request, response) => {
    if (!Object.hasOwn(catalog.stops, request.params.stop)) { response.sendStatus(404); return }
    const simulated = request.query.simulation === '1'
    const now = simulated && typeof request.query.now === 'string' ? Number(request.query.now) : undefined
    if (simulated && !disruptionSimulationAllowed) {
      response.status(400).json({ message: 'Disruption simulation is unavailable in production.' })
      return
    }
    if (simulated && (!Number.isSafeInteger(now) || now! < 0)) { response.status(400).json({ message: 'Invalid simulation time.' }); return }
    if (simulated && typeof request.query.disruptionState === 'string' && !disruptionState(request.query.disruptionState)) {
      response.status(400).json({ message: 'Invalid simulated disruption state.' }); return
    }
    try {
      response.set('Cache-Control', 'no-store')
        .json(await jobs.request({ kind: 'board', stop: request.params.stop,
          evidence: await evidence(simulated, now, disruptionState(request.query.disruptionState)) }))
    } catch (error) { console.error(error); response.status(503).json({ message: 'Bus departures unavailable.' }) }
  })

  function validStop(value: unknown): value is string {
    return typeof value === 'string' && value.length < 100 && (value.startsWith('bus/') && Object.hasOwn(catalog.stops, value.slice(4))
      || value.startsWith('rail/') && railIds.has(value.slice(5)))
  }

  function disruptionState(value: unknown): DisruptionState | undefined {
    if (typeof value !== 'string') return undefined
    try {
      const parsed = JSON.parse(value)
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.trips)) return undefined
      if (typeof parsed.stalePredictions !== 'boolean' || typeof parsed.backendOffline !== 'boolean'
        || typeof parsed.alertExpired !== 'boolean' || !Array.isArray(parsed.events)) return undefined
      if (!parsed.trips.every((trip: unknown) => {
        if (!trip || typeof trip !== 'object') return false
        const item = trip as Record<string, unknown>
        return typeof item.id === 'string' && (item.mode === 'rail' || item.mode === 'bus')
          && typeof item.tripKey === 'string' && typeof item.route === 'string'
          && typeof item.canceled === 'boolean'
          && typeof item.departureDelayMs === 'number' && Number.isFinite(item.departureDelayMs)
          && item.departureDelayMs >= 0 && item.departureDelayMs <= 3600000
          && typeof item.arrivalDelayMs === 'number' && Number.isFinite(item.arrivalDelayMs)
          && item.arrivalDelayMs >= 0 && item.arrivalDelayMs <= 3600000
      })) return undefined
      return parsed as DisruptionState
    } catch (error) { console.error(error); return undefined }
  }

  app.get('/api/bus/journeys', async (request, response) => {
    const { origin, destination } = request.query
    const buffer = Number(request.query.buffer ?? 5)
    const busOnly = request.query.mode === 'bus-only'
    if (request.query.mode !== undefined && !busOnly) {
      response.status(400).json({ message: 'Invalid journey mode.' }); return
    }
    const simulated = request.query.simulation === '1'
    const now = simulated && typeof request.query.now === 'string' ? Number(request.query.now) : undefined
    if (simulated && !disruptionSimulationAllowed) {
      response.status(400).json({ message: 'Disruption simulation is unavailable in production.' })
      return
    }
    if (simulated && (!Number.isSafeInteger(now) || now! < 0)) { response.status(400).json({ message: 'Invalid simulation time.' }); return }
    let origins: { origin: string; walkMs: number }[] | undefined
    if (typeof request.query.origins === 'string') {
      try {
        const parsed = JSON.parse(request.query.origins)
        if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 20 ||
          !parsed.every(candidate => candidate && typeof candidate.origin === 'string'
            && validStop(candidate.origin) && Number.isFinite(candidate.walkMs) && candidate.walkMs >= 0 && candidate.walkMs <= 3600000)) {
          throw new Error('invalid candidates')
        }
        origins = parsed
      } catch (error) { console.error(error)
        response.status(400).json({ message: 'Choose valid nearby boarding stops.' })
        return
      }
    }
    if (!validStop(origin) || !validStop(destination) || origin === destination
      || busOnly && (!origin.startsWith('bus/') || !destination.startsWith('bus/')) || !Number.isInteger(buffer) || buffer < 1 || buffer > 30) {
      response.status(400).json({ message: 'Choose two different stops and a buffer from 1 to 30 minutes.' })
      return
    }
    try {
      const disruption = disruptionState(request.query.disruptionState)
      const data = await evidence(simulated, now, disruption)
      const currentRail = rail()
      const currentAlerts = railAlerts()
      const busAlertsFresh = data.websiteAlerts.fresh && data.gtfsAlerts.fresh
      const bucket = Math.floor(data.now / 20_000)
      if (bucket !== planBucket || cachedPlans.size >= 12) { planBucket = bucket; cachedPlans.clear() }
      const key = JSON.stringify([origin, destination, buffer, data.predictions, data.websiteAlerts, data.gtfsAlerts,
        currentRail?.lastSuccessfulRefresh, currentRail?.status, currentAlerts?.sources, origins, busOnly,
        data.updates, disruption])
      let plan = cachedPlans.get(key)
      if (!plan) {
        plan = router.request<MultimodalResult>({ kind: 'journeys', origin, destination, buffer, origins, busOnly, evidence: data,
          disruptions: disruption, rail: currentRail, railAlerts: currentAlerts, busAlertsFresh }).catch(error => { cachedPlans.delete(key); throw error })
        cachedPlans.set(key, plan)
      }
      response.set('Cache-Control', 'no-store').json(await plan)
    } catch (error) { console.error(error); response.status(503).json({ message: 'Multimodal timetable unavailable.' }) }
  })
}
