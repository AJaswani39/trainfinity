import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Circle, CircleMarker, MapContainer, Pane, TileLayer, Tooltip, useMap, ZoomControl } from 'react-leaflet'
import type { LatLngTuple } from 'leaflet'
import { Marker as LeafletMarker } from 'leaflet'
import { Crosshair, LocateFixed } from 'lucide-react'
import type { BusCatalog, BusGeometry, BusSnapshot } from '../shared/bus.ts'
import type { RailAlert } from '../shared/alerts.ts'
import type { Train } from '../shared/rail.ts'
import { AlertOverlay } from './AlertOverlay.tsx'
import { RailNetwork, SelectedRailRoute } from './RailNetwork.tsx'
import { lineColors } from './railNetwork.ts'
import type { RailLine } from './railNetwork.ts'
import { TrainMarker } from './TrainMarker.tsx'
import type { TrainMotion } from './trainMotion.ts'
import { useMapMotion } from './useMapMotion.ts'
import { filterViewport } from './mapViewport.ts'
import { useMapViewport } from './useMapViewport.ts'
import { observeMapPerformance, recordMapMetrics } from './mapDiagnostics.ts'
import type { TrainPathRequest } from './TrainPathLayer.tsx'
import { preferLightweightMotion, useCompactLayout } from './useDisplayPreferences.ts'
import type { LocationFix, Point } from './location.ts'
import { shortDistance } from './location.ts'
import { useTheme } from './useDisplayPreferences.ts'

const atlanta: [number, number] = [33.749, -84.388]
const zoom = 11
const BusMap = lazy(() => import('./BusMap.tsx'))
const TrainPathLayer = lazy(() => import('./TrainPathLayer.tsx'))
declare const __CARTO_KEY__: string

function MapControls({ locate, locating }: { locate: () => void; locating: boolean }) {
  const map = useMap()
  useEffect(() => {
    let frame = 0
    const element = map.getContainer()
    let width = element.clientWidth
    let height = element.clientHeight
    const observer = new ResizeObserver(() => {
      const nextWidth = element.clientWidth
      const nextHeight = element.clientHeight
      if (!nextWidth || !nextHeight || nextWidth === width && nextHeight === height) return
      width = nextWidth
      height = nextHeight
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => map.invalidateSize({ animate: false, debounceMoveend: true }))
    })
    observer.observe(element)
    function back(event: Event) {
      if (event.defaultPrevented || !element.querySelector('.leaflet-popup')) return
      event.preventDefault()
      map.closePopup()
    }
    window.addEventListener('trainfinity:android-back', back)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      window.removeEventListener('trainfinity:android-back', back)
    }
  }, [map])
  return <div className="leaflet-top leaflet-right">
    <button className="leaflet-control recenter" title="Center on Atlanta" aria-label="Center on Atlanta"
      onClick={() => map.setView(atlanta, zoom)}><Crosshair size={19} /></button>
    <button className="leaflet-control recenter" title="Center on my location" aria-label="Center on my location"
      disabled={locating} onClick={locate}><LocateFixed size={19} /></button>
  </div>
}

const accuracyStyle = { color: '#6fc6ff', weight: 1, fillOpacity: 0.12 }
const fixStyle = { color: '#f0f8ff', weight: 2, fillColor: '#278fe5', fillOpacity: 1 }

function DeviceLocation({ fix, following, focus }: { fix?: LocationFix; following: boolean; focus: number }) {
  const map = useMap()
  const centered = useRef(0)
  useEffect(() => {
    if (!fix || (!following && focus === centered.current)) return
    if (focus !== centered.current) map.setView(fix.point, Math.max(map.getZoom(), fix.accuracy <= 250 ? 15 : 12), { animate: false })
    else map.panTo(fix.point, { animate: false })
    centered.current = focus
  }, [map, fix, following, focus])
  return <Pane name="device-location" style={{ zIndex: 550 }}>
    {fix && <>
      <Circle center={fix.point} radius={fix.accuracy} pathOptions={accuracyStyle} interactive={false} />
      <CircleMarker center={fix.point} radius={8} pathOptions={fixStyle}>
        <Tooltip direction="top">Your location · accuracy ±{shortDistance(fix.accuracy)}</Tooltip>
      </CircleMarker>
    </>}
  </Pane>
}

function StopFocus({ request, onDone }: { request?: { point: Point }; onDone: (request: { point: Point }) => void }) {
  const map = useMap()
  useEffect(() => {
    if (!request) return
    map.setView(request.point, Math.max(map.getZoom(), 15))
    onDone(request)
  }, [map, request, onDone])
  return null
}

interface Props {
  trains: Train[]
  selectedId?: string | null
  motion: TrainMotion
  smooth: boolean
  connected: boolean
  offline: boolean
  foreground?: boolean
  visible: ReadonlySet<RailLine>
  showStations: boolean
  showLabels: boolean
  selectedLine?: string
  overlay?: RailAlert[]
  path?: TrainPathRequest
  busEnabled: boolean
  showBusStops: boolean
  busStopsRouteOnly: boolean
  busCatalog?: BusCatalog
  bus?: BusSnapshot
  busRoute: string
  busGeometry?: BusGeometry
  busFailed: boolean
  locateRequest?: { id: string }
  stopFocus?: { point: Point }
  onStopFocused: (request: { point: Point }) => void
  onStationSelect: (id: string) => void
  onBusStopSelect: (id: string) => void
  onTrainSelect: (id: string, opened: boolean) => void
  onLocated: (request: { id: string }) => void
  onHistory: (id: string) => void
  onClosePath: () => void
  location?: LocationFix
  positionFocus: number
  following: boolean
  privateMap: boolean
  locating: boolean
  locationNotice: string
  onLocateDevice: () => void
}

