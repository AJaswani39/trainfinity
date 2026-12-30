import { useMemo, useSyncExternalStore } from 'react'
import { openIntelligence } from './history/intelligenceLocation.ts'
import { parseIntelligenceHash } from './history/intelligenceNavigation.ts'

export const appPages = [
  { id: 'map', title: 'Map', heading: 'Live map', description: 'Track MARTA rail and buses across Atlanta.' },
  { id: 'departures', title: 'Departures', heading: 'Departures', description: 'Choose a station or bus stop to see upcoming service.' },
  { id: 'nearby', title: 'Nearby', heading: 'Nearby stops', description: 'Find stations and stops within walking distance.' },
  { id: 'planner', title: 'Journey planner', heading: 'Journey planner', description: 'Plan your trip and find your way back.' },
  { id: 'intelligence', title: 'Intelligence', heading: 'Intelligence', description: 'Explore MARTA service performance and retained history.' },
  { id: 'settings', title: 'Settings', heading: 'Settings', description: 'Map preferences, bus routes, feed status and app controls.' },
] as const
export type AppPage = typeof appPages[number]['id']
const navigationEvent = 'trainfinity:intelligence-navigation'
export function parseAppPage(hash: string): AppPage {
  if (parseIntelligenceHash(hash).matched) return 'intelligence'
  const path = hash.replace(/^#/, '').split('?')[0]
  return appPages.find(page => path === '/' + page.id)?.id ?? 'map'
}
function subscribe(listener: () => void) {
  for (const event of ['hashchange', 'popstate', navigationEvent]) window.addEventListener(event, listener)
  return () => { for (const event of ['hashchange', 'popstate', navigationEvent]) window.removeEventListener(event, listener) }
}
export function useAppPage() {
  const hash = useSyncExternalStore(subscribe, () => window.location.hash, () => '')
  return useMemo(() => parseAppPage(hash), [hash])
}
export function appHref(page: AppPage) { return page === 'map' ? '#/' : '#/' + page }
export function navigateApp(page: AppPage) {
  if (page === parseAppPage(window.location.hash)) return
  if (page === 'intelligence') { openIntelligence(); return }
  const current = parseIntelligenceHash(window.location.hash)
  const state = { ...window.history.state, appPrevious: window.location.hash }
  if (current.matched) state.intelligenceFilters = current.filters
  window.history.pushState(state, '', appHref(page))
  window.dispatchEvent(new Event(navigationEvent))
}
