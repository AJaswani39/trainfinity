import { Worker } from 'node:worker_threads'
import type { HistoryCommand } from './worker.ts'
import type { CoverageReport, DelayReport, CancellationReport, PromotionReport, ReliabilityReport, TrendReport, TrendQuery } from '../../shared/history.ts'

export class HistoryService {
  private worker: Worker | undefined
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
  private pending = new Map<number, { resolve: (value: unknown) => void; reject: (reason: Error) => void }>()
  private reportCache = new Map<string, { value: unknown; expiresAt: number }>()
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

  private startWorker() {
    if (this.closed || this.unavailable) return
    const worker = new Worker(new URL('./worker.mjs', import.meta.url), {
      workerData: { path: this.path, retentionDays: this.retentionDays, gapAfter: this.gapAfter,
        alertGapAfter: this.alertGapAfter, alertRenewalWindow: this.alertRenewalWindow,
        storageBudgetBytes: this.storageBudgetBytes }, execArgv: [],
    })
    this.worker = worker
    worker.on('message', ({ id, failed, result }: { id?: number; failed?: boolean; result?: unknown }) => {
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
      if (this.worker !== worker) return
      this.worker = undefined
      for (const request of this.pending.values()) request.reject(new Error('History worker unavailable'))
      this.pending.clear()
      if (this.closed) return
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
    worker.on('error', disconnect)
    worker.on('exit', disconnect)
    worker.unref()
  }

  record(command: Extract<HistoryCommand, { kind: 'success' | 'failure' | 'alerts' | 'alert-conflicts' | 'bus-positions' }>) {
    if (this.closed || this.unavailable) return
    this.reportCache.clear()
    this.worker?.postMessage({ command })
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

  request<T>(command: HistoryCommand): Promise<T> {
    if (this.closed || this.unavailable || !this.worker) return Promise.reject(new Error('History worker unavailable'))
    const key = JSON.stringify(command)
    const cached = this.reportCache.get(key)
    if (cached && cached.expiresAt > Date.now()) {
      return Promise.resolve(cached.value as T)
    }
    const id = ++this.nextId
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        console.error('History worker timed out on command:', command.kind)
        reject(new Error('History worker timed out'))
      }, 300_000)
      this.pending.set(id, { resolve: value => { clearTimeout(timer); this.reportCache.set(key, { value, expiresAt: Date.now() + this.reportCacheTtl }); resolve(value as T) }, reject: reason => { clearTimeout(timer); reject(reason) } })
      this.worker!.postMessage({ id, command })
    })
  }

  async close() {
    if (this.closed) return
    this.closed = true
    if (this.restartTimer) { clearTimeout(this.restartTimer); this.restartTimer = undefined }
    const worker = this.worker
    this.worker = undefined
    this.unavailable = true
    if (!worker) {
      for (const request of this.pending.values()) request.reject(new Error('History worker unavailable'))
      this.pending.clear()
      return
    }
    const id = ++this.nextId
    const acknowledgement = new Promise<void>(resolve => {
      this.pending.set(id, { resolve: () => resolve(), reject: () => resolve() })
    })
    worker.postMessage({ id, command: { kind: 'close' } satisfies HistoryCommand })
    await Promise.race([acknowledgement, new Promise<void>(resolve => setTimeout(resolve, 5000))])
    for (const request of this.pending.values()) request.reject(new Error('History worker unavailable'))
    this.pending.clear()
    await worker.terminate()
  }
}
