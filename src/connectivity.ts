import { useSyncExternalStore } from 'react'

type Status = 'checking' | 'connected' | 'offline' | 'backend-unavailable'
let connection: { status: Status; epoch: number } = { status: navigator.onLine ? 'checking' : 'offline', epoch: 0 }
const listeners = new Set<() => void>()
let timer: number | undefined
let request: AbortController | undefined

export const isDisconnected = (status: Status) => status === 'offline' || status === 'backend-unavailable'
export const connectionSnapshot = () => connection

function publish(status: Status) {
  if (status === connection.status) return
  const epoch = connection.epoch + Number(isDisconnected(status) && !isDisconnected(connection.status))
  connection = { status, epoch }
  for (const listener of listeners) listener()
}

function cancelProbe() {
  window.clearTimeout(timer)
  request?.abort()
  request = undefined
}

async function probe() {
  if (request || !navigator.onLine) return
  window.clearTimeout(timer)
  const controller = new AbortController()
  request = controller
  let reachable = false
  try {
    const response = await fetch('/api/health', {
      cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]),
    })
    reachable = response.status === 204
  } catch { /* browser connectivity does not guarantee access to Express */ }
  if (request !== controller) return
  request = undefined
  publish(!navigator.onLine ? 'offline' : reachable ? 'connected' : 'backend-unavailable')
  if (navigator.onLine) timer = window.setTimeout(() => void probe(), reachable ? 15_000 : 5000)
}

function goOffline() {
  cancelProbe()
  publish('offline')
}

function goOnline() {
  void probe()
}

function onVisible() {
  if (document.visibilityState === 'visible' && isDisconnected(connection.status)) void probe()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (listeners.size === 1) {
    window.addEventListener('offline', goOffline)
    window.addEventListener('online', goOnline)
    document.addEventListener('visibilitychange', onVisible)
    if (navigator.onLine) void probe()
    else goOffline()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size) return
    window.removeEventListener('offline', goOffline)
    window.removeEventListener('online', goOnline)
    document.removeEventListener('visibilitychange', onVisible)
    cancelProbe()
  }
}

export const useConnectivity = () => useSyncExternalStore(subscribe, connectionSnapshot)
