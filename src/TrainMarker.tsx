import { useEffect, useMemo, useRef, useState } from 'react'
import { divIcon } from 'leaflet'
import type { Marker as LeafletMarker } from 'leaflet'
import { Marker, Popup } from 'react-leaflet'
import type { Train } from '../shared/rail.ts'
import type { TrainMotion } from './trainMotion.ts'

const icon = divIcon({
  className: 'train-marker',
  html: '<span class="train-dot"></span><span class="train-heading"></span>',
  iconSize: [26, 26],
  popupAnchor: [0, -12],
})
const directions: Record<string, string> = { N: 'Northbound', S: 'Southbound', E: 'Eastbound', W: 'Westbound' }

interface TrainMarkerProps {
  train: Train
  motion: TrainMotion
  smoothing: boolean
  color: string
  onSelect: (id: string, opened: boolean) => void
}

export function TrainMarker({ train, motion, smoothing, color, onSelect }: TrainMarkerProps) {
  const marker = useRef<LeafletMarker>(null)
  const [initialPosition] = useState<[number, number]>(() => [train.latitude, train.longitude])
  const title = 'Train ' + train.id + (train.line ? ' · ' + train.line + ' line' : '')
  const selectionEvents = useMemo(() => ({
    popupopen: () => onSelect(train.id, true),
    popupclose: () => onSelect(train.id, false),
  }), [onSelect, train.id])

  useEffect(() => {
    const instance = marker.current
    if (instance) {
      motion.update(instance, train, smoothing, color)
      const element = instance.getElement()
      element?.setAttribute('title', title)
      element?.setAttribute('aria-label', title)
    }
  }, [motion, train, smoothing, color, title])

  useEffect(() => () => {
    motion.remove(train.id)
    onSelect(train.id, false)
  }, [motion, onSelect, train.id])

  return (
    <Marker ref={marker} position={initialPosition} icon={icon} title={title} eventHandlers={selectionEvents}>
      <Popup>
        <strong>Train {train.id}</strong>
        <div>{(directions[train.direction] ?? train.direction) || 'Direction unavailable'}</div>
        <div>{train.destination || 'Destination unavailable'}</div>
      </Popup>
    </Marker>
  )
}
