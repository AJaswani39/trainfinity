import { memo, useCallback, useMemo, useState } from 'react'
import { divIcon, latLngBounds } from 'leaflet'
import { Maximize } from 'lucide-react'
import { Marker, Pane, Polyline, Popup, Tooltip, useMap } from 'react-leaflet'
import { railLines, railStations, routeShapes, lineColors } from './railNetwork.ts'
import type { RailLine, RailStation } from './railNetwork.ts'
import { useMapViewport } from './useMapViewport.ts'

const stationIcon = divIcon({ className: 'rail-station', iconSize: [12, 12], popupAnchor: [0, -7] })
const networkBounds = latLngBounds(routeShapes.RED.flat())
for (const shapes of Object.values(routeShapes)) {
  for (const shape of shapes) for (const point of shape) networkBounds.extend(point)
}
for (const station of railStations) networkBounds.extend(station.position)

// The wider stroke stays visible underneath the narrower line on shared tracks.
const paintOrder: RailLine[] = ['RED', 'BLUE', 'GOLD', 'GREEN']
const corridorPartner: Record<RailLine, RailLine> = { RED: 'GOLD', GOLD: 'RED', BLUE: 'GREEN', GREEN: 'BLUE' }

function routeWidth(line: RailLine, visible: ReadonlySet<RailLine>) {
  if (!visible.has(corridorPartner[line])) return 5
  return line === 'RED' || line === 'BLUE' ? 8 : 3
}

interface NetworkProps {
  visible: ReadonlySet<RailLine>
  showStations: boolean
  showLabels: boolean
  onStationSelect: (id: string) => void
}

const RailRoute = memo(function RailRoute({ line, width }: { line: RailLine; width: number }) {
  const style = useMemo(() => ({ color: lineColors.get(line), weight: width, className: 'rail-route-' + line }), [line, width])
  return <Polyline positions={routeShapes[line]} smoothFactor={0} interactive={false} pathOptions={style} />
})

const StationMarker = memo(function StationMarker({ station, label, select, close }: {
  station: RailStation; label: boolean; select: (id: string) => void; close: (id: string) => void
}) {
  const events = useMemo(() => ({
    popupopen: () => select(station.id),
    popupclose: () => close(station.id),
  }), [station.id, select, close])
  return <Marker position={station.position} icon={stationIcon} title={station.name} alt={station.name} eventHandlers={events}>
    <Popup>
      <strong>{station.name}</strong>
      <ul className="station-lines">
        {railLines.filter(line => station.lines.includes(line.code)).map(line => (
          <li key={line.code}><span className="line-dot" style={{ background: line.color }} />{line.name} Line</li>
        ))}
      </ul>
      <button type="button" className="board-button" onClick={() => select(station.id)}>View departures</button>
    </Popup>
    {label && <Tooltip permanent direction="right" offset={[7, 0]} className="rail-station-label">{station.name}</Tooltip>}
  </Marker>
})

const RailStations = memo(function RailStations({ visible, showLabels, onStationSelect }: Omit<NetworkProps, 'showStations'>) {
  const { bounds, zoom } = useMapViewport(0.2)
  const [openStation, setOpenStation] = useState<string | null>(null)
  const select = useCallback((id: string) => {
    setOpenStation(id)
    onStationSelect(id)
  }, [onStationSelect])
  const close = useCallback((id: string) => {
    setOpenStation(current => current === id ? null : current)
  }, [])
  const stations = railStations.filter(station => station.lines.some(line => visible.has(line))
    && (station.id === openStation || bounds.contains(station.position)))
  return <Pane name="rail-stations" style={{ zIndex: 580 }}>
    {stations.map(station => <StationMarker key={station.id} station={station} label={showLabels && zoom >= 14}
      select={select} close={close} />)}
  </Pane>
})

export const RailNetwork = memo(function RailNetwork({ visible, showStations, showLabels, onStationSelect }: NetworkProps) {
  const map = useMap()
  return (
    <>
      <Pane name="rail-routes" style={{ zIndex: 410, pointerEvents: 'none' }}>
        {paintOrder.map((line, order) => (
          <Pane key={line} name={'rail-route-' + line.toLowerCase()} style={{ zIndex: order }}>
            {visible.has(line) && <RailRoute line={line} width={routeWidth(line, visible)} />}
          </Pane>
        ))}
      </Pane>
      {showStations && <RailStations visible={visible} showLabels={showLabels} onStationSelect={onStationSelect} />}
      <div className="leaflet-bottom leaflet-left">
        <button className="leaflet-control recenter" title="Fit rail network" aria-label="Fit rail network"
          onClick={() => map.fitBounds([
            [networkBounds.getSouth(), networkBounds.getWest()], [networkBounds.getNorth(), networkBounds.getEast()],
          ], { padding: [24, 24] })}><Maximize size={18} /></button>
      </div>
    </>
  )
})

const highlightStyle = { color: '#ffffff', opacity: 0.8, weight: 12, className: 'rail-route-highlight' }

export const SelectedRailRoute = memo(function SelectedRailRoute({ line, visible }: { line: string | undefined; visible: ReadonlySet<RailLine> }) {
  const selected = railLines.find(route => route.code === line)?.code
  return (
    <Pane name="rail-route-highlight" style={{ zIndex: 405, pointerEvents: 'none' }}>
      {selected && visible.has(selected) && (
        <Polyline positions={routeShapes[selected]} smoothFactor={0} interactive={false}
          pathOptions={highlightStyle} />
      )}
    </Pane>
  )
})
