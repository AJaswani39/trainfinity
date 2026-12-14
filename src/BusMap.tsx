import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { divIcon } from 'leaflet'
import type { DivIcon, LatLngTuple, Marker as LeafletMarker } from 'leaflet'
import { Marker, Pane, Polyline, Popup, useMap } from 'react-leaflet'
import type { BusCatalog, BusGeometry, BusSnapshot, BusVehicle } from '../shared/bus.ts'
import { TrainMotion } from './trainMotion.ts'
import { useMapMotion } from './useMapMotion.ts'
import { filterViewport } from './mapViewport.ts'
import { recordMapMetrics, recordMarkerUpdate } from './mapDiagnostics.ts'
import { useCompactLayout } from './useDisplayPreferences.ts'
import { useMapViewport } from './useMapViewport.ts'
import { busClusterSize, busStopClusterCell, busStopMinZoom, busVehicleClusterCell, clusterPointsEqual, latitudeBand } from './busMapLayout.ts'
import type { BusClusterKind } from './busMapLayout.ts'

const busColor = '#bb9af7'
const busRouteStyle = { color: busColor, weight: 4, opacity: .85, dashArray: '7 5' }
const busIcon = divIcon({ className: 'train-marker bus-marker', html: '<span class="train-dot"></span><span class="train-heading"></span>',
  iconSize: [24, 24], popupAnchor: [0, -10] })
const stopIcon = divIcon({ className: 'bus-stop-marker', html: '<span></span>', iconSize: [15, 15] })

type StopPoint = { id: string; position: LatLngTuple; item: string; routes: string[] }
type VehiclePoint = { id: string; position: LatLngTuple; item: BusVehicle }
const noStops: StopPoint[] = []
const noVehicles: VehiclePoint[] = []

const clusterIcons = new Map<string, DivIcon>()

function getClusterIcon(count: number, compact: boolean, kind: BusClusterKind) {
  const size = busClusterSize(compact, kind)
  const label = count > 999 ? '999+' : String(count)
  const key = kind + '/' + size + '/' + label
  let icon = clusterIcons.get(key)
  if (!icon) {
    icon = divIcon({
      className: 'bus-cluster bus-cluster-' + kind + (compact ? ' bus-cluster-compact' : ''),
      html: label,
      iconSize: [size, size],
    })
    if (clusterIcons.size >= 128) clusterIcons.clear()
    clusterIcons.set(key, icon)
  }
  return icon
}

const Vehicle = memo(function Vehicle({ vehicle, route, motion, smooth, stale, onSelect }: {
  vehicle: BusVehicle; route: string; motion: TrainMotion; smooth: boolean; stale: boolean
  onSelect: (id: string, open: boolean) => void
}) {
  const [position] = useState<LatLngTuple>(() => [vehicle.latitude, vehicle.longitude])
  const marker = useRef<LeafletMarker>(null)
  const events = useMemo(() => ({
    popupopen: () => onSelect(vehicle.id, true),
    popupclose: () => onSelect(vehicle.id, false),
  }), [onSelect, vehicle.id])
  useEffect(() => {
    if (!marker.current) return
    const started = import.meta.env.DEV ? performance.now() : 0
    motion.update(marker.current, { ...vehicle, line: route, direction: '' }, smooth, busColor, { degrees: vehicle.bearing })
    if (import.meta.env.DEV) recordMarkerUpdate(performance.now() - started)
    marker.current.getElement()?.toggleAttribute('data-stale', stale)
  }, [vehicle, route, motion, smooth, stale])
  useEffect(() => () => {
    motion.remove(vehicle.id)
    onSelect(vehicle.id, false)
  }, [motion, onSelect, vehicle.id])
  return <Marker ref={marker} position={position} icon={busIcon}
    title={'Bus ' + vehicle.label + ' · Route ' + route + (stale ? ' · Stale position' : '')} zIndexOffset={-50} eventHandlers={events}>
    <Popup>
      <strong>{route ? 'Bus route ' + route : 'MARTA bus'}</strong>
      {stale && <div className="stale-position">Previously reported position</div>}
      <div>{vehicle.destination || 'Destination unavailable'}</div>
      <div>Vehicle {vehicle.label}{vehicle.label !== vehicle.id && ' · Feed ID ' + vehicle.id}</div>
    </Popup>
  </Marker>
})

