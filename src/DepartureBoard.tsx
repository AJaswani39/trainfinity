import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import { Crosshair, X } from 'lucide-react'
import { atlantaZone } from '../shared/atlantaTime.ts'
import { directionNames, stationKey } from '../shared/stationNames.ts'
import { isBoolean, isSmallString, useDisplayPreference } from './useDisplayPreferences.ts'
import type { RailSnapshot } from '../shared/rail.ts'
import { alertStatus, exactAlertCall, warnsAt } from '../shared/alerts.ts'
import type { AlertSnapshot } from '../shared/alerts.ts'
import { AlertDetails } from './AlertsPanel.tsx'
import scheduleUrl from './data/martaSchedule.json?url'
import { departureHorizonMs, locateDeparture, reconcileDepartures, scheduledDepartures } from './departures.ts'
import type { Departure, RailSchedule } from './departures.ts'
import { lineColors, railLines } from './railNetwork.ts'
import type { RailStation } from './railNetwork.ts'

const clock = new Intl.DateTimeFormat('en-US', {
  timeZone: atlantaZone, hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
})
const timestamp = new Intl.DateTimeFormat('en-US', {
  timeZone: atlantaZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  second: '2-digit', timeZoneName: 'short',
})
const predictionFreshnessMs = 120_000
const HistoryPanel = lazy(() => import('./HistoryPanel.tsx'))
let scheduleRequest: Promise<RailSchedule> | undefined

function loadSchedule() {
  scheduleRequest ??= fetch(scheduleUrl).then(response => {
    if (!response.ok) throw new Error('Static schedule is unavailable')
    return response.json() as Promise<RailSchedule>
  }).catch((error: unknown) => {
    scheduleRequest = undefined
    throw error
  })
  return scheduleRequest
}

function countdown(ms: number) {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
}

function BoardTime({ label, time }: { label: string; time: number }) {
  return <span>{label} <time dateTime={new Date(time).toISOString()}>{clock.format(time)}</time></span>
}

interface BoardProps {
  station: RailStation
  snapshot: RailSnapshot | null
  failed: boolean
  alerts?: AlertSnapshot
  onClose: () => void
  onLocate: (trainId: string) => void
  onPath: (runId: number) => void
}

