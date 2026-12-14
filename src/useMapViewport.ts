import { useEffect, useState } from 'react'
import { useMap } from 'react-leaflet'
import type { LatLngBounds } from 'leaflet'

export interface MapViewport {
  bounds: LatLngBounds
  visibleBounds: LatLngBounds
  zoom: number
}

export function useMapViewport(pad: number, debounceMs = 80): MapViewport {
  const map = useMap()
  const [view, setView] = useState<MapViewport>(() => {
    const visibleBounds = map.getBounds()
    return { bounds: visibleBounds.pad(pad), visibleBounds, zoom: map.getZoom() }
  })

  useEffect(() => {
    let timer: number | undefined
    let dragFrame: number | undefined
    let dragging = false
    function apply() {
      const visibleBounds = map.getBounds()
      const zoom = map.getZoom()
      setView(previous => previous.zoom === zoom && previous.visibleBounds.equals(visibleBounds, 0)
        ? previous : { bounds: visibleBounds.pad(pad), visibleBounds, zoom })
    }
    function settle() {
      window.clearTimeout(timer)
      timer = window.setTimeout(apply, debounceMs)
    }
    function drag() {
      if (dragFrame !== undefined) return
      // Refresh the buffer during long drags without running React at gesture frame rate.
      dragFrame = window.setTimeout(() => {
        dragFrame = undefined
        apply()
      }, 160)
    }
    function start() {
      dragging = true
      window.clearTimeout(timer)
    }
    function end() {
      dragging = false
      window.clearTimeout(dragFrame)
      dragFrame = undefined
      settle()
    }
    function moveEnd() {
      if (!dragging) settle()
    }
    function zoomStart() {
      window.clearTimeout(timer)
      window.clearTimeout(dragFrame)
      dragFrame = undefined
    }
    const events = { dragstart: start, drag, dragend: end, zoomstart: zoomStart, moveend: moveEnd, zoomend: settle, resize: settle }
    map.on(events)
    apply()
    return () => {
      map.off(events)
      window.clearTimeout(timer)
      window.clearTimeout(dragFrame)
    }
  }, [map, pad, debounceMs])

  return view
}
