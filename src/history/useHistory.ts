import { reportResultCache } from './reportCache.ts'
import { buildQuery } from './reportQuery.ts'
import { usePanelActive } from '../panelActivity.ts'
import { useEffect, useRef, useState } from 'react'
import { isDisconnected, useConnectivity } from '../connectivity.ts'
import { apiUrl, fetchJson } from '../transitApi.ts'
import { subscribePoll } from '../pollfinity.ts'

export interface HistoryReportState<T> {
  data: T | undefined
  error: Error | undefined
  isLoading: boolean
  stale?: boolean
}

/** History reports use bounded, single-flight polling instead of refreshing on every feed event. */
export function useHistoryReport<T>(
  path: string,
  params: Record<string, string>,
  options: { intervalMs?: number; enabled?: boolean } = {}
): HistoryReportState<T> {
  const { intervalMs, enabled = true } = options
  const active = usePanelActive()
  const { status } = useConnectivity()
  const disconnected = isDisconnected(status)
  const query = buildQuery(params)
  const url = path + (query ? '?' + query : '')
  const cacheKey = apiUrl(url) ?? 'unconfigured:' + url
  const [sample, setSample] = useState<HistoryReportState<T> & { url: string; cacheKey: string }>(() => {
    const saved = reportResultCache.read<T>(cacheKey)
    return { url, cacheKey, data: saved?.data, error: undefined, isLoading: !saved }
  })
  const requestedUrl = useRef(url)

  useEffect(() => {
    if (!enabled || disconnected || !active) return
    let current = true
    let unsubscribe: (() => void) | undefined
    const subscribe = () => {
      requestedUrl.current = url
      unsubscribe = subscribePoll('history:' + url, {
        intervalMs: Math.max(60_000, intervalMs ?? 60_000),
        failureBaseMs: 60_000,
        maxBackoffMs: 300_000,
        run: signal => fetchJson<T>(url, { signal }),
        onResult: (result, failure) => {
          if (!current) return
          if (!failure) reportResultCache.write(cacheKey, result)
          setSample(previous => ({
            url, cacheKey,
            data: failure ? previous.cacheKey === cacheKey ? previous.data : reportResultCache.read<T>(cacheKey)?.data : result as T,
            error: failure ? failure instanceof Error ? failure : new Error(String(failure)) : undefined,
            isLoading: false,
          }))
        },
      })
    }
    // Coalesce rapid scope changes before expensive report commands reach the worker queue.
    // Initial load and resuming the same scope remain immediate.
    const saved = reportResultCache.read<T>(cacheKey)
    const delay = Math.max(requestedUrl.current === url ? 0 : 150, saved ? saved.freshUntil - Date.now() : 0)
    const timer = delay > 0 ? window.setTimeout(subscribe, delay) : undefined
    if (timer === undefined) subscribe()
    return () => { current = false; window.clearTimeout(timer); unsubscribe?.() }

  }, [url, cacheKey, enabled, disconnected, intervalMs, active])

  // A changed scope must never expose the previous scope's rows or export controls.
  const sameScope = sample.cacheKey === cacheKey
  const restored = sameScope ? undefined : reportResultCache.read<T>(cacheKey)
  const showingStale = sameScope && disconnected && sample.data !== undefined && sample.error === undefined
  return sameScope ? { ...sample, isLoading: sample.isLoading && enabled && active && !disconnected, stale: showingStale }
    : { data: restored?.data, error: undefined,
      isLoading: !restored && enabled && active && !disconnected, stale: disconnected && !!restored }
}
