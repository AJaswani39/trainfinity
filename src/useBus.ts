import { usePanelActive } from './panelActivity.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { BusCatalog, BusSnapshot } from '../shared/bus.ts'
import busCatalogUrl from './data/martaBusCatalog.json?url'
import { isDisconnected, useConnectivity } from './connectivity.ts'
import { subscribePoll } from './pollfinity.ts'
import { fetchApi, parseJson } from './transitApi.ts'
import { saveBusSnapshot } from './persistence.ts'

/**
 * @param path URL path to fetch data from
 * @param signal AbortSignal to cancel the request if needed
 * @param cache optional RequestCache value to control caching behavior
 * @returns a promise that resolves with the parsed JSON data of type T from the specified path, or throws an error if the request fails
 */
async function read<T>(path: string, signal: AbortSignal, cache?: RequestCache) {
  const response = await (path.startsWith('/api/') ? fetchApi(path, { signal, cache }) : fetch(path, { signal, cache }))
  if (!response.ok) throw new Error('MARTA bus data unavailable')
  return parseJson<T>(response)
}

let catalogRequest: Promise<BusCatalog> | undefined

/**
 * @param first first object to compare
 * @param second second object to compare
 * @returns true if the two objects have the same keys and shallowly equal values, otherwise false
 */
function shallowEqualRecord(first: Record<string, unknown>, second: Record<string, unknown>): boolean {
  const keys = Object.keys(first)
  return keys.length === Object.keys(second).length
    && keys.every(key => first[key] === second[key])
}

/**
 * @param previous previous array of objects with an `id` property
 * @param next next array of objects with an `id` property
 * @returns a new array where objects with the same `id` and shallowly equal properties are shared from the previous array, otherwise returns the next array
 */
function shareById<T extends { id: string }>(previous: T[] | undefined, next: T[]): T[] {
  if (!previous?.length) return next
  const byId = new Map(previous.map(item => [item.id, item]))
  const shared = next.map(item => {
    const existing = byId.get(item.id)
    return existing && shallowEqualRecord(existing, item) ? existing : item
  })
  return shared.length === previous.length && shared.every((item, index) => item === previous[index])
    ? previous : shared
}

/**
 * @param previous previous snapshot of data of type T
 * @param next next snapshot of data of type T
 * @returns a new snapshot of data where objects with the same structure and shallowly equal properties are shared from the previous snapshot, otherwise returns the next snapshot
 */
export function shareBusSnapshot<T>(previous: T | undefined, next: T): T {
  if (!previous || typeof previous !== 'object' || typeof next !== 'object') return next
  const previousRecord = previous as Record<string, unknown>
  const nextRecord = next as Record<string, unknown>
  if (Object.keys(previousRecord).length !== Object.keys(nextRecord).length) return next
  let changed = false
  const shared: Record<string, unknown> = {}
  for (const key of Object.keys(nextRecord)) {
    const previousValue = previousRecord[key]
    const nextValue = nextRecord[key]
    if ((key === 'vehicles' || key === 'alerts') && Array.isArray(previousValue) && Array.isArray(nextValue)) {
      shared[key] = shareById(previousValue as { id: string }[], nextValue as { id: string }[])
    } else if (previousValue && nextValue && typeof previousValue === 'object' && typeof nextValue === 'object'
      && !Array.isArray(previousValue) && !Array.isArray(nextValue) && shallowEqualRecord(previousValue as Record<string, unknown>, nextValue as Record<string, unknown>)) {
      shared[key] = previousValue
    } else {
      shared[key] = nextValue
    }
    if (shared[key] !== previousValue) changed = true
  }
  return changed ? shared as T : previous
}

/**
 * @param enabled boolean indicating whether to enable fetching the bus catalog
 * @returns an object containing the bus catalog data, a boolean indicating if the fetch failed, and a retry function to attempt fetching again
 */
export function useBusCatalog(enabled: boolean) {
  const [data, setData] = useState<BusCatalog>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!enabled) return
    let active = true
    catalogRequest ??= read<BusCatalog>(busCatalogUrl, AbortSignal.timeout(10_000)).catch(error => {
      catalogRequest = undefined
      throw error
    })
    void catalogRequest.then(result => {
      if (active) { setData(result); setFailed(false) }
    }, () => { if (active) setFailed(true) })
    return () => { active = false }
  }, [enabled, attempt])
  const retry = useCallback(() => setAttempt(value => value + 1), [])
  return { data, failed, retry }
}

/**
 * @param path URL path to fetch bus resource data from
 * @param interval optional polling interval in milliseconds to refresh the data
 * @param failureBaseMs optional base time in milliseconds for exponential backoff on failures
 * @returns an object containing the bus resource data, a boolean indicating if the fetch failed, and the current epoch timestamp, or undefined if no path is provided
 */
export function useBusResource<T>(path: string | null, interval?: number, failureBaseMs?: number) {
  const active = usePanelActive()
  const { status, epoch } = useConnectivity()
  const disconnected = isDisconnected(status)
  const epochRef = useRef(epoch)
  useEffect(() => { epochRef.current = epoch }, [epoch])
  const [result, setResult] = useState<{ path: string; data?: T; failed: boolean; epoch: number }>()
  useEffect(() => {
    if (!path || disconnected || !active) return
    return subscribePoll(path, {
      intervalMs: interval ?? 0,
      failureBaseMs,
      run: signal => read<T>(path, AbortSignal.any([signal, AbortSignal.timeout(45_000)]), 'default'),
      onResult: (data, error) => {
        if (error) {
          setResult(previous => ({
            path, data: previous?.path === path ? previous.data : undefined, failed: true, epoch: epochRef.current,
          }))
        } else {
          setResult(previous => ({
            path, failed: false, epoch: epochRef.current,
            data: shareBusSnapshot(previous?.path === path ? previous.data : undefined, data as T),
          }))
          if (path === '/api/bus') void saveBusSnapshot(data as BusSnapshot)
        }
      },
    })
  }, [path, interval, failureBaseMs, disconnected, active])
  if (!path) return undefined
  const current = result?.path === path ? result : undefined
  if (disconnected || current && current.epoch !== epoch) return { ...current, failed: true }
  return current
}
