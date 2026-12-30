import { backIntelligence, intelligenceReturnView, leaveIntelligence, openIntelligence, useIntelligenceLocation } from './history/intelligenceLocation.ts'
import { PanelActivity } from './panelActivity.ts'
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ErrorBoundary from './ErrorBoundary.tsx'
import { AlertTriangle, MapPin, Monitor, Moon, Radio, RefreshCw, Sun, TrainFront } from 'lucide-react'
import { alertStatus } from '../shared/alerts.ts'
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
import { atlantaClock } from './format.ts'
import { recordNearbyRecalculation, useDeviceLocation } from './useDeviceLocation.ts'
import { findNearby, nearbyRadii, shouldRefreshNearby } from './location.ts'
import type { BoardingStop, LocationFix, Point } from './location.ts'
import type { MobileView } from './MobileWorkspace.tsx'
import { isBoolean, isSmallString, isTransferBuffer, preferLightweightMotion, useCompactLayout, useDisplayPreference, useKeyboardViewport, useTheme } from './useDisplayPreferences.ts'
import { defaultWalkFactor, estimateWalk, isWalkFactor, isWalkingSpeedKmh } from './walking.ts'
import type { BoardingWalkEstimate } from './walking.ts'
import { ToastContainer } from './Toast.tsx'
import './App.css'
import { useSimulationClock } from './simulation.ts'
import RenderProfiler from './RenderProfiler.tsx'
import { WatchfinityPanel } from './journeys/WatchfinityPanel.tsx'
declare const __SIMULATION_AVAILABLE__: boolean

const emptyTrains: Train[] = []
const defaultLines = railLines.map(line => line.code)
const stationOptions = [...railStations].sort((first, second) => first.name.localeCompare(second.name))
const isLineSelection = (value: unknown): value is RailLine[] =>
  Array.isArray(value) && value.length <= defaultLines.length && value.every(line => defaultLines.includes(line))
const DepartureBoard = lazy(() => import('./DepartureBoard.tsx'))
const IntelligenceDashboard = lazy(() => import('./history/IntelligenceDashboard.tsx'))

