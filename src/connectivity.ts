import { useCallback, useSyncExternalStore } from 'react'
import { androidBuild, apiTransportErrorEvent, backendChangeEvent, fetchApi, getBackend } from './transitApi.ts'

type Status = 'checking' | 'connected' | 'offline' | 'backend-unavailable' | 'backend-unconfigured' | 'paused'
const healthyInterval = 60_000
const initialRetry = 2_000
const retryLimit = 60_000
let foreground = true
function initialStatus(): Status {
  return !foreground ? 'paused' : androidBuild && !getBackend() ? 'backend-unconfigured'
    : navigator.onLine ? 'checking' : 'offline'
}

let connection: { status: Status; epoch: number; testing: boolean; latencyMs?: number } =
  { status: initialStatus(), epoch: 0, testing: false }
const listeners = new Set<() => void>()
const network = (navigator as Navigator & { connection?: EventTarget }).connection
let timer: number | undefined
let request: AbortController | undefined
let delay = initialRetry

export const isDisconnected = (status: Status) => status !== 'checking' && status !== 'connected'
export const connectionSnapshot = () => connection

function publish(update: Partial<typeof connection>) {
  connection = { ...connection, ...update }
  for (const listener of listeners) listener()
}

function cancelProbe() {
  window.clearTimeout(timer)
  request?.abort()
  request = undefined
}

async function probe() {
  if (request || initialStatus() !== 'checking') return
  window.clearTimeout(timer)
  const controller = new AbortController()
  request = controller
  publish({ testing: true })
  const start = performance.now()
  const timeout = window.setTimeout(() => controller.abort(), 4000)
  let reachable = false
  try {
    const response = await fetchApi('/api/health', { signal: controller.signal, redirect: 'error' })
    reachable = response.status === 204 && response.headers.get('X-Trainfinity-Health') === '1'
  } catch (error) { if (!(error instanceof DOMException && error.name === 'AbortError')) console.error(error) /* an available network does not guarantee access to Express */ }
  finally { window.clearTimeout(timeout) }
  if (request !== controller) return
  request = undefined
  const status = !navigator.onLine ? 'offline' : reachable ? 'connected' : 'backend-unavailable'
  const wait = reachable ? healthyInterval : delay
  delay = reachable ? initialRetry : Math.min(retryLimit, delay * 2)
  const recovered = status === 'connected' && connection.status === 'backend-unavailable'
  publish({ status, testing: false, latencyMs: reachable ? Math.round(performance.now() - start) : undefined,
    epoch: connection.epoch + Number(recovered),
  })
  if (navigator.onLine) timer = window.setTimeout(() => void probe(), wait)
}

export function testBackendConnection() {
  void probe()
}

function resetConnection() {
  cancelProbe()
  delay = initialRetry
  publish({ status: initialStatus(), testing: false, latencyMs: undefined, epoch: connection.epoch + 1 })
  if (listeners.size) void probe()
}

function onVisible() {
  if (document.visibilityState === 'visible' && isDisconnected(connection.status)) void probe()
}

function onTransportError() {
  if (connection.status === 'connected') void probe()
}

export function setAppForeground(active: boolean) {
  if (foreground === active) return
  foreground = active
  resetConnection()
}

export function subscribeConnectivity(listener: () => void) {
  listeners.add(listener)
  if (listeners.size === 1) {
    window.addEventListener('offline', resetConnection)
    window.addEventListener('online', resetConnection)
    network?.addEventListener('change', resetConnection)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener(backendChangeEvent, resetConnection)
    window.addEventListener(apiTransportErrorEvent, onTransportError)
    resetConnection()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size) return
    window.removeEventListener('offline', resetConnection)
    window.removeEventListener('online', resetConnection)
    network?.removeEventListener('change', resetConnection)
    document.removeEventListener('visibilitychange', onVisible)
    window.removeEventListener(backendChangeEvent, resetConnection)
    window.removeEventListener(apiTransportErrorEvent, onTransportError)
    cancelProbe()
  }
}

export const useConnectivity = () => useSyncExternalStore(subscribeConnectivity, connectionSnapshot)

export function useConnectivityStatus(): Status {
  const getStatus = useCallback(() => connectionSnapshot().status, [])
  return useSyncExternalStore(subscribeConnectivity, getStatus, getStatus)
}
