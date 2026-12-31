import { Worker } from 'node:worker_threads'
import type { HistoryCommand } from './worker.ts'
import { HistoryInitializingError, type HistoryStartupProgress } from './startup.ts'
import type { CoverageReport, DelayReport, CancellationReport, PromotionReport, ReliabilityReport, TrendReport, TrendQuery } from '../../shared/history.ts'

const dashboardCommands = new Set<HistoryCommand['kind']>([
  'storage', 'stats', 'rail-cancellation-summary', 'coverage', 'delay', 'cancellations', 'promotions', 'predictions', 'reliability', 'trends',
])
const dashboardQueueLimit = 8
const dashboardCacheLimit = 128
const dashboardTimeoutMs = 30_000
const dashboardWorkerRunLimitMs = 45_000
const trendWorkerRunLimitMs = 65_000
const trendTimeoutMs = 90_000

type WorkerRole = 'writer' | 'reports' | 'overview' | 'diagnostics'

interface CachedReport {
  value: unknown
  expiresAt: number
  cachedAt: number
  staleUntil: number
  retryAfter?: number
  refreshFailed?: boolean
}

export class HistoryService {
  private worker: Worker | undefined
  private dashboardWorker: Worker | undefined
  private overviewWorker: Worker | undefined
  private diagnosticsWorker: Worker | undefined
  private writerStartup: Promise<void> | undefined
  private writerReady = false
  private writerStartedAt = 0
  private writerStartupProgress: HistoryStartupProgress | undefined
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
  private reportCache = new Map<string, CachedReport>()
  private dashboardCache = new Map<string, CachedReport>()
  private dashboardInFlight = new Map<string, Promise<unknown>>()
  private dashboardJobs = new Map<string, { promise: Promise<unknown>; id: number; worker: Worker }>()
  private readonly reportCacheTtl = 60_000
  private readonly reportCacheMaxAge = 300_000
  private readonly refreshRetryDelay = 30_000

  get startupStatus() {
    if (this.closed || this.unavailable || !this.worker || this.writerReady) return undefined
    return { phase: this.writerStartupProgress?.phase ?? 'opening', elapsedMs: Date.now() - this.writerStartedAt }
  }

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

