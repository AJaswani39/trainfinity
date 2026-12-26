import type { BusBoard, BusCatalog, BusGeometry, BusSnapshot } from '../shared/bus.ts'
import { useBusResource } from './useBus.ts'
import { isSmallString, useDisplayPreference } from './useDisplayPreferences.ts'
import { classifyDeparture, reachabilityClassNames } from './walking.ts'
import type { BoardingWalkEstimate } from './walking.ts'
import { memo, useEffect, useMemo, useState } from 'react'
import { useSimulationClock } from './simulation.ts'
import { atlantaTime } from './format.ts'
import { useNowTick } from './useNow.ts'
import { useDisruptions } from './store.ts'
import { saveBusCancellations, getBusCancellations, syncBusCancellations } from './persistence.ts'

const routesCollator = new Intl.Collator('en', { numeric: true })

export function StopBoard({ id, catalog, close, walk }: { id: string; catalog: BusCatalog; close: () => void; walk?: BoardingWalkEstimate }) {
  const simulation = useSimulationClock()
  const disruptions = useDisruptions()
  const board = useBusResource<BusBoard>(
    '/api/bus/stops/' + encodeURIComponent(id)
      + (simulation.enabled ? '?' + new URLSearchParams({
        simulation: '1', now: String(simulation.now),
        disruptionState: JSON.stringify(disruptions),
      }).toString() : ''), 30_000)
  const now = useNowTick(1_000)
  const stop = catalog.stops[id]

  const alerts = board?.data?.alerts ?? []
  const baseDepartures = board?.data?.departures.filter(row => row.expected >= now) ?? []
  const departures = useMemo(() => baseDepartures.map(dep => {
    const match = alerts.find(alert => {
      if (alert.routes.length && !alert.routes.includes(dep.route)) return false
      if (alert.stops.length && !alert.stops.includes(id)) return false
      const start = alert.startsAt ?? 0
      const end = alert.endsAt ?? Infinity
      return dep.expected >= start && dep.expected <= end
    })
    return { ...dep, alertMatch: match ?? undefined }
  }), [baseDepartures, alerts, id])

  useEffect(() => {
    const cancellations = departures.filter(row => row.status || row.alertMatch).map(row => ({
      id: row.id,
      route: row.route,
      stopId: id,
      scheduled: row.scheduled,
      expected: row.expected,
      status: (row.status ?? 'alert-affected') as 'canceled' | 'skipped' | 'alert-affected',
      alertText: row.alertMatch?.text,
      savedAt: Date.now(),
    }))
    if (cancellations.length) {
      void saveBusCancellations(cancellations)
      void syncBusCancellations()
    }
  }, [departures, id])

  if (!stop) return null
  return <section aria-label="Bus departures" className="bus-board">
    <div className="bus-board-heading"><h3>{stop[0]}</h3><button type="button" onClick={close}>Close board</button></div>
    {walk && <p role="status">Est. walk ~{Math.ceil(walk.durationMs / 60_000)} min · arrive ~{atlantaTime.format(now + walk.durationMs)}
      {' '}· incl. {walk.bufferMinutes} min boarding buffer. Estimate only — not a guarantee of reaching a departure.</p>}
    {board?.failed ? <p role="status">Refresh failed. {board.data && 'Showing the last board.'}</p>
      : !board && <p role="status">Loading bus departures…</p>}
    {board?.data && <>
      <p>{board.failed ? 'The board may contain stale predictions and previously reported disruptions.'
        : board.data.predictions.fresh
          ? 'Trip-update feed refreshed at ' + (board.data.predictions.at ? atlantaTime.format(board.data.predictions.at) : 'an unknown time') + '.'
          : 'Live predictions unavailable. Published times are shown where available.'}</p>
      {!board.data.covered && <p>Published schedules do not cover this service day.</p>}
      {board.data.covered && !departures.length && <p>No departures listed in the next two hours.</p>}
      {!!board.data.alerts.length && <details><summary>Official notices ({board.data.alerts.length})</summary>
        <ul>{board.data.alerts.map(alert => <li key={alert.id}><a href={alert.url} target="_blank" rel="noreferrer">{alert.text}</a></li>)}</ul>
      </details>}
      <ul className="bus-departures">{departures.map(row => {
        const reachability = !walk || row.status ? undefined : board.failed ? 'Unverified' as const
          : classifyDeparture(walk.durationMs, walk.bufferMinutes * 60_000, now, row.expected)
        const alertAffected = row.alertMatch && !row.status
        return <li key={row.id} className={alertAffected ? 'bus-departure alert-affected' : 'bus-departure'}>
        <strong>{row.status || alertAffected ? (
          <>
            {row.route} · {row.destination || 'Destination unavailable'}
          </>
        ) : (
          row.route + ' · ' + (row.destination || 'Destination unavailable')
        )}</strong>
        <span>{row.status ? (row.status === 'canceled' ? 'CANCELLED' : 'SKIPPED STOP') + (board.failed ? ' · Unverified' : '')
          : alertAffected ? 'AFFECTED · ' + row.alertMatch?.text
          : atlantaTime.format(row.expected) + ' · ' + (row.basis === 'prediction' ? (board.failed ? 'Stale prediction' : 'Predicted')
            : row.basis === 'delay estimate' ? (board.failed ? 'Stale delay estimate' : 'Delay estimate') : 'Scheduled')
            + (board.failed && row.basis !== 'scheduled' ? '' : ' · ' + Math.ceil((row.expected - now) / 60_000) + ' min')}</span>
        {(row.status || alertAffected || row.basis !== 'scheduled') && <span>Published {atlantaTime.format(row.scheduled)}</span>}
        {row.alertMatch && <span className="bus-alert-hint">· {row.alertMatch.text}</span>}
        {reachability && <span className={reachabilityClassNames[reachability]}>{reachability}</span>}
        </li>
      })}</ul>
    </>}
  </section>
}

