import { useSyncExternalStore } from 'react'
import { androidBuild, backendChangeEvent, fetchApi, getBackend } from './transitApi.ts'

type Status = 'checking' | 'connected' | 'offline' | 'backend-unavailable' | 'backend-unconfigured' | 'paused'
let foreground = true
function initialStatus(): Status {
  return !foreground ? 'paused' : androidBuild && !getBackend() ? 'backend-unconfigured'
    : navigator.onLine ? 'checking' : 'offline'
}
let connection: { status: Status; epoch: number } = { status: initialStatus(), epoch: 0 }
const listeners = new Set<() => void>()
let timer: number | undefined
let request: AbortController | undefined

export const isDisconnected = (status: Status) => status !== 'checking' && status !== 'connected'
export const connectionSnapshot = () => connection

function publish(status: Status, reset = false) {
  if (status === connection.status && !reset) return
  const epoch = connection.epoch + Number(reset || isDisconnected(status) && !isDisconnected(connection.status))
  connection = { status, epoch }
  for (const listener of listeners) listener()
}

function cancelProbe() {
  window.clearTimeout(timer)
  request?.abort()
  request = undefined
}

async function probe() {
  if (request || !foreground || !navigator.onLine || androidBuild && !getBackend()) return
  window.clearTimeout(timer)
  const controller = new AbortController()
  request = controller
  let reachable = false
  try {
    const response = await fetchApi('/api/health', {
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
  publish(initialStatus())
}

function goOnline() {
  void probe()
}

function onVisible() {
  if (document.visibilityState === 'visible' && isDisconnected(connection.status)) void probe()
}

function onBackendChange() {
  cancelProbe()
  publish(initialStatus(), true)
  void probe()
}

export function setAppForeground(active: boolean) {
  if (foreground === active) return
  foreground = active
  cancelProbe()
  publish(initialStatus())
  if (foreground) void probe()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (listeners.size === 1) {
    window.addEventListener('offline', goOffline)
    window.addEventListener('online', goOnline)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener(backendChangeEvent, onBackendChange)
    if (navigator.onLine) void probe()
    else goOffline()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size) return
    window.removeEventListener('offline', goOffline)
    window.removeEventListener('online', goOnline)
    document.removeEventListener('visibilitychange', onVisible)
    window.removeEventListener(backendChangeEvent, onBackendChange)
    cancelProbe()
  }
}

export const useConnectivity = () => useSyncExternalStore(subscribe, connectionSnapshot)
