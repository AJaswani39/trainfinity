import { lazy, memo, Suspense, useEffect, useState } from 'react'
import { MapContainer, TileLayer, useMap, ZoomControl } from 'react-leaflet'
import { Crosshair } from 'lucide-react'
import type { BusCatalog, BusGeometry, BusSnapshot } from '../shared/bus.ts'
import type { RailAlert } from '../shared/alerts.ts'
import type { Train } from '../shared/rail.ts'
import { AlertOverlay } from './AlertOverlay.tsx'
import { RailNetwork, SelectedRailRoute } from './RailNetwork.tsx'
import { lineColors } from './railNetwork.ts'
import type { RailLine } from './railNetwork.ts'
import { TrainMarker } from './TrainMarker.tsx'
import type { TrainMotion } from './trainMotion.ts'
import type { TrainPathRequest } from './TrainPathLayer.tsx'
import { preferLightweightMotion } from './useDisplayPreferences.ts'

const atlanta: [number, number] = [33.749, -84.388]
const zoom = 11
const BusMap = lazy(() => import('./BusMap.tsx'))
const TrainPathLayer = lazy(() => import('./TrainPathLayer.tsx'))
const cartoTiles = 'https://basemaps.cartocdn.com/rastertiles/dark_all/{z}/{x}/{y}{r}.png'
declare const __CARTO_KEY__: string

function MapControls() {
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
  </div>
}

interface Props {
  trains: Train[]
  motion: TrainMotion
  smooth: boolean
  connected: boolean
  offline: boolean
  visible: ReadonlySet<RailLine>
  showStations: boolean
  showLabels: boolean
  selectedLine?: string
  overlay?: RailAlert[]
  path?: TrainPathRequest
  busEnabled: boolean
  busCatalog?: BusCatalog
  bus?: BusSnapshot
  busRoute: string
  busGeometry?: BusGeometry
  busFailed: boolean
  locateRequest?: { id: string }
  onStationSelect: (id: string) => void
  onBusStopSelect: (id: string) => void
  onTrainSelect: (id: string, opened: boolean) => void
  onLocated: (request: { id: string }) => void
  onHistory: (id: string) => void
  onClosePath: () => void
}

export const TransitMap = memo(function TransitMap(props: Props) {
  const [animateMap] = useState(() => !preferLightweightMotion())
  return <section id="transit-map" className="map-panel" aria-label="Atlanta transit map">
    <MapContainer center={atlanta} zoom={zoom} minZoom={3} maxZoom={20} zoomControl={false} trackResize={false}
      zoomAnimation={animateMap} markerZoomAnimation={animateMap} fadeAnimation={animateMap}>
      {__CARTO_KEY__ && !props.offline && <TileLayer
        url={cartoTiles + '?key=' + encodeURIComponent(__CARTO_KEY__)}
        maxNativeZoom={19}
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, &copy; <a href="https://carto.com/attribution/">CARTO</a>'
      />}
      <ZoomControl position="bottomright" />
      <MapControls />
      <RailNetwork visible={props.visible} showStations={props.showStations} showLabels={props.showLabels} onStationSelect={props.onStationSelect} />
      <SelectedRailRoute line={props.selectedLine} visible={props.visible} />
      {props.overlay && <AlertOverlay alerts={props.overlay} visible={props.visible} showStations={props.showStations} />}
      {props.path && <Suspense fallback={null}>
        <TrainPathLayer key={'runId' in props.path ? 'run/' + props.path.runId : 'train/' + props.path.trainId}
          request={props.path} onClose={props.onClosePath} />
      </Suspense>}
      {props.busEnabled && <Suspense fallback={null}>
        <BusMap catalog={props.busCatalog} snapshot={props.bus} route={props.busRoute} geometry={props.busGeometry}
          smooth={props.smooth} onStop={props.onBusStopSelect} failed={props.busFailed} />
      </Suspense>}
      {props.trains.map(train => <TrainMarker key={train.id} train={train} motion={props.motion} onSelect={props.onTrainSelect}
        locateRequest={props.locateRequest?.id === train.id ? props.locateRequest : undefined}
        onLocated={props.onLocated} onHistory={props.onHistory}
        smoothing={props.smooth && props.connected} stale={!props.connected} color={lineColors.get(train.line) ?? '#c3cbd9'} />)}
    </MapContainer>
    {props.offline ? <p className="basemap-message" role="status">Basemap tiles unavailable offline.</p>
      : !__CARTO_KEY__ && <p className="basemap-message" role="status">Basemap unavailable. Set CARTO_KEY to load map tiles.</p>}
  </section>
})
