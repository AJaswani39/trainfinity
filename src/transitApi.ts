import { validateBackend } from '../shared/backendOrigin.ts'

declare const __ANDROID_BUILD__: boolean
declare const __ANDROID_BACKEND__: string

export const androidBuild = __ANDROID_BUILD__
export const backendChangeEvent = 'trainfinity:backend-change'
export const apiTransportErrorEvent = 'trainfinity:api-transport-error'
const storageKey = 'trainfinity.android.backend'

function readBackend() {
  if (!androidBuild) return undefined
  try {
    const stored = localStorage.getItem(storageKey)
    if (stored !== null) return validateBackend(stored)
  } catch { /* use the build-time default */ }
  return validateBackend(__ANDROID_BACKEND__)
}

let backend = readBackend()
export const getBackend = () => backend

export function setBackend(value: string) {
  const next = validateBackend(value)
  if (!next) return false
  if (next !== backend) {
    backend = next
    try { localStorage.setItem(storageKey, next) } catch { /* available for this session */ }
    window.dispatchEvent(new Event(backendChangeEvent))
  }
  return true
}

export function apiUrl(path: string) {
  if (!path.startsWith('/api/')) throw new Error('Invalid transit API path')
  return androidBuild ? backend && backend + path : path
}

export async function fetchApi(path: string, options?: RequestInit) {
  const url = apiUrl(path)
  if (!url) throw new Error('Set the Android backend URL')
  try {
    return await fetch(url, { cache: 'no-store', ...options })
  } catch (error) {
    if (path !== '/api/health' && !options?.signal?.aborted) window.dispatchEvent(new Event(apiTransportErrorEvent))
    throw error
  }
}
