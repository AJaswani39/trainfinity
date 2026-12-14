import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { divIcon } from 'leaflet'
import type { DivIcon, LatLngTuple, Marker as LeafletMarker } from 'leaflet'
import { Marker, Pane, Polyline, Popup, useMap } from 'react-leaflet'
import type { BusCatalog, BusGeometry, BusSnapshot, BusVehicle } from '../shared/bus.ts'
import { TrainMotion, bindTrainMotionVisibility } from './trainMotion.ts'
import { filterViewport } from './mapViewport.ts'
import { recordMapMetrics, recordMarkerUpdate } from './mapDiagnostics.ts'
import { useCompactLayout } from './useDisplayPreferences.ts'
import { useMapViewport } from './useMapViewport.ts'
import { busClusterSize, busStopClusterCell, busStopMinZoom, busVehicleClusterCell, clusterPointsEqual, latitudeBand } from './busMapLayout.ts'
import type { BusClusterKind } from './busMapLayout.ts'

const busColor = '#bb9af7'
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
  const key = kind + '/' + size + '/' + (compact ? 'compact/' : '') + count
  let icon = clusterIcons.get(key)
  if (!icon) {
    icon = divIcon({
      className: 'bus-cluster bus-cluster-' + kind + (compact ? ' bus-cluster-compact' : ''),
      html: count > 999 ? '999+' : String(count),
      iconSize: [size, size],
    })
    clusterIcons.set(key, icon)
  }
  return icon
}

