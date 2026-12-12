import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react'
import { MapContainer, TileLayer, useMap, ZoomControl } from 'react-leaflet'
import { AlertTriangle, Crosshair, MapPin, Radio, RefreshCw, TrainFront } from 'lucide-react'
import { alertStatus } from '../shared/alerts.ts'
import { AlertOverlay } from './AlertOverlay.tsx'
import { AlertsPanel } from './AlertsPanel.tsx'
import { useServiceAlerts } from './useServiceAlerts.ts'
import { refreshRail, useAppDispatch, useRail } from './store.ts'
import { TrainMarker } from './TrainMarker.tsx'
import { TrainMotion } from './trainMotion.ts'
import { RailNetwork, SelectedRailRoute } from './RailNetwork.tsx'
import { railLines, railStations, lineColors } from './railNetwork.ts'
import type { RailLine } from './railNetwork.ts'
import type { TrainPathRequest } from './TrainPathLayer.tsx'
import './App.css'

const atlanta: [number, number] = [33.749, -84.388]
const DepartureBoard = lazy(() => import('./DepartureBoard.tsx'))
const HistoryPanel = lazy(() => import('./HistoryPanel.tsx'))
const TTLPanel = lazy(() => import('./TTLPanel.tsx'))
const JourneyPanel = lazy(() => import('./JourneyPanel.tsx'))
const TrainPathLayer = lazy(() => import('./TrainPathLayer.tsx'))
const initialZoom = 11
declare const __CARTO_KEY__: string
const cartoTiles = 'https://basemaps.cartocdn.com/rastertiles/dark_all/{z}/{x}/{y}{r}.png'
const atlantaTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
})

function RecenterControl() {
  const map = useMap()
  return <div className="leaflet-top leaflet-right">
    <button className="leaflet-control recenter" title="Center on Atlanta" aria-label="Center on Atlanta"
      onClick={() => map.setView(atlanta, initialZoom)}><Crosshair size={19} /></button>
  </div>
}

