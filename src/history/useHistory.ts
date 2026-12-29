import { usePanelActive } from '../panelActivity.ts'
import { useEffect, useState } from 'react'
import { isDisconnected, useConnectivity } from '../connectivity.ts'
import { fetchJson } from '../transitApi.ts'
import { subscribePoll } from '../pollfinity.ts'

export interface HistoryReportState<T> {
  data: T | undefined
  error: Error | undefined
  isLoading: boolean
}

function buildQuery(params: Record<string, string>): string {
  return new URLSearchParams(
    Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined && value !== null && value !== ''))
  ).toString()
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
  const [data, setData] = useState<T | undefined>()
  const [error, setError] = useState<Error | undefined>()
  const [isLoading, setIsLoading] = useState(false)
  const query = buildQuery(params)
  const url = path + (query ? '?' + query : '')

  useEffect(() => {
    if (!enabled || disconnected || !active) return
    let unsubscribe: (() => void) | undefined
    // Defer the initial state update; subsequent requests are scheduled after completion.
    const timer = window.setTimeout(() => {
      setData(undefined)
      setError(undefined)
      setIsLoading(true)
      unsubscribe = subscribePoll('history:' + url, {
        intervalMs: Math.max(60_000, intervalMs ?? 60_000),
        failureBaseMs: 60_000,
        maxBackoffMs: 300_000,
        run: signal => fetchJson<T>(url, { signal }),
        onResult: (result, failure) => {
          if (failure) setError(failure instanceof Error ? failure : new Error(String(failure)))
          else { setData(result as T); setError(undefined) }
          setIsLoading(false)
        },
      })
    }, 0)
    return () => { window.clearTimeout(timer); unsubscribe?.() }
  }, [url, enabled, disconnected, intervalMs, active])

  return { data, error, isLoading }
}