const Vehicle = memo(function Vehicle({ vehicle, route, motion, smooth, stale }: {
  vehicle: BusVehicle; route: string; motion: TrainMotion; smooth: boolean; stale: boolean
}) {
  const [position] = useState<LatLngTuple>(() => [vehicle.latitude, vehicle.longitude])
  const marker = useRef<LeafletMarker>(null)
  useEffect(() => {
    if (!marker.current) return
    const started = performance.now()
    motion.update(marker.current, { ...vehicle, line: route, direction: '' }, smooth, busColor, { degrees: vehicle.bearing })
    recordMarkerUpdate(performance.now() - started)
    marker.current.getElement()?.toggleAttribute('data-stale', stale)
  }, [vehicle, route, motion, smooth, stale])
  useEffect(() => () => motion.remove(vehicle.id), [motion, vehicle.id])
  return <Marker ref={marker} position={position} icon={busIcon}
    title={'Bus ' + vehicle.label + ' · Route ' + route + (stale ? ' · Stale position' : '')} zIndexOffset={-50}>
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

function group<T>(points: { id: string; position: LatLngTuple; item: T }[], project: (position: LatLngTuple) => { x: number; y: number }, cell: number) {
  const groups = new Map<string, typeof points>()
  return points.reduce((map, point) => {
    const { x, y } = project(point.position)
    const key = cell ? Math.floor(x / cell) + '/' + Math.floor(y / cell) : point.id
    const cluster = map.get(key) ?? []
    cluster.push(point)
    map.set(key, cluster)
    return map
  }, groups)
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
  showVehicles, showStops, stopsRouteOnly }: {
  catalog?: BusCatalog; snapshot?: BusSnapshot; route: string; geometry?: BusGeometry; smooth: boolean;
  onStop: (id: string) => void; failed: boolean; showVehicles: boolean; showStops: boolean; stopsRouteOnly: boolean
}) {
  const map = useMap()
  const [motion] = useState(() => new TrainMotion())
  useEffect(() => bindTrainMotionVisibility(motion), [motion])
  const stale = failed || !snapshot?.positions.fresh
  const compact = useCompactLayout()
  const view = useMapViewport(.12)
  const stopPoints = useMemo<StopPoint[]>(() => catalog
    ? Object.entries(catalog.stops)
      .map(([id, stop]) => ({ id, position: [stop[1], stop[2]] as LatLngTuple, item: stop[0], routes: stop[3] }))
      .sort((a, b) => a.position[0] - b.position[0])
    : [], [catalog])
  const vehiclePointsRef = useRef(new Map<string, VehiclePoint>())
  const vehicles = useMemo<VehiclePoint[]>(() => {
    if (!showVehicles) return noVehicles
    const eligible = (snapshot?.vehicles ?? []).filter(vehicle => !route || route === vehicle.routeId)
    const inView = filterViewport(eligible,
      vehicle => [vehicle.latitude, vehicle.longitude] as LatLngTuple, view.bounds)
    const points = inView.map(vehicle => {
      const previous = vehiclePointsRef.current.get(vehicle.id)
      return previous && previous.position[0] === vehicle.latitude
        && previous.position[1] === vehicle.longitude && previous.item === vehicle
        ? previous
        : { id: vehicle.id, position: [vehicle.latitude, vehicle.longitude] as LatLngTuple, item: vehicle }
    })
    return points
  }, [route, showVehicles, snapshot, view])
  useEffect(() => {
    vehiclePointsRef.current = new Map(vehicles.map(point => [point.id, point]))
  }, [vehicles])
  const buses = useMemo(() => group(vehicles, position => map.project(position, view.zoom),
    busVehicleClusterCell(view.zoom, compact)), [compact, map, vehicles, view.zoom])
  const stops = useMemo<StopPoint[]>(() => {
    if (!showStops || !catalog || view.zoom < busStopMinZoom(compact)) return noStops
    if (stopsRouteOnly && !route) return noStops
    const geometryStops = stopsRouteOnly && route && geometry?.stops.length ? new Set(geometry.stops) : undefined
    const band = latitudeBand(stopPoints, point => point.position[0],
      view.bounds.getSouth(), view.bounds.getNorth())
    const eligible = band.filter(point => {
      if (geometryStops && !geometryStops.has(point.id)) return false
      if (!geometryStops && stopsRouteOnly && route && !point.routes.includes(route)) return false
      return true
    })
    return filterViewport(eligible, point => point.position, view.bounds)
  }, [catalog, compact, geometry, route, showStops, stopsRouteOnly, stopPoints, view])
  const stopGroups = useMemo(() => group(stops, position => map.project(position, view.zoom),
    busStopClusterCell(view.zoom, compact)), [compact, map, stops, view.zoom])
  const stopRender = useMemo(() => [...stopGroups].map(([key, items]) => items.length > 1
    ? { type: 'cluster' as const, key: 'stop/' + key, points: items.map(item => item.position) }
    : { type: 'marker' as const, key: items[0].id, id: items[0].id, position: items[0].position, name: items[0].item }), [stopGroups])
  const busRender = useMemo(() => [...buses].map(([key, points]) => points.length > 1
    ? { type: 'cluster' as const, key: 'bus/' + key, points: points.map(point => point.position) }
    : { type: 'vehicle' as const, key: points[0].id, vehicle: points[0].item,
        routeLabel: catalog?.routes[points[0].item.routeId ?? '']?.[0] ?? '' }), [buses, catalog])
  useEffect(() => {
    const eligible = showVehicles
      ? (snapshot?.vehicles ?? []).filter(vehicle => !route || route === vehicle.routeId).length : 0
    recordMapMetrics({
      totalBuses: eligible,
      renderedBuses: busRender.filter(entry => entry.type === 'vehicle').length,
      offscreenBuses: Math.max(0, eligible - vehicles.length),
      renderedStops: stopRender.length,
      activeAnimations: motion.activeAnimations,
    })
  }, [busRender, motion, route, showVehicles, snapshot, stopRender, vehicles])
  return <>
    {showVehicles && !!geometry?.shapes.length && <div className="leaflet-top leaflet-left">
      <button type="button" className="leaflet-control bus-fit" onClick={() => {
        map.fitBounds(geometry.shapes.flat(), { padding: [24, 24], maxZoom: 15 })
      }}>Fit bus route</button>
    </div>}
    {showVehicles && geometry?.shapes.map((shape, index) => <Polyline key={route + '/' + index} positions={shape}
      interactive={false} pathOptions={{ color: busColor, weight: 4, opacity: .85, dashArray: '7 5' }} />)}
    <Pane name="bus-stops" style={{ zIndex: 560 }}>
      {stopRender.map(entry => entry.type === 'cluster'
        ? <Cluster key={entry.key} kind="stop" label="bus stops" compact={compact} points={entry.points} zIndexOffset={-100} />
        : <StopMarker key={entry.key} id={entry.id} position={entry.position} name={entry.name} onStop={onStop} />)}
    </Pane>
    {busRender.map(entry => entry.type === 'cluster'
      ? <Cluster key={entry.key} kind="bus" label={stale ? 'stale bus positions' : 'buses'} compact={compact} points={entry.points} zIndexOffset={-25} />
      : <Vehicle key={entry.key} vehicle={entry.vehicle} route={entry.routeLabel}
          motion={motion} smooth={smooth && !stale} stale={stale} />)}
  </>
})