function TrainLayer(props: Pick<Props, 'trains' | 'selectedId' | 'motion' | 'smooth' | 'connected'
  | 'onTrainSelect' | 'locateRequest' | 'onLocated' | 'onHistory' | 'foreground'>) {
  const compact = useCompactLayout()
  const { bounds, visibleBounds } = useMapViewport(0.2)
  useMapMotion(props.motion, props.foreground ?? true, compact)
  const visibleTrains = useMemo(() => filterViewport(props.trains,
    train => [train.latitude, train.longitude] as LatLngTuple, bounds,
    train => train.id === props.selectedId || train.id === props.locateRequest?.id),
  [props.trains, bounds, props.selectedId, props.locateRequest?.id])
  useEffect(() => {
    if (!import.meta.env.DEV) return
    recordMapMetrics({
      totalTrains: props.trains.length,
      renderedTrains: visibleTrains.length,
      offscreenTrains: props.trains.filter(train => !visibleBounds.contains([train.latitude, train.longitude])).length,
    })
  }, [visibleBounds, props.trains, visibleTrains])
  return <>{visibleTrains.map(train => <TrainMarker key={train.id} train={train} motion={props.motion} onSelect={props.onTrainSelect}
    locateRequest={props.locateRequest?.id === train.id ? props.locateRequest : undefined}
    onLocated={props.onLocated} onHistory={props.onHistory}
    smoothing={props.smooth && props.connected} stale={!props.connected} color={lineColors.get(train.line) ?? '#c3cbd9'} />)}</>
}

function MapPerformance() {
  const map = useMap()
  useEffect(() => observeMapPerformance(map, layer => layer instanceof LeafletMarker), [map])
  return null
}

export const TransitMap = memo(function TransitMap(props: Props) {
  const [animateMap] = useState(() => !preferLightweightMotion())
  const [, , resolvedTheme] = useTheme()
  const cartoTiles = resolvedTheme === 'light'
    ? 'https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png'
    : 'https://basemaps.cartocdn.com/rastertiles/dark_all/{z}/{x}/{y}{r}.png'
  return <section id="transit-map" className="map-panel" aria-label="Atlanta transit map">
    <MapContainer center={atlanta} zoom={zoom} minZoom={3} maxZoom={20} zoomControl={false} trackResize={false}
      zoomAnimation={animateMap} markerZoomAnimation={animateMap} fadeAnimation={animateMap}>
      {import.meta.env.DEV && <MapPerformance />}
      {__CARTO_KEY__ && !props.offline && !props.privateMap && <TileLayer
        key={resolvedTheme}
        url={cartoTiles + '?key=' + encodeURIComponent(__CARTO_KEY__)}
        maxNativeZoom={19}
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, &copy; <a href="https://carto.com/attribution/">CARTO</a>'
      />}
      <ZoomControl position="bottomright" />
      <MapControls locate={props.onLocateDevice} locating={props.locating} />
      <DeviceLocation fix={props.location} following={props.following} focus={props.positionFocus} />
      <StopFocus request={props.stopFocus} onDone={props.onStopFocused} />
      <RailNetwork visible={props.visible} showStations={props.showStations} showLabels={props.showLabels} onStationSelect={props.onStationSelect} />
      <SelectedRailRoute line={props.selectedLine} visible={props.visible} />
      <Pane name="marta-service-alerts" style={{ zIndex: 590, pointerEvents: 'none' }}>
        {props.overlay && <AlertOverlay alerts={props.overlay} visible={props.visible} showStations={props.showStations} />}
      </Pane>
      <Pane name="historical-train-path" style={{ zIndex: 530, pointerEvents: 'none' }} />
      {props.path && <Suspense fallback={null}>
        <TrainPathLayer key={'runId' in props.path ? 'run/' + props.path.runId : 'train/' + props.path.trainId}
          request={props.path} onClose={props.onClosePath} />
      </Suspense>}
      {(props.busEnabled || props.showBusStops) && <Suspense fallback={null}>
        <BusMap catalog={props.busCatalog} snapshot={props.bus} route={props.busRoute} geometry={props.busGeometry}
          smooth={props.smooth} onStop={props.onBusStopSelect} failed={props.busFailed}
          showVehicles={props.busEnabled} showStops={props.showBusStops} stopsRouteOnly={props.busStopsRouteOnly}
          foreground={props.foreground ?? true} />
      </Suspense>}
      <TrainLayer trains={props.trains} selectedId={props.selectedId} motion={props.motion} smooth={props.smooth}
        connected={props.connected} foreground={props.foreground} onTrainSelect={props.onTrainSelect} locateRequest={props.locateRequest}
        onLocated={props.onLocated} onHistory={props.onHistory} />
    </MapContainer>
    {props.locationNotice ? <p className="basemap-message" role="status">{props.locationNotice}</p>
      : props.privateMap ? <p className="basemap-message">External basemap paused for location privacy.</p>
      : props.offline ? <p className="basemap-message" role="status">Basemap tiles unavailable offline.</p>
      : !__CARTO_KEY__ && <p className="basemap-message" role="status">Basemap unavailable. Set CARTO_KEY to load map tiles.</p>}
  </section>
})