export default function DepartureBoard({ station, snapshot, failed, alerts, onClose, onLocate, onPath }: BoardProps) {
  const [schedule, setSchedule] = useState<RailSchedule | null>(null)
  const [scheduleFailed, setScheduleFailed] = useState(false)
  const [lineFilter, setLineFilter] = useDisplayPreference('departure-line/' + station.id, '', isSmallString)
  const [history, setHistory] = useDisplayPreference('departure-history/' + station.id, false, isBoolean)
  const [now, setNow] = useState(Date.now)
  const feedStale = failed || snapshot?.status === 'stale'

  useEffect(() => {
    let mounted = true
    void loadSchedule().then(data => { if (mounted) setSchedule(data) }, () => { if (mounted) setScheduleFailed(true) })
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => {
      mounted = false
      window.clearInterval(timer)
    }
  }, [])

  const minute = Math.floor(now / 60_000) * 60_000
  const arrivals = snapshot?.arrivals
  const stationName = stationKey(station.name)
  const stationAlerts = alerts?.alerts.filter(alert => alertStatus(alert, now) !== 'expired' && warnsAt(alert, stationName)) ?? []
  const departures = useMemo(() => {
    const key = stationKey(station.name)
    const stationArrivals = arrivals?.filter(row => row.station === key && stationKey(row.destination) !== key
      && Math.abs(row.arrivalAt - minute) <= departureHorizonMs + 60 * 60_000) ?? []
    return reconcileDepartures(schedule ? scheduledDepartures(schedule, station.id, minute) : [], stationArrivals)
  }, [schedule, arrivals, station, minute])

  const groups = new Map<string, Departure[]>()
  for (const row of departures) {
    if ((lineFilter && row.line !== lineFilter) || row.when <= now - 1000 || row.when > now + departureHorizonMs) continue
    const group = groups.get(row.direction) ?? []
    group.push(row)
    groups.set(row.direction, group)
  }

  return (
    <section className="panel departure-board" aria-labelledby="departure-title">
      <div className="departure-heading">
        <div><h2 id="departure-title">Departures</h2><p>{station.name}</p></div>
        <button type="button" className="board-button" aria-label="Close departure board" onClick={onClose}><X size={18} /></button>
      </div>
      <div role="group" aria-label="Departure board view" className="departure-tabs">
        <button type="button" className="board-button" aria-pressed={!history} onClick={() => setHistory(false)}>Upcoming</button>
        <button type="button" className="board-button" aria-pressed={history} onClick={() => setHistory(true)}>History</button>
      </div>
      {history && <Suspense fallback={<p>Loading station history…</p>}>
        <HistoryPanel station={station.name} onPath={onPath} />
      </Suspense>}
      <div hidden={history}>
      <label className="departure-filter">Rail line
        <select value={lineFilter} onChange={event => setLineFilter(event.target.value)}>
          <option value="">All lines</option>
          {railLines.filter(line => station.lines.includes(line.code) || departures.some(row => row.line === line.code))
            .map(line => <option value={line.code} key={line.code}>{line.name} Line</option>)}
        </select>
      </label>
      <p className="departure-feed" role="status">
        {feedStale ? (snapshot ? 'Live feed stale. Times may change.' : 'Live feed unavailable.')
          : snapshot ? 'Live feed connected' : 'Waiting for live feed'}
      </p>
      {stationAlerts.some(alert => alertStatus(alert, now) === 'active') && <div className="board-alerts">
        <strong>MARTA service alerts at this station</strong>
        {stationAlerts.filter(alert => alertStatus(alert, now) === 'active').map(alert =>
          <AlertDetails key={alert.id} alert={alert} fresh={alerts?.sources[alert.source].fresh} />)}
      </div>}
      <div className="departure-groups">
        {groups.size === 0 && <p>{!schedule && !scheduleFailed ? 'Loading scheduled times…' : 'No upcoming times available in the next two hours.'}</p>}
        {scheduleFailed && <p>Static schedule unavailable.</p>}
        {[...groups].map(([direction, rows]) => (
          <section key={direction}>
            <h3>{directionNames[direction] ?? direction}</h3>
            <ul>
              {rows.map(row => {
                const pred = row.prediction
                const stale = !!pred && (feedStale || now - pred.observedAt > predictionFreshnessMs)
                const expired = row.when <= now
                const effects = stationAlerts.filter(alert => warnsAt(alert, stationName, row.line)).flatMap(alert => {
                  const call = exactAlertCall(alert, stationName, row, stationKey)
                  const appliesAt = call?.scheduledDeparture ?? row.when
                  if (alertStatus(alert, appliesAt) !== 'active' || (!call && alert.calls.length > 0)) return []
                  return [{ alert, confirmed: alerts?.sources[alert.source].fresh ? call?.kind : undefined }]
                })
                const cancelled = effects.some(effect => effect.confirmed === 'cancellation')
                const skipped = effects.some(effect => effect.confirmed === 'skipped stop')
                const train = !cancelled && !skipped && !expired && !stale && snapshot && !snapshot.positionsStale
                  ? locateDeparture(row, snapshot.trains) : null
                const delay = pred?.delaySeconds
                return (
                  <li key={row.id} className={'departure-row' + (expired ? ' departure-expired' : '') + (cancelled ? ' departure-cancelled' : '')}>
                    <div>
                      <div className="departure-summary">
                        <span><span className="line-dot" style={{ background: lineColors.get(row.line) ?? '#c3cbd9' }} />{row.line} Line</span>
                        {cancelled || skipped ? <strong className="alert-badge">{cancelled ? 'CANCELLED' : 'SKIPPED STOP'}</strong>
                          : <strong className="departure-countdown" aria-label={expired ? 'Prediction or schedule time elapsed' : 'Minutes and seconds until listed time'}>{expired ? 'Elapsed' : countdown(row.when - now)}</strong>}
                      </div>
                      {effects.length > 0 && <div className="row-alerts">
                        <span>{(cancelled || skipped) && pred && !stale ? 'Live prediction conflicts with this alert.'
                          : cancelled || skipped ? 'Confirmed by MARTA.' : 'Service disruption notice.'}</span>
                        {effects.map(({ alert }) => <AlertDetails key={alert.id} alert={alert} fresh={alerts?.sources[alert.source].fresh} />)}
                      </div>}
                      <strong className="departure-destination">{row.destination}</strong>
                      <div className="departure-times">
                        {pred && <BoardTime label={stale ? 'Stale predicted arrival' : 'Live predicted arrival'} time={pred.arrivalAt} />}
                        {row.scheduledDeparture !== undefined
                          ? <BoardTime label="Scheduled departure" time={row.scheduledDeparture} />
                          : row.scheduledArrival !== undefined && <BoardTime label="Scheduled arrival" time={row.scheduledArrival} />}
                        {delay !== undefined && delay !== 0 && <span>MARTA reports {Math.abs(delay)} s {delay > 0 ? 'late' : 'early'}</span>}
                      </div>
                      {train && <button type="button" className="board-button locate-train" onClick={() => onLocate(train)}><Crosshair size={13} /> Locate train {train}</button>}
                    </div>
                  </li>
                )
              })}
            </ul>
          </section>
        ))}
      </div>
      <dl><dt>Last successful data refresh</dt><dd>{snapshot
        ? <time dateTime={snapshot.lastSuccessfulRefresh}>{timestamp.format(new Date(snapshot.lastSuccessfulRefresh))}</time>
        : 'Awaiting live data'}</dd></dl>
      </div>
    </section>
  )
}
