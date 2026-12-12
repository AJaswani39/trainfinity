import { useEffect, useMemo, useRef, useState } from 'react'
import { divIcon } from 'leaflet'
import type { LatLngTuple, Marker as LeafletMarker } from 'leaflet'
import { Marker, Polyline, Popup, useMap, useMapEvents } from 'react-leaflet'
import type { BusCatalog, BusGeometry, BusSnapshot, BusVehicle } from '../shared/bus.ts'
import { TrainMotion } from './trainMotion.ts'
import { useCompactLayout } from './useDisplayPreferences.ts'

const busColor = '#bb9af7'
const busIcon = divIcon({ className: 'train-marker bus-marker', html: '<span class="train-dot"></span><span class="train-heading"></span>',
  iconSize: [24, 24], popupAnchor: [0, -10] })
const stopIcon = divIcon({ className: 'bus-stop-marker', html: '<span></span>', iconSize: [15, 15] })

function Vehicle({ vehicle, route, motion, smooth, stale }: {
  vehicle: BusVehicle; route: string; motion: TrainMotion; smooth: boolean; stale: boolean
}) {
  const [position] = useState<LatLngTuple>(() => [vehicle.latitude, vehicle.longitude])
  const marker = useRef<LeafletMarker>(null)
  useEffect(() => {
    if (!marker.current) return
    motion.update(marker.current, { ...vehicle, line: route, direction: '' }, smooth, busColor, { degrees: vehicle.bearing })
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
}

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

function Cluster({ points, kind }: { points: LatLngTuple[]; kind: string }) {
  const map = useMap()
  const icon = useMemo(() => divIcon({ className: 'bus-cluster', html: String(points.length), iconSize: [32, 32] }), [points.length])
  const center = points.reduce<LatLngTuple>((sum, [lat, lon]) => [sum[0] + lat / points.length, sum[1] + lon / points.length], [0, 0])
  return <Marker position={center} icon={icon} title={points.length + ' ' + kind + ' · Zoom in'}
    eventHandlers={{ click: () => map.fitBounds(points, { padding: [36, 36], maxZoom: 17 }) }} />
}

export default function BusMap({ catalog, snapshot, route, geometry, smooth, onStop, failed }: {
  catalog?: BusCatalog; snapshot?: BusSnapshot; route: string; geometry?: BusGeometry; smooth: boolean;
  onStop: (id: string) => void; failed: boolean
}) {
  const map = useMap()
  const [motion] = useState(() => new TrainMotion())
  const stale = failed || !snapshot?.positions.fresh
  const compact = useCompactLayout()
  const [view, setView] = useState(() => ({ bounds: map.getBounds().pad(.12), zoom: map.getZoom() }))
  useMapEvents({ moveend: () => setView({ bounds: map.getBounds().pad(.12), zoom: map.getZoom() }) })
  const project = (position: LatLngTuple) => map.project(position, view.zoom)
  const vehicles = (snapshot?.vehicles ?? []).flatMap(vehicle => {
    if (route && route !== vehicle.routeId) return []
    const position: LatLngTuple = [vehicle.latitude, vehicle.longitude]
    return view.bounds.contains(position) ? [{ id: vehicle.id, position, item: vehicle }] : []
  })
  const buses = group(vehicles, project, view.zoom < (compact ? 14 : 13) ? (compact ? 72 : 58) : 0)
  const stops = useMemo(() => {
    if (!catalog || view.zoom < 14) return []
    const ids = route ? geometry?.stops ?? [] : Object.keys(catalog.stops)
    return ids.flatMap(id => {
      const stop = catalog.stops[id]
      if (!stop) return []
      const [name, lat, lon] = stop
      const position: LatLngTuple = [lat, lon]
      return view.bounds.contains(position) ? [{ id, position, item: name }] : []
    })
  }, [catalog, route, geometry, view])
  const stopGroups = group(stops, project, view.zoom < 17 ? (compact ? 42 : 31) : 0)
  return <>
    {!!geometry?.shapes.length && <div className="leaflet-top leaflet-left">
      <button type="button" className="leaflet-control bus-fit" onClick={() => {
        map.fitBounds(geometry.shapes.flat(), { padding: [24, 24], maxZoom: 15 })
      }}>Fit bus route</button>
    </div>}
    {geometry?.shapes.map((shape, index) => <Polyline key={route + '/' + index} positions={shape}
      interactive={false} pathOptions={{ color: busColor, weight: 4, opacity: .85, dashArray: '7 5' }} />)}
    {[...stopGroups].map(([key, items]) => items.length > 1 ? <Cluster key={'stop/' + key} kind="bus stops" points={items.map(item => item.position)} />
      : <Marker key={items[0].id} position={items[0].position} icon={stopIcon} title={items[0].item}
        eventHandlers={{ click: () => onStop(items[0].id) }} zIndexOffset={-100} />)}
    {[...buses].map(([key, points]) => points.length > 1 ? <Cluster key={'bus/' + key} kind={stale ? 'stale bus positions' : 'buses'} points={points.map(point => point.position)} />
      : <Vehicle key={points[0].id} vehicle={points[0].item} route={catalog?.routes[points[0].item.routeId ?? '']?.[0] ?? ''}
        motion={motion} smooth={smooth && !stale} stale={stale} />)}
  </>
}