  private startWorker(role: WorkerRole = 'writer') {
    const readOnly = role !== 'writer'
    const overview = role === 'overview'
    const diagnostics = role === 'diagnostics'
    if (this.closed || this.unavailable) return
    const worker = new Worker(new URL('./worker.mjs', import.meta.url), {
      workerData: { path: this.path, retentionDays: this.retentionDays, gapAfter: this.gapAfter,
        alertGapAfter: this.alertGapAfter, alertRenewalWindow: this.alertRenewalWindow,
        storageBudgetBytes: this.storageBudgetBytes, readOnly, reportCacheTtl: this.reportCacheTtl }, execArgv: [],
    })
    if (diagnostics) this.diagnosticsWorker = worker
    else if (overview) this.overviewWorker = worker
    else if (readOnly) this.dashboardWorker = worker
    else {
      this.worker = worker
      this.writerStartedAt = Date.now()
      this.writerStartupProgress = undefined
    }
    const currentWorker = () => diagnostics ? this.diagnosticsWorker : overview ? this.overviewWorker : readOnly ? this.dashboardWorker : this.worker
    const startedAt = Date.now()
    let startupProgress: HistoryStartupProgress | undefined
    const startupTimer = setInterval(() => {
      console.info('[history] worker initializing', {
        at: new Date().toISOString(), role, phase: startupProgress?.phase ?? 'opening',
        elapsedMs: Date.now() - startedAt,
      })
    }, 10_000)
    startupTimer.unref()
    let reportWatchdog: ReturnType<typeof setTimeout> | undefined
    const trendWarmTimer = overview ? setInterval(() => {
      if (this.closed || currentWorker() !== worker || this.dashboardInFlight.size > 0 ||
        this.activeCommands.get(worker) !== null) return
      worker.postMessage({ command: { kind: 'warm-trend-day' } satisfies HistoryCommand, enqueuedAt: Date.now() })
    }, 5_000) : undefined
    trendWarmTimer?.unref()
    worker.on('message', ({ id, failed, result, activeCommand, ready, startup }: {
      id?: number; failed?: boolean; result?: unknown; activeCommand?: HistoryCommand['kind'] | 'startup' | null; ready?: boolean
      startup?: HistoryStartupProgress
    }) => {
      if (startup) {
        if (currentWorker() !== worker || this.closed) return
        startupProgress = startup
        if (!readOnly) this.writerStartupProgress = startup
        console.info('[history] startup progress', { at: new Date().toISOString(), role, ...startup })
        return
      }
      if (ready) {
        clearInterval(startupTimer)
        if (currentWorker() !== worker || this.closed) return
        console.info('[history] worker ready', {
          at: new Date().toISOString(), role, startupMs: Date.now() - startedAt,
        })
        if (!this.closed && !readOnly && this.worker === worker) {
          this.writerReady = true
          if (this.path !== ':memory:') {
            if (!this.dashboardWorker) this.startWorker('reports')
            if (!this.overviewWorker) this.startWorker('overview')
            if (!this.diagnosticsWorker) this.startWorker('diagnostics')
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
            console.error(`Restarting history ${role} worker after ${activeCommand} exceeded its execution limit`)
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
      clearInterval(startupTimer)
      if (reportWatchdog) clearTimeout(reportWatchdog)
      if (trendWarmTimer) clearInterval(trendWarmTimer)
      if (currentWorker() !== worker) return
      if (diagnostics) this.diagnosticsWorker = undefined
      else if (overview) this.overviewWorker = undefined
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
    worker.on('exit', code => {
      if (!this.closed) console.warn('[history] worker exited', {
        at: new Date().toISOString(), role,
        code, activeCommand: this.activeCommands.get(worker) ?? 'unknown',
        pendingRequests: [...this.pending.values()].filter(request => request.worker === worker).length,
      })
      disconnect()
    })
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

  private logRequestFailure(command: HistoryCommand, reason: string, extra: Record<string, unknown> = {}) {
    console.error('[history] request failed', {
      at: new Date().toISOString(), command, reason,
      closed: this.closed, unavailable: this.unavailable, writerReady: this.writerReady,
      pendingRequests: this.pending.size, inFlightReports: this.dashboardInFlight.size,
      workers: [
        { role: 'writer', worker: this.worker },
        { role: 'reports', worker: this.dashboardWorker },
        { role: 'overview', worker: this.overviewWorker },
        { role: 'diagnostics', worker: this.diagnosticsWorker },
      ].map(({ role, worker }) => ({
        role, present: !!worker,
        activeCommand: worker ? this.activeCommands.get(worker) ?? 'unknown' : null,
      })),
      ...extra,
    })
  }

  private waitForWriter(): Promise<void> {
    if (this.writerReady) return Promise.resolve()
    if (this.writerStartup) return this.writerStartup
    const worker = this.worker
    if (!worker) return Promise.reject(new Error('History worker unavailable'))
    this.writerStartup = new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer)
        worker.off('message', ready)
        worker.off('error', failed)
        worker.off('exit', exited)
        this.writerStartup = undefined
      }
      const ready = (message: { ready?: boolean }) => {
        if (!message.ready) return
        cleanup()
        resolve()
      }
      const failed = (error: Error) => { cleanup(); reject(error) }
      const exited = () => failed(new Error('History writer exited during startup'))
      // A bounded request wait is not a writer failure: migration may still be making progress.
      const timer = setTimeout(() => failed(new HistoryInitializingError(this.writerStartupProgress?.phase ?? 'opening')), dashboardTimeoutMs)
      timer.unref()
      worker.on('message', ready)
      worker.once('error', failed)
      worker.once('exit', exited)
    })
    return this.writerStartup
  }

  request<T>(command: HistoryCommand, options: { fresh?: boolean } = {}): Promise<T> {
    const dashboard = dashboardCommands.has(command.kind)
    if (this.closed || this.unavailable || !this.worker) {
      this.logRequestFailure(command, 'worker-unavailable')
      return Promise.reject(new Error('History worker unavailable'))
    }
    if (dashboard && this.path !== ':memory:' && !this.writerReady) {
      return this.waitForWriter().then(() => this.request<T>(command, options))
    }
    const overview = command.kind === 'coverage' || command.kind === 'trends' && command.query.mode !== 'bus'
    const diagnostics = command.kind === 'storage' || command.kind === 'stats'
    if (dashboard && this.path !== ':memory:' && this.writerReady) {
      if (diagnostics && !this.diagnosticsWorker) this.startWorker('diagnostics')
      else if (overview && !this.overviewWorker) this.startWorker('overview')
      else if (!diagnostics && !overview && !this.dashboardWorker) this.startWorker('reports')
    }
    // Rail trends reuse coverage; bus trends and storage scans never queue behind coverage.
    const worker = dashboard && this.path !== ':memory:'
      ? diagnostics ? this.diagnosticsWorker : overview ? this.overviewWorker : this.dashboardWorker : this.worker
    if (!worker) {
      this.logRequestFailure(command, 'dashboard-starting')
      return Promise.reject(new Error('History dashboard worker is starting'))
    }
    const cache = dashboard ? this.dashboardCache : this.reportCache
    const key = JSON.stringify(command)
    const cached = cache.get(key)
    const bypassCache = command.kind === 'storage' && command.fresh === true
    if (!bypassCache && cached && cached.expiresAt > Date.now()) {
      return Promise.resolve(cached.value as T)
    }
    if (dashboard && !bypassCache && !options.fresh && cached && cached.staleUntil > Date.now()) {
      if (!this.dashboardJobs.has(key) && (cached.retryAfter ?? 0) <= Date.now()) {
        void this.request<T>(command, { fresh: true }).catch(() => {
          if (this.dashboardCache.get(key) !== cached) return
          cached.refreshFailed = true
          cached.retryAfter = Date.now() + this.refreshRetryDelay
        })
      }
      return Promise.resolve({
        ...(cached.value as object),
        cache: {
          status: cached.refreshFailed ? 'refresh-failed' : 'refreshing',
          cachedAt: cached.cachedAt, staleUntil: cached.staleUntil,
        },
      } as T)
    }
    if (dashboard) {
      const inFlight = this.dashboardInFlight.get(key)
      if (inFlight) return inFlight as Promise<T>
      const workerQueueSize = [...this.dashboardJobs.values()].filter(job => job.worker === worker).length
      if (!this.dashboardJobs.has(key) && workerQueueSize >= dashboardQueueLimit) {
        this.logRequestFailure(command, 'queue-full', { queueLimit: dashboardQueueLimit, workerQueueSize })
        return Promise.reject(new Error(
          `History dashboard queue is full while worker is running ${this.activeCommands.get(worker) ?? 'no reported command'}`,
        ))
      }
    }

    // These bounded views commonly open together and share the same report worker.
    const latestDayView = 'latestServiceDay' in command && command.latestServiceDay && !command.from && !command.to
    const timeoutMs = command.kind === 'trends' || command.kind === 'storage' ? trendTimeoutMs
      : command.kind === 'stats' ? 60_000
      : latestDayView ? 60_000 : dashboard ? dashboardTimeoutMs : 300_000
    const running = dashboard ? this.dashboardJobs.get(key) : undefined
    if (running) return this.waitForDashboard<T>(key, command, running.promise as Promise<T>, timeoutMs, running.id)
    const id = ++this.nextId
    const enqueuedAt = Date.now()
    if (cached) cached.refreshFailed = false
    const request = new Promise<T>((resolve, reject) => {
      const timer = dashboard ? undefined : setTimeout(() => {
        this.pending.delete(id)
        this.logRequestFailure(command, 'timeout', { id, elapsedMs: Date.now() - enqueuedAt, timeoutMs })
        reject(new Error('History worker timed out'))
      }, timeoutMs)
      const finish = () => {
        clearTimeout(timer)
        if (dashboard) this.dashboardJobs.delete(key)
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
          const cachedAt = Date.now()
          cache.set(key, { value, cachedAt, expiresAt: cachedAt + this.reportCacheTtl,
            staleUntil: cachedAt + this.reportCacheMaxAge })
          resolve(value as T)
        },
        reject: reason => {
          this.logRequestFailure(command, reason.message, { id, elapsedMs: Date.now() - enqueuedAt, error: reason.stack })
          finish()
          reject(reason)
        },
      })
    })
    if (dashboard) this.dashboardJobs.set(key, { promise: request, id, worker })
    const response = dashboard ? this.waitForDashboard(key, command, request, timeoutMs, id) : request
    try {
      worker.postMessage({ id, command, enqueuedAt, deadline: dashboard ? enqueuedAt + timeoutMs : undefined })
    } catch (error) {
      this.pending.get(id)?.reject(error instanceof Error ? error : new Error(String(error)))
      this.pending.delete(id)
    }
    return response
  }

