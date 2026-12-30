import { useMemo, useSyncExternalStore } from 'react'
import { intelligenceHref, parseIntelligenceHash, type IntelligencePage } from './intelligenceNavigation.ts'

const navigationEvent = 'trainfinity:intelligence-navigation'
function subscribe(listener: () => void) {
  window.addEventListener('hashchange', listener)
  window.addEventListener('popstate', listener)
  window.addEventListener(navigationEvent, listener)
  return () => {
    window.removeEventListener('hashchange', listener)
    window.removeEventListener('popstate', listener)
    window.removeEventListener(navigationEvent, listener)
  }
}
export function useIntelligenceLocation() {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash, () => '')
  return useMemo(() => parseIntelligenceHash(hash), [hash])
}
export function navigateIntelligence(page: IntelligencePage, filters: Record<string, string>) {
  const next = intelligenceHref(page, filters)
  if (window.location.hash === next) return
  window.history.pushState({ ...window.history.state, intelligencePrevious: window.location.hash }, '', next)
  window.dispatchEvent(new Event(navigationEvent))
}
export function leaveIntelligence(view: 'map' | 'stops' | 'plan' | 'more' = 'map') {
  if (!parseIntelligenceHash(window.location.hash).matched) return
  const filters = parseIntelligenceHash(window.location.hash).filters
  window.history.pushState({ ...window.history.state, intelligenceFilters: filters, intelligenceReturnView: view }, '', window.location.pathname + window.location.search)
  window.dispatchEvent(new Event(navigationEvent))
}

export function backIntelligence() {
  const location = parseIntelligenceHash(window.location.hash)
  if (!location.matched || location.page === 'home') return false
  if (typeof window.history.state?.intelligencePrevious === 'string') window.history.back()
  else navigateIntelligence('home', location.filters)
  return true
}

export function openIntelligence() {
  const filters = parseIntelligenceHash(window.location.hash).filters
  const saved = window.history.state?.intelligenceFilters
  if (saved && typeof saved === 'object') {
    for (const key of Object.keys(filters)) if (typeof saved[key] === 'string') filters[key] = saved[key]
  }
  navigateIntelligence('home', filters)
}

export function intelligenceReturnView(): 'map' | 'stops' | 'plan' | 'more' {
  const view = window.history.state?.intelligenceReturnView
  return view === 'stops' || view === 'plan' || view === 'more' ? view : 'map'
}
