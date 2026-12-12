import { memo } from 'react'
import { CircleMarker, Pane, Polyline } from 'react-leaflet'
import type { RailAlert } from '../shared/alerts.ts'
import { stationKey } from '../shared/stationNames.ts'
import { railLines, railStations, routeShapes } from './railNetwork.ts'
import type { Coordinate, RailLine } from './railNetwork.ts'

const stations = new Map(railStations.map(station => [stationKey(station.name), station]))

function metres(a: Coordinate, b: Coordinate) {
  return Math.hypot((a[0] - b[0]) * 111320, (a[1] - b[1]) * 92300)
}

function closestIndex(points: Coordinate[], coordinates: Coordinate) {
  let distance = Infinity
  let index = -1
  points.forEach((point, i) => {
    const gap = metres(point, coordinates)
    if (gap < distance) { distance = gap; index = i }
  })
  return distance <= 250 ? index : -1
}

function routeSegment(points: Coordinate[], from: Coordinate, to: Coordinate) {
  const a = closestIndex(points, from)
  const b = closestIndex(points, to)
  if (a < 0 || b < 0 || a === b) return undefined
  const slice = points.slice(Math.min(a, b), Math.max(a, b) + 1)
  const distance = slice.slice(1).reduce((sum, point, i) => sum + metres(slice[i], point), 0)
  return distance <= metres(from, to) * 2.5 + 250 ? slice : undefined
}

export const AlertOverlay = memo(function AlertOverlay({ alerts, visible, showStations }: {
  alerts: RailAlert[]; visible: ReadonlySet<RailLine>; showStations: boolean
}) {
  const paths = new Set<Coordinate[]>()
  const affectedStations = new Set<string>()
  for (const alert of alerts) {
    const lines = railLines.map(line => line.code).filter(line => visible.has(line) && (!alert.lines.length || alert.lines.includes(line)))
    if (!lines.length) continue
    for (const station of [...alert.stations, ...alert.calls.map(call => call.station)]) {
      if (stations.get(station)?.lines.some(line => lines.includes(line))) affectedStations.add(station)
    }
    for (const line of lines) {
      if (!alert.stations.length && !alert.calls.length && !alert.tripIds.length && !alert.segments.length && alert.lines.includes(line)) {
        routeShapes[line].forEach(shape => paths.add(shape))
      }
      for (const [start, end] of alert.segments) {
        const from = stations.get(start)?.position
        const to = stations.get(end)?.position
        if (!from || !to) continue
        for (const shape of routeShapes[line]) {
          const segment = routeSegment(shape, from, to)
          if (segment) paths.add(segment)
        }
      }
    }
  }

  return (
    <Pane name="marta-service-alerts" style={{ zIndex: 590, pointerEvents: 'none' }}>
      {paths.size > 0 && <Polyline positions={[...paths]} smoothFactor={0} interactive={false}
        pathOptions={{ className: 'alert-rail-segment', color: '#ffd486', opacity: 0.85, weight: 5, dashArray: '5 8' }} />}
      {showStations && [...affectedStations].map(key => <CircleMarker key={key} center={stations.get(key)!.position}
        interactive={false} radius={10} pathOptions={{ className: 'alert-station-ring', color: '#ffd486', fill: false, weight: 3 }} />)}
    </Pane>
  )
})
