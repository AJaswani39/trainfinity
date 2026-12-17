import type { Marker } from 'leaflet'
import type { Train } from '../shared/rail.ts'
import { matchRailPath } from './railPath.ts'
import type { Coordinate } from './railNetwork.ts'

const durationMs = 1_200
const maxDistanceMetres = 2_000
const cardinalHeadings = new Map([['N', 0], ['E', 90], ['S', 180], ['W', 270]])

interface LatLngLike {
  lat: number
  lng: number
  distanceTo(other: LatLngLike): number
}

class MotionLatLng implements LatLngLike {
  readonly lat: number
  readonly lng: number
  constructor(lat: number, lng: number) {
    this.lat = lat
    this.lng = lng
  }
  distanceTo(other: LatLngLike): number {
    const radians = Math.PI / 180
    const deltaLat = (other.lat - this.lat) * radians
    const deltaLng = (other.lng - this.lng) * radians
    const a = Math.sin(deltaLat / 2) ** 2
      + Math.cos(this.lat * radians) * Math.cos(other.lat * radians) * Math.sin(deltaLng / 2) ** 2
    return 2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(a)))
  }
}

function latLng(latitude: number, longitude: number): MotionLatLng {
  return new MotionLatLng(latitude, longitude)
}

interface TrainPosition {
  reported: LatLngLike
  line: string
  direction: string
  heading: number | undefined
  smoothing: boolean
  color: string
}

interface Transition {
  marker: Marker
  from: LatLngLike
  to: LatLngLike
  startedAt: number
  route?: (progress: number) => Coordinate
}

function samePosition(a: LatLngLike, b: LatLngLike) {
  return a.lat === b.lat && a.lng === b.lng
}

/**
 * Calculates the bearing in degrees from one geographic coordinate to another.
 * @param from the starting coordinate with latitude and longitude
 * @param to the destination coordinate with latitude and longitude
 * @returns the bearing in degrees from the starting coordinate to the destination coordinate, normalized to a value between 0 and 360 degrees
 */
function bearing(from: LatLngLike, to: LatLngLike) {
  const radians = Math.PI / 180
  const start = from.lat * radians
  const end = to.lat * radians
  const longitude = (to.lng - from.lng) * radians
  const east = Math.sin(longitude) * Math.cos(end)
  const north = Math.cos(start) * Math.sin(end) - Math.sin(start) * Math.cos(end) * Math.cos(longitude)
  return (Math.atan2(east, north) / radians + 360) % 360
}

export class TrainMotion {
  private reports = new Map<string, TrainPosition>()
  private transitions = new Map<string, Transition>()
  private frame: number | undefined
  private paused = false
  private pausedAt: number | undefined
  private inView?: (position: LatLngLike) => boolean
  private lastFrame = -Infinity

  private minFrameMs = 0

  setFrameInterval(interval: number) { this.minFrameMs = interval }

  get activeAnimations(): number { return this.paused ? 0 : this.transitions.size }
  get trackedVehicles(): number { return this.reports.size }
  get isPaused(): boolean { return this.paused }

  setViewport(inView?: (position: LatLngLike) => boolean) {
    this.inView = inView
    if (!inView) return
    for (const [id, { marker, to }] of this.transitions) {
      if (inView(marker.getLatLng()) || inView(to)) continue
      marker.setLatLng(to)
      marker.getElement()?.removeAttribute('data-interpolated')
      this.transitions.delete(id)
    }
    this.cancelIdleFrame()
  }

  setPaused(paused: boolean) {
    if (this.paused === paused) return
    this.paused = paused
    if (paused) {
      this.pausedAt = performance.now()
      if (this.frame !== undefined) {
        cancelAnimationFrame(this.frame)
        this.frame = undefined
      }
      return
    }
    if (this.pausedAt !== undefined) {
      const hiddenMs = performance.now() - this.pausedAt
      this.pausedAt = undefined
      if (hiddenMs > 0) {
        for (const transition of this.transitions.values()) transition.startedAt += hiddenMs
      }
    }
    if (this.transitions.size && this.frame === undefined) {
      this.frame = requestAnimationFrame(this.advance)
    }
  }

