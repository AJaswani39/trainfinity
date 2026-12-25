import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { atlantaZone } from '../shared/atlantaTime.ts'
import type { MultimodalResult, TransitJourney, TransitLeg } from '../shared/bus.ts'
import { railStations } from './railNetwork.ts'
import { useBusCatalog, useBusResource } from './useBus.ts'
import { isSmallString, isTransferBuffer, useDisplayPreference } from './useDisplayPreferences.ts'
import { LocationOrigin } from './LocationOrigin.tsx'
import type { PlannerLocation } from './LocationOrigin.tsx'
import { useBoardingOrigin } from './useBoardingOrigin.ts'
import { getSimulationNow, useSimulationClock } from './simulation.ts'
import { useNowTick } from './useNow.ts'
import { watchSignature } from './watchfinity.ts'
import { ultimatePromotion } from './watchfinity.ts'
import type { WatchedJourney, WatchedLeg } from './watchfinity.ts'
import { refreshWatchedJourney, useAppDispatch, useWatchedJourney, watchJourney } from './store.ts'
import { updateRescue } from './store.ts'
import type { RescueAlternative } from './rescuefinity.ts'
import { rankRescueAlternatives, rescueState } from './rescuefinity.ts'
import { useDisruptions } from './store.ts'

const time = new Intl.DateTimeFormat('en-US', {
  timeZone: atlantaZone, weekday: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
})
const units = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 })
const minutes = (milliseconds: number) => units.format(milliseconds / 60_000)
const labels = { scheduled: 'Scheduled', prediction: 'Predicted', 'delay estimate': 'Delay estimate' } as const
const service = (leg: Pick<TransitLeg, 'mode' | 'route'>) => leg.mode === 'bus' ? 'Bus ' + leg.route : leg.route + ' Line'
interface StopOption { id: string; name: string }

function StopSearch({ label, value, options, onSelect }: {
  label: string; value: string; options: StopOption[]; onSelect: (stop: string) => void
}) {
  const selected = options.find(option => option.id === value)
  const [editing, setEditing] = useState(false)
  const [query, setQuery] = useState('')
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  const matches = words.length ? options.filter(option => words.every(word =>
    (option.name.toLowerCase() + ' ' + option.id).includes(word))).slice(0, 10) : []
  return <div className="transit-stop-search">
    <label>{label}<input type="search" value={editing ? query : selected?.name ?? ''}
      placeholder="Search rail stations or bus stops" onChange={event => {
        setEditing(true)
        setQuery(event.target.value)
        if (value) onSelect('')
      }} /></label>
    {editing && words.length > 0 && <ul aria-label={label + ' matches'}>
      {matches.map(option => <li key={option.id}>
        <button type="button" onClick={() => { onSelect(option.id); setEditing(false); setQuery('') }}>
          {option.name} <span>{option.id.startsWith('rail/') ? 'Rail station' : 'Bus stop ' + option.id.slice(4)}</span>
        </button>
      </li>)}
      {!matches.length && <li>No matching stop.</li>}
    </ul>}
  </div>
}

function WaitingTime({ depart, walkMs }: { depart: number; walkMs: number }) {
  const now = useNowTick(1_000)
  return <>{minutes(Math.max(0, depart - walkMs - now))}</>
}

