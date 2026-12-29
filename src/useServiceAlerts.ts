import { useEffect, useMemo, useRef, useState } from 'react'
import { alertSources } from '../shared/alerts.ts'
import type { AlertSnapshot } from '../shared/alerts.ts'
import { isDisconnected, useConnectivity } from './connectivity.ts'
import { subscribePoll } from './pollfinity.ts'
import { fetchJson } from './transitApi.ts'
import { saveAlerts } from './persistence.ts'
import { useDisruptions } from './store.ts'

export function useServiceAlerts(enabled = true) {
  const { status, epoch } = useConnectivity()
  const disruptions = useDisruptions()
  const disconnected = isDisconnected(status) || disruptions.backendOffline || !enabled
  const epochRef = useRef(epoch)
  useEffect(() => { epochRef.current = epoch }, [epoch])
  const [sample, setSample] = useState<{ snapshot?: AlertSnapshot; epoch: number; failed: boolean }>()
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (disconnected) return
    return subscribePoll('/api/alerts', {
      intervalMs: 60_000,
      run: async signal => {
        return fetchJson<AlertSnapshot>('/api/alerts', {
          cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(12_000)]),
        })
      },
      onResult: async (data, error) => {
        if (error) {
          setSample(previous => ({ snapshot: previous?.snapshot, failed: true, epoch: epochRef.current }))
        } else {
          setSample({ snapshot: data as AlertSnapshot, failed: false, epoch: epochRef.current })
          void saveAlerts(data as AlertSnapshot)
        }
        setNow(Date.now())
      },
    })
  }, [disconnected])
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
