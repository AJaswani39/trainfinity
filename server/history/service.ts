import { Worker } from 'node:worker_threads'
import type { HistoryCommand } from './worker.ts'

export class HistoryService {
  private worker: Worker
  private nextId = 0
  private unavailable = false
  private pending = new Map<number, { resolve: (value: unknown) => void; reject: (reason: Error) => void }>()

  constructor(path: string, retentionDays: number, gapAfter: number, alertGapAfter?: number, alertRenewalWindow?: number,
    storageBudgetBytes?: number) {
    this.worker = new Worker(new URL('./worker.mjs', import.meta.url), {
      workerData: { path, retentionDays, gapAfter, alertGapAfter, alertRenewalWindow, storageBudgetBytes }, execArgv: [],
    })
    this.worker.on('message', ({ id, failed, result }: { id?: number; failed?: boolean; result?: unknown }) => {
      if (id === undefined) {
        if (failed) console.warn('History sample could not be stored')
        return
      }
      const request = this.pending.get(id)
      this.pending.delete(id)
      if (failed) request?.reject(new Error('History operation failed'))
      else request?.resolve(result)
    })
    this.worker.on('error', () => this.disconnect())
    this.worker.on('exit', () => this.disconnect())
    this.worker.unref()
  }

  private disconnect() {
    if (this.unavailable) return
    this.unavailable = true
    console.warn('History worker unavailable')
    for (const request of this.pending.values()) request.reject(new Error('History worker unavailable'))
    this.pending.clear()
  }

  record(command: Extract<HistoryCommand, { kind: 'success' | 'failure' | 'alerts' | 'alert-conflicts' | 'bus-positions' }>) {
    if (!this.unavailable) this.worker.postMessage({ command })
  }

  request<T>(command: HistoryCommand): Promise<T> {
    if (this.unavailable) return Promise.reject(new Error('History worker unavailable'))
    const id = ++this.nextId
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: value => resolve(value as T), reject })
      this.worker.postMessage({ id, command })
    })
  }
}