export default memo(function BusPanel({ catalog, snapshot, route, setRoute, geometry, stop, setStop, failed, catalogFailed, retryCatalog,
  live, showStops, stopsRouteOnly, setStopsRouteOnly, stopWalk }: {
  catalog?: BusCatalog; snapshot?: BusSnapshot; route: string; setRoute: (id: string) => void;
  geometry?: BusGeometry; stop: string; setStop: (id: string) => void; failed: boolean;
  catalogFailed: boolean; retryCatalog: () => void; live: boolean; showStops: boolean;
  stopsRouteOnly: boolean; setStopsRouteOnly: (value: boolean) => void; stopWalk?: BoardingWalkEstimate
}) {
  useSimulationClock()
  const [confirmedCancellations, setConfirmedCancellations] = useState<number>(0)
  useEffect(() => {
    void getBusCancellations().then(c => setConfirmedCancellations(c.length))
  }, [])
  const [search, setSearch] = useDisplayPreference('bus-search', '', isSmallString)
  const now = useNowTick(30_000)
  const query = search.trim().toLowerCase()
  const routes = useMemo(() => Object.entries(catalog?.routes ?? {}).sort((a, b) => routesCollator.compare(a[1][0], b[1][0])), [catalog])
  const available = useMemo(() => routes.filter(([id, [number, name]]) => id === route ||
    !query || number.toLowerCase().includes(query) || name.toLowerCase().includes(query)), [routes, route, query])
  const mapBuses = snapshot?.vehicles.filter(vehicle => !route || vehicle.routeId === route).length
  const notices = useMemo(() => snapshot?.alerts.filter(alert => (!route || !alert.routes.length || alert.routes.includes(route))
    && (alert.endsAt ?? Infinity) > now) ?? [], [snapshot, route, now])
  const busCancellations = useMemo(() => {
    if (!snapshot) return 0
    return snapshot.alerts.filter(alert => {
      const text = (alert.text || '').toLowerCase()
      return text.includes('cancel') || text.includes('suspend') || text.includes('reroute')
        || text.includes('divert') || text.includes('no service')
    }).length
  }, [snapshot])
  const geometryStops = useMemo(() => geometry && catalog ? [...geometry.stops].sort((a, b) => (catalog.stops[a]?.[0] ?? '').localeCompare(catalog.stops[b]?.[0] ?? '')) : [], [geometry, catalog])
  return <div className="bus-panel">
    <div className="bus-panel-controls">
    {live && <p role="status">
      {snapshot?.positions.at ? <>{snapshot.positions.fresh && !failed ? 'Vehicle feed current' : 'Vehicle feed stale'} · {mapBuses} reported
        <br />Last feed update {atlantaTime.format(snapshot.positions.at)}</>
        : failed || snapshot ? 'Vehicle positions unavailable.' : 'Loading bus positions…'}
      {busCancellations > 0 && <span className="bus-cancellation-count"> · {busCancellations} service disruption(s)</span>}
      {confirmedCancellations > 0 && <span className="bus-confirmed-cancellations"> · {confirmedCancellations} confirmed cancellation(s)</span>}
    </p>}
    {catalogFailed && <p>Bus routes and stops unavailable. <button type="button" onClick={retryCatalog}>Retry</button></p>}
    <div className="journey-controls">
      <label>Search bus routes<input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Route number or name" /></label>
      <label>Bus route<select value={route} onChange={event => { setRoute(event.target.value); setStop('') }}>
        <option value="">All routes</option>{available.map(([id, [number, name]]) => <option key={id} value={id}>{number} · {name}</option>)}
      </select></label>
      {showStops && <>
        <label className="bus-toggle"><input type="checkbox" checked={stopsRouteOnly} disabled={!route}
          onChange={event => setStopsRouteOnly(event.target.checked)} /> Stops on selected route only</label>
        {stopsRouteOnly && !route && <p>Select a bus route to limit stops to that route.</p>}
      </>}
      {route && geometry && catalog && <label>Bus stop on route<select value={stop} onChange={event => setStop(event.target.value)}>
        <option value="">Choose a stop</option>{geometryStops
          .map(id => <option key={id} value={id}>{catalog.stops[id]?.[0] ?? id}</option>)}
      </select></label>}
    </div>
    {catalog && !available.length && <p>No routes match that search.</p>}
    {live && snapshot && <details className="bus-notices">
      <summary>MARTA bus service alerts ({notices.length})</summary>
      {(failed || !snapshot.websiteAlerts.fresh || !snapshot.gtfsAlerts.fresh) && <p>Some alert sources could not be refreshed.</p>}
      {!notices.length && snapshot.websiteAlerts.fresh && snapshot.gtfsAlerts.fresh && !failed &&
        <p>No matching notices in the latest feeds.</p>}
      <ul>{notices.map((alert, i) => <li key={alert.id + '-' + i}><a href={alert.url} target="_blank" rel="noreferrer">{alert.text}</a></li>)}</ul>
      <a href="https://itsmarta.com/bus-reroutes.aspx" target="_blank" rel="noreferrer">MARTA bus reroutes and delays</a>
    </details>}
    </div>
    {stop && catalog && <StopBoard key={stop} id={stop} catalog={catalog} close={() => setStop('')} walk={stopWalk} />}
  </div>
})
