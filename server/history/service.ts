import { Worker } from 'node:worker_threads'
import type { HistoryCommand } from './worker.ts'
import type { CoverageReport, DelayReport, CancellationReport, PromotionReport, ReliabilityReport, TrendReport, TrendQuery } from '../../shared/history.ts'

const dashboardCommands = new Set<HistoryCommand['kind']>([
  'coverage', 'delay', 'cancellations', 'promotions', 'predictions', 'reliability', 'trends',
])
const dashboardQueueLimit = 8
const dashboardCacheLimit = 128
const dashboardTimeoutMs = 30_000
const dashboardWorkerRunLimitMs = 45_000
const trendWorkerRunLimitMs = 65_000
const trendTimeoutMs = 90_000

export class HistoryService {
  private worker: Worker | undefined
  private dashboardWorker: Worker | undefined
  private overviewWorker: Worker | undefined
  private writerReady = false
  private activeCommands = new Map<Worker, HistoryCommand['kind'] | 'startup' | null>()
  private readonly path: string
  private readonly retentionDays: number
  private readonly gapAfter: number
  private readonly alertGapAfter?: number
  private readonly alertRenewalWindow?: number
  private readonly storageBudgetBytes?: number
  private nextId = 0
  private unavailable = false
  private closed = false
  private restartTimes: number[] = []
  private restartTimer: ReturnType<typeof setTimeout> | undefined
  private pending = new Map<number, { worker: Worker; resolve: (value: unknown) => void; reject: (reason: Error) => void }>()
  private reportCache = new Map<string, { value: unknown; expiresAt: number }>()
  private dashboardCache = new Map<string, { value: unknown; expiresAt: number }>()
  private dashboardInFlight = new Map<string, Promise<unknown>>()
  private readonly reportCacheTtl = 60_000

  constructor(path: string, retentionDays: number, gapAfter: number, alertGapAfter?: number, alertRenewalWindow?: number,
    storageBudgetBytes?: number) {
    this.path = path
    this.retentionDays = retentionDays
    this.gapAfter = gapAfter
    this.alertGapAfter = alertGapAfter
    this.alertRenewalWindow = alertRenewalWindow
    this.storageBudgetBytes = storageBudgetBytes
    this.startWorker()
  }

  private startWorker(readOnly = false, overview = false) {
    if (this.closed || this.unavailable) return
    const worker = new Worker(new URL('./worker.mjs', import.meta.url), {
      workerData: { path: this.path, retentionDays: this.retentionDays, gapAfter: this.gapAfter,
        alertGapAfter: this.alertGapAfter, alertRenewalWindow: this.alertRenewalWindow,
        storageBudgetBytes: this.storageBudgetBytes, readOnly, reportCacheTtl: this.reportCacheTtl }, execArgv: [],
    })
    if (overview) this.overviewWorker = worker
    else if (readOnly) this.dashboardWorker = worker
    else this.worker = worker
    const currentWorker = () => overview ? this.overviewWorker : readOnly ? this.dashboardWorker : this.worker
    let reportWatchdog: ReturnType<typeof setTimeout> | undefined
    const trendWarmTimer = overview ? setInterval(() => {
      if (this.closed || currentWorker() !== worker || this.dashboardInFlight.size > 0 ||
        this.activeCommands.get(worker) !== null) return
      worker.postMessage({ command: { kind: 'warm-trend-day' } satisfies HistoryCommand, enqueuedAt: Date.now() })
    }, 5_000) : undefined
    trendWarmTimer?.unref()
    worker.on('message', ({ id, failed, result, activeCommand, ready }: {
      id?: number; failed?: boolean; result?: unknown; activeCommand?: HistoryCommand['kind'] | 'startup' | null; ready?: boolean
    }) => {
      if (ready) {
        if (!this.closed && !readOnly && this.worker === worker) {
          this.writerReady = true
          if (this.path !== ':memory:') {
            if (!this.dashboardWorker) this.startWorker(true)
            if (!this.overviewWorker) this.startWorker(true, true)
          }
        }
        return
      }
      if (activeCommand !== undefined) {
        if (this.closed || currentWorker() !== worker) return
        this.activeCommands.set(worker, activeCommand)
        if (reportWatchdog) clearTimeout(reportWatchdog)
        reportWatchdog = undefined
        if (readOnly && activeCommand && activeCommand !== 'startup') {
          const runLimit = activeCommand === 'trends' ? trendWorkerRunLimitMs : dashboardWorkerRunLimitMs
          reportWatchdog = setTimeout(() => {
            console.error(`Restarting history dashboard worker after ${activeCommand} exceeded its execution limit`)
            void worker.terminate()
          }, runLimit)
          reportWatchdog.unref()
        }
        return
      }
      if (id === undefined) {
        if (failed) console.warn('History sample could not be stored')
        return
      }
      const request = this.pending.get(id)
      this.pending.delete(id)
      if (failed) request?.reject(new Error('History operation failed'))
      else request?.resolve(result)
    })
    const disconnect = () => {
      if (reportWatchdog) clearTimeout(reportWatchdog)
      if (trendWarmTimer) clearInterval(trendWarmTimer)
      if (currentWorker() !== worker) return
      if (overview) this.overviewWorker = undefined
      else if (readOnly) this.dashboardWorker = undefined
      else {
        this.worker = undefined
        this.writerReady = false
      }
      this.activeCommands.delete(worker)
      for (const [id, request] of this.pending) {
        if (request.worker !== worker) continue
        this.pending.delete(id)
        request.reject(new Error('History worker unavailable'))
      }
      if (this.closed) return
      if (readOnly) {
        // Reopen on the next dashboard request so a persistent startup error cannot spin.
        return
      }
      const now = Date.now()
      this.restartTimes = this.restartTimes.filter(at => now - at < 60_000)
      if (this.restartTimes.length >= 5) {
        this.unavailable = true
        console.warn('History worker unavailable')
        return
      }
      this.restartTimes.push(now)
      this.restartTimer = setTimeout(() => {
        this.restartTimer = undefined
        this.startWorker()
      }, 1000)
      this.restartTimer.unref()
      console.warn('History worker restarted after failure')
    }
    worker.on('error', error => {
      console.error(readOnly ? 'History dashboard worker failed' : 'History writer failed', error)
      disconnect()
    })
    worker.on('exit', disconnect)
    worker.unref()
  }