  update(marker: Marker, train: Pick<Train, 'id' | 'latitude' | 'longitude' | 'line' | 'direction'>, smoothing: boolean,
    color: string, busBearing?: { degrees: number | null }) {
    const previous = this.reports.get(train.id)
    const unchanged = previous?.reported.lat === train.latitude && previous.reported.lng === train.longitude
    const reported = unchanged ? previous.reported : latLng(train.latitude, train.longitude)
    const changed = !!previous && !unchanged
    const nearby = changed && previous.reported.distanceTo(reported) <= maxDistanceMetres
    const heading = busBearing?.degrees ?? (nearby ? bearing(previous.reported, reported)
      : !changed && previous?.direction === train.direction ? previous.heading
      : cardinalHeadings.get(train.direction))
    this.reports.set(train.id, { reported, line: train.line, direction: train.direction, heading, smoothing, color })

    const element = marker.getElement()
    if (previous?.color !== color) element?.style.setProperty('--line-color', color)
    if (previous?.heading !== heading) {
      element?.style.setProperty('--heading', (heading ?? 0) + 'deg')
      element?.toggleAttribute('data-heading', heading !== undefined)
    }

    if (!changed && smoothing && previous?.smoothing) return

    if (this.paused) {
      this.transitions.delete(train.id)
      const current = marker.getLatLng()
      if (!samePosition(current, reported)) marker.setLatLng(reported)
      element?.removeAttribute('data-interpolated')
      this.cancelIdleFrame()
      return
    }

    this.transitions.delete(train.id)
    const from = marker.getLatLng()
    if (smoothing && previous?.smoothing && nearby && !samePosition(from, reported)
      && (!this.inView || this.inView(from) || this.inView(reported))
      && from.distanceTo(reported) <= maxDistanceMetres) {
      const route = !busBearing && previous.line === train.line && samePosition(from, previous.reported)
        ? matchRailPath(train.line, [from.lat, from.lng], [reported.lat, reported.lng])
        : undefined
      this.transitions.set(train.id, { marker, from, to: reported, startedAt: performance.now(), route })
      element?.setAttribute('data-interpolated', '')
      if (this.frame === undefined) {
        this.lastFrame = -Infinity
        this.frame = requestAnimationFrame(this.advance)
      }
      return
    }

    if (!samePosition(from, reported)) marker.setLatLng(reported)
    element?.removeAttribute('data-interpolated')
    this.cancelIdleFrame()
  }

  remove(id: string) {
    this.reports.delete(id)
    this.transitions.delete(id)
    this.cancelIdleFrame()
  }

  private cancelIdleFrame() {
    if (this.frame !== undefined && !this.transitions.size) {
      cancelAnimationFrame(this.frame)
      this.frame = undefined
    }
  }

  private advance = (timestamp: number) => {
    this.frame = undefined
    if (this.paused) return
    if (timestamp - this.lastFrame < this.minFrameMs) {
      this.frame = requestAnimationFrame(this.advance)
      return
    }
    this.lastFrame = timestamp
    for (const [id, { marker, from, to, startedAt, route }] of this.transitions) {
      const progress = Math.max(0, Math.min(1, (timestamp - startedAt) / durationMs))
      if (progress === 1 || this.inView && !this.inView(marker.getLatLng()) && !this.inView(to)) {
        marker.setLatLng(to)
        marker.getElement()?.removeAttribute('data-interpolated')
        this.transitions.delete(id)
      } else {
        marker.setLatLng(route?.(progress) ?? [
          from.lat + (to.lat - from.lat) * progress,
          from.lng + (to.lng - from.lng) * progress,
        ])
      }
    }
    if (this.transitions.size) this.frame = requestAnimationFrame(this.advance)
  }
}

/**
 * Binds the visibility of train motion animations to the document's visibility state and an optional animation condition.
 * @param motion the TrainMotion instance to control visibility for
 * @param canAnimate an optional function that returns a boolean indicating whether animations should be allowed (default: always true)
 * @returns a cleanup function that removes the visibility change listener and pauses the motion animations
 */
export function bindTrainMotionVisibility(motion: TrainMotion, canAnimate = () => true): () => void {
  if (typeof document === 'undefined') return () => {}
  const sync = () => motion.setPaused(document.visibilityState === 'hidden' || !canAnimate())
  sync()
  document.addEventListener('visibilitychange', sync)
  return () => {
    document.removeEventListener('visibilitychange', sync)
    motion.setPaused(true)
  }
}
