import type { Map as LeafletMap } from 'leaflet'

export interface MapDiagnostics {
  totalTrains: number
  renderedTrains: number
  offscreenTrains: number
  totalBuses: number
  renderedBuses: number
  offscreenBuses: number
  renderedStops: number
  activeAnimations: number
  activeLayers: number | null
  markerUpdates: number
  lastMarkerUpdateMs: number | null
  maxMarkerUpdateMs: number | null
}

const initial: MapDiagnostics = {
  totalTrains: 0, renderedTrains: 0, offscreenTrains: 0,
  totalBuses: 0, renderedBuses: 0, offscreenBuses: 0, renderedStops: 0,
  activeAnimations: 0, activeLayers: null,
  markerUpdates: 0, lastMarkerUpdateMs: null, maxMarkerUpdateMs: null,
}

let current: MapDiagnostics = { ...initial }
let snapshot: MapDiagnostics = { ...initial }
let enabled = import.meta.env?.DEV === true
const listeners = new Set<() => void>()

export function setMapDiagnosticsEnabled(value: boolean) { enabled = value }

function publish() {
  snapshot = { ...current }
  for (const listener of listeners) listener()
}

export const getMapDiagnosticsSnapshot = () => snapshot

export function subscribeMapDiagnostics(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function refreshMapDiagnostics() { publish() }

export function recordMapMetrics(update: Partial<MapDiagnostics>) {
  if (!enabled) return
  current = { ...current, ...update }
  publish()
}

export function recordMarkerUpdate(durationMs: number) {
  if (!enabled || !Number.isFinite(durationMs)) return
  current = {
    ...current,
    markerUpdates: current.markerUpdates + 1,
    lastMarkerUpdateMs: Math.round(durationMs * 100) / 100,
    maxMarkerUpdateMs: Math.round(Math.max(current.maxMarkerUpdateMs ?? 0, durationMs) * 100) / 100,
  }
  publish()
}

export function countLeafletLayers(map: Pick<LeafletMap, 'eachLayer'>): number {
  let count = 0
  map.eachLayer(() => { count++ })
  return count
}