  record(command: Extract<HistoryCommand, { kind: 'success' | 'failure' | 'alerts' | 'alert-conflicts' | 'bus-positions' | 'bus-sample' }>) {
    if (this.closed || this.unavailable) return
    if (command.kind !== 'bus-sample') this.reportCache.clear()
    this.worker?.postMessage({ command, enqueuedAt: Date.now() })
  }

  coverage(): Promise<CoverageReport> {
    return this.request<CoverageReport>({ kind: 'coverage' })
  }

  recordClientBusCancellations(at: number, cancellations: { id: string; route: string; stopId: string; scheduled: number; expected: number; status: string; alertText?: string; savedAt: number }[]) {
    if (this.closed || this.unavailable) return
    this.worker?.postMessage({ command: { kind: 'client-cancellations', at, cancellations }, enqueuedAt: Date.now() })
  }

  delay(params: {
    from?: string | null
    to?: string | null
    line?: string | null
    direction?: string | null
    station?: string | null
    mode?: 'rail' | 'bus' | null
  }): Promise<DelayReport> {
    return this.request<DelayReport>({ kind: 'delay', ...params })
  }

  cancellations(params: {
    from?: string | null
    to?: string | null
    line?: string | null
    direction?: string | null
    station?: string | null
    mode?: 'rail' | 'bus' | null
  }): Promise<CancellationReport> {
    return this.request<CancellationReport>({ kind: 'cancellations', ...params })
  }

  promotions(params: {
    from?: string | null
    to?: string | null
    line?: string | null
    direction?: string | null
    station?: string | null
    destination?: string | null
    mode?: 'rail' | 'bus' | null
  }): Promise<PromotionReport> {
    return this.request<PromotionReport>({ kind: 'promotions', ...params })
  }

  reliability(params: {
    from?: string | null
    to?: string | null
    line?: string | null
    direction?: string | null
    station?: string | null
    destination?: string | null
    transferStation?: string | null
    incomingRoute?: string | null
    connectingRoute?: string | null
    transferMode?: 'rail-to-rail' | 'rail-to-bus' | 'bus-to-rail' | 'bus-to-bus' | null
    timeOfDay?: string | null
    dayOfWeek?: string | null
    finalConnectionsOnly?: boolean
    evidenceQuality?: 'all' | 'observed' | 'predicted' | 'scheduled'
    mode?: 'rail' | 'bus' | null
  }): Promise<ReliabilityReport> {
    return this.request<ReliabilityReport>({ kind: 'reliability', ...params })
  }

