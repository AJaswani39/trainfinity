import { getApiDiagnostics } from './apiDiagnostics.ts'
import { backendChangeEvent } from './transitApi.ts'

export interface PollOptions {
  intervalMs: number | (() => number)
  failureBaseMs?: number | (() => number)
  maxBackoffMs?: number
  run: (signal: AbortSignal) => Promise<unknown>
  onResult?: (data: unknown, error: unknown | null) => void
}

export interface PollEntryDiagnostics {
  key: string
  failures: number
  lastSuccessfulRefresh: number | null
  inFlight: boolean
  timerActive: boolean
  subscribers: number
}

export interface PollDiagnostics {
  requestsPerMinute: number
  activeTimers: number
  activePolls: number
  failedRequests: number
  lastSuccessfulRefresh: number | null
  averageLatencyMs: number | null
  duplicatesPrevented: number
  paused: boolean
  apiRequestsPerMinute: number
  apiFailedRequests: number
  apiAverageLatencyMs: number | null
  entries: PollEntryDiagnostics[]
}

interface Subscriber {
  options: PollOptions
}

interface Entry {
  key: string
  subscribers: Set<Subscriber>
  lastResult: { data: unknown; error: unknown | null } | undefined
  timer: number | undefined
  inFlight: Promise<void> | undefined
  controller: AbortController | undefined
  failures: number
  lastAttemptAt: number | null
  lastSuccessAt: number | null
  lastFailureAt: number | null
  duplicatesPrevented: number
}

const defaultMaxBackoffMs = 300_000
const networkKickGuardMs = 2_000

const entries = new Map<string, Entry>()
const diagnosticsListeners = new Set<() => void>()
let foreground = true
let listening = false
let wasActive: boolean | undefined

const totals = {
  failures: 0,
  duplicatesPrevented: 0,
  lastSuccessAt: null as number | null,
}
const requestTimes: number[] = []
const latencySamples: number[] = []

function resolveValue(value: number | (() => number) | undefined): number {
  if (value === undefined) return 0
  return typeof value === 'function' ? value() : value
}

function isActive(): boolean {
  if (!foreground) return false
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return false
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false
  return true
}

function pruneRequestTimes(now = Date.now()) {
  while (requestTimes.length && now - requestTimes[0] >= 60_000) requestTimes.shift()
}

function buildSnapshot(): PollDiagnostics {
  pruneRequestTimes()
  const averageLatencyMs = latencySamples.length
    ? Math.round((latencySamples.reduce((sum, value) => sum + value, 0) / latencySamples.length) * 10) / 10
    : null
  const api = getApiDiagnostics()
  return {
    requestsPerMinute: requestTimes.length,
    activeTimers: [...entries.values()].filter(entry => entry.timer !== undefined).length,
    activePolls: entries.size,
    failedRequests: totals.failures,
    lastSuccessfulRefresh: totals.lastSuccessAt,
    averageLatencyMs,
    duplicatesPrevented: totals.duplicatesPrevented,
    paused: !isActive(),
    apiRequestsPerMinute: api.requestsPerMinute,
    apiFailedRequests: api.failedRequests,
    apiAverageLatencyMs: api.averageLatencyMs,
    entries: [...entries.values()].map(entry => ({
      key: entry.key,
      failures: entry.failures,
      lastSuccessfulRefresh: entry.lastSuccessAt,
      inFlight: entry.inFlight !== undefined,
      timerActive: entry.timer !== undefined,
      subscribers: entry.subscribers.size,
    })),
  }
}

let snapshot: PollDiagnostics = buildSnapshot()

function publish() {
  snapshot = buildSnapshot()
  for (const listener of diagnosticsListeners) listener()
}

export const getPollDiagnosticsSnapshot = () => snapshot
export const getPollDiagnostics = () => snapshot
export function refreshPollDiagnostics() { publish() }

export function subscribePollDiagnostics(listener: () => void) {
  ensureListeners()
  diagnosticsListeners.add(listener)
  return () => {
    diagnosticsListeners.delete(listener)
    maybeDetachListeners()
  }
}

function clearEntryTimer(entry: Entry) {
  if (entry.timer !== undefined) {
    window.clearTimeout(entry.timer)
    entry.timer = undefined
  }
}

function resolvedInterval(entry: Entry): number {
  let result = 0
  for (const subscriber of entry.subscribers) {
    const value = resolveValue(subscriber.options.intervalMs)
    if (Number.isFinite(value) && value > 0 && (result === 0 || value < result)) result = value
  }
  return result
}

function resolvedFailureBase(entry: Entry): number {
  let result = 0
  for (const subscriber of entry.subscribers) {
    const raw = subscriber.options.failureBaseMs !== undefined
      ? resolveValue(subscriber.options.failureBaseMs) : resolveValue(subscriber.options.intervalMs)
    if (Number.isFinite(raw) && raw > 0 && (result === 0 || raw < result)) result = raw
  }
  return result
}

function broadcast(entry: Entry, data: unknown, error: unknown | null) {
  entry.lastResult = { data, error }
  for (const subscriber of entry.subscribers) {
    try {
      subscriber.options.onResult?.(data, error)
    } catch (error) { console.error(error) /* one subscriber must not break polling for the others */ }
  }
}

function schedule(entry: Entry) {
  clearEntryTimer(entry)
  if (!entry.subscribers.size || !isActive()) return
  let delay: number
  if (entry.failures > 0) {
    const baseValue = resolvedFailureBase(entry)
    if (baseValue <= 0) return
    const first = [...entry.subscribers][0]
    const cap = first?.options.maxBackoffMs ?? defaultMaxBackoffMs
    delay = Math.min(cap, baseValue * 2 ** (entry.failures - 1))
  } else {
    delay = resolvedInterval(entry)
    if (delay <= 0) return
  }
  entry.timer = window.setTimeout(() => {
    entry.timer = undefined
    void execute(entry)
  }, delay)
  publish()
}

