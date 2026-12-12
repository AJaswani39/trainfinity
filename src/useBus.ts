import { useEffect, useState } from 'react'
import type { BusCatalog } from '../shared/bus.ts'

async function read<T>(path: string, signal: AbortSignal) {
  const response = await fetch(path, { signal })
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
    catalogRequest ??= read<BusCatalog>('/api/bus/catalog', AbortSignal.timeout(10_000)).catch(error => {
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

export function useBusResource<T>(path: string | null, interval?: number) {
  const [result, setResult] = useState<{ path: string; data?: T; failed: boolean }>()
  useEffect(() => {
    if (!path) return
    const abort = new AbortController()
    let timer: number | undefined
    async function refresh(url: string) {
      try {
        const data = await read<T>(url, AbortSignal.any([abort.signal, AbortSignal.timeout(45_000)]))
        if (!abort.signal.aborted) setResult({ path: url, data, failed: false })
      } catch {
        if (!abort.signal.aborted) setResult(previous => ({
          path: url, data: previous?.path === url ? previous.data : undefined, failed: true,
        }))
      } finally {
        if (!abort.signal.aborted && interval) timer = window.setTimeout(() => void refresh(url), interval)
      }
    }
    void refresh(path)
    return () => { abort.abort(); window.clearTimeout(timer) }
  }, [path, interval])
  return result?.path === path ? result : undefined
}
