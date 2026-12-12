import { useEffect, useState } from 'react'
import { alertSources } from '../shared/alerts.ts'
import type { AlertSnapshot } from '../shared/alerts.ts'

export function useServiceAlerts() {
  const [snapshot, setSnapshot] = useState<AlertSnapshot>()
  const [unavailable, setUnavailable] = useState(false)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    let stopped = false
    let next: number | undefined
    const abort = new AbortController()
    async function refresh() {
      try {
        const response = await fetch('/api/alerts', { signal: AbortSignal.any([abort.signal, AbortSignal.timeout(12_000)]) })
        if (!response.ok) throw Error('Alert feed unavailable')
        const data = await response.json() as AlertSnapshot
        if (!stopped) { setSnapshot(data); setUnavailable(false); setNow(Date.now()) }
      } catch {
        if (!stopped) {
          setUnavailable(true)
          setNow(Date.now())
          setSnapshot(previous => previous && {
            ...previous,
            sources: Object.fromEntries(alertSources.map(source => [source, { ...previous.sources[source], fresh: false }])) as AlertSnapshot['sources'],
            conflicts: [],
          })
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
  }, [])
  return { snapshot, unavailable, now }
}