export default function App() {
  const dispatch = useAppDispatch()
  const { snapshot, pending, failed, pollSeconds } = useRail()
  const [motion] = useState(() => new TrainMotion())
  const [smooth, setSmooth] = useState(() => !window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  const [visibleLines, setVisibleLines] = useState(() => new Set(railLines.map(line => line.code)))
  const [showStations, setShowStations] = useState(true)
  const [showLabels, setShowLabels] = useState(true)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [stationId, setStationId] = useState<string | null>(null)
  const [locateRequest, setLocateRequest] = useState<{ id: string }>()
  const [historyOpen, setHistoryOpen] = useState(false)
  const [ttlOpen, setTTLOpen] = useState(false)
  const [journeyOpen, setJourneyOpen] = useState(false)
  const [showAlertOverlay, setShowAlertOverlay] = useState(false)
  const { snapshot: alerts, unavailable: alertsUnavailable, now: alertTime } = useServiceAlerts()
  const activeAlerts = useMemo(() => alerts?.alerts.filter(alert => alertStatus(alert, alertTime) === 'active') ?? [], [alerts, alertTime])
  const [trainPath, setTrainPath] = useState<TrainPathRequest>()
  const showRun = useCallback((runId: number) => setTrainPath({ runId }), [])
  const showTrainHistory = useCallback((trainId: string) => setTrainPath({ trainId }), [])
  const closeTrainPath = useCallback(() => setTrainPath(undefined), [])
  const finishLocate = useCallback((request: { id: string }) => {
    setLocateRequest(current => current === request ? undefined : current)
  }, [])
  const selectTrain = useCallback((id: string, opened: boolean) => {
    setSelectedId(current => opened ? id : current === id ? null : current)
  }, [])

  function toggleLine(line: RailLine) {
    const next = new Set(visibleLines)
    if (next.has(line)) next.delete(line)
    else next.add(line)
    setVisibleLines(next)
  }
  useEffect(() => {
    void dispatch(refreshRail())
  }, [dispatch])
  useEffect(() => {
    const timer = window.setInterval(() => void dispatch(refreshRail()), pollSeconds * 1_000)
    return () => window.clearInterval(timer)
  }, [dispatch, pollSeconds])

  const trains = snapshot?.trains ?? []
  const station = railStations.find(item => item.id === stationId)
  const selectedLine = trains.find(train => train.id === selectedId)?.line
  const stale = !!snapshot && (failed || snapshot.status === 'stale' || snapshot.positionsStale)
  const positionsRefreshedAt = snapshot?.lastSuccessfulPositionRefresh ?? (snapshot?.positionsStale ? undefined : snapshot?.lastSuccessfulRefresh)
  const status = stale ? 'stale' : failed ? 'offline' : snapshot ? 'connected' : 'loading'
  const statusLabel = { stale: 'Showing stale data', offline: 'Feed unavailable', connected: 'Live feed', loading: 'Connecting' }[status]

  return (
    <>
      <header className="topbar">
        <div className="brand"><div className="brand-icon"><TrainFront size={23} /></div>train<span>Finity</span></div>
        <div className="location"><MapPin size={15} /> Atlanta, GA</div>
      </header>
      <main>
        <div className="intro">
          <div>
            <h1>Mapfinity</h1>
            <p>Track MARTA rail across Atlanta.</p>
          </div>
          <button className="refresh" disabled={pending} onClick={() => void dispatch(refreshRail())}>
            <RefreshCw size={16} className={pending ? 'spinning' : ''} /> {pending ? 'Refreshing' : 'Refresh'}
          </button>
        </div>
        <div className="dashboard">
          <section className="map-panel" aria-label="Atlanta rail map">
            <MapContainer center={atlanta} zoom={initialZoom} minZoom={3} maxZoom={20} zoomControl={false}>
              {__CARTO_KEY__ && <TileLayer
                url={cartoTiles + '?key=' + encodeURIComponent(__CARTO_KEY__)}
                maxNativeZoom={19}
                attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, &copy; <a href="https://carto.com/attribution/">CARTO</a>'
              />}
              <ZoomControl position="bottomright" />
              <RecenterControl />
              <RailNetwork visible={visibleLines} showStations={showStations} showLabels={showLabels} onStationSelect={setStationId} />
              <SelectedRailRoute line={selectedLine} visible={visibleLines} />
              {showAlertOverlay && <AlertOverlay alerts={activeAlerts} visible={visibleLines} showStations={showStations} />}
              {trainPath && <Suspense fallback={null}>
                <TrainPathLayer key={'runId' in trainPath ? 'run/' + trainPath.runId : 'train/' + trainPath.trainId}
                  request={trainPath} onClose={closeTrainPath} />
              </Suspense>}
              {trains.map(train => (
                <TrainMarker key={train.id} train={train} motion={motion} onSelect={selectTrain}
                  locateRequest={locateRequest?.id === train.id ? locateRequest : undefined}
                  onLocated={finishLocate}
                  onHistory={showTrainHistory}
                  smoothing={smooth && status === 'connected'} color={lineColors.get(train.line) ?? '#c3cbd9'} />
              ))}
            </MapContainer>
            {!__CARTO_KEY__ && <p className="basemap-message" role="status">Basemap unavailable. Set CARTO_KEY to load map tiles.</p>}
          </section>
          <aside aria-label="Rail feed details">
            {station && <Suspense fallback={<p className="panel">Loading departures…</p>}>
              <DepartureBoard key={station.id} station={station} snapshot={snapshot} failed={failed} alerts={alerts}
                onClose={() => setStationId(null)} onLocate={id => setLocateRequest({ id })} onPath={showRun} />
            </Suspense>}
            <section className="panel">
              <h2><Radio size={17} /> MARTA rail feed</h2>
              <div className="feed-state" role="status">
                <span className={'status ' + status}><span />{statusLabel}</span>
                <p>{{
                  stale: 'The latest position refresh failed. Positions may be out of date.',
                  offline: 'Train positions are unavailable. The app will retry automatically.',
                  connected: trains.length ? 'Select a marker for train details.' : 'MARTA returned no mappable real-time trains.',
                  loading: 'Waiting for train positions.',
                }[status]}</p>
              </div>
              <dl><dt>Last successful refresh</dt><dd>{positionsRefreshedAt
                ? <time dateTime={positionsRefreshedAt}>{atlantaTime.format(new Date(positionsRefreshedAt))}</time>
                : 'Awaiting data'}</dd></dl>
            </section>
            <details className="panel history-section" onToggle={event => setJourneyOpen(event.currentTarget.open)}>
              <summary>LastTrainfinity</summary>
              {journeyOpen && <Suspense fallback={<p>Loading journey planner…</p>}>
                <JourneyPanel rail={failed ? undefined : snapshot ?? undefined} alerts={alerts} />
              </Suspense>}
            </details>
            <AlertsPanel snapshot={alerts} unavailable={alertsUnavailable} now={alertTime} />
            <details className="panel history-section ttl-section" onToggle={event => setTTLOpen(event.currentTarget.open)}>
              <summary>TTLfinity</summary>
              {ttlOpen && <Suspense fallback={<p>Loading alert lifecycle…</p>}><TTLPanel /></Suspense>}
            </details>
            <details className="panel history-section" onToggle={event => setHistoryOpen(event.currentTarget.open)}>
              <summary>Historyfinity</summary>
              {historyOpen && <Suspense fallback={<p>Loading history…</p>}><HistoryPanel onPath={showRun} /></Suspense>}
            </details>
            <section className="panel">
              <fieldset className="motion-settings">
                <legend>Motionfinity</legend>
                <label><input type="radio" name="motion" checked={smooth} onChange={() => setSmooth(true)} /> Smooth movement</label>
                <label><input type="radio" name="motion" checked={!smooth} onChange={() => setSmooth(false)} /> Raw reported positions</label>
              </fieldset>
              {smooth && <p className="motion-key">Hollow train markers show estimated movement between reports.</p>}
            </section>
            <section className="panel legend">
              <h2>Rail lines</h2>
              <p className="train-count">{snapshot ? trains.length + (trains.length === 1 ? ' train on map' : ' trains on map') : 'Awaiting train data'}</p>
              <ul>{railLines.map(line => (
                <li key={line.code}>
                  <label>
                    <input type="checkbox" checked={visibleLines.has(line.code)} onChange={() => toggleLine(line.code)} />
                    <span className="line-dot" style={{ background: line.color }} />{line.name} Line
                  </label>
                  {activeAlerts.some(alert => alert.lines.includes(line.code)) && <span className="line-disruption" title="MARTA service alert">
                    <AlertTriangle size={14} aria-hidden="true" /><span className="visually-hidden">Service alert</span>
                  </span>}
                  <span className="line-count">{snapshot ? trains.filter(train => train.line === line.code).length : '—'}</span>
                </li>
              ))}</ul>
              <fieldset className="motion-settings station-settings">
                <legend>Stations</legend>
                <label><input type="checkbox" checked={showStations} onChange={event => setShowStations(event.target.checked)} /> Show stations</label>
                <label><input type="checkbox" checked={showLabels} disabled={!showStations} onChange={event => setShowLabels(event.target.checked)} /> Show names when zoomed in</label>
              </fieldset>
              <label className="alert-overlay-toggle">
                <input type="checkbox" checked={showAlertOverlay} onChange={event => setShowAlertOverlay(event.target.checked)} /> Show disruption overlay
              </label>
            </section>
          </aside>
        </div>
      </main>
    </>
  )
}
