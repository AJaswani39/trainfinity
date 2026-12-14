import { useEffect, useState } from 'react'
import { assessWatchState, nextWatchedDeparture } from './watchfinity.ts'
import { stopWatching, useAppDispatch, useWatchedJourney } from './store.ts'
import { getSimulationNow, useSimulationClock } from './simulation.ts'
import { isDisconnected, useConnectivity } from './connectivity.ts'

const time = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
})

function minutes(milliseconds: number) {
  return Math.max(0, Math.ceil(milliseconds / 60_000))
}

export function WatchfinityPanel() {
  const journey = useWatchedJourney()
  const dispatch = useAppDispatch()
  const connection = useConnectivity()
  const simulation = useSimulationClock()
  const [now, setNow] = useState(getSimulationNow)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(getSimulationNow()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  if (!journey) return null
  const connected = !isDisconnected(connection.status)
  const state = assessWatchState(journey, now, connected, simulation.enabled)
  const next = nextWatchedDeparture(journey, now)
  const walkingDeadline = journey.depart - journey.originWalkMs
  const freshness = journey.liveFresh && journey.alertsFresh
    ? 'Live and alert data fresh'
    : !journey.liveFresh && !journey.alertsFresh
      ? 'Live predictions and alerts unavailable'
      : !journey.liveFresh ? 'Live predictions unavailable' : 'Alert data unavailable'
  return <section className="watchfinity-panel" aria-label="Watched journey">
    <div className="watchfinity-heading">
      <h2>Watchfinity</h2>
      <button type="button" className="board-button" onClick={() => dispatch(stopWatching())}>Stop watching</button>
    </div>
    <strong className={'watch-state watch-' + state.toLowerCase().replaceAll(' ', '-')}>{state}</strong>
    <p>{journey.origin} → {journey.destination}</p>
    <dl>
      <dt>Original final scheduled departure</dt>
      <dd>{time.format(journey.originalScheduledDepart)}</dd>
      <dt>Revised final viable departure</dt>
      <dd>{time.format(journey.revisedFinalDepart)}</dd>
      <dt>Departure deadline change</dt>
      <dd>{journey.departureDeadlineChangeMs === 0
        ? 'No change'
        : `${journey.departureDeadlineChangeMs > 0 ? '+' : ''}${Math.round(journey.departureDeadlineChangeMs / 60_000)} min`}</dd>
      <dt>Change reason</dt>
      <dd>{journey.promotionReason}</dd>
      <dt>Affected destination</dt>
      <dd>{journey.affectedDestination}</dd>
      {journey.threateningLeg && <>
        <dt>Threatening leg</dt>
        <dd>{journey.threateningLeg}</dd>
      </>}
      <dt>Next required departure</dt>
      <dd>{next === undefined ? 'No remaining departure' : time.format(next)}</dd>
      <dt>Latest estimated walking start</dt>
      <dd>{minutes(walkingDeadline - now) <= 0 ? 'Walking window passed' : time.format(walkingDeadline)}</dd>
      <dt>Estimated destination arrival</dt>
      <dd>{time.format(journey.arrive)}</dd>
      <dt>Remaining transfer margins</dt>
      <dd>{journey.transfers.length
        ? journey.transfers.map(transfer => `${transfer.station}: ${minutes(transfer.marginMs)} min`).join(' · ')
        : 'No transfers'}</dd>
      <dt>Data freshness</dt>
      <dd>{freshness}</dd>
      <dt>Connectivity</dt>
      <dd>{connected ? 'Backend connected' : connection.status}</dd>
    </dl>
  </section>
}
