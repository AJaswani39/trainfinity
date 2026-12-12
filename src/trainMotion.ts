import { latLng } from 'leaflet'
import type { LatLng, Marker } from 'leaflet'
import type { Train } from '../shared/rail.ts'
import { matchRailPath } from './railPath.ts'
import type { Coordinate } from './railNetwork.ts'

const durationMs = 1_200
const maxDistanceMetres = 2_000
const cardinalHeadings = new Map([['N', 0], ['E', 90], ['S', 180], ['W', 270]])

interface TrainPosition {
  reported: LatLng
  line: string
  direction: string
  heading: number | undefined
  smoothing: boolean
}

interface Transition {
  marker: Marker
  from: LatLng
  to: LatLng
  startedAt: number
  route?: (progress: number) => Coordinate
}

function samePosition(a: LatLng, b: LatLng) {
  return a.lat === b.lat && a.lng === b.lng
}

function bearing(from: LatLng, to: LatLng) {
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

  update(marker: Marker, train: Pick<Train, 'id' | 'latitude' | 'longitude' | 'line' | 'direction'>, smoothing: boolean,
    color: string, busBearing?: { degrees: number | null }) {
    const previous = this.reports.get(train.id)
    const reported = latLng(train.latitude, train.longitude)
    const changed = !!previous && !samePosition(previous.reported, reported)
    const nearby = changed && previous.reported.distanceTo(reported) <= maxDistanceMetres
    const heading = busBearing?.degrees ?? (nearby ? bearing(previous.reported, reported)
      : !changed && previous?.direction === train.direction ? previous.heading
      : cardinalHeadings.get(train.direction))
    this.reports.set(train.id, { reported, line: train.line, direction: train.direction, heading, smoothing })

    const element = marker.getElement()
    element?.style.setProperty('--line-color', color)
    element?.style.setProperty('--heading', (heading ?? 0) + 'deg')
    element?.toggleAttribute('data-heading', heading !== undefined)

    if (!changed && smoothing && previous?.smoothing) return

    this.transitions.delete(train.id)
    const from = marker.getLatLng()
    if (smoothing && previous?.smoothing && nearby && !samePosition(from, reported)
      && from.distanceTo(reported) <= maxDistanceMetres) {
      const route = !busBearing && previous.line === train.line && samePosition(from, previous.reported)
        ? matchRailPath(train.line, [from.lat, from.lng], [reported.lat, reported.lng])
        : undefined
      this.transitions.set(train.id, { marker, from, to: reported, startedAt: performance.now(), route })
      element?.setAttribute('data-interpolated', '')
      if (this.frame === undefined) this.frame = requestAnimationFrame(this.advance)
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
    for (const [id, { marker, from, to, startedAt, route }] of this.transitions) {
      const progress = Math.max(0, Math.min(1, (timestamp - startedAt) / durationMs))
      if (progress === 1) {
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
