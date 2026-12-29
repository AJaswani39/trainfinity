import { buildQuery } from './reportQuery.ts'
import { usePanelActive } from '../panelActivity.ts'
import { useEffect, useRef, useState } from 'react'
import { isDisconnected, useConnectivity } from '../connectivity.ts'
import { fetchJson } from '../transitApi.ts'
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
  const [sample, setSample] = useState<HistoryReportState<T> & { url: string }>({ url, data: undefined, error: undefined, isLoading: true })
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
          setSample(previous => ({
            url,
            data: failure ? previous.url === url ? previous.data : undefined : result as T,
            error: failure ? failure instanceof Error ? failure : new Error(String(failure)) : undefined,
            isLoading: false,
          }))
        },
      })
    }
    // Coalesce rapid scope changes before expensive report commands reach the worker queue.
    // Initial load and resuming the same scope remain immediate.
    const timer = requestedUrl.current === url ? undefined : window.setTimeout(subscribe, 150)
    if (timer === undefined) subscribe()
    return () => { current = false; window.clearTimeout(timer); unsubscribe?.() }

  }, [url, enabled, disconnected, intervalMs, active])

  // A changed scope must never expose the previous scope's rows or export controls.
  const sameScope = sample.url === url
  const showingStale = sameScope && disconnected && sample.data !== undefined && sample.error === undefined
  return sameScope ? { ...sample, isLoading: sample.isLoading && enabled && active && !disconnected, stale: showingStale }
    : { data: undefined, error: undefined, isLoading: enabled && active && !disconnected, stale: false }
}
