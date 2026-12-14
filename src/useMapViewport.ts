import { useCallback, useEffect, useRef, useState } from 'react'
import { useMap, useMapEvents } from 'react-leaflet'
import type { LatLngBounds } from 'leaflet'

export interface MapViewport {
  bounds: LatLngBounds
  zoom: number
}

export function useMapViewport(pad: number, debounceMs = 120): MapViewport {
  const map = useMap()
  const [view, setView] = useState<MapViewport>(() => ({ bounds: map.getBounds().pad(pad), zoom: map.getZoom() }))
  const frame = useRef<number | undefined>(undefined)
  const timer = useRef<number | undefined>(undefined)
  const apply = useCallback(() => {
    const bounds = map.getBounds().pad(pad)
    const zoom = map.getZoom()
    setView(previous => previous.zoom === zoom && previous.bounds.equals(bounds)
      ? previous : { bounds, zoom })
  }, [map, pad])
  useEffect(() => () => {
    cancelAnimationFrame(frame.current ?? 0)
    window.clearTimeout(timer.current)
  }, [])
  useMapEvents({
    move: () => {
      if (frame.current !== undefined) return
      frame.current = requestAnimationFrame(() => {
        frame.current = undefined
        apply()
      })
    },
    moveend: () => {
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(apply, debounceMs)
    },
  })
  return view
}
