import { useCallback, useSyncExternalStore } from 'react'
import { getSimulationNow } from './simulation.ts'

export type NowSource = 'simulation' | 'real'

interface Ticker {
  intervalMs: number
  source: NowSource
  listeners: Set<() => void>
  timer: number | undefined
  value: number
}

const tickers = new Map<string, Ticker>()
let lifecycleAttached = false

function tickerKey(intervalMs: number, source: NowSource): string {
  return intervalMs + ':' + source
}

function readNow(source: NowSource): number {
  return source === 'real' ? Date.now() : getSimulationNow()
}

function isVisible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden'
}

function getTicker(intervalMs: number, source: NowSource): Ticker {
  const key = tickerKey(intervalMs, source)
  let ticker = tickers.get(key)
  if (!ticker) {
    ticker = { intervalMs, source, listeners: new Set(), timer: undefined, value: readNow(source) }
    tickers.set(key, ticker)
  }
  return ticker
}

function startTicker(ticker: Ticker) {
  if (ticker.timer !== undefined || ticker.intervalMs <= 0 || !isVisible()) return
  ticker.timer = window.setInterval(() => publishTicker(ticker), ticker.intervalMs)
}

function stopTicker(ticker: Ticker) {
  if (ticker.timer !== undefined) {
    window.clearInterval(ticker.timer)
    ticker.timer = undefined
  }
}

function publishTicker(ticker: Ticker) {
  ticker.value = readNow(ticker.source)
  for (const listener of ticker.listeners) listener()
}

function onVisibilityChange() {
  if (!isVisible()) {
    for (const ticker of tickers.values()) stopTicker(ticker)
    return
  }
  for (const ticker of tickers.values()) {
    publishTicker(ticker)
    startTicker(ticker)
  }
}

function ensureLifecycle() {
  if (lifecycleAttached || typeof document === 'undefined') return
  lifecycleAttached = true
  document.addEventListener('visibilitychange', onVisibilityChange)
}

function maybeDetachLifecycle() {
  if (!lifecycleAttached || tickers.size) return
  document.removeEventListener('visibilitychange', onVisibilityChange)
  lifecycleAttached = false
}

/**
 * @param intervalMs the interval in milliseconds at which to tick
 * @param listener the callback function to be invoked on each tick
 * @param source the source of time, either 'simulation' or 'real'
 * @returns a cleanup function that unsubscribes the listener from the ticker
 */
export function subscribeNowTick(intervalMs: number, listener: () => void, source: NowSource = 'simulation'): () => void {
  if (intervalMs <= 0) return () => {}
  ensureLifecycle()
  const ticker = getTicker(intervalMs, source)
  ticker.listeners.add(listener)
  startTicker(ticker)
  let active = true
  return () => {
    if (!active) return
    active = false
    ticker.listeners.delete(listener)
    if (!ticker.listeners.size) {
      stopTicker(ticker)
      tickers.delete(tickerKey(intervalMs, source))
    }
    maybeDetachLifecycle()
  }
}

/**
 * @param intervalMs the interval in milliseconds at which to tick, defaulting to 1000ms (1 second)
 * @param source the source of time, either 'simulation' or 'real', defaulting to 'simulation'
 * @returns the current epoch timestamp in milliseconds, updated at the specified interval
 */
export function getNowTickSnapshot(intervalMs: number, source: NowSource = 'simulation'): number {
  return getTicker(intervalMs, source).value
}

/**
 * @param intervalMs the interval in milliseconds at which to tick, defaulting to 1000ms (1 second)
 * @param source the source of time, either 'simulation' or 'real', defaulting to 'simulation'
 * @returns the current epoch timestamp in milliseconds, updated at the specified interval
 */
export function useNowTick(intervalMs = 1_000, source: NowSource = 'simulation'): number {
  const subscribe = useCallback(
    (listener: () => void) => subscribeNowTick(intervalMs, listener, source), [intervalMs, source])
  const getSnapshot = useCallback(() => getNowTickSnapshot(intervalMs, source), [intervalMs, source])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
