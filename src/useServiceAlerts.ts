import { useEffect, useMemo, useState } from 'react'
import { alertSources } from '../shared/alerts.ts'
import type { AlertSnapshot } from '../shared/alerts.ts'
import { isDisconnected, useConnectivity } from './connectivity.ts'
import { fetchApi } from './transitApi.ts'
import { useDisruptions } from './store.ts'

export function useServiceAlerts() {
  const { status, epoch } = useConnectivity()
  const disruptions = useDisruptions()
  const disconnected = isDisconnected(status) || disruptions.backendOffline
  const [sample, setSample] = useState<{ snapshot?: AlertSnapshot; epoch: number; failed: boolean }>()
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (disconnected) return
    let stopped = false
    let next: number | undefined
    const abort = new AbortController()
    async function refresh() {
      try {
        const response = await fetchApi('/api/alerts', {
          cache: 'no-store', signal: AbortSignal.any([abort.signal, AbortSignal.timeout(12_000)]),
        })
        if (!response.ok) throw Error('Alert feed unavailable')
        const data = await response.json() as AlertSnapshot
        if (!stopped) { setSample({ snapshot: data, failed: false, epoch }); setNow(Date.now()) }
      } catch {
        if (!stopped) {
          setSample(previous => ({ snapshot: previous?.snapshot, failed: true, epoch }))
          setNow(Date.now())
        }
      } finally {
        if (!stopped) next = window.setTimeout(() => void refresh(), 60_000)
      }
    }
    void refresh()
    return () => {
      stopped = true
      abort.abort()
      window.clearTimeout(next)
    }
  }, [disconnected, epoch])
  const unavailable = disconnected || !!sample && (sample.failed || sample.epoch !== epoch)
  const snapshot = useMemo(() => {
    const current = sample?.snapshot
    return current && unavailable ? {
      ...current,
      sources: Object.fromEntries(alertSources.map(source => [source, { ...current.sources[source], fresh: false }])) as AlertSnapshot['sources'],
      conflicts: [],
    } : current
  }, [sample, unavailable])
  return { snapshot, unavailable, now }
}
