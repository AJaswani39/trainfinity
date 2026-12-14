import { memo, useMemo, useState } from 'react'
import { divIcon, latLngBounds } from 'leaflet'
import { Maximize } from 'lucide-react'
import { Marker, Pane, Polyline, Popup, Tooltip, useMap, useMapEvent } from 'react-leaflet'
import { railLines, railStations, routeShapes, lineColors } from './railNetwork.ts'
import type { RailLine } from './railNetwork.ts'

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

export const RailNetwork = memo(function RailNetwork({ visible, showStations, showLabels, onStationSelect }: NetworkProps) {
  const map = useMap()
  const [zoom, setZoom] = useState(() => map.getZoom())
  useMapEvent('zoomend', () => setZoom(map.getZoom()))
  const stations = useMemo(() => showStations
    ? railStations.filter(station => station.lines.some(line => visible.has(line))) : [], [showStations, visible])
  return (
    <>
      <Pane name="rail-routes" style={{ zIndex: 410, pointerEvents: 'none' }}>
        {paintOrder.map((line, order) => (
          <Pane key={line} name={'rail-route-' + line.toLowerCase()} style={{ zIndex: order }}>
            {visible.has(line) && <Polyline positions={routeShapes[line]} smoothFactor={0} interactive={false}
              pathOptions={{ color: lineColors.get(line), weight: routeWidth(line, visible), className: 'rail-route-' + line }} />}
          </Pane>
        ))}
      </Pane>
      <Pane name="rail-stations" style={{ zIndex: 580 }}>
        {stations.map(station => (
          <Marker key={station.id} position={station.position} icon={stationIcon} title={station.name} alt={station.name}
            eventHandlers={{ popupopen: () => onStationSelect(station.id) }}>
            <Popup>
              <strong>{station.name}</strong>
              <ul className="station-lines">
                {railLines.filter(line => station.lines.includes(line.code)).map(line => (
                  <li key={line.code}><span className="line-dot" style={{ background: line.color }} />{line.name} Line</li>
                ))}
              </ul>
              <button type="button" className="board-button" onClick={() => onStationSelect(station.id)}>View departures</button>
            </Popup>
            {showLabels && zoom >= 14 && <Tooltip permanent direction="right" offset={[7, 0]} className="rail-station-label">{station.name}</Tooltip>}
          </Marker>
        ))}
      </Pane>
      <div className="leaflet-bottom leaflet-left">
        <button className="leaflet-control recenter" title="Fit rail network" aria-label="Fit rail network"
          onClick={() => map.fitBounds([
            [networkBounds.getSouth(), networkBounds.getWest()], [networkBounds.getNorth(), networkBounds.getEast()],
          ], { padding: [24, 24] })}><Maximize size={18} /></button>
      </div>
    </>
  )
})

export const SelectedRailRoute = memo(function SelectedRailRoute({ line, visible }: { line: string | undefined; visible: ReadonlySet<RailLine> }) {
  const selected = railLines.find(route => route.code === line)?.code
  return (
    <Pane name="rail-route-highlight" style={{ zIndex: 405, pointerEvents: 'none' }}>
      {selected && visible.has(selected) && (
        <Polyline positions={routeShapes[selected]} smoothFactor={0} interactive={false}
          pathOptions={{ color: '#ffffff', opacity: 0.8, weight: 12, className: 'rail-route-highlight' }} />
      )}
    </Pane>
  )
})