const YourWayBack = lazy(() => import('./journeys/YourWayBack.tsx'))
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
  const [theme, setTheme] = useTheme()
  const [smooth, setSmooth] = useDisplayPreference('smooth', () => !preferLightweightMotion(), isBoolean)
  const [lines, setLines] = useDisplayPreference('lines', defaultLines, isLineSelection)
  const visibleLines = useMemo(() => new Set(lines), [lines])
  const [showStations, setShowStations] = useDisplayPreference('stations', true, isBoolean)
  const [showLabels, setShowLabels] = useDisplayPreference('labels', true, isBoolean)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [stationId, setStationId] = useState<string | null>(null)
  const [locateRequest, setLocateRequest] = useState<{ id: string }>()
  const [stopFocus, setStopFocus] = useState<{ point: Point }>()
  const intelligenceLocation = useIntelligenceLocation()
  const [intelligenceOpen, setIntelligenceOpen] = useState(intelligenceLocation.matched)
  const [intelligenceLoaded, setIntelligenceLoaded] = useState(intelligenceLocation.matched)

  const [yourWayBackOpen, setYourWayBackOpen] = useState(false)
  const [busEnabled, setBusEnabled] = useDisplayPreference('bus-enabled', false, isBoolean)
  const [busRoute, setBusRoute] = useDisplayPreference('bus-route', '', isSmallString)
  const [showBusStops, setShowBusStops] = useDisplayPreference('bus-stops', () => busEnabled, isBoolean)
  const [busStopsRouteOnly, setBusStopsRouteOnly] = useDisplayPreference('bus-stop-route-only', () => !!busRoute, isBoolean)
  const [busStop, setBusStop] = useState('')
  const compact = useCompactLayout()
  useKeyboardViewport(compact)
  const [mobileView, setMobileView] = useState<MobileView>(intelligenceLocation.matched ? 'more' : 'map')
  const [sheetExpanded, setSheetExpanded] = useState(intelligenceLocation.matched)
  const [stopMode, setStopMode] = useState<'rail' | 'bus'>('rail')
  const planVisible = !compact || mobileView === 'plan'
  const moreVisible = !compact || mobileView === 'more'
  const railBoardVisible = !compact || mobileView === 'stops' && stopMode === 'rail'
  const busBoardVisible = !compact || mobileView === 'stops' && stopMode === 'bus'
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

  const closeBusStop = useCallback(() => setBusStop(''), [])
  const bus = useBusResource<BusSnapshot>(busEnabled && !simulation.enabled && !disconnected ? '/api/bus' : null, 30_000)
  const busGeometry = useBusResource<BusGeometry>(busEnabled && busRoute && !simulation.enabled && !disconnected ? '/api/bus/routes/' + encodeURIComponent(busRoute) : null, 3_600_000, 60_000)
  const [showAlertOverlay, setShowAlertOverlay] = useDisplayPreference('alert-overlay', false, isBoolean)
  const { snapshot: alerts, now: alertTime } = useServiceAlerts()
  const activeAlerts = useMemo(() => alerts?.alerts.filter(alert => alertStatus(alert, alertTime) === 'active') ?? [], [alerts, alertTime])
  const [trainPath, setTrainPath] = useState<TrainPathRequest>()
  const closeSheet = useCallback(() => {
    setIntelligenceOpen(false)
    leaveIntelligence()
    setMobileView('map')
    setSheetExpanded(false)
    document.getElementById('mobile-view-map')?.focus({ preventScroll: true })
  }, [])
  const selectView = useCallback((view: MobileView) => {
    if (view !== 'more') { setIntelligenceOpen(false); leaveIntelligence(view) }
    setMobileView(view)
    setSheetExpanded(false)
    if (view === 'plan') setYourWayBackOpen(true)
  }, [])
  const intelligenceNavigationKey = `${intelligenceLocation.matched ? intelligenceLocation.page : 'outside'}:${compact}`
  const [previousIntelligenceNavigation, setPreviousIntelligenceNavigation] = useState(intelligenceNavigationKey)
  // URL changes select the workspace before committing effects for the previous view.
  if (previousIntelligenceNavigation !== intelligenceNavigationKey) {
    setPreviousIntelligenceNavigation(intelligenceNavigationKey)
    if (intelligenceLocation.matched) {
      setIntelligenceLoaded(true)
      setIntelligenceOpen(true)
      if (compact) { setMobileView('more'); setSheetExpanded(true) }
    } else if (!previousIntelligenceNavigation.startsWith('outside:')) {
      setIntelligenceOpen(false)
      setMobileView(intelligenceReturnView())
      setSheetExpanded(false)
    }
  }
  const closeIntelligence = useCallback(() => {
    setIntelligenceOpen(false)
    leaveIntelligence()
    if (compact) closeSheet()
    else requestAnimationFrame(() => document.querySelector<HTMLElement>('#intelligence-workspace > summary')?.focus())
  }, [compact, closeSheet])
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
    setIntelligenceOpen(false)
    leaveIntelligence()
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
        if (!intelligenceOpen || !backIntelligence()) closeSheet()
      } else if (trainPath && !document.querySelector('.leaflet-popup')) {
        event.preventDefault()
        closeTrainPath()
      }
    }
    window.addEventListener('trainfinity:android-back', back, true)
    return () => window.removeEventListener('trainfinity:android-back', back, true)
  }, [mobileView, compact, closeSheet, trainPath, closeTrainPath, intelligenceOpen])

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
          <label className="theme-control" title="Appearance">
            {theme === 'light' ? <Sun size={15} aria-hidden="true" />
              : theme === 'dark' ? <Moon size={15} aria-hidden="true" />
                : <Monitor size={15} aria-hidden="true" />}
            <span className="visually-hidden">Theme</span>
            <select value={theme} onChange={event => setTheme(event.target.value as 'system' | 'light' | 'dark')} aria-label="Theme">
              <option value="system">System</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </label>
          <div className="location"><MapPin size={15} /> Atlanta, GA</div>
        </div>
      </header>
      <main>
        <div className="intro">
          <div>
            <h1>{intelligenceOpen && moreVisible ? 'Intelligence' : 'Live map'}</h1>
            <p>{intelligenceOpen && moreVisible ? 'Explore MARTA service performance and retained history.' : 'Track MARTA rail and buses across Atlanta.'}</p>
          </div>
          <RailRefreshButton disabled={disconnected || simulation.enabled || intelligenceOpen && moreVisible} onRefresh={refreshRailNow} />
        </div>
        <ErrorBoundary>
        <div className="dashboard" data-intelligence={intelligenceOpen && moreVisible}>
          <Suspense fallback={<section className="map-panel map-loading" aria-label="Loading transit map" />}>
          <RenderProfiler id="map"><TransitMap trains={trains} selectedId={selectedId} motion={motion} smooth={smooth} connected={status === 'connected'} offline={offline}
            foreground={connection.status !== 'paused' && !(intelligenceOpen && !compact)}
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
            <MobileSheetHeader titleOverride={intelligenceOpen && moreVisible ? 'Intelligence' : undefined} view={mobileView} expanded={sheetExpanded} onExpand={setSheetExpanded} onClose={closeSheet} />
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
              <PanelActivity.Provider value={railBoardVisible}><RenderProfiler id="departures"><DepartureBoard key={station.id} station={station} snapshot={simulation.enabled ? null : snapshot} failed={simulation.enabled ? true : failed} alerts={simulation.enabled ? undefined : alerts}
                onClose={closeBoard} onLocate={locateBoard} onPath={showRun} /></RenderProfiler></PanelActivity.Provider>
            </Suspense></div>}
            {!(stopMode === 'bus' ? busStop : station) &&
              <p className="panel mobile-stops-empty" data-panel="stops">Choose a station above or select a bus stop on the map.</p>}
            {!busEnabled && !showBusStops && busStop && busCatalog.data && <div className="panel" data-panel="stops">
              <Suspense fallback={<p>Loading bus departures…</p>}>
                <PanelActivity.Provider value={busBoardVisible}><BusStopBoard key={busStop} id={busStop} catalog={busCatalog.data} close={closeBusStop} walk={selectedBusWalk} /></PanelActivity.Provider>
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
                ? <time dateTime={positionsRefreshedAt}>{atlantaClock.format(new Date(positionsRefreshedAt))}</time>
                : 'Awaiting data'}</dd></dl>
            </section>
            <section className="panel bus-sheet-panel" data-panel={(busEnabled || showBusStops) && busStop ? 'more stops' : 'more'} aria-label="Buses">
              <div className="bus-sheet-controls">
              <h2>Buses</h2>
              <label className="bus-toggle"><input type="checkbox" checked={busEnabled}
                onChange={event => setBusEnabled(event.target.checked)} /> Show live buses</label>
              <label className="bus-toggle"><input type="checkbox" checked={showBusStops}
                onChange={event => setShowBusStops(event.target.checked)} /> Show bus stops</label>
              </div>
              {(busEnabled || showBusStops) && <Suspense fallback={<p>Loading Buses…</p>}>
                <PanelActivity.Provider value={busBoardVisible}><RenderProfiler id="bus"><BusPanel catalog={busCatalog.data} snapshot={bus?.data} route={busRoute} setRoute={setBusRoute}
                  geometry={busGeometry?.data} stop={busStop} setStop={selectBusStop} failed={!!bus?.failed}
                  catalogFailed={busCatalog.failed} retryCatalog={busCatalog.retry} live={busEnabled && !simulation.enabled}
                  showStops={showBusStops} stopsRouteOnly={busStopsRouteOnly} setStopsRouteOnly={setBusStopsRouteOnly}
                  stopWalk={selectedBusWalk} /></RenderProfiler></PanelActivity.Provider>
                {busGeometry?.failed && <p role="status">Bus route geometry could not be refreshed.</p>}
              </Suspense>}
            </section>

            <details className="panel history-section" data-panel="plan" open={yourWayBackOpen}
              onToggle={event => setYourWayBackOpen(event.currentTarget.open)}>
              <summary>Journey planner</summary>
              {yourWayBackOpen && <Suspense fallback={<p>Loading return journey…</p>}>
                <PanelActivity.Provider value={planVisible}><RenderProfiler id="your-way-back"><YourWayBack /></RenderProfiler></PanelActivity.Provider>
              </Suspense>}
            </details>
            {DevelopmentSimulationClock && <details className="panel history-section simulation-section" data-panel="more">
              <summary>Development simulator</summary>
              <Suspense fallback={<p>Loading simulator settings…</p>}><DevelopmentSimulationClock /></Suspense>
            </details>}
            <details id="intelligence-workspace" className="panel history-section" data-panel="more" open={intelligenceOpen} onToggle={event => {
              if (event.target !== event.currentTarget) return
              const open = event.currentTarget.open
              setIntelligenceOpen(open)
              if (open) {
                setIntelligenceLoaded(true)
                if (!intelligenceLocation.matched) openIntelligence()
              } else leaveIntelligence()
            }}>
              <summary>Intelligence Dashboard</summary>
              {intelligenceLoaded && <Suspense fallback={<p>Loading intelligence dashboard…</p>}>
                <IntelligenceDashboard active={intelligenceOpen && moreVisible} onPath={showRun} simulation={simulation.enabled} onExit={closeIntelligence} /></Suspense>}
            </details>
            {PollfinityDiagnosticsPanel && <Suspense fallback={null}><PollfinityDiagnosticsPanel /></Suspense>}
            <section className="panel" data-panel="more">
              <fieldset className="motion-settings">
                <legend>Vehicle animation</legend>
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
            <ToastContainer />
        </main>
    </>
  )
}
