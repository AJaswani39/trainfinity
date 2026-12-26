import { useEffect } from 'react'

const eventTypes = ['rail', 'bus']

export function useSSE(onEvent: (event: string, data: unknown) => void, enabled = true) {
  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return
    const source = new EventSource('/api/events')
    const handlers: Record<string, (event: Event) => void> = {}
    for (const type of eventTypes) {
      handlers[type] = (event) => {
        try { onEvent(type, JSON.parse((event as MessageEvent).data)) }
        catch (error) { console.error('SSE parse error', error) }
      }
      source.addEventListener(type, handlers[type])
    }
    source.onerror = () => { /* EventSource auto-reconnects */ }
    return () => {
      for (const type of eventTypes) source.removeEventListener(type, handlers[type])
      source.close()
    }
  }, [onEvent, enabled])
}
