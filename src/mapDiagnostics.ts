import type { Layer, Map as LeafletMap } from 'leaflet'
import type { TrainMotion } from './trainMotion.ts'

export interface MapDiagnostics {
  totalTrains: number
  renderedTrains: number
  offscreenTrains: number
  totalBuses: number
  renderedBuses: number
  offscreenBuses: number
  renderedBusClusters: number
  renderedStops: number
  activeAnimations: number
  activeLayers: number | null
  activeMarkers: number | null
  markerUpdates: number
  lastMarkerUpdateMs: number | null
  maxMarkerUpdateMs: number | null
  movementFrames: number
  meanMovementFrameMs: number | null
  maxMovementFrameMs: number | null
}

const initial: MapDiagnostics = {
  totalTrains: 0, renderedTrains: 0, offscreenTrains: 0,
  totalBuses: 0, renderedBuses: 0, offscreenBuses: 0, renderedBusClusters: 0, renderedStops: 0,
  activeAnimations: 0, activeLayers: null, activeMarkers: null,
  markerUpdates: 0, lastMarkerUpdateMs: null, maxMarkerUpdateMs: null,
  movementFrames: 0, meanMovementFrameMs: null, maxMovementFrameMs: null,
}

let current: MapDiagnostics = { ...initial }
let snapshot: MapDiagnostics = { ...initial }
let enabled = import.meta.env?.DEV === true
const listeners = new Set<() => void>()
let publishPending = false
const motions = new WeakMap<LeafletMap, Set<TrainMotion>>()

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

function schedulePublish() {
  if (typeof window === 'undefined') {
    publish()
    return
  }
  if (publishPending) return
  publishPending = true
  queueMicrotask(() => {
    publishPending = false
    publish()
  })
}

export function recordMapMetrics(update: Partial<MapDiagnostics>) {
  if (!enabled) return
  if (Object.entries(update).every(([key, value]) => current[key as keyof MapDiagnostics] === value)) return
  Object.assign(current, update)
  schedulePublish()
}

export function recordMarkerUpdate(durationMs: number) {
  if (!enabled || !Number.isFinite(durationMs)) return
  current.markerUpdates++
  current.lastMarkerUpdateMs = Math.round(durationMs * 100) / 100
  current.maxMarkerUpdateMs = Math.max(current.maxMarkerUpdateMs ?? 0, current.lastMarkerUpdateMs)
  schedulePublish()
}

export function observeMapMotion(map: LeafletMap, motion: TrainMotion) {
  if (!enabled) return () => {}
  let registered = motions.get(map)
  if (!registered) {
    registered = new Set()
    motions.set(map, registered)
  }
  registered.add(motion)
  return () => { registered.delete(motion) }
}

export function observeMapPerformance(map: LeafletMap, isMarker: (layer: Layer) => boolean) {
  if (!enabled) return () => {}
  let timer: number | undefined
  let frame: number | undefined
  let previous: number | undefined
  let frames = 0
  let elapsed = 0
  let max = 0
  function sample() {
    let activeAnimations = 0
    let activeLayers = 0
    let activeMarkers = 0
    motions.get(map)?.forEach(motion => { activeAnimations += motion.activeAnimations })
    map.eachLayer(layer => {
      activeLayers++
      if (isMarker(layer)) activeMarkers++
    })
    recordMapMetrics({ activeAnimations, activeLayers, activeMarkers })
  }
  function tick(now: number) {
    if (previous !== undefined) {
      const gap = now - previous
      frames++
      elapsed += gap
      max = Math.max(max, gap)
    }
    previous = now
    frame = requestAnimationFrame(tick)
  }
  function start() {
    if (frame !== undefined || document.hidden) return
    previous = undefined
    frames = elapsed = max = 0
    frame = requestAnimationFrame(tick)
  }
  function end() {
    if (frame === undefined) return
    cancelAnimationFrame(frame)
    frame = undefined
    if (frames) recordMapMetrics({
      movementFrames: frames,
      meanMovementFrameMs: Math.round(elapsed * 10 / frames) / 10,
      maxMovementFrameMs: Math.round(max * 10) / 10,
    })
  }
  function visibility() {
    window.clearInterval(timer)
    if (document.hidden) end()
    else timer = window.setInterval(sample, 250)
    sample()
  }
  const events = { movestart: start, zoomstart: start, moveend: end }
  map.on(events)
  document.addEventListener('visibilitychange', visibility)
  visibility()
  return () => {
    map.off(events)
    document.removeEventListener('visibilitychange', visibility)
    window.clearInterval(timer)
    end()
    current = { ...initial }
    schedulePublish()
  }
}

export function countLeafletLayers(map: Pick<LeafletMap, 'eachLayer'>): number {
  let count = 0
  map.eachLayer(() => { count++ })
  return count
}
