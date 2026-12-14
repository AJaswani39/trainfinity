import type { LatLngTuple } from 'leaflet'

export interface ViewportBounds {
  contains: (point: LatLngTuple) => boolean
}

export function filterViewport<T>(items: readonly T[],
  position: (item: T) => LatLngTuple,
  bounds: ViewportBounds,
  keep?: (item: T) => boolean): T[] {
  return items.filter(item => bounds.contains(position(item)) || keep?.(item) === true)
}