const StopMarker = memo(function StopMarker({ id, position, name, onStop }: {
  id: string; position: LatLngTuple; name: string; onStop: (id: string) => void
}) {
  const onClick = useCallback(() => onStop(id), [id, onStop])
  return <Marker position={position} icon={stopIcon} title={name}
    eventHandlers={{ click: onClick }} zIndexOffset={-100} />
})

function group<T extends { id: string; position: LatLngTuple }>(
  points: T[], project: (position: LatLngTuple) => { x: number; y: number }, cell: number, pinned?: string | null,
): Iterable<[string, T[]]> {
  if (!cell) return points.map(point => [point.id, [point]])
  const groups = new Map<string, T[]>()
  for (const point of points) {
    if (point.id === pinned) {
      groups.set('vehicle/' + point.id, [point])
      continue
    }
    const { x, y } = project(point.position)
    const key = Math.floor(x / cell) + '/' + Math.floor(y / cell)
    const cluster = groups.get(key)
    if (cluster) cluster.push(point)
    else groups.set(key, [point])
  }
  return groups
}

const Cluster = memo(function Cluster({ points, kind, label, compact, zIndexOffset }: {
  points: LatLngTuple[]; kind: BusClusterKind; label: string; compact: boolean; zIndexOffset: number
}) {
  const map = useMap()
  const icon = getClusterIcon(points.length, compact, kind)
  const center = useMemo(() => points.reduce<LatLngTuple>((sum, [lat, lon]) => [sum[0] + lat / points.length, sum[1] + lon / points.length], [0, 0]), [points])
  const onClick = useCallback(() => map.fitBounds(points, { padding: [36, 36], maxZoom: 17 }), [map, points])
  return <Marker position={center} icon={icon} title={points.length + ' ' + label + ' · Zoom in'}
    eventHandlers={{ click: onClick }} zIndexOffset={zIndexOffset} />
}, (previous, next) => previous.kind === next.kind && previous.label === next.label
  && previous.compact === next.compact && previous.zIndexOffset === next.zIndexOffset
  && clusterPointsEqual(previous.points, next.points))

