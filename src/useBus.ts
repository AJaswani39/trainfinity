import { useEffect, useRef, useState } from 'react'
import type { BusCatalog } from '../shared/bus.ts'
import busCatalogUrl from './data/martaBusCatalog.json?url'
import { isDisconnected, useConnectivity } from './connectivity.ts'
import { subscribePoll } from './pollfinity.ts'
import { fetchApi } from './transitApi.ts'

async function read<T>(path: string, signal: AbortSignal, cache?: RequestCache) {
  const response = await (path.startsWith('/api/') ? fetchApi(path, { signal, cache }) : fetch(path, { signal, cache }))
  if (!response.ok) throw new Error('MARTA bus data unavailable')
  return response.json() as Promise<T>
}

let catalogRequest: Promise<BusCatalog> | undefined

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
  return { data, failed, retry: () => setAttempt(value => value + 1) }
}

export function useBusResource<T>(path: string | null, interval?: number, failureBaseMs?: number) {
  const { status, epoch } = useConnectivity()
  const disconnected = isDisconnected(status)
  const epochRef = useRef(epoch)
  useEffect(() => { epochRef.current = epoch }, [epoch])
  const [result, setResult] = useState<{ path: string; data?: T; failed: boolean; epoch: number }>()
  useEffect(() => {
    if (!path || disconnected) return
    return subscribePoll(path, {
      intervalMs: interval ?? 0,
      failureBaseMs,
      run: signal => read<T>(path, AbortSignal.any([signal, AbortSignal.timeout(45_000)]), 'no-store'),
      onResult: (data, error) => {
        if (error) {
          setResult(previous => ({
            path, data: previous?.path === path ? previous.data : undefined, failed: true, epoch: epochRef.current,
          }))
        } else {
          setResult({ path, data: data as T, failed: false, epoch: epochRef.current })
        }
      },
    })
  }, [path, interval, failureBaseMs, disconnected])
  if (!path) return undefined
  const current = result?.path === path ? result : undefined
  if (disconnected || current && current.epoch !== epoch) return { ...current, failed: true }
  return current
}