  trend(params: TrendQuery): Promise<TrendReport> {
    return this.request<TrendReport>({ kind: 'trends', query: params })
  }

  request<T>(command: HistoryCommand): Promise<T> {
    const dashboard = dashboardCommands.has(command.kind)
    if (this.closed || this.unavailable || !this.worker) return Promise.reject(new Error('History worker unavailable'))
    const overview = command.kind === 'coverage' || command.kind === 'trends'
    if (dashboard && this.path !== ':memory:' && this.writerReady) {
      if (overview && !this.overviewWorker) this.startWorker(true, true)
      else if (!overview && !this.dashboardWorker) this.startWorker(true)
    }
    // Coverage and Trends share their overview cache without blocking the other reports.
    const worker = dashboard && this.path !== ':memory:'
      ? overview ? this.overviewWorker : this.dashboardWorker : this.worker
    if (!worker) return Promise.reject(new Error('History dashboard worker is starting'))
    const cache = dashboard ? this.dashboardCache : this.reportCache
    const key = JSON.stringify(command)
    const cached = cache.get(key)
    if (cached && cached.expiresAt > Date.now()) {
      return Promise.resolve(cached.value as T)
    }
    if (dashboard) {
      const inFlight = this.dashboardInFlight.get(key)
      if (inFlight) return inFlight as Promise<T>
      if (this.dashboardInFlight.size >= dashboardQueueLimit) {
        return Promise.reject(new Error(
          `History dashboard queue is full while worker is running ${this.activeCommands.get(worker) ?? 'no reported command'}`,
        ))
      }
    }

    const id = ++this.nextId
    const enqueuedAt = Date.now()
    // These bounded views commonly open together and share the same report worker.
    const latestDayView = 'latestServiceDay' in command && command.latestServiceDay && !command.from && !command.to
    const timeoutMs = command.kind === 'trends' ? trendTimeoutMs
      : latestDayView ? 60_000 : dashboard ? dashboardTimeoutMs : 300_000
    const request = new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        // A timed-out dashboard job still occupies the worker queue until it replies.
        if (!dashboard) this.pending.delete(id)
        console.error(`History request ${command.kind} timed out while worker was running ${this.activeCommands.get(worker) ?? 'no reported command'}`)
        reject(new Error('History worker timed out'))
      }, timeoutMs)
      const finish = () => {
        clearTimeout(timer)
        if (dashboard) this.dashboardInFlight.delete(key)
      }
      this.pending.set(id, {
        worker,
        resolve: value => {
          finish()
          cache.delete(key)
          if (dashboard && cache.size >= dashboardCacheLimit) {
            const oldest = cache.keys().next()
            if (!oldest.done) cache.delete(oldest.value)
          }
          cache.set(key, { value, expiresAt: Date.now() + this.reportCacheTtl })
          resolve(value as T)
        },
        reject: reason => {
          finish()
          reject(reason)
        },
      })
    })
    if (dashboard) this.dashboardInFlight.set(key, request)
    try {
      worker.postMessage({ id, command, enqueuedAt, deadline: dashboard ? enqueuedAt + timeoutMs : undefined })
    } catch (error) {
      this.pending.get(id)?.reject(error instanceof Error ? error : new Error(String(error)))
      this.pending.delete(id)
    }
    return request
  }

  async close() {
    if (this.closed) return
    this.closed = true
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = undefined }
    const workers = [this.worker, this.dashboardWorker, this.overviewWorker].filter(worker => worker !== undefined)
    this.worker = undefined
    this.dashboardWorker = undefined
    this.overviewWorker = undefined
    this.unavailable = true
    const acknowledgements = workers.map(worker => new Promise<void>(resolve => {
      const id = ++this.nextId
      this.pending.set(id, { worker, resolve: () => resolve(), reject: () => resolve() })
      try {
        worker.postMessage({ id, command: { kind: 'close' } satisfies HistoryCommand })
      } catch {
        resolve()
      }
    }))
    if (workers.length > 0) {
      const timeout = AbortSignal.timeout(5000)
      await Promise.race([
        Promise.all(acknowledgements),
        new Promise<void>(resolve => timeout.addEventListener('abort', () => resolve(), { once: true })),
      ])
    }
    for (const request of this.pending.values()) request.reject(new Error('History worker unavailable'))
    this.pending.clear()
    this.activeCommands.clear()
    await Promise.all(workers.map(worker => worker.terminate()))
  }
}