export default memo(function BusMap({ catalog, snapshot, route, geometry, smooth, onStop, failed,
  showVehicles, showStops, stopsRouteOnly, foreground }: {
  catalog?: BusCatalog; snapshot?: BusSnapshot; route: string; geometry?: BusGeometry; smooth: boolean;
  onStop: (id: string) => void; failed: boolean; showVehicles: boolean; showStops: boolean; stopsRouteOnly: boolean
  foreground: boolean
}) {
  const map = useMap()
  const [motion] = useState(() => new TrainMotion())
  const stale = failed || !snapshot?.positions.fresh
  const compact = useCompactLayout()
  useMapMotion(motion, foreground, compact)
  const view = useMapViewport(.12)
  const { bounds, visibleBounds, zoom } = view
  const [selectedBus, setSelectedBus] = useState<string | null>(null)
  const onSelect = useCallback((id: string, open: boolean) => {
    setSelectedBus(current => open ? id : current === id ? null : current)
  }, [])
  const stopPoints = useMemo<StopPoint[]>(() => showStops && catalog
    ? Object.entries(catalog.stops)
      .map(([id, stop]) => ({ id, position: [stop[1], stop[2]] as LatLngTuple, item: stop[0], routes: stop[3] }))
      .sort((a, b) => a.position[0] - b.position[0])
    : noStops, [catalog, showStops])
  const sourceVehicles = snapshot?.vehicles
  const eligible = useMemo(() => showVehicles
    ? (sourceVehicles ?? []).filter(vehicle => !route || route === vehicle.routeId) : [], [route, showVehicles, sourceVehicles])
  const vehicles = useMemo<VehiclePoint[]>(() => {
    if (!eligible.length) return noVehicles
    return filterViewport(eligible, vehicle => [vehicle.latitude, vehicle.longitude], bounds,
      vehicle => vehicle.id === selectedBus)
      .map(vehicle => ({ id: vehicle.id, position: [vehicle.latitude, vehicle.longitude], item: vehicle }))
  }, [eligible, bounds, selectedBus])
  const buses = useMemo(() => group(vehicles, position => map.project(position, zoom),
    busVehicleClusterCell(zoom, compact), selectedBus), [compact, map, selectedBus, vehicles, zoom])
  const routeStopIds = useMemo(() => stopsRouteOnly && route && geometry?.stops.length
    ? new Set(geometry.stops) : undefined, [geometry?.stops, route, stopsRouteOnly])
  const stops = useMemo<StopPoint[]>(() => {
    if (!stopPoints.length || zoom < busStopMinZoom(compact)) return noStops
    if (stopsRouteOnly && !route) return noStops
    const band = latitudeBand(stopPoints, point => point.position[0],
      bounds.getSouth(), bounds.getNorth())
    return band.filter(point => bounds.contains(point.position)
      && (!stopsRouteOnly || (routeStopIds ? routeStopIds.has(point.id) : point.routes.includes(route))))
  }, [bounds, compact, routeStopIds, route, stopsRouteOnly, stopPoints, zoom])
  const stopProjection = useMemo(() => {
    const projected = new WeakMap<LatLngTuple, { x: number; y: number }>()
    return (position: LatLngTuple) => {
      let point = projected.get(position)
      if (!point) {
        point = map.project(position, zoom)
        projected.set(position, point)
      }
      return point
    }
  }, [map, zoom])
  const stopGroups = useMemo(() => group(stops, stopProjection,
    busStopClusterCell(zoom, compact)), [compact, stopProjection, stops, zoom])
  const stopRender = useMemo(() => [...stopGroups].map(([key, items]) => items.length > 1
    ? { type: 'cluster' as const, key: 'stop/' + key, points: items.map(item => item.position) }
    : { type: 'marker' as const, key: items[0].id, id: items[0].id, position: items[0].position, name: items[0].item }), [stopGroups])
  const busRender = useMemo(() => [...buses].map(([key, points]) => points.length > 1
    ? { type: 'cluster' as const, key: 'bus/' + key, points: points.map(point => point.position) }
    : { type: 'vehicle' as const, key: points[0].id, vehicle: points[0].item,
        routeLabel: catalog?.routes[points[0].item.routeId ?? '']?.[0] ?? '' }), [buses, catalog])
  useEffect(() => {
    if (!import.meta.env.DEV) return
    recordMapMetrics({
      totalBuses: eligible.length,
      renderedBuses: busRender.filter(entry => entry.type === 'vehicle').length,
      offscreenBuses: eligible.filter(bus => !visibleBounds.contains([bus.latitude, bus.longitude])).length,
      renderedBusClusters: busRender.filter(entry => entry.type === 'cluster').length,
      renderedStops: stopRender.length,
    })
  }, [busRender, eligible, stopRender, visibleBounds])
  useEffect(() => () => recordMapMetrics({
    totalBuses: 0, renderedBuses: 0, offscreenBuses: 0, renderedBusClusters: 0, renderedStops: 0,
  }), [])
  return <>
    {showVehicles && !!geometry?.shapes.length && <div className="leaflet-top leaflet-left">
      <button type="button" className="leaflet-control bus-fit" onClick={() => {
        map.fitBounds(geometry.shapes.flat(), { padding: [24, 24], maxZoom: 15 })
      }}>Fit bus route</button>
    </div>}
    {showVehicles && geometry?.shapes.map((shape, index) => <Polyline key={route + '/' + index} positions={shape}
      interactive={false} pathOptions={busRouteStyle} />)}
    <Pane name="bus-stops" style={{ zIndex: 560 }}>
      {stopRender.map(entry => entry.type === 'cluster'
        ? <Cluster key={entry.key} kind="stop" label="bus stops" compact={compact} points={entry.points} zIndexOffset={-100} />
        : <StopMarker key={entry.key} id={entry.id} position={entry.position} name={entry.name} onStop={onStop} />)}
    </Pane>
    {busRender.map(entry => entry.type === 'cluster'
      ? <Cluster key={entry.key} kind="bus" label={stale ? 'stale bus positions' : 'buses'} compact={compact} points={entry.points} zIndexOffset={-25} />
      : <Vehicle key={entry.key} vehicle={entry.vehicle} route={entry.routeLabel}
          motion={motion} smooth={smooth && !stale} stale={stale} onSelect={onSelect} />)}
  </>
})
