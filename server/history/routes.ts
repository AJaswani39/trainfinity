import { historyRangeError } from '../../shared/historyDate.ts'
import { Readable } from 'node:stream'
import type { Express, Request, Response } from 'express'
import type { HistoryEvent, HistoryPage, HistoryStats, StorageReport, TrainPath, CoverageReport, DelayReport, CancellationReport, PromotionReport, PredictionReport, ReliabilityReport, TrendReport, TrendPatternsResponse, TrendPromotionsResponse } from '../../shared/history.ts'
import { stationKey } from '../../shared/stationNames.ts'
import { lifecycleStatuses } from '../../shared/lifecycle.ts'
import { parseTrendQuery } from './trends.ts'
import type { HistoryFilter } from './database.ts'
import type { HistoryService } from './service.ts'

function text(query: Request['query'], key: string, max = 120) {
  const value = query[key]
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim().slice(0, max)
  return trimmed === '' ? undefined : trimmed
}

function integer(query: Request['query'], key: string) {
  const value = Number(text(query, key))
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

function filter(query: Request['query']): HistoryFilter {
  const station = text(query, 'station')
  const date = text(query, 'date', 10)
  return {
    station: station && stationKey(station),
    date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined,
    line: text(query, 'line', 12)?.toUpperCase(),
    destination: text(query, 'destination'),
    before: integer(query, 'before'),
    departure: integer(query, 'departure'),
  }
}

const exportFields: (keyof HistoryEvent)[] = ['id', 'departureId', 'runId', 'kind', 'certainty', 'source', 'at', 'targetAt',
  'previousAt', 'delay', 'previousDelay', 'station', 'trainId', 'serviceDate', 'line', 'direction', 'destination', 'firstSeen', 'lastSeen']

function csvField(value: unknown) {
  if (value === null || value === undefined) return ''
  const safe = typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? "'" + value : String(value)
  return '"' + safe.replaceAll('"', '""') + '"'
}

function flattenForCsv(value: unknown, prefix = ''): Record<string, unknown> {
  if (value === null || value === undefined) return { [prefix]: '' }
  if (Array.isArray(value)) {
    if (value.length === 0) return { [prefix]: '[]' }
    return Object.assign({}, ...value.map((item, index) => flattenForCsv(item, prefix + '[' + index + ']')))
  }
  if (typeof value === 'object') {
    const result: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const child = flattenForCsv(item, prefix ? prefix + '.' + key : key)
      Object.assign(result, child)
    }
    return result
  }
  return { [prefix]: value }
}

async function* exportEvents(history: HistoryService, query: HistoryFilter, through: number, csv: boolean) {
  yield csv ? exportFields.join(',') + ',alertId,alertText,alertUrl\r\n' : '[\n'
  let cursor: number | undefined
  let first = true
  if (through) {
    for (;;) {
      const page = await history.request<HistoryPage>({
        kind: 'history', filter: { ...query, before: cursor, through }, limit: 250, ascending: true,
      })
      for (const event of page.events) {
        if (csv) yield [...exportFields.map(key => csvField(event[key] as string | number | null)),
          csvField(event.alert?.id ?? null), csvField(event.alert?.text ?? null), csvField(event.alert?.url ?? null)].join(',') + '\r\n'
        else yield (first ? '' : ',\n') + JSON.stringify(event)
        first = false
      }
      if (!page.next) break
      cursor = page.next
    }
  }
  if (!csv) yield '\n]\n'
}

