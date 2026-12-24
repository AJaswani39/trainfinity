import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ErrorBoundary from './ErrorBoundary.tsx'
import { AlertTriangle, MapPin, Radio, RefreshCw, TrainFront } from 'lucide-react'
import { alertStatus } from '../shared/alerts.ts'
import { AlertsPanel } from './AlertsPanel.tsx'
import { useServiceAlerts } from './useServiceAlerts.ts'
import { refreshRail, useAppDispatch, useDisruptions, useRailEpoch, useRailFailed, useRailPending, useRailPollSeconds, useRailSnapshot } from './store.ts'
import { TrainMotion } from './trainMotion.ts'
import { railLines, railStations } from './railNetwork.ts'
import type { RailLine } from './railNetwork.ts'
import type { Train } from '../shared/rail.ts'
import type { TrainPathRequest } from './TrainPathLayer.tsx'
import type { BusGeometry, BusSnapshot } from '../shared/bus.ts'
import { useBusCatalog, useBusResource } from './useBus.ts'
import { notePollSuccess, subscribePoll } from './pollfinity.ts'
import { isDisconnected, useConnectivity } from './connectivity.ts'
import { PwaControls } from './PwaControls.tsx'
import { AndroidBackendPanel } from './AndroidBackendPanel.tsx'
import { androidBuild } from './transitApi.ts'
import { MobileDock, MobileSheetHeader } from './MobileWorkspace.tsx'
import { recordNearbyRecalculation, useDeviceLocation } from './useDeviceLocation.ts'
import { findNearby, nearbyRadii, shouldRefreshNearby } from './location.ts'
import type { BoardingStop, LocationFix, Point } from './location.ts'
import type { MobileView } from './MobileWorkspace.tsx'
import { isBoolean, isSmallString, isTransferBuffer, preferLightweightMotion, useCompactLayout, useDisplayPreference, useKeyboardViewport } from './useDisplayPreferences.ts'
import { defaultWalkFactor, estimateWalk, isWalkFactor, isWalkingSpeedKmh } from './walking.ts'
import type { BoardingWalkEstimate } from './walking.ts'
import './App.css'
import { useSimulationClock } from './simulation.ts'
import RenderProfiler from './RenderProfiler.tsx'
import { WatchfinityPanel } from './WatchfinityPanel.tsx'
declare const __SIMULATION_AVAILABLE__: boolean

const emptyTrains: Train[] = []
const defaultLines = railLines.map(line => line.code)
const stationOptions = [...railStations].sort((first, second) => first.name.localeCompare(second.name))
const isLineSelection = (value: unknown): value is RailLine[] =>
  Array.isArray(value) && value.length <= defaultLines.length && value.every(line => defaultLines.includes(line))
const DepartureBoard = lazy(() => import('./DepartureBoard.tsx'))
const HistoryPanel = lazy(() => import('./HistoryPanel.tsx'))
const CoverageDashboard = lazy(() => import('./CoverageDashboard.tsx'))
const DelayDashboard = lazy(() => import('./DelayDashboard.tsx'))
const CancellationDashboard = lazy(() => import('./CancellationDashboard.tsx'))
const PromotionDashboard = lazy(() => import('./PromotionDashboard.tsx').then(m => ({ default: m.default })))
const PredictionDashboard = lazy(() => import('./PredictionDashboard.tsx'))
const IntelligenceDashboard = lazy(() => import('./IntelligenceDashboard.tsx'))
const TTLPanel = lazy(() => import('./TTLPanel.tsx'))
const JourneyPanel = lazy(() => import('./JourneyPanel.tsx'))
const BusPanel = lazy(() => import('./BusPanel.tsx'))
const BusStopBoard = lazy(() => import('./BusPanel.tsx').then(module => ({ default: module.StopBoard })))
const LocationPanel = lazy(() => import('./LocationPanel.tsx').then(module => ({ default: module.LocationPanel })))
const railBoardingStops: BoardingStop[] = railStations.map(station => ({
  id: station.id, name: station.name, point: station.position, mode: 'rail', wheelchair: station.wheelchair,
  lines: station.lines,
}))
const validRadius = (value: unknown): value is number => nearbyRadii.some(radius => radius === value)
const TransitMap = lazy(() => import('./TransitMap.tsx').then(module => ({ default: module.TransitMap })))
const DevelopmentSimulationClock = __SIMULATION_AVAILABLE__ ? lazy(() => import('./SimulationClock.tsx')) : undefined
const PollfinityDiagnosticsPanel = import.meta.env.DEV ? lazy(() => import('./PollfinityDiagnostics.tsx')) : undefined
const atlantaTime = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
})

