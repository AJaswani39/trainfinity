import { validateBackend } from '../shared/backendOrigin.ts'
import { recordApiRequest } from './apiDiagnostics.ts'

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
  } catch (error) { console.error(error) /* use the build-time default */ }
  return validateBackend(__ANDROID_BACKEND__)
}

let backend = readBackend()
export const getBackend = () => backend

export function setBackend(value: string) {
  const next = validateBackend(value)
  if (!next) return false
  if (next !== backend) {
    backend = next
    try { localStorage.setItem(storageKey, next) } catch (error) { console.error(error) /* available for this session */ }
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
  const started = performance.now()
  try {
    const response = await fetch(url, { cache: 'no-store', ...options })
    recordApiRequest({ latencyMs: performance.now() - started, failed: !response.ok })
    return response
  } catch (error) {
    const aborted = !!options?.signal?.aborted
    recordApiRequest({ latencyMs: performance.now() - started, failed: !aborted, aborted })
    if (path !== '/api/health' && !aborted) window.dispatchEvent(new Event(apiTransportErrorEvent))
    throw error
  }
}

export async function fetchJson<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetchApi(path, options)
  if (!response.ok) throw await responseError(response, path)
  return parseJson<T>(response)
}

async function responseError(response: Response, path: string) {
  if (response.status === 503 && path.startsWith('/api/history/')) {
    const body: unknown = await response.json().catch(() => undefined)
    if (body && typeof body === 'object' && 'code' in body && body.code === 'history-initializing') {
      return new Error('History is initializing. Please retry shortly.')
    }
  }
  return new Error(`HTTP ${response.status} for ${path}`)
}

export async function parseJson<T>(response: Response): Promise<T> {
  return (await response.json()) as T
}

export async function downloadReport(kind: string, format: 'json' | 'csv', params: Record<string, string>) {
  const query = new URLSearchParams({ kind, format })
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') query.set(key, value)
  }
  const response = await fetchApi('/api/history/export/report?' + query)
  if (!response.ok) throw await responseError(response, '/api/history/export/report')
  const blob = await response.blob()
  const filename = response.headers.get('Content-Disposition')?.match(/filename="?([^";]+)"?/)?.[1]
    ?? (format === 'csv' ? 'trainfinity-report.csv' : 'trainfinity-report.json')
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}