export function installHistoryRoutes(app: Express, history: HistoryService) {
  app.use('/api/history', (_request, response, next) => {
    if (!history.startupStatus) { next(); return }
    response.set('Cache-Control', 'no-store').set('Retry-After', '5').status(503).json({
      message: 'History is initializing. Please retry shortly.', code: 'history-initializing',
    })
  })
  // Exports execute the exact same validated report handler and worker command.
  const reports = new Map<string, (request: Request, response: Response) => Promise<void>>()
  function reportRoute(kind: string, handler: (request: Request, response: Response) => Promise<void>) {
    const validated = async (request: Request, response: Response) => {
      if (kind !== 'coverage') {
        if (request.query.mode !== undefined && request.query.mode !== 'rail' && request.query.mode !== 'bus') {
          response.status(400).json({ message: 'Choose rail or bus. Combined-mode reports are not available.' })
          return
        }
        const from = text(request.query, 'from')
        const to = text(request.query, 'to')
        const error = historyRangeError(from, to)
        if (error) { response.status(400).json({ message: error }); return }
      }
      const started = Date.now()
      response.once('finish', () => {
        const elapsedMs = Date.now() - started
        if (response.statusCode < 500 && elapsedMs < 1000) return
        const context = {
          at: new Date().toISOString(), report: kind, status: response.statusCode, elapsedMs,
          filters: Object.fromEntries([
            'mode', 'latestServiceDay', 'from', 'to', 'line', 'direction', 'station',
            'destination', 'window', 'dayOfWeek', 'timeOfDay',
          ].map(key => [key, text(request.query, key)]).filter(([, value]) => value !== undefined)),
        }
        if (response.statusCode >= 500) console.error('[history] HTTP report failed', context)
        else console.warn('[history] HTTP report slow', context)
      })
      await handler(request, response)
    }
    reports.set(kind, validated)
    app.get('/api/history/' + kind, validated)
  }
  app.get('/api/history/alert-lifecycle', async (request, response) => {
    const status = lifecycleStatuses.find(value => value === text(request.query, 'status'))
    const line = text(request.query, 'line', 12)?.toUpperCase() || undefined
    try {
      response.set('Cache-Control', 'no-store').json(await history.request({
        kind: 'alert-lifecycle', filter: { status, line,
          minimumDuration: Math.min(integer(request.query, 'minutes') ?? 0, 3650 * 1440) * 60_000,
          offset: integer(request.query, 'offset') },
      }))
    } catch (error) { console.error(error)
      response.status(503).json({ message: 'Alert lifecycle history is unavailable.' })
    }
  })

  app.get('/api/history/alert-lifecycle/timeline', async (request, response) => {
    const incident = integer(request.query, 'incident')
    if (!incident) {
      response.status(400).json({ message: 'An incident ID is required.' })
      return
    }
    try {
      response.set('Cache-Control', 'no-store').json(await history.request({
        kind: 'alert-timeline', incident, before: integer(request.query, 'before'),
      }))
    } catch (error) { console.error(error)
      response.status(503).json({ message: 'Alert lifecycle timeline is unavailable.' })
    }
  })

  app.get('/api/history', async (request, response) => {
    try {
      const query = filter(request.query)
      const limit = Math.min(integer(request.query, 'limit') ?? 30, 100)
      response.json(await history.request<HistoryPage>({ kind: 'history', filter: query, limit }))
    } catch (error) { console.error(error)
      response.status(503).json({ message: 'History is unavailable.' })
    }
  })

  app.get('/api/history/stats', async (_request, response) => {
    try {
      response.json(await history.request<HistoryStats>({ kind: 'stats' }))
    } catch (error) { console.error(error)
      response.status(503).json({ message: 'History is unavailable.' })
    }
  })

  app.get('/api/history/storage', async (request, response) => {
    try {
      response.set('Cache-Control', 'no-store').json(await history.request<StorageReport>({
        kind: 'storage', fresh: request.query.fresh === '1',
      }))
    } catch (error) { console.error(error)
      response.status(503).json({ message: 'Storage report is unavailable.' })
    }
  })

  reportRoute('coverage', async (_request, response) => {
    try {
      response.set('Cache-Control', 'no-store').json(await history.request<CoverageReport>({ kind: 'coverage' }))
    } catch (error) { console.error(error)
      response.status(503).json({ message: 'Coverage report is unavailable.' })
    }
  })

  reportRoute('delay', async (request, response) => {
    const from = text(request.query, 'from', 10)
    const to = text(request.query, 'to', 10)
    const line = text(request.query, 'line', 12)?.toUpperCase() || undefined
    const direction = text(request.query, 'direction', 4)?.toUpperCase() || undefined
    const stationQuery = text(request.query, 'station')
    const station = stationQuery ? stationKey(stationQuery) : undefined
    const mode = request.query.mode === 'bus' ? 'bus' : 'rail'
    try {
      response.set('Cache-Control', 'no-store').json(await history.request<DelayReport>({
        kind: 'delay', from, to, line, direction, station, mode, latestServiceDay: request.query.latestServiceDay === '1',
      }))
    } catch (error) { console.error(error)
      response.status(503).json({ message: 'Delay report is unavailable.' })
    }
  })

  reportRoute('rail-cancellation-summary', async (_request, response) => {
    try {
      response.set('Cache-Control', 'no-store').json(await history.request({ kind: 'rail-cancellation-summary' }))
    } catch (error) {
      console.error('[history] rail cancellation summary failed', error)
      response.status(503).json({ message: 'Rail cancellation summary is unavailable.' })
    }
  })

  reportRoute('cancellations', async (request, response) => {
    const from = text(request.query, 'from', 10)
    const to = text(request.query, 'to', 10)
    const line = text(request.query, 'line', 12)?.toUpperCase() || undefined
    const direction = text(request.query, 'direction', 4)?.toUpperCase() || undefined
    const stationQuery = text(request.query, 'station')
    const station = stationQuery ? stationKey(stationQuery) : undefined
    const mode = request.query.mode === 'bus' ? 'bus' : 'rail'
    try {
      response.set('Cache-Control', 'no-store').json(await history.request<CancellationReport>({
        kind: 'cancellations', from, to, line, direction, station, mode, latestServiceDay: request.query.latestServiceDay === '1',
      }))
    } catch (error) { console.error(error)
      response.status(503).json({ message: 'Cancellation report is unavailable.' })
    }
  })

  reportRoute('promotions', async (request, response) => {
    const from = text(request.query, 'from', 10)
    const to = text(request.query, 'to', 10)
    const line = text(request.query, 'line', 12)?.toUpperCase() || undefined
    const direction = text(request.query, 'direction', 4)?.toUpperCase() || undefined
    const stationQuery = text(request.query, 'station')
    const station = stationQuery ? stationKey(stationQuery) : undefined
    const destination = text(request.query, 'destination')
    const mode = request.query.mode === 'bus' ? 'bus' : 'rail'
    try {
      response.set('Cache-Control', 'no-store').json(await history.request<PromotionReport>({
        kind: 'promotions', from, to, line, direction, station, destination, mode, latestServiceDay: request.query.latestServiceDay === '1',
      }))
    } catch (error) { console.error(error)
      response.status(503).json({ message: 'Promotion report is unavailable.' })
    }
  })

  reportRoute('predictions', async (request, response) => {
    const from = text(request.query, 'from', 10)
    const to = text(request.query, 'to', 10)
    const line = text(request.query, 'line', 12)?.toUpperCase() || undefined
    const direction = text(request.query, 'direction', 4)?.toUpperCase() || undefined
    const stationQuery = text(request.query, 'station')
    const station = stationQuery ? stationKey(stationQuery) : undefined
    const mode = request.query.mode === 'bus' ? 'bus' : 'rail'
    const finalTripsOnly = request.query.finalTripsOnly === 'true'
    try {
      response.set('Cache-Control', 'no-store').json(await history.request<PredictionReport>({
        kind: 'predictions', from, to, line, direction, station, mode, finalTripsOnly, latestServiceDay: request.query.latestServiceDay === '1',
      }))
    } catch (error) { console.error(error)
      response.status(503).json({ message: 'Prediction report is unavailable.' })
    }
  })

  reportRoute('reliability', async (request, response) => {
    const from = text(request.query, 'from', 10)
    const to = text(request.query, 'to', 10)
    const line = text(request.query, 'line', 12)?.toUpperCase() || undefined
    const direction = text(request.query, 'direction', 4)?.toUpperCase() || undefined
    const stationQuery = text(request.query, 'station')
    const station = stationQuery ? stationKey(stationQuery) : undefined
    const destination = text(request.query, 'destination')
    const transferStationQuery = text(request.query, 'transferStation')
    const transferStation = transferStationQuery ? stationKey(transferStationQuery) : undefined
    const incomingRoute = text(request.query, 'incomingRoute', 12)?.toUpperCase() || undefined
    const connectingRoute = text(request.query, 'connectingRoute', 12)?.toUpperCase() || undefined
    const transferMode = request.query.transferMode === 'rail-to-rail' ? 'rail-to-rail' :
      request.query.transferMode === 'rail-to-bus' ? 'rail-to-bus' :
      request.query.transferMode === 'bus-to-rail' ? 'bus-to-rail' :
      request.query.transferMode === 'bus-to-bus' ? 'bus-to-bus' : undefined
    const timeOfDay = text(request.query, 'timeOfDay', 2) || undefined
    const dayOfWeek = text(request.query, 'dayOfWeek', 9) || undefined
    const finalConnectionsOnly = request.query.finalConnectionsOnly === 'true'
    const evidenceQuality = request.query.evidenceQuality === 'observed' ? 'observed' :
      request.query.evidenceQuality === 'predicted' ? 'predicted' :
      request.query.evidenceQuality === 'scheduled' ? 'scheduled' : 'all'
    const mode = request.query.mode === 'bus' ? 'bus' : 'rail'
    try {
      response.set('Cache-Control', 'no-store').json(await history.request<ReliabilityReport>({
        kind: 'reliability', from, to, line, direction, station, destination, transferStation, incomingRoute, connectingRoute, transferMode, timeOfDay, dayOfWeek, finalConnectionsOnly, evidenceQuality, mode,
        latestServiceDay: request.query.latestServiceDay === '1',
      }))
    } catch (error) { console.error(error)
      response.status(503).json({ message: 'Reliability report is unavailable.' })
    }
  })

  reportRoute('trends', async (request, response) => {
    const parsed = parseTrendQuery(request.query as unknown as Record<string, unknown>)
    if (!parsed.ok) {
      response.status(400).json({ message: parsed.message, code: 'invalid-trend-parameters' })
      return
    }
    try {
      const report = await history.request<TrendReport>({ kind: 'trends', query: parsed.query })
      response.set('Cache-Control', 'no-store').json(report)
    } catch (error) { console.error(error)
      response.status(503).json({ message: 'Trend report is unavailable.', code: 'trend-unavailable' })
    }
  })

  async function fetchTrendReport(parsed: ReturnType<typeof parseTrendQuery>): Promise<TrendReport | undefined> {
    if (!parsed.ok) return undefined
    try {
      return await history.request<TrendReport>({ kind: 'trends', query: parsed.query })
    } catch (error) { console.error(error)
      return undefined
    }
  }

  app.get('/api/history/trends/patterns', async (request, response) => {
    const parsed = parseTrendQuery(request.query as unknown as Record<string, unknown>)
    if (!parsed.ok) {
      response.status(400).json({ message: parsed.message, code: 'invalid-trend-parameters' })
      return
    }
    const report = await fetchTrendReport(parsed)
    if (!report) {
      response.status(503).json({ message: 'Trend patterns are unavailable.', code: 'trend-unavailable' })
      return
    }
    try {
      const body: TrendPatternsResponse = {
        cache: report.cache,
        generatedAt: report.generatedAt,
        schemaVersion: report.schemaVersion,
        scope: report.scope,
        currentWindow: report.currentWindow,
        previousWindow: report.previousWindow,
        patterns: report.patterns,
        warnings: report.warnings,
        resultLimits: report.resultLimits,
      }
      response.set('Cache-Control', 'no-store').json(body)
    } catch (error) { console.error(error)
      response.status(503).json({ message: 'Trend patterns are unavailable.', code: 'trend-unavailable' })
    }
  })

  app.get('/api/history/trends/promotions', async (request, response) => {
    const parsed = parseTrendQuery(request.query as unknown as Record<string, unknown>)
    if (!parsed.ok) {
      response.status(400).json({ message: parsed.message, code: 'invalid-trend-parameters' })
      return
    }
    const report = await fetchTrendReport(parsed)
    if (!report) {
      response.status(503).json({ message: 'Trend promotion data is unavailable.', code: 'trend-unavailable' })
      return
    }
    try {
      const body: TrendPromotionsResponse = {
        cache: report.cache,
        generatedAt: report.generatedAt,
        schemaVersion: report.schemaVersion,
        scope: report.scope,
        currentWindow: report.currentWindow,
        previousWindow: report.previousWindow,
        promotions: report.promotions,
        warnings: report.warnings,
      }
      response.set('Cache-Control', 'no-store').json(body)
    } catch (error) { console.error(error)
      response.status(503).json({ message: 'Trend promotion data is unavailable.', code: 'trend-unavailable' })
    }
  })

  app.get('/api/history/path', async (request, response) => {
    const trainId = text(request.query, 'trainId') ?? ''
    const runId = integer(request.query, 'runId')
    if (!trainId && !runId) {
      response.status(400).json({ message: 'A train ID or recorded run is required.' })
      return
    }
    try {
      const path = await history.request<TrainPath | undefined>({
        kind: 'path', trainId, runId, before: integer(request.query, 'before'),
      })
      if (!path) response.status(404).json({ message: 'No recorded path for this train run yet.' })
      else response.json(path)
    } catch (error) { console.error(error)
      response.status(503).json({ message: 'History is unavailable.' })
    }
  })

  app.get('/api/history/export', async (request, response) => {
    const csv = request.query.format === 'csv'
    const query = { ...filter(request.query), before: undefined }
    try {
      const latest = await history.request<HistoryPage>({ kind: 'history', filter: query, limit: 1 })
      response.attachment(csv ? 'trainfinity-history.csv' : 'trainfinity-history.json')
      const stream = Readable.from(exportEvents(history, query, latest.events[0]?.id ?? 0, csv))
      response.on('close', () => stream.destroy())
      stream.on('error', () => response.destroy())
      stream.pipe(response)
    } catch (error) { console.error(error)
      response.status(503).json({ message: 'History export is unavailable.' })
    }
  })

  const reportKinds = new Set(['coverage', 'delay', 'cancellations', 'promotions', 'predictions', 'reliability', 'trends'])

  app.get('/api/history/export/report', async (request, response) => {
    const kind = text(request.query, 'kind')
    const format = text(request.query, 'format') === 'csv' ? 'csv' : 'json'
    if (!kind || !reportKinds.has(kind)) {
      response.status(400).json({ message: 'kind must be one of: ' + [...reportKinds].join(', ') })
      return
    }
    const handler = reports.get(kind)!
    const proxy = Object.create(response) as Response
    proxy.set = ((...args: Parameters<Response['set']>) => { response.set(...args); return proxy }) as Response['set']
    proxy.status = (code: number) => { response.status(code); return proxy }
    proxy.json = (report: unknown) => {
      if (response.statusCode >= 400) return response.json(report)
      response.attachment('trainfinity-report.' + format)
      if (format === 'csv') {
        const flat = flattenForCsv(report)
        return response.type('text/csv').send(Object.keys(flat).map(key => csvField(key) + ',' + csvField(flat[key])).join('\n'))
      }
      return response.json(report)
    }
    await handler(request, proxy)
  })
}