  private waitForDashboard<T>(key: string, command: HistoryCommand, job: Promise<T>, timeoutMs: number, id: number): Promise<T> {
    // HTTP waiters may time out while the bounded worker job is still running.
    // A retry gets a fresh waiter on that same job, never an already rejected promise.
    const started = Date.now()
    const response = new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.logRequestFailure(command, 'timeout', { id, elapsedMs: Date.now() - started, timeoutMs })
        if (this.dashboardInFlight.get(key) === response) this.dashboardInFlight.delete(key)
        reject(new Error('History worker timed out'))
      }, timeoutMs)
      job.then(value => {
        clearTimeout(timer)
        if (this.dashboardInFlight.get(key) === response) this.dashboardInFlight.delete(key)
        resolve(value)
      }, error => {
        clearTimeout(timer)
        if (this.dashboardInFlight.get(key) === response) this.dashboardInFlight.delete(key)
        reject(error)
      })
    })
    this.dashboardInFlight.set(key, response)
    return response
  }

  async close() {
    if (this.closed) return
    this.closed = true
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = undefined }
    const workers = [this.worker, this.dashboardWorker, this.overviewWorker, this.diagnosticsWorker].filter(worker => worker !== undefined)
    this.worker = undefined
    this.dashboardWorker = undefined
    this.overviewWorker = undefined
    this.diagnosticsWorker = undefined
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
