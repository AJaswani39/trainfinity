import { useState } from 'react'
import { assessDeathGate, assessWatchState, formatCountdown, latestViableJourneyStart,
  minimumTransferMargin, nextRequiredAction, nextWatchedDeparture } from './watchfinity.ts'
import { stopWatching, useAppDispatch, useDisruptions, useWatchedJourney } from '../store.ts'
import { useSimulationClock } from '../simulation.ts'
import { useNowTick } from '../useNow.ts'
import { isDisconnected, useConnectivityStatus } from '../connectivity.ts'
import { useRescue, watchJourney as watchJourneyAction } from '../store.ts'
import { time } from '../format.ts'
import type { WatchedJourney } from './watchfinity.ts'
import { useJourneyWatch } from './useJourneyWatch.ts'

function minutes(milliseconds: number) {
  return Math.max(0, Math.ceil(milliseconds / 60_000))
}

export function WatchfinityPanel() {
  const journey = useWatchedJourney()
  if (!journey) return null
  return <ActiveJourneyWatch journey={journey} />
}

function ActiveJourneyWatch({ journey }: { journey: WatchedJourney }) {
  useJourneyWatch(journey)
  const rescue = useRescue()
  const disruptions = useDisruptions()
  const dispatch = useAppDispatch()
  const connectionStatus = useConnectivityStatus()
  const simulation = useSimulationClock()
  const now = useNowTick(1_000)
  const [expanded, setExpanded] = useState(false)
  const connected = !disruptions.backendOffline && !isDisconnected(connectionStatus)
  const state = assessWatchState(journey, now, connected, simulation.enabled)
  const next = nextWatchedDeparture(journey, now)
  const walkingDeadline = journey.depart - journey.originWalkMs
  const latestStart = latestViableJourneyStart(journey)
  const countdownState = assessDeathGate(journey, now, connected, undefined, simulation.enabled)
  const countdownRemaining = countdownState === 'UNVERIFIED' || countdownState === 'DEATH GATE CLOSED'
    ? 0 : latestStart - now
  const previousDeadlineText = journey.previousLatestJourneyStart
    ? time.format(journey.previousLatestJourneyStart) : 'No previous deadline'
  const minimumMargin = minimumTransferMargin(journey)
  const action = nextRequiredAction(journey, now)
  const freshness = journey.liveFresh && journey.alertsFresh
    ? 'Live and alert data fresh'
    : !journey.liveFresh && !journey.alertsFresh
      ? 'Live predictions and alerts unavailable'
      : !journey.liveFresh ? 'Live predictions unavailable' : 'Alert data unavailable'
  return <section className={'watchfinity-panel' + (expanded ? ' watchfinity-expanded' : '')}
    aria-label="Watched journey" data-expanded={expanded}>
    <header className="watchfinity-heading">
      <button type="button" className="watchfinity-toggle" aria-expanded={expanded}
        aria-controls="watchfinity-details" onClick={() => setExpanded(value => !value)}>
        <span>
          <strong>Journey watch</strong>
          <span className={'watch-state watch-' + state.toLowerCase().replaceAll(' ', '-')} role="status">{{ VIABLE: 'Journey available', IDM: 'Connection at risk', 'DEATH GATE': 'Board soon', STRANDFINITY: 'Selected journey unavailable', 'COSMIC SILENCE': 'No remaining journey', UNVERIFIED: 'Status unverified' }[state]}</span>
        </span>
        <span aria-hidden="true">{expanded ? '−' : '+'}</span>
      </button>
    </header>
    <div className="watchfinity-compact" aria-live="polite">
      <div><strong>{{ NORMAL: 'Time to boarding', CAUTION: 'Final departure approaching', IDM: 'Leave soon', CRITICAL: 'Final minutes', 'DEATH GATE CLOSED': 'Selected boarding unavailable', UNVERIFIED: 'Departure status unverified' }[countdownState]}</strong><span className="journey-countdown">{formatCountdown(countdownRemaining)}</span></div>
      <div><span>{action.label}</span><strong>{action.at === undefined ? 'None' : time.format(action.at)}</strong></div>
      <div><span>Alternatives</span><strong>{rescue.searching ? 'Checking alternatives' : rescue.state.toLowerCase()}</strong></div>
    </div>
    <div id="watchfinity-details" className="watchfinity-details" hidden={!expanded}>
    <p>{journey.origin} → {journey.destination}</p>
    <section className="rescuefinity-panel" aria-label="Rescue alternatives">
      <div className="watchfinity-heading">
        <h3>Alternative journeys</h3>
        <strong>{rescue.searching ? 'SEARCHING FOR ALTERNATIVES' : rescue.state}</strong>
      </div>
      {rescue.reason && <p>{rescue.reason}</p>}
      {rescue.alternatives.map(alternative => {
        const deadGate = latestViableJourneyStart(alternative.journey)
        return <article key={alternative.signature} className="rescue-alternative">
          <strong>{alternative.journey.origin} → {alternative.journey.destination}</strong>
          <div>Arrival <time>{time.format(alternative.journey.arrive)}</time></div>
          <div>Walking estimate: {minutes(alternative.walkMs)} min · minimum margin: {alternative.journey.transfers.length ? minutes(alternative.minimumMarginMs) + ' min' : 'No transfers'}</div>
          <div>Alternative latest start: {time.format(deadGate)} · {formatCountdown(deadGate - now)}</div>
          <div>Freshness: {alternative.liveFresh && alternative.alertsFresh ? 'Fresh live and alert data'
            : 'Unavailable or stale live data'}</div>
          <button type="button" className="board-button"
            disabled={!alternative.liveFresh || !alternative.alertsFresh || alternative.journey.depart <= now}
            onClick={() => dispatch(watchJourneyAction(alternative.journey))}>Watch this alternative</button>
        </article>
      })}
    </section>
    <dl>
      <dt>Latest viable journey start</dt>
      <dd>{time.format(latestStart)}</dd>
      <dt>Previous deadline</dt>
      <dd>{previousDeadlineText}</dd>
      <dt>Limiting connection</dt>
      <dd>{journey.limitingConnection}</dd>
      {minimumMargin !== undefined && <>
        <dt>Minimum transfer margin</dt>
        <dd>{minutes(minimumMargin)} min</dd>
      </>}
      {journey.departureDeadlineChangeMs !== 0 && <>
        <dt>Final departure change</dt>
        <dd>{journey.promotionReason}</dd>
      </>}
      <dt>Original scheduled departure</dt>
      <dd>{time.format(journey.originalScheduledDepart)}</dd>
      <dt>Updated departure</dt>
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
      <dd>{connected ? 'Backend connected' : connectionStatus}</dd>
    </dl>
    <details className="watch-journey-breakdown">
      <summary>Complete journey breakdown</summary>
      <ol>{journey.legs.map(leg => <li key={leg.tripKey + '/' + leg.depart}>
        <strong>{leg.mode === 'bus' ? 'Bus ' : ''}{leg.route}</strong>
        <div>{leg.from} · <time>{time.format(leg.depart)}</time> → {leg.to} · <time>{time.format(leg.arrive)}</time></div>
      </li>)}</ol>
    </details>
    <button type="button" className="board-button watch-stop-button"
      onClick={() => dispatch(stopWatching())}>Stop watching</button>
    </div>
  </section>
}
