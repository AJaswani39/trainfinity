import { useCallback, useEffect, useRef, useState } from 'react'
import { isDisconnected, useConnectivity } from './connectivity.ts'
import { fetchJson } from './transitApi.ts'
import { useSSE } from './useSSE.ts'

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

/**
 * Polls a single /api/history/* endpoint, deduplicating the connectivity check,
 * AbortController lifecycle, query building, and loading/error/report state that
 * every history dashboard re-implements today.
 *
 * @param path API path, e.g. '/api/history/delay'
 * @param params query string parameters (stable object, e.g. React state)
 * @param options intervalMs enables periodic polling; enabled gates fetching
 */
export function useHistoryReport<T>(
  path: string,
  params: Record<string, string>,
  options: { intervalMs?: number; enabled?: boolean } = {}
): HistoryReportState<T> {
  const { intervalMs, enabled = true } = options
  const { status } = useConnectivity()
  const disconnected = isDisconnected(status)
  const [data, setData] = useState<T | undefined>()
  const [error, setError] = useState<Error | undefined>()
  const [isLoading, setIsLoading] = useState(false)
  const abortRef = useRef<AbortController | undefined>(undefined)

  const fetchReport = useCallback(async () => {
    if (!enabled || disconnected) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setIsLoading(true)
    setError(undefined)
    const query = buildQuery(params)
    try {
      const result = await fetchJson<T>(path + (query ? '?' + query : ''), { signal: controller.signal })
      if (controller.signal.aborted) return
      setData(result)
      setError(undefined)
    } catch (err) {
      if (controller.signal.aborted) return
      setError(err instanceof Error ? err : new Error(String(err)))
    } finally {
      if (!controller.signal.aborted) setIsLoading(false)
    }
  }, [path, params, enabled, disconnected])

  useEffect(() => {
    if (!enabled || disconnected) return
    // Defer so setState is not invoked synchronously within the effect body and
    // stale data is cleared before a new params-based fetch starts.
    const timer = window.setTimeout(() => {
      setData(undefined)
      setError(undefined)
      void fetchReport()
    }, 0)
    if (intervalMs && intervalMs > 0) {
      const interval = window.setInterval(() => void fetchReport(), intervalMs)
      return () => {
        window.clearTimeout(timer)
        window.clearInterval(interval)
      }
    }
    return () => window.clearTimeout(timer)
  }, [fetchReport, enabled, disconnected, intervalMs])

  useSSE((event) => {
    if (!enabled || disconnected) return
    void fetchReport()
  })

  return { data, error, isLoading }
}