const Journey = memo(function Journey({ journey, buffer, stopNames, final = false, liveFresh = true, alertsFresh = true,
  originalScheduledDepart = journey.depart, revisedFinalDepart = journey.depart, promotionReason = 'No confirmed schedule change' }: {
  journey: TransitJourney; buffer: number; stopNames: ReadonlyMap<string, string>; final?: boolean
  liveFresh?: boolean; alertsFresh?: boolean
  originalScheduledDepart?: number; revisedFinalDepart?: number; promotionReason?: string
}) {
  const name = useCallback((id: string) => stopNames.get(id) ?? id, [stopNames])
  const dispatch = useAppDispatch()
  const watched = useWatchedJourney()
  const legs = journey.legs
  const margins = legs.map((leg, index) => {
    if (!index) return undefined
    const previous = legs[index - 1]
    const cost = leg.walkMs + buffer * 60_000
    const margin = leg.depart - previous.arrive - cost
    const scheduledMargin = leg.scheduledDepart - previous.scheduledArrive - cost
    return { margin, scheduledMargin, atRisk: scheduledMargin < 0 || margin < scheduledMargin && margin <= 5 * 60_000 }
  })
  const tight = margins.some(item => item && item.margin <= 2 * 60_000)
  const atRisk = margins.some(item => item?.atRisk)
  const realtime = legs.some(leg => leg.departureBasis !== 'scheduled' || leg.arrivalBasis !== 'scheduled')
  const limiting = margins.filter((item): item is { margin: number; scheduledMargin: number; atRisk: boolean } => !!item)
    .sort((a, b) => a.margin - b.margin)[0]
  const limitingIndex = margins.findIndex(item => item === limiting)
  const promotion = ultimatePromotion(originalScheduledDepart, revisedFinalDepart, getSimulationNow(),
    name(legs[legs.length - 1].to))
  const transitMs = legs.reduce((total, leg) => total + leg.arrive - leg.depart, 0)
  const watchedLegs: WatchedLeg[] = legs.map(leg => ({
    tripKey: leg.tripKey, mode: leg.mode, route: leg.route,
    from: name(leg.from), to: name(leg.to), depart: leg.depart, arrive: leg.arrive,
    fromId: leg.from, toId: leg.to,
    departureBasis: leg.departureBasis, arrivalBasis: leg.arrivalBasis,
  }))
  const signature = watchSignature('multimodal', watchedLegs)
  const watchedJourney = useMemo((): WatchedJourney => ({
    mode: 'multimodal', signature, origin: journey.origin ? name(journey.origin) : name(legs[0].from),
    destination: name(legs[legs.length - 1].to), depart: journey.depart, arrive: journey.arrive,
    originWalkMs: journey.originWalkMs ?? 0, bufferMinutes: buffer, legs: watchedLegs,
    transfers: margins.filter((item): item is { margin: number; scheduledMargin: number; atRisk: boolean } => !!item)
      .map((item, index) => ({
        station: name(legs[index + 1].from), windowMs: item.margin + buffer * 60_000,
        marginMs: item.margin, threatened: item.atRisk,
      })),
    feasible: true, cosmicSilence: false, liveFresh, alertsFresh, calculatedAt: getSimulationNow(),
    originalScheduledDepart: promotion.originalScheduledDepart,
    revisedFinalDepart: promotion.revisedFinalDepart,
    departureDeadlineChangeMs: promotion.departureDeadlineChangeMs,
    promotionReason,
    affectedDestination: name(legs[legs.length - 1].to),
    threateningLeg: limitingIndex > 0 ? name(legs[limitingIndex].from) : undefined,
    latestJourneyStart: promotion.revisedFinalDepart - Math.max(0, journey.originWalkMs ?? 0),
    previousLatestJourneyStart: watched?.latestJourneyStart ?? promotion.revisedFinalDepart - Math.max(0, journey.originWalkMs ?? 0),
    limitingConnection: limiting ? name(legs[limitingIndex].from) : 'No downstream transfer',
    previousDeadlineReason: watched?.promotionReason ?? promotionReason,
  }), [signature, journey, buffer, liveFresh, alertsFresh, promotion, watched?.latestJourneyStart, watched?.promotionReason, limiting, limitingIndex, margins, watchedLegs, legs, name, promotionReason])
  useEffect(() => {
    if (watched?.signature === signature) dispatch(refreshWatchedJourney(watchedJourney))
  }, [signature, liveFresh, alertsFresh, journey, watched?.signature, dispatch, watchedJourney])
  return <article className="journey-card">
    <div className="journey-badges">
      {final && <strong>FINAL CONNECTION</strong>}
      {final && (tight || atRisk) && <strong>DEATH GATE</strong>}
      <strong>{atRisk ? 'AT RISK' : tight ? 'TIGHT' : 'SAFE'}</strong>
    </div>
    <button type="button" className="board-button" onClick={() => dispatch(watchJourney(watchedJourney))}>
      {watched?.signature === signature ? 'Watching journey' : 'Watch Journey'}
    </button>
    <p>{realtime ? 'Prediction-adjusted' : 'Scheduled'} boarding <time>{time.format(journey.depart)}</time></p>
    <p>Arrival at {name(legs[legs.length - 1].to)} <time>{time.format(journey.arrive)}</time></p>
    <ul className="journey-breakdown">
      {journey.originWalkMs !== undefined && journey.origin && <li>Estimated walk to {name(journey.origin)}: {minutes(journey.originWalkMs)} min.</li>}
      <li>Initial departure: <time>{time.format(journey.depart)}</time></li>
      <li>Estimated waiting time: <WaitingTime depart={legs[0].depart} walkMs={journey.originWalkMs ?? 0} /> min.</li>
      <li>Transit travel time: {minutes(transitMs)} min.</li>
      <li>Required transfers: {Math.max(0, legs.length - 1)}</li>
      <li>Transfer safety margins: {margins.filter((item): item is { margin: number; scheduledMargin: number; atRisk: boolean } => !!item).map(item => minutes(item.margin)).join(', ') || 'None'}</li>
      <li>Estimated destination arrival: <time>{time.format(journey.arrive)}</time></li>
      <li>Final viable journey status: {final ? 'Viable, but no connection is guaranteed' : 'Alternative, but no connection is guaranteed'}</li>
      {limiting && limitingIndex > 0 && <li>Connection limiting feasibility: {name(legs[limitingIndex].from)} · {minutes(limiting.margin)} min margin.</li>}
    </ul>
    <details open={final || undefined}><summary>Journey legs and transfers ({legs.length - 1})</summary>
      <ol>{legs.map((leg, index) => <li key={leg.tripKey + '/' + index}>
        {index > 0 && margins[index] && <p className="bus-transfer">
          {leg.walkMs > 0 ? <>Walk from {name(legs[index - 1].to)} to {name(leg.from)} · estimated {minutes(leg.walkMs)} min. </> : 'Transfer at the same stop. '}
          {minutes(margins[index].margin)} min above walking time and the {buffer} min buffer.
          {margins[index].scheduledMargin !== margins[index].margin &&
            ' Scheduled margin ' + minutes(margins[index].scheduledMargin) + ' min.'}
        </p>}
        <strong>{service(leg)}{leg.destination && ' toward ' + leg.destination}</strong>
        <div>Board at {name(leg.from)} · <time>{time.format(leg.depart)}</time> · {labels[leg.departureBasis]}</div>
        <div>Alight at {name(leg.to)} · <time>{time.format(leg.arrive)}</time> · {labels[leg.arrivalBasis]}</div>
      </li>)}</ol>
    </details>
  </article>
})