function execute(entry: Entry): Promise<void> {
  if (entry.inFlight) {
    entry.duplicatesPrevented++
    totals.duplicatesPrevented++
    publish()
    return entry.inFlight
  }
  if (!entry.subscribers.size || !isActive()) return Promise.resolve()
  const controller = new AbortController()
  entry.controller = controller
  const started = performance.now()
  entry.lastAttemptAt = Date.now()
  requestTimes.push(entry.lastAttemptAt)
  let settledSynchronously = false
  const promise = (async () => {
    let failed = false
    let data: unknown
    let error: unknown | null = null
    try {
      const first = [...entry.subscribers][0]
      data = await first.options.run(controller.signal)
    } catch (caught) {
      if (!controller.signal.aborted) { failed = true; error = caught }
    } finally {
      settledSynchronously = true
      entry.inFlight = undefined
      entry.controller = undefined
      if (!controller.signal.aborted) {
        broadcast(entry, data, error)
        latencySamples.push(performance.now() - started)
        if (latencySamples.length > 100) latencySamples.shift()
        if (failed) {
          entry.failures++
          entry.lastFailureAt = Date.now()
          totals.failures++
        } else {
          entry.failures = 0
          entry.lastSuccessAt = Date.now()
          totals.lastSuccessAt = entry.lastSuccessAt
        }
      }
      publish()
      schedule(entry)
    }
  })()
  entry.inFlight = settledSynchronously ? undefined : promise
  publish()
  return promise
}

export function subscribePoll(key: string, options: PollOptions): () => void {
  ensureListeners()
  let entry = entries.get(key)
  if (!entry) {
    entry = {
      key, subscribers: new Set(), lastResult: undefined, timer: undefined, inFlight: undefined,
      controller: undefined, failures: 0, lastAttemptAt: null, lastSuccessAt: null,
      lastFailureAt: null, duplicatesPrevented: 0,
    }
    entries.set(key, entry)
  } else {
    entry.duplicatesPrevented++
    totals.duplicatesPrevented++
  }
  const subscriber: Subscriber = { options }
  entry.subscribers.add(subscriber)
  const first = entry.subscribers.size === 1
  publish()
  if (!first && entry.lastResult) {
    try {
      options.onResult?.(entry.lastResult.data, entry.lastResult.error)
    } catch (error) { console.error(error) /* one subscriber must not break polling for the others */ }
  }
  if (first && isActive()) void execute(entry)
  let active = true
  return () => {
    if (!active) return
    active = false
    entry.subscribers.delete(subscriber)
    if (entry.subscribers.size === 0) {
      clearEntryTimer(entry)
      entry.controller?.abort()
      entries.delete(key)
    }
    publish()
    maybeDetachListeners()
  }
}

export function kickPoll(key: string) {
  const entry = entries.get(key)
  if (!entry) return
  entry.failures = 0
  clearEntryTimer(entry)
  void execute(entry)
}

export function notePollSuccess(key: string) {
  const entry = entries.get(key)
  if (!entry) return
  entry.failures = 0
  entry.lastSuccessAt = Date.now()
  totals.lastSuccessAt = entry.lastSuccessAt
  if (!entry.inFlight) schedule(entry)
  publish()
}

function resumeAll() {
  for (const entry of entries.values()) {
    entry.failures = 0
    clearEntryTimer(entry)
    void execute(entry)
  }
  publish()
}

function pauseAll() {
  for (const entry of entries.values()) {
    clearEntryTimer(entry)
    entry.controller?.abort()
  }
  publish()
}

function handleLifecycle(kickIfAlreadyActive = false) {
  const active = isActive()
  const becameActive = active && wasActive === false
  const becameInactive = !active && wasActive === true
  wasActive = active
  if (becameInactive) pauseAll()
  else if (active && (becameActive || kickIfAlreadyActive)) resumeAll()
  else publish()
}

function onNetworkChange() {
  if (!isActive()) return
  const now = Date.now()
  for (const entry of entries.values()) {
    const recentSuccess = entry.failures === 0 && entry.lastAttemptAt !== null
      && now - entry.lastAttemptAt < networkKickGuardMs
    entry.failures = 0
    clearEntryTimer(entry)
    if (recentSuccess && !entry.inFlight) {
      entry.duplicatesPrevented++
      totals.duplicatesPrevented++
      schedule(entry)
    } else {
      void execute(entry)
    }
  }
  publish()
}

function onBackendChange() {
  if (!isActive()) return
  resumeAll()
}

const network = typeof navigator !== 'undefined'
  ? (navigator as Navigator & { connection?: EventTarget }).connection : undefined

function ensureListeners() {
  if (listening || typeof window === 'undefined') return
  listening = true
  wasActive = isActive()
  window.addEventListener('online', onOnline)
  window.addEventListener('offline', onLifecycleChange)
  network?.addEventListener('change', onNetworkChange)
  window.addEventListener(backendChangeEvent, onBackendChange)
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onLifecycleChange)
}

function onOnline() { handleLifecycle(true) }
function onLifecycleChange() { handleLifecycle() }

function maybeDetachListeners() {
  if (!listening || entries.size || diagnosticsListeners.size) return
  window.removeEventListener('online', onOnline)
  window.removeEventListener('offline', onLifecycleChange)
  network?.removeEventListener('change', onNetworkChange)
  window.removeEventListener(backendChangeEvent, onBackendChange)
  if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onLifecycleChange)
  listening = false
  wasActive = undefined
}

export function setPollfinityForeground(active: boolean) {
  if (foreground === active) return
  foreground = active
  handleLifecycle()
}