function RailRefreshButton({ disabled, onRefresh }: { disabled: boolean; onRefresh: () => void }) {
  const pending = useRailPending()
  return <button className="refresh" aria-label={pending ? 'Refreshing rail feed' : 'Refresh rail feed'}
    disabled={pending || disabled} onClick={() => void onRefresh()}>
    <RefreshCw size={16} className={pending ? 'spinning' : ''} /> <span>{pending ? 'Refreshing' : 'Refresh'}</span>
  </button>
}

export default function App() {
  const simulation = useSimulationClock()
  const dispatch = useAppDispatch()
  const snapshot = useRailSnapshot()
  const railFailed = useRailFailed()
  const pollSeconds = useRailPollSeconds()
  const railEpoch = useRailEpoch()
  const connection = useConnectivity()
  const disruptions = useDisruptions()
  const offline = connection.status === 'offline' || disruptions.backendOffline
  const disconnected = isDisconnected(connection.status) || disruptions.backendOffline
  const failed = disconnected || railFailed || !!snapshot && connection.epoch !== railEpoch
  const backendLabel = { checking: 'Checking backend', connected: 'Backend connected', offline: 'Device offline',
    'backend-unavailable': 'Backend unreachable', 'backend-unconfigured': 'Set backend URL', paused: 'Updates paused' }[connection.status]
  const [motion] = useState(() => new TrainMotion())
  const [smooth, setSmooth] = useDisplayPreference('smooth', () => !preferLightweightMotion(), isBoolean)
  const [lines, setLines] = useDisplayPreference('lines', defaultLines, isLineSelection)
  const visibleLines = useMemo(() => new Set(lines), [lines])
  const [showStations, setShowStations] = useDisplayPreference('stations', true, isBoolean)
  const [showLabels, setShowLabels] = useDisplayPreference('labels', true, isBoolean)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [stationId, setStationId] = useState<string | null>(null)
  const [locateRequest, setLocateRequest] = useState<{ id: string }>()
  const [stopFocus, setStopFocus] = useState<{ point: Point }>()
  const [historyOpen, setHistoryOpen] = useState(false)
  const [ttlOpen, setTTLOpen] = useState(false)
  const [journeyOpen, setJourneyOpen] = useState(false)
  const [busEnabled, setBusEnabled] = useDisplayPreference('bus-enabled', false, isBoolean)
  const [busRoute, setBusRoute] = useDisplayPreference('bus-route', '', isSmallString)
  const [showBusStops, setShowBusStops] = useDisplayPreference('bus-stops', () => busEnabled, isBoolean)
  const [busStopsRouteOnly, setBusStopsRouteOnly] = useDisplayPreference('bus-stop-route-only', () => !!busRoute, isBoolean)
  const [busStop, setBusStop] = useState('')
  const compact = useCompactLayout()
  useKeyboardViewport(compact)
  const [mobileView, setMobileView] = useState<MobileView>('map')
  const [sheetExpanded, setSheetExpanded] = useState(false)
  const [stopMode, setStopMode] = useState<'rail' | 'bus'>('rail')
  const sheetContent = useRef<HTMLDivElement>(null)
  const location = useDeviceLocation()
  const { locate } = location
  const [nearbyRadius, setNearbyRadius] = useDisplayPreference<number>('nearby-radius', 1000, validRadius)
  const [walkingSpeed, setWalkingSpeed] = useDisplayPreference('walk-speed', 4.5, isWalkingSpeedKmh)
  const [walkFactor, setWalkFactor] = useDisplayPreference('walk-factor', defaultWalkFactor, isWalkFactor)
  const [boardingBuffer, setBoardingBuffer] = useDisplayPreference('multimodal-buffer', 5, isTransferBuffer)
  const busCatalog = useBusCatalog(busEnabled || showBusStops || !!location.fix || !!busStop)
  const boardingStops = useMemo<BoardingStop[]>(() => [
    ...railBoardingStops,
    ...Object.entries(busCatalog.data?.stops ?? {}).map(([id, stop]): BoardingStop => ({
      id, name: stop[0], point: [stop[1], stop[2]], mode: 'bus', wheelchair: stop[5],
      routes: stop[3].map(routeId => busCatalog.data?.routes[routeId]?.[0] ?? routeId),
    })),
  ], [busCatalog.data])
  const [nearbyFix, setNearbyFix] = useState<LocationFix>()
  if (shouldRefreshNearby(nearbyFix, location.fix)) setNearbyFix(location.fix)
  const nearby = useMemo(() => {
    if (!nearbyFix) return []
    recordNearbyRecalculation()
    return findNearby(nearbyFix, boardingStops, nearbyRadius)
  }, [nearbyFix, boardingStops, nearbyRadius])
  const selectedBusWalk = useMemo<BoardingWalkEstimate | undefined>(() => {
    const stop = nearby.find(item => item.mode === 'bus' && item.id === busStop)
    if (!stop || !nearbyFix) return undefined
    return { ...estimateWalk(stop.meters, nearbyFix.accuracy, walkingSpeed, walkFactor), bufferMinutes: boardingBuffer }
  }, [boardingBuffer, busStop, nearby, nearbyFix, walkFactor, walkingSpeed])
  const locateDevice = useCallback(() => void locate(true), [locate])
  const refreshRailNow = useCallback(async () => {
    const action = await dispatch(refreshRail())
    if (refreshRail.fulfilled.match(action) && action.payload.snapshot) notePollSuccess('rail')
  }, [dispatch])
  const locateForPlanner = useCallback(() => void locate(), [locate])
  const closeBusStop = useCallback(() => setBusStop(''), [])
  const bus = useBusResource<BusSnapshot>(busEnabled && !simulation.enabled && !disconnected ? '/api/bus' : null, 30_000)
  const busGeometry = useBusResource<BusGeometry>(busEnabled && busRoute && !simulation.enabled && !disconnected ? '/api/bus/routes/' + encodeURIComponent(busRoute) : null, 3_600_000, 60_000)
  const [showAlertOverlay, setShowAlertOverlay] = useDisplayPreference('alert-overlay', false, isBoolean)
  const { snapshot: alerts, unavailable: alertsUnavailable, now: alertTime } = useServiceAlerts()
  const activeAlerts = useMemo(() => alerts?.alerts.filter(alert => alertStatus(alert, alertTime) === 'active') ?? [], [alerts, alertTime])
  const [trainPath, setTrainPath] = useState<TrainPathRequest>()
  const closeSheet = useCallback(() => {
    setMobileView('map')
    setSheetExpanded(false)
    document.getElementById('mobile-view-map')?.focus({ preventScroll: true })
  }, [])
  const selectView = useCallback((view: MobileView) => {
    setMobileView(view)
    setSheetExpanded(false)
    if (view === 'plan') setJourneyOpen(true)
  }, [])
  const selectStation = useCallback((id: string) => {
    setStationId(id)
    setStopMode('rail')
    if (compact) selectView('stops')
  }, [compact, selectView])
  const selectBusStop = useCallback((id: string) => {
    setBusStop(id)
    if (id) {
      setStopMode('bus')
      if (compact) selectView('stops')
    }
  }, [compact, selectView])
  const selectNearbyBoard = useCallback((id: string, mode: 'rail' | 'bus') => {
    if (mode === 'rail') selectStation(id)
    else selectBusStop(id)
  }, [selectStation, selectBusStop])
  const centerNearbyStop = useCallback((point: Point) => {
    setStopFocus({ point })
    if (compact) closeSheet()
  }, [compact, closeSheet])
  const finishStopFocus = useCallback((request: { point: Point }) => {
    setStopFocus(current => current === request ? undefined : current)
  }, [])
  const showRun = useCallback((runId: number) => {
    setTrainPath({ runId })
    if (compact) closeSheet()
  }, [compact, closeSheet])
  const showTrainHistory = useCallback((trainId: string) => {
    setTrainPath({ trainId })
    if (compact) closeSheet()
  }, [compact, closeSheet])
  const closeTrainPath = useCallback(() => setTrainPath(undefined), [])
  const finishLocate = useCallback((request: { id: string }) => {
    setLocateRequest(current => current === request ? undefined : current)
  }, [])
  const selectTrain = useCallback((id: string, opened: boolean) => {
    setSelectedId(current => opened ? id : current === id ? null : current)
  }, [])
  const closeBoard = useCallback(() => setStationId(null), [])
  const locateBoard = useCallback((id: string) => {
    setLocateRequest({ id })
    if (compact) closeSheet()
  }, [compact, closeSheet])
  const plannerLocation = useMemo(() => ({
    nearby, locate: locateForPlanner, locating: location.busy, hasFix: !!location.fix || !!location.lastKnownFix, message: location.message, permissionStatus: location.permissionStatus,
  }), [nearby, locateForPlanner, location.busy, location.fix, location.lastKnownFix, location.message, location.permissionStatus])

  function toggleLine(line: RailLine) {
    setLines(current => current.includes(line) ? current.filter(item => item !== line) : [...current, line])
  }
  useEffect(() => {
    if (compact && sheetContent.current) sheetContent.current.scrollTop = 0
  }, [compact, mobileView, stopMode, stationId, busStop])
  useEffect(() => {
    if (!compact || mobileView === 'map') return
    function escape(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented) closeSheet()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [compact, mobileView, closeSheet])
  useEffect(() => {
    if (disconnected) return
    return subscribePoll('rail', {
      intervalMs: pollSeconds * 1_000,
      run: async signal => {
        const task = dispatch(refreshRail())
        const abortTask = () => task.abort()
        if (signal.aborted) task.abort()
        else signal.addEventListener('abort', abortTask, { once: true })
        const action = await task
        signal.removeEventListener('abort', abortTask)
        if (signal.aborted) throw new Error('Rail refresh aborted')
        if (refreshRail.rejected.match(action)) {
          if ((action as { meta?: { condition?: boolean } }).meta?.condition) return
          throw new Error('Rail feed unavailable')
        }
        if (refreshRail.fulfilled.match(action) && !action.payload.snapshot) throw new Error('Rail feed unavailable')
      },
    })
  }, [dispatch, pollSeconds, disconnected])
  useEffect(() => {
    if (!androidBuild) return
    function back(event: Event) {
      if (mobileView !== 'map' && compact) {
        event.preventDefault()
        closeSheet()
      } else if (trainPath && !document.querySelector('.leaflet-popup')) {
        event.preventDefault()
        closeTrainPath()
      }
    }
    window.addEventListener('trainfinity:android-back', back, true)
    return () => window.removeEventListener('trainfinity:android-back', back, true)
  }, [mobileView, compact, closeSheet, trainPath, closeTrainPath])

  const trains = simulation.enabled ? emptyTrains : snapshot?.trains ?? emptyTrains
  const station = railStations.find(item => item.id === stationId)
  const selectedLine = trains.find(train => train.id === selectedId)?.line
  const stale = !!snapshot && (failed || snapshot.status === 'stale' || snapshot.positionsStale)
  const positionsRefreshedAt = snapshot?.lastSuccessfulPositionRefresh ?? (snapshot?.positionsStale ? undefined : snapshot?.lastSuccessfulRefresh)
  const status = stale ? 'stale' : failed ? 'offline' : snapshot ? 'connected' : 'loading'
  const statusLabel = { stale: 'Showing stale data', offline: disconnected ? 'Live feed paused' : 'MARTA rail feed unavailable', connected: 'Live feed', loading: 'Connecting' }[status]

  return (
    <>
      <header className="topbar">
        <div className="brand"><div className="brand-icon"><TrainFront size={23} /></div>train<span>Finity</span></div>
        <div className="topbar-tools">
          {simulation.enabled && <span className="simulation-mode-badge" role="status">SIMULATION MODE</span>}
          {disconnected && <span className="connection-badge" role="status">{backendLabel}</span>}
          {!androidBuild && <PwaControls placement="header" />}
          <div className="location"><MapPin size={15} /> Atlanta, GA</div>
        </div>
      </header>
      <main>
        <div className="intro">
          <div>
            <h1>Mapfinity</h1>
            <p>Track MARTA rail and buses across Atlanta.</p>
          </div>
          <RailRefreshButton disabled={disconnected || simulation.enabled} onRefresh={refreshRailNow} />
        </div>
        <ErrorBoundary>
        <div className="dashboard">
          <Suspense fallback={<section className="map-panel map-loading" aria-label="Loading transit map" />}>
          <RenderProfiler id="map"><TransitMap trains={trains} selectedId={selectedId} motion={motion} smooth={smooth} connected={status === 'connected'} offline={offline}
            foreground={connection.status !== 'paused'}
            visible={visibleLines} showStations={showStations} showLabels={showLabels} selectedLine={selectedLine}
            overlay={showAlertOverlay ? activeAlerts : undefined} path={trainPath} busEnabled={busEnabled} busCatalog={busCatalog.data}
            showBusStops={showBusStops} busStopsRouteOnly={busStopsRouteOnly}
            bus={bus?.data} busRoute={busRoute} busGeometry={busGeometry?.data} busFailed={!!bus?.failed}
            locateRequest={locateRequest} stopFocus={stopFocus} onStopFocused={finishStopFocus}
            onStationSelect={selectStation} onBusStopSelect={selectBusStop}
            onLocated={finishLocate} onTrainSelect={selectTrain} onHistory={showTrainHistory} onClosePath={closeTrainPath}
            location={location.fix} positionFocus={location.focus} following={location.following} privateMap={location.privateMap}
            locating={location.busy} locationNotice={location.message} onLocateDevice={locateDevice} /></RenderProfiler>
          </Suspense>
          <MobileDock view={mobileView} onSelect={selectView} />
          <RenderProfiler id="watch"><WatchfinityPanel /></RenderProfiler>
          <aside id="transit-sheet" className="transit-sheet" data-view={mobileView} data-expanded={sheetExpanded}
            data-stop-mode={stopMode} aria-label={compact ? undefined : 'Transit feed details'}
            aria-labelledby={compact ? 'transit-sheet-title' : undefined}>
            <MobileSheetHeader view={mobileView} expanded={sheetExpanded} onExpand={setSheetExpanded} onClose={closeSheet} />
            <div className="sheet-content" ref={sheetContent}>
            <label className="mobile-stop-picker" data-panel="stops">Rail station
              <select value={stopMode === 'rail' ? stationId ?? '' : ''} onChange={event => {
                if (event.target.value) selectStation(event.target.value)
                else setStationId(null)
              }}>
                <option value="">Choose a rail station</option>
                {stationOptions.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
              </select>
            </label>
            {station && <div className="sheet-group rail-board-group" data-panel="stops"><Suspense fallback={<p className="panel">Loading departures…</p>}>
              <RenderProfiler id="departures"><DepartureBoard key={station.id} station={station} snapshot={simulation.enabled ? null : snapshot} failed={simulation.enabled ? true : failed} alerts={simulation.enabled ? undefined : alerts}
                onClose={closeBoard} onLocate={locateBoard} onPath={showRun} /></RenderProfiler>
            </Suspense></div>}
            {!(stopMode === 'bus' ? busStop : station) &&
              <p className="panel mobile-stops-empty" data-panel="stops">Choose a station above or select a bus stop on the map.</p>}
            {!busEnabled && !showBusStops && busStop && busCatalog.data && <div className="panel" data-panel="stops">
              <Suspense fallback={<p>Loading bus departures…</p>}>
                <BusStopBoard key={busStop} id={busStop} catalog={busCatalog.data} close={closeBusStop} walk={selectedBusWalk} />
              </Suspense>
            </div>}
            <Suspense fallback={null}>
              <RenderProfiler id="location"><LocationPanel location={location} nearby={nearby} radius={nearbyRadius} setRadius={setNearbyRadius}
                onBoard={selectNearbyBoard} onCenter={centerNearbyStop} busMissing={busCatalog.failed}
                railArrivals={snapshot?.arrivals} railVerified={status === 'connected'}
                walkingSpeed={walkingSpeed} setWalkingSpeed={setWalkingSpeed} walkFactor={walkFactor}
                setWalkFactor={setWalkFactor} boardingBuffer={boardingBuffer} setBoardingBuffer={setBoardingBuffer} /></RenderProfiler>
            </Suspense>
            <section className="panel" data-panel="more">
              <h2><Radio size={17} /> MARTA rail feed</h2>
              <p className="backend-state" role="status">{backendLabel}{connection.latencyMs !== undefined && ` · ${connection.latencyMs} ms`}</p>
              <div className="feed-state" role="status">
                <span className={'status ' + status}><span />{statusLabel}</span>
                <p>{{
                  stale: 'Showing previously reported positions until a fresh feed is received.',
                  offline: 'Train positions are unavailable. The app will retry automatically.',
                  connected: trains.length ? 'Select a marker for train details.' : 'MARTA returned no mappable real-time trains.',
                  loading: 'Waiting for train positions.',
                }[status]}</p>
              </div>
              <dl><dt>Last successful refresh</dt><dd>{positionsRefreshedAt
                ? <time dateTime={positionsRefreshedAt}>{atlantaTime.format(new Date(positionsRefreshedAt))}</time>
                : 'Awaiting data'}</dd></dl>
            </section>
            <section className="panel bus-sheet-panel" data-panel={(busEnabled || showBusStops) && busStop ? 'more stops' : 'more'} aria-label="Busfinity">
              <div className="bus-sheet-controls">
              <h2>Busfinity</h2>
              <label className="bus-toggle"><input type="checkbox" checked={busEnabled}
                onChange={event => setBusEnabled(event.target.checked)} /> Show live buses</label>
              <label className="bus-toggle"><input type="checkbox" checked={showBusStops}
                onChange={event => setShowBusStops(event.target.checked)} /> Show bus stops</label>
              </div>
              {(busEnabled || showBusStops) && <Suspense fallback={<p>Loading Busfinity…</p>}>
                <RenderProfiler id="bus"><BusPanel catalog={busCatalog.data} snapshot={bus?.data} route={busRoute} setRoute={setBusRoute}
                  geometry={busGeometry?.data} stop={busStop} setStop={selectBusStop} failed={!!bus?.failed}
                  catalogFailed={busCatalog.failed} retryCatalog={busCatalog.retry} live={busEnabled && !simulation.enabled}
                  showStops={showBusStops} stopsRouteOnly={busStopsRouteOnly} setStopsRouteOnly={setBusStopsRouteOnly}
                  stopWalk={selectedBusWalk} /></RenderProfiler>
                {busGeometry?.failed && <p role="status">Bus route geometry could not be refreshed.</p>}
              </Suspense>}
            </section>
            <details className="panel history-section" data-panel="plan" open={journeyOpen}
              onToggle={event => setJourneyOpen(event.currentTarget.open)}>
              <summary>LastTrainfinity</summary>
              {journeyOpen && <Suspense fallback={<p>Loading journey planner…</p>}>
                <RenderProfiler id="journeys"><JourneyPanel rail={simulation.enabled || failed ? undefined : snapshot ?? undefined} alerts={simulation.enabled ? undefined : alerts}
                  location={plannerLocation} /></RenderProfiler>
              </Suspense>}
            </details>
            <div className="sheet-group" data-panel="more"><RenderProfiler id="alerts"><AlertsPanel snapshot={alerts} unavailable={alertsUnavailable} now={alertTime} /></RenderProfiler></div>
            {DevelopmentSimulationClock && <details className="panel history-section simulation-section" data-panel="more">
              <summary>Development simulator</summary>
              <Suspense fallback={<p>Loading simulator settings…</p>}><DevelopmentSimulationClock /></Suspense>
            </details>}
            <details className="panel history-section ttl-section" data-panel="more" onToggle={event => setTTLOpen(event.currentTarget.open)}>
              <summary>TTLfinity</summary>
              {ttlOpen && <Suspense fallback={<p>Loading alert lifecycle…</p>}><TTLPanel /></Suspense>}
            </details>
            <details className="panel history-section" data-panel="more" onToggle={event => setHistoryOpen(event.currentTarget.open)}>
              <summary>Historyfinity</summary>
              {historyOpen && (simulation.enabled
                ? <p role="status"><strong>Historyfinity unavailable in simulation mode.</strong> Simulated events are never recorded.</p>
                : <Suspense fallback={<p>Loading history…</p>}><HistoryPanel onPath={showRun} /></Suspense>)}
            </details>
            <details className="panel history-section" data-panel="more">
              <summary>Coveragefinity</summary>
              <Suspense fallback={<p>Loading coverage report…</p>}><CoverageDashboard /></Suspense>
            </details>
            <details className="panel history-section" data-panel="more">
              <summary>Delayfinity</summary>
              <Suspense fallback={<p>Loading delay report…</p>}><DelayDashboard /></Suspense>
            </details>
            <details className="panel history-section" data-panel="more">
              <summary>Cancellationfinity</summary>
              <Suspense fallback={<p>Loading cancellation report…</p>}><CancellationDashboard /></Suspense>
            </details>
            <details className="panel history-section" data-panel="more">
              <summary>Promotionfinity</summary>
              {simulation.enabled
                ? <p role="status"><strong>Promotionfinity unavailable in simulation mode.</strong> Simulated events are never recorded.</p>
                : <Suspense fallback={<p>Loading promotion report…</p>}><PromotionDashboard /></Suspense>}
            </details>
            <details className="panel history-section" data-panel="more">
              <summary>Predictionfinity</summary>
              {simulation.enabled
                ? <p role="status"><strong>Predictionfinity unavailable in simulation mode.</strong> Simulated events are never recorded.</p>
                : <Suspense fallback={<p>Loading prediction report…</p>}><PredictionDashboard /></Suspense>}
            <details className="panel history-section" data-panel="more">
              <summary>Intelligence Dashboard</summary>
              <Suspense fallback={<p>Loading intelligence dashboard�</p>}><IntelligenceDashboard /></Suspense>
            </details>
            </details>
            {PollfinityDiagnosticsPanel && <Suspense fallback={null}><PollfinityDiagnosticsPanel /></Suspense>}
            <section className="panel" data-panel="more">
              <fieldset className="motion-settings">
                <legend>Motionfinity</legend>
                <label><input type="radio" name="motion" checked={smooth} onChange={() => setSmooth(true)} /> Smooth movement</label>
                <label><input type="radio" name="motion" checked={!smooth} onChange={() => setSmooth(false)} /> Raw reported positions</label>
              </fieldset>
              {smooth && <p className="motion-key">Hollow vehicle markers show estimated movement between reports.</p>}
            </section>
            <section className="panel legend" data-panel="more">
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
            {androidBuild ? <AndroidBackendPanel /> : <PwaControls placement="settings" />}
            </div>
            </aside>
            </div>
            </ErrorBoundary>
        </main>
    </>
  )
}