export default function MultimodalPanel({ location }: { location: PlannerLocation }) {
  const dispatch = useAppDispatch()
  const watched = useWatchedJourney()
  const simulation = useSimulationClock()
  const disruptions = useDisruptions()
  const catalog = useBusCatalog(true)
  const options = useMemo(() => [
    ...railStations.map(station => ({ id: 'rail/' + station.id, name: station.name })),
    ...Object.entries(catalog.data?.stops ?? {}).map(([id, stop]) => ({ id: 'bus/' + id, name: stop[0] })),
  ], [catalog.data])
  const names = useMemo(() => new Map(options.map(option => [option.id, option.name])), [options])
  const name = useCallback((id: string) => names.get(id) ?? id, [names])
  const [manualOrigin, setOrigin] = useDisplayPreference('multimodal-origin', '', isSmallString)
  const [destination, setDestination] = useDisplayPreference('multimodal-destination', '', isSmallString)
  const boarding = useBoardingOrigin(location.nearby, destination)
  const origin = boarding.enabled
    ? boarding.options[0] ? boarding.options[0].mode + '/' + boarding.options[0].id : ''
    : manualOrigin
  const [buffer, setBuffer] = useDisplayPreference('multimodal-buffer', 5, isTransferBuffer)
  const [limit, setLimit] = useState(5)
  const [swap, setSwap] = useState(0)
  const now = useNowTick(1_000)
  const nearbyOrigins = boarding.enabled ? boarding.options.map(stop => ({
    origin: stop.mode + '/' + stop.id,
    walkMs: stop.walkMs,
  })) : []
  const path = !disruptions.backendOffline && origin && destination && origin !== destination
    ? '/api/bus/journeys?' + new URLSearchParams({
      origin,
      destination,
      buffer: String(buffer),
      ...(nearbyOrigins.length ? { origins: JSON.stringify(nearbyOrigins) } : {}),
      ...(simulation.enabled ? { simulation: '1', now: String(simulation.now) } : {}),
      ...(simulation.enabled ? { disruptionState: JSON.stringify(disruptions) } : {}),
    }) : null
  const plan = useBusResource<MultimodalResult>(path, 35_000)
  useEffect(() => {
    if (!watched || !plan?.data) return
    const found = plan.data.journeys.find(journey =>
      journey.legs.every((leg, index) => watched.legs[index]?.tripKey === leg.tripKey
        && watched.legs[index]?.depart === leg.depart))
    dispatch(refreshWatchedJourney({
      ...watched,
      feasible: !!found,
      cosmicSilence: !found && plan.data.journeys.length === 0 && plan.data.covered
        && plan.data.predictionsFresh && plan.data.railPredictionsFresh && plan.data.alertsFresh,
      liveFresh: plan.data.predictionsFresh && plan.data.railPredictionsFresh,
      alertsFresh: plan.data.alertsFresh,
      calculatedAt: getSimulationNow(),
    }))
    const timeout = window.setTimeout(() => {
      const threatened = !plan.data!.journeys.some(journey =>
        journey.legs.every((leg, index) => watched.legs[index]?.tripKey === leg.tripKey
          && watched.legs[index]?.depart === leg.depart))
        || watched.transfers.some(transfer => transfer.threatened)
        || watched.departureDeadlineChangeMs !== 0
        || watched.revisedFinalDepart <= getSimulationNow()
        || plan.data!.failures.some(failure => failure.reason === 'canceled')
      if (!threatened) {
        dispatch(updateRescue({
          state: 'NO VIABLE ALTERNATIVE FOUND',
          searching: false,
          reason: 'The original watched journey is viable again.',
          alternatives: [],
        }))
        return
      }
      dispatch(updateRescue({
        state: 'SEARCHING FOR ALTERNATIVES', searching: true,
        reason: plan.data!.failures.some(failure => failure.reason === 'canceled')
          ? 'A required trip was confirmed cancelled.'
          : watched.transfers.some(transfer => transfer.threatened)
            ? 'A required transfer is threatened.'
            : 'The watched journey is no longer feasible.',
        alternatives: [],
      }))
      const alternatives: RescueAlternative[] = plan.data!.journeys
        .filter(journey => journey.legs.every((leg, index) =>
          watched.legs[index]?.tripKey !== leg.tripKey || watched.legs[index]?.depart !== leg.depart))
        .map(journey => {
          const margins = journey.legs.slice(1).map((leg, index) => {
            const previous = journey.legs[index]
            return leg.depart - previous.arrive - leg.walkMs - buffer * 60_000
          })
          const minimumMarginMs = margins.length ? Math.min(...margins) : Infinity
          const watchedLegs: WatchedLeg[] = journey.legs.map(leg => ({
            tripKey: leg.tripKey, mode: leg.mode, route: leg.route,
            from: name(leg.from), to: name(leg.to), depart: leg.depart, arrive: leg.arrive,
            fromId: leg.from, toId: leg.to,
            departureBasis: leg.departureBasis, arrivalBasis: leg.arrivalBasis,
          }))
          const walkMs = journey.originWalkMs ?? 0
          const deadGateStart = journey.depart - walkMs
          const snapshot: WatchedJourney = {
            mode: 'multimodal', signature: watchSignature('multimodal', watchedLegs),
            origin: journey.origin ? name(journey.origin) : name(journey.legs[0].from),
            destination: name(journey.legs[journey.legs.length - 1].to),
            depart: journey.depart, arrive: journey.arrive, originWalkMs: walkMs,
            bufferMinutes: buffer, legs: watchedLegs,
            transfers: journey.legs.slice(1).map((leg, index) => ({
              station: name(leg.from),
              windowMs: leg.depart - journey.legs[index].arrive,
              marginMs: leg.depart - journey.legs[index].arrive - leg.walkMs - buffer * 60_000,
              threatened: false,
            })),
            feasible: true, cosmicSilence: false,
            liveFresh: plan.data!.predictionsFresh && plan.data!.railPredictionsFresh,
            alertsFresh: plan.data!.alertsFresh, calculatedAt: getSimulationNow(),
            originalScheduledDepart: journey.depart, revisedFinalDepart: journey.depart,
            departureDeadlineChangeMs: 0, promotionReason: 'No confirmed schedule change',
            affectedDestination: name(journey.legs[journey.legs.length - 1].to),
            threateningLeg: undefined, latestJourneyStart: deadGateStart,
            previousLatestJourneyStart: deadGateStart,
            limitingConnection: watchedLegs.length > 1 ? watchedLegs[1].from : 'No downstream transfer',
            previousDeadlineReason: 'No confirmed schedule change',
          }
          return {
            signature: snapshot.signature, journey: snapshot, complete: true,
            minimumMarginMs: minimumMarginMs === Infinity ? 0 : minimumMarginMs,
            walkMs, liveFresh: snapshot.liveFresh, alertsFresh: snapshot.alertsFresh,
            deadGateStart,
          }
        })
      const ranked = rankRescueAlternatives(alternatives)
      dispatch(updateRescue({
        state: rescueState(ranked, false,
          plan.data!.predictionsFresh && plan.data!.railPredictionsFresh,
          plan.data!.alertsFresh, getSimulationNow()),
        searching: false, alternatives: ranked,
      }))
    }, 300)
    return () => window.clearTimeout(timeout)
  }, [plan?.data, watched?.signature, dispatch, watched, buffer, name])
  const remaining = plan?.data?.journeys.filter(journey =>
    journey.depart - (journey.originWalkMs ?? boarding.choice?.walkMs ?? 0) >= now) ?? []
  const final = remaining.at(-1)
  const last = plan?.data?.journeys.at(-1)
  const walkWarning = boarding.choice && last && last.depart > now
    && last.depart - (last.originWalkMs ?? boarding.choice.walkMs) <= now
  const finalBus = final?.legs.findLast(leg => leg.mode === 'bus')
  const departures = plan?.data?.laterBoardings.filter(boarding => boarding.depart > now) ?? []
  const later = final ? departures.filter(boarding => boarding.depart > final.depart) : departures
  const failures = plan?.data?.failures.filter(failure => failure.depart > now) ?? []
  const liveFresh = !!plan?.data && plan.data.predictionsFresh && plan.data.railPredictionsFresh
  const alertsFresh = !!plan?.data && plan.data.alertsFresh
  const seconds = Math.max(0, Math.ceil(((final?.depart ?? now) - (final?.originWalkMs ?? boarding.choice?.walkMs ?? 0) - now) / 1000))
  const countdown = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0')).join(':')
  return <div className="journey-panel">
    <div className="journey-controls">
      <LocationOrigin {...location} {...boarding} />
      {!boarding.enabled && <StopSearch key={'origin/' + swap} label="Journey origin" value={manualOrigin} options={options}
        onSelect={id => { setOrigin(id); setLimit(5) }} />}
      <button type="button" className="board-button" disabled={boarding.enabled || !origin || !destination} onClick={() => {
        setOrigin(destination); setDestination(origin); setSwap(value => value + 1); setLimit(5)
      }}>Reverse journey</button>
      <StopSearch key={'destination/' + swap} label="Journey destination" value={destination} options={options}
        onSelect={id => { setDestination(id); setLimit(5) }} />
      <label>Minimum transfer buffer<select value={buffer} onChange={event => { setBuffer(Number(event.target.value)); setLimit(5) }}>
        {Array.from({ length: 30 }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1} min</option>)}
      </select></label>
    </div>
    {catalog.failed && <p>Bus stops unavailable. <button type="button" onClick={catalog.retry}>Retry</button></p>}
    {origin && origin === destination && <p>Choose two different stops.</p>}
    {path && !plan && <p role="status">Calculating complete journeys…</p>}
    {plan?.failed && <p role="status"><strong>UNVERIFIED</strong> · Journey refresh failed. {plan.data && 'Showing the last calculation.'}</p>}
    {plan?.data && (plan.data.covered ? <>
      <p>Atlanta service night {plan.data.serviceDate} · through {time.format(plan.data.cutoff)}</p>
      <p>{plan.failed ? 'Times and transfer guidance below are from the previous calculation.'
        : <>{plan.data.railPredictionsFresh ? 'Rail arrival feed available.' : 'Rail live arrivals unavailable.'}
          {' '}{plan.data.predictionsFresh ? 'Bus trip updates available.' : 'Bus live updates unavailable.'}
          {' '}Unmatched times use GTFS schedules.</>}</p>
      {(!plan.data.alertsFresh || plan.data.alerts.length > 0) && <p><strong>UNVERIFIED</strong> ·
        {plan.data.alerts.length ? ' Official notices may affect this route.' : ' Alert coverage is incomplete.'}</p>}
      {!!plan.data.alerts.length && <ul>{plan.data.alerts.map(alert => <li key={alert.id}>
        <a href={alert.url} target="_blank" rel="noreferrer">{alert.text}</a>
      </li>)}</ul>}
      {walkWarning && <p role="status"><strong>AT RISK</strong> · The {plan.failed ? 'last calculated' : 'final'} departure is at{' '}
        {time.format(last.depart)}, but it is unlikely to be reachable from your current location in the estimated walking time.</p>}
      {final ? <>
        <p>{remaining.length} {plan.failed ? 'previously calculated' : 'viable'} first departures to {name(destination)}.</p>
        {plan.failed ? <p>Previously calculated final departure <time>{time.format(final.depart)}</time>.</p>
          : <p>{boarding.choice ? 'Time to start the estimated walk' : 'Time until destination Cosmic Silence'}{' '}
            <span className="journey-countdown">{countdown}</span></p>}
        {finalBus && <p><strong>Last bus on the final journey:</strong> {service(finalBus)} from {name(finalBus.from)} at {time.format(finalBus.depart)}.</p>}
        <Journey journey={final} buffer={buffer} stopNames={names} final
          liveFresh={liveFresh} alertsFresh={alertsFresh}
          originalScheduledDepart={plan.data.originalScheduledDepart || final.depart}
          revisedFinalDepart={plan.data.revisedFinalDepart || final.depart}
          promotionReason={plan.data.promotionReason} />
        {remaining.length > 1 && <details><summary>Alternative journeys ({remaining.length - 1})</summary>
          {remaining.slice(0, -1).slice(-limit).map(journey =>
            <Journey key={journey.legs[0].tripKey} journey={journey} buffer={buffer} stopNames={names}
              liveFresh={liveFresh} alertsFresh={alertsFresh} />)}
          {remaining.length - 1 > limit && <button type="button" onClick={() => setLimit(value => value + 5)}>More alternatives</button>}
        </details>}
      </> : walkWarning ? <p>No complete journey remains reachable with the estimated walk to this stop.</p>
      : <p><strong>{plan.data.activeScheduledTrips === 0 ? 'UNVERIFIED'
        : later.length ? 'STRANDFINITY' : 'COSMIC SILENCE'}</strong> ·
        {plan.data.activeScheduledTrips === 0
          ? ' No active published trips were found for this service night. End of service is unverified.'
          : later.length ? ' Vehicles can still be boarded, but the remaining departures cannot complete this journey.'
            : ' No boardable departures remain at this origin in the current service night.'}</p>}
      {final && later.length > 0 && <p><strong>STRANDFINITY</strong> · Later departures cannot reach the selected destination.</p>}
      {!!failures.length && <details open={!final || undefined}><summary>Unavailable connections ({failures.length})</summary>
        <ul className="journey-failures">{failures.map(failure => <li key={failure.tripKey}>
          <strong>CONNECTION LOST</strong> · {service(failure)} at {time.format(failure.depart)}
          <div>{failure.reason === 'missed' && failure.connection
            ? <>Needs {service(failure.connection)} at {name(failure.connection.from)} by {time.format(failure.connection.depart)}.
              Walking and the buffer leave a deficit of {minutes(failure.deficitMs ?? 0)} min.</>
            : failure.reason === 'canceled' || failure.reason === 'skipped'
              ? <>MARTA reports {failure.reason === 'canceled' ? 'a cancellation' : 'a skipped stop'} at {name(failure.station ?? origin)}.</>
              : <>No onward trip reaches {name(destination)} from this departure.</>}</div>
        </li>)}</ul>
      </details>}
      <p>Walking times estimate distance between nearby stops. Allow for crossings and platform access. Connections can leave without waiting.</p>
    </> : <p><strong>UNVERIFIED</strong> · Published schedules do not cover this service night.</p>)}
  </div>
}
