import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeftRight } from 'lucide-react'
import { warnsAt } from '../shared/alerts.ts'
import type { AlertSnapshot } from '../shared/alerts.ts'
import { atlantaZone } from '../shared/atlantaTime.ts'
import type { RailSnapshot } from '../shared/rail.ts'
import type { RailTripIndex } from '../shared/railTrips.ts'
import { stationKey } from '../shared/stationNames.ts'
import scheduleUrl from './data/martaSchedule.json?url'
import tripsUrl from './data/martaAlertIndex.json?url'
import type { RailSchedule } from './departures.ts'
import { planJourneys, transferMargins } from './journeyPlanner.ts'
import type { JourneyFailure, PlannedJourney } from './journeyPlanner.ts'
import { journeyEvidence, materializeJourneys, minuteMs, operatingDay } from './journeyTimetable.ts'
import type { TimeBasis } from './journeyTimetable.ts'
import { railStations } from './railNetwork.ts'
import MultimodalPanel from './MultimodalPanel.tsx'
import { isBoolean, isSmallString, useDisplayPreference } from './useDisplayPreferences.ts'
import { LocationOrigin } from './LocationOrigin.tsx'
import type { PlannerLocation } from './LocationOrigin.tsx'
import { useBoardingOrigin } from './useBoardingOrigin.ts'
import { boardingCutoff } from './location.ts'
import { getSimulationNow } from './simulation.ts'
import { useNowTick } from './useNow.ts'
import { watchSignature } from './watchfinity.ts'
import { ultimatePromotion } from './watchfinity.ts'
import type { WatchedJourney, WatchedLeg } from './watchfinity.ts'
import { parseJson } from './transitApi.ts'
import { refreshWatchedJourney, useAppDispatch, useWatchedJourney, watchJourney } from './store.ts'
import { updateRescue } from './store.ts'
import type { RescueAlternative } from './rescuefinity.ts'
import { rankRescueAlternatives, rescueState } from './rescuefinity.ts'
import { useDisruptions } from './store.ts'
import { recordCalculation } from './renderDiagnostics.ts'

const stations = new Map(railStations.map(station => [station.id, station.name]))
const stationOptions = [...railStations].sort((a, b) => a.name.localeCompare(b.name))
const selectOptions = stationOptions.map(station => <option key={station.id} value={station.id}>{station.name}</option>)
const stationName = (id: string) => stations.get(id) ?? id
const labels: Record<TimeBasis, string> = { scheduled: 'Scheduled', prediction: 'Prediction', 'delay estimate': 'Delay carried forward' }
const time = new Intl.DateTimeFormat('en-US', {
  timeZone: atlantaZone, weekday: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
})
const pageSize = 6
const bufferKey = 'trainfinity.transferBuffer.v1'
type StaticData = [RailSchedule, RailTripIndex]
let dataRequest: Promise<StaticData> | undefined

async function read<T>(url: string): Promise<T> {
  const response = await fetch(url, { signal: AbortSignal.timeout(12_000) })
  if (!response.ok) throw new Error('Timetable unavailable')
  return parseJson<T>(response)
}

function loadData() {
  dataRequest ??= Promise.all([read<RailSchedule>(scheduleUrl), read<RailTripIndex>(tripsUrl)]).catch(error => {
    dataRequest = undefined
    throw error
  })
  return dataRequest
}

function duration(ms: number) {
  const seconds = Math.max(0, Math.ceil(ms / 1000))
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0')).join(':')
}

const minutes = (ms: number) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(ms / minuteMs)

function ClockTime({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{time.format(at)}</time>
}

function Countdown({ until, now }: { until: number; now: number }) {
  return <span className="journey-countdown">{duration(until - now)}</span>
}

function WaitingTime({ depart, walkMs }: { depart: number; walkMs: number }) {
  const now = useNowTick(1_000)
  return <>{minutes(Math.max(0, depart - walkMs - now))}</>
}

const JourneyCard = memo(function JourneyCard({ journey, buffer, final = false, walkMs = 0, liveFresh = true, alertsFresh = true,
  originalScheduledDepart = journey.depart, revisedFinalDepart = journey.depart, promotionReason = 'No confirmed schedule change',
  threateningLeg }: {
  journey: PlannedJourney; buffer: number; final?: boolean; walkMs?: number; liveFresh?: boolean; alertsFresh?: boolean
  originalScheduledDepart?: number; revisedFinalDepart?: number; promotionReason?: string; threateningLeg?: string
}) {
  const dispatch = useAppDispatch()
  const watched = useWatchedJourney()
  const margins = transferMargins(journey, buffer)
  const tight = margins.some(transfer => transfer.margin <= 2 * minuteMs)
  const atRisk = margins.some(transfer => transfer.threatened)
  const scheduled = journey.legs.every(leg => leg.arrivalBasis === 'scheduled' && leg.departureBasis === 'scheduled')
  const limiting = margins.slice().sort((a, b) => a.margin - b.margin)[0]
  const transitMs = journey.legs.reduce((total, leg) => total + leg.arrive - leg.depart, 0)
  const promotion = ultimatePromotion(originalScheduledDepart, revisedFinalDepart, getSimulationNow(),
    stationName(journey.legs[journey.legs.length - 1].to.station))
  const legs: WatchedLeg[] = journey.legs.map(leg => ({
    tripKey: leg.trip.id, mode: 'rail', route: leg.trip.line,
    from: stationName(leg.from.station), to: stationName(leg.to.station),
    fromId: leg.from.id, toId: leg.to.id,
    depart: leg.depart, arrive: leg.arrive,
    departureBasis: leg.departureBasis, arrivalBasis: leg.arrivalBasis,
  }))
  const signature = watchSignature('rail', legs)
  const watchedJourney = useMemo((): WatchedJourney => ({
    mode: 'rail', signature, origin: stationName(journey.legs[0].from.station),
    destination: stationName(journey.legs[journey.legs.length - 1].to.station),
    depart: journey.depart, arrive: journey.arrive, originWalkMs: walkMs,
    bufferMinutes: buffer, legs,
    transfers: margins.map(transfer => ({
      station: stationName(transfer.station), windowMs: transfer.window,
      marginMs: transfer.margin, threatened: transfer.threatened,
    })),
    feasible: true, cosmicSilence: false, liveFresh, alertsFresh, calculatedAt: getSimulationNow(),
    originalScheduledDepart: promotion.originalScheduledDepart,
    revisedFinalDepart: promotion.revisedFinalDepart,
    departureDeadlineChangeMs: promotion.departureDeadlineChangeMs,
    promotionReason: promotionReason,
    affectedDestination: stationName(journey.legs[journey.legs.length - 1].to.station),
    threateningLeg,
    latestJourneyStart: promotion.revisedFinalDepart - Math.max(0, walkMs),
    previousLatestJourneyStart: watched?.latestJourneyStart ?? promotion.revisedFinalDepart - Math.max(0, walkMs),
    limitingConnection: limiting ? stationName(limiting.station) : 'No downstream transfer',
    previousDeadlineReason: watched?.promotionReason ?? promotionReason,
  }), [signature, journey, walkMs, buffer, liveFresh, alertsFresh, promotion, watched?.latestJourneyStart, watched?.promotionReason, limiting, margins, legs, promotionReason, threateningLeg])
  const watchedJourneyRef = useRef(watchedJourney)
  useEffect(() => {
    watchedJourneyRef.current = watchedJourney
    if (watched?.signature === signature) dispatch(refreshWatchedJourney(watchedJourneyRef.current))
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
    <p><ClockTime at={journey.depart} /> → <ClockTime at={journey.arrive} /> · {margins.length
      ? margins.length + (margins.length === 1 ? ' transfer' : ' transfers') : 'Direct'}</p>
    <p>{scheduled ? 'Scheduled feasibility and destination arrival' : 'Prediction-adjusted feasibility and estimated destination arrival'}</p>
    <ul className="journey-breakdown">
      {walkMs > 0 && <li>Estimated walk to initial boarding stop: {minutes(walkMs)} min.</li>}
      <li>Initial departure: <ClockTime at={journey.depart} /></li>
      <li>Estimated waiting time: <WaitingTime depart={journey.depart} walkMs={walkMs} /> min.</li>
      <li>Transit travel time: {minutes(transitMs)} min.</li>
      <li>Required transfers: {margins.length}</li>
      <li>Transfer safety margins: {margins.map(item => minutes(item.margin)).join(', ') || 'None'}</li>
      <li>Estimated destination arrival: <ClockTime at={journey.arrive} /></li>
      <li>Final viable journey status: {final ? 'Viable, but no connection is guaranteed' : 'Alternative, but no connection is guaranteed'}</li>
      {limiting && <li>Connection limiting feasibility: {stationName(limiting.station)} · {minutes(limiting.margin)} min margin.</li>}
    </ul>
    <details open={final || undefined}>
      <summary>Journey legs and transfer margins</summary>
      <ol>{journey.legs.map((leg, index) => <li key={leg.from.id}>
        <strong>{leg.trip.line} toward {leg.trip.destination}</strong>
        <div>{stationName(leg.from.station)} · <ClockTime at={leg.depart} /> · {labels[leg.departureBasis]}</div>
        <div>{stationName(leg.to.station)} · <ClockTime at={leg.arrive} /> · {labels[leg.arrivalBasis]}</div>
        {margins[index - 1] && <p>
          Transfer at {stationName(margins[index - 1].station)} · {minutes(margins[index - 1].window)} min between trains · {minutes(margins[index - 1].margin)} min above buffer
          {margins[index - 1].scheduledMargin !== margins[index - 1].margin && ' · GTFS margin ' + minutes(margins[index - 1].scheduledMargin) + ' min'}
          {margins[index - 1].scheduledMargin < 0 ? ' · Requires the predicted timing' : margins[index - 1].threatened && ' · Delay has reduced the transfer margin'}
        </p>}
      </li>)}      </ol>
    </details>
  </article>
})

function Failure({ failure }: { failure: JourneyFailure }) {
  const { trip, station, depart, connection, alert, kind } = failure
  return <li>
    <strong>CONNECTION LOST</strong> · {trip.line} toward {trip.destination} · <ClockTime at={depart} />
    <div>{kind === 'missed' && connection ? <>
      At {stationName(station)}, {connection.trip.line} toward {connection.trip.destination} leaves at <ClockTime at={connection.depart} />.
      The transfer is {minutes(-(failure.margin ?? 0))} min short of the required buffer.
    </> : kind === 'canceled' ? 'MARTA reports a cancellation at ' + stationName(station) + '.'
      : kind === 'skipped' ? 'MARTA reports a skipped stop at ' + stationName(station) + '.'
        : 'No complete onward rail path was found from this train. Its last eligible stop is ' + stationName(station) + '.'}</div>
    {alert && <a href={alert.url} target="_blank" rel="noreferrer">MARTA alert</a>}
  </li>
}

export default function JourneyPanel({ rail, alerts, location }: { rail?: RailSnapshot; alerts?: AlertSnapshot; location: PlannerLocation }) {
  const dispatch = useAppDispatch()
  const watched = useWatchedJourney()
  const disruptions = useDisruptions()
  const [includeBuses, setIncludeBuses] = useDisplayPreference('plan-bus', false, isBoolean)
  const [manualOrigin, setOrigin] = useDisplayPreference('rail-origin', '', isSmallString)
  const [destination, setDestination] = useDisplayPreference('rail-destination', '', isSmallString)
  const boarding = useBoardingOrigin(location.nearby, 'rail/' + destination, 'rail')
  const origin = boarding.enabled ? boarding.choice?.id ?? '' : manualOrigin
  const [buffer, setBuffer] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(bufferKey) ?? 5)
      return Number.isInteger(saved) && saved >= 1 && saved <= 30 ? saved : 5
    } catch { return 5 }
  })
  const now = useNowTick(includeBuses ? 0 : 1_000)
  const [data, setData] = useState<StaticData>()
  const [loadFailed, setLoadFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [limit, setLimit] = useState(pageSize)
  useEffect(() => {
    let active = true
    if (!includeBuses) void loadData().then(value => { if (active) setData(value) }, () => { if (active) setLoadFailed(true) })
    return () => { active = false }
  }, [attempt, includeBuses])
  const day = operatingDay(now)
  const clockMinute = Math.floor(now / minuteMs) * minuteMs
  const railStatus = rail?.status
  const railRefreshedAt = rail?.lastSuccessfulRefresh
  const railArrivals = rail?.arrivals
  const railEvidence = useMemo(() => railStatus && railRefreshedAt && railArrivals
    ? { status: railStatus, lastSuccessfulRefresh: railRefreshedAt, arrivals: railArrivals } : undefined,
  [railStatus, railRefreshedAt, railArrivals])
  const timetable = useMemo(() => {
    recordCalculation('materializeJourneys')
    return !includeBuses && data ? materializeJourneys(data[1], data[0], stations, day) : undefined
  }, [data, day, includeBuses])
  const evidence = useMemo(() => {
    recordCalculation('journeyEvidence')
    if (!timetable?.covered) return undefined
    const base = journeyEvidence(timetable, stations, clockMinute, railEvidence, alerts)
    const adjusted = {
      ...base,
      timing: new Map(base.timing),
      blocked: new Map(base.blocked),
      departureBlocked: new Map(base.departureBlocked),
      canceled: new Map(base.canceled),
      railFresh: disruptions.stalePredictions || disruptions.backendOffline ? false : base.railFresh,
      alertsFresh: disruptions.alertExpired || disruptions.backendOffline ? false : base.alertsFresh,
    }
    if (disruptions.alertExpired || disruptions.backendOffline) {
      adjusted.warnings = []
      adjusted.canceled = new Map()
      adjusted.blocked = new Map()
      adjusted.departureBlocked = new Map()
    }
    for (const disruption of disruptions.trips) {
      if (disruption.mode !== 'rail') continue
      const trip = timetable.trips.find(candidate => candidate.id === disruption.tripKey
        || candidate.tripId === disruption.tripKey)
      if (!trip) continue
      const consecutive = disruption.consecutiveCount ?? 1
      const tripIndex = timetable.trips.findIndex(candidate => candidate.id === trip.id)
      for (const candidate of timetable.trips.slice(tripIndex, tripIndex + consecutive)
        .filter(candidate => candidate.line === trip.line)) {
        if (disruption.canceled) {
          adjusted.canceled.set(candidate.id, { id: 'simulation/' + disruption.id, text: 'Simulated cancellation',
            title: 'SIMULATED cancellation', source: 'GTFS trip updates', sourceId: disruption.id,
            url: '', publishedAt: null, listingExpiresAt: null, periods: [], category: 'cancellation',
            severity: 'warning', stations: [], lines: [candidate.line], tripIds: [candidate.tripId],
            calls: [], segments: [], tripImpacts: [] })
        }
      }
      for (const call of trip.calls) {
        const existing = adjusted.timing.get(call.id)
        const callTiming = existing ?? { arrival: call.arrival, departure: call.departure, basis: 'scheduled' as const }
        if (disruption.departureDelayMs || disruption.arrivalDelayMs) {
          adjusted.timing.set(call.id, {
            arrival: callTiming.arrival === null ? null : callTiming.arrival + disruption.arrivalDelayMs,
            departure: callTiming.departure === null ? null : callTiming.departure + disruption.departureDelayMs,
            basis: 'prediction',
          })
        }
        if (disruption.shortTurnStation && (call.station === disruption.shortTurnStation
          || stations.get(call.station) === disruption.shortTurnStation)) {
          const index = trip.calls.indexOf(call)
          for (const later of trip.calls.slice(index + 1)) {
            adjusted.blocked.set(later.id, { id: 'simulation/short/' + later.id, text: 'Simulated short-turn',
              title: 'SIMULATED short-turn', source: 'GTFS trip updates', sourceId: disruption.id,
              url: '', publishedAt: null, listingExpiresAt: null, periods: [], category: 'disruption',
              severity: 'warning', stations: [], lines: [trip.line], tripIds: [trip.tripId],
              calls: [], segments: [], tripImpacts: [] })
          }
        }
      }
    }
    return adjusted
  }, [timetable, clockMinute, railEvidence, alerts, disruptions])
  const result = useMemo(() => {
    recordCalculation('planJourneys')
    return timetable && evidence && origin && destination && origin !== destination
      ? planJourneys(timetable, origin, destination, buffer, evidence) : undefined
  }, [timetable, evidence, origin, destination, buffer])
  const sortedFailures = useMemo(() => [...(result?.failures ?? [])].sort((first, second) =>
    Number(first.kind === 'no-onward') - Number(second.kind === 'no-onward') || first.depart - second.depart), [result])
  const failures = sortedFailures.filter(failure => failure.depart > now)
  useEffect(() => {
    if (!watched || !result || !evidence) return
    const found = result.journeys.find(journey =>
      journey.legs.every((leg, index) => watched.legs[index]?.tripKey === leg.trip.id
        && watched.legs[index]?.depart === leg.depart))
    const feasible = !!found
    const cosmicSilence = !found && result.journeys.length === 0 && !!timetable?.covered
      && evidence.railFresh && evidence.alertsFresh
    const liveFresh = evidence.railFresh
    const alertsFresh = evidence.alertsFresh
    if (watched.feasible === feasible && watched.cosmicSilence === cosmicSilence
      && watched.liveFresh === liveFresh && watched.alertsFresh === alertsFresh) return
    dispatch(refreshWatchedJourney({
      ...watched,
      feasible,
      cosmicSilence,
      liveFresh,
      alertsFresh,
      calculatedAt: getSimulationNow(),
    }))
    const timeout = window.setTimeout(() => {
      const threatened = !result.journeys.some(journey =>
        journey.legs.every((leg, index) => watched.legs[index]?.tripKey === leg.trip.id
          && watched.legs[index]?.depart === leg.depart))
        || watched.transfers.some(transfer => transfer.threatened)
        || watched.departureDeadlineChangeMs !== 0
        || watched.revisedFinalDepart <= getSimulationNow()
        || failures.some(failure => failure.kind === 'canceled')
      if (!threatened) {
        dispatch(updateRescue({
          state: 'NO VIABLE ALTERNATIVE FOUND',
          searching: false,
          reason: 'The original watched journey is viable again.',
          alternatives: [],
        }))
        return
      }
      dispatch(updateRescue({ state: 'SEARCHING FOR ALTERNATIVES', searching: true,
        reason: failures.find(failure => failure.kind === 'canceled')?.kind === 'canceled'
          ? 'A required trip was confirmed cancelled.'
          : watched.transfers.some(transfer => transfer.threatened)
            ? 'A required transfer is threatened.'
            : 'The watched journey is no longer feasible.',
        alternatives: [] }))
      const alternatives: RescueAlternative[] = result.journeys
        .filter(journey => journey.legs.every((leg, index) =>
          watched.legs[index]?.tripKey !== leg.trip.id || watched.legs[index]?.depart !== leg.depart))
        .map(journey => {
          const margins = transferMargins(journey, buffer)
          const legs: WatchedLeg[] = journey.legs.map(leg => ({
            tripKey: leg.trip.id, mode: 'rail', route: leg.trip.line,
            from: stationName(leg.from.station), to: stationName(leg.to.station),
            depart: leg.depart, arrive: leg.arrive,
            departureBasis: leg.departureBasis, arrivalBasis: leg.arrivalBasis,
          }))
          const minimumMarginMs = margins.length ? Math.min(...margins.map(transfer => transfer.margin)) : Infinity
          const deadGateStart = journey.depart - (boarding.choice?.walkMs ?? 0)
          const snapshot: WatchedJourney = {
            mode: 'rail', signature: watchSignature('rail', legs),
            origin: stationName(journey.legs[0].from.station),
            destination: stationName(journey.legs[journey.legs.length - 1].to.station),
            depart: journey.depart, arrive: journey.arrive,
            originWalkMs: boarding.choice?.walkMs ?? 0, bufferMinutes: buffer, legs,
            transfers: margins.map(transfer => ({
              station: stationName(transfer.station), windowMs: transfer.window,
              marginMs: transfer.margin, threatened: transfer.threatened,
            })),
            feasible: true, cosmicSilence: false,
            liveFresh: evidence.railFresh, alertsFresh: evidence.alertsFresh,
            calculatedAt: getSimulationNow(),
            originalScheduledDepart: journey.depart, revisedFinalDepart: journey.depart,
            departureDeadlineChangeMs: 0, promotionReason: 'No confirmed schedule change',
    affectedDestination: stationName(journey.legs[journey.legs.length - 1].to.station),
            threateningLeg: margins.slice().sort((a, b) => a.margin - b.margin)[0]
              ? stationName(margins.slice().sort((a, b) => a.margin - b.margin)[0].station) : undefined,
            latestJourneyStart: deadGateStart,
            previousLatestJourneyStart: deadGateStart,
            limitingConnection: margins.length
              ? stationName(margins.slice().sort((a, b) => a.margin - b.margin)[0].station)
              : 'No downstream transfer',
            previousDeadlineReason: 'No confirmed schedule change',
          }
          return {
            signature: snapshot.signature, journey: snapshot, complete: true,
            minimumMarginMs: minimumMarginMs === Infinity ? 0 : minimumMarginMs,
            walkMs: boarding.choice?.walkMs ?? 0,
            liveFresh: evidence.railFresh, alertsFresh: evidence.alertsFresh,
            deadGateStart,
          }
        })
      const ranked = rankRescueAlternatives(alternatives)
      dispatch(updateRescue({
        state: rescueState(ranked, false, evidence.railFresh, evidence.alertsFresh, getSimulationNow()),
        searching: false, alternatives: ranked,
      }))
    }, 300)
    return () => window.clearTimeout(timeout)
  }, [result, evidence, timetable, watched?.signature, dispatch, watched, failures, boarding.choice, buffer])
  const remaining = result?.journeys.filter(journey => boardingCutoff(journey.depart, boarding.choice) >= now) ?? []
  const final = remaining.at(-1)
  const last = result?.journeys.at(-1)
  const walkWarning = boarding.choice && last && last.depart > now && boardingCutoff(last.depart, boarding.choice) <= now
  const otherDepartures = result?.departures.filter(departure => departure.depart > now) ?? []
  const relevantAlerts = evidence?.warnings.filter(alert => final?.legs.some(leg => {
    if (alert.tripIds.length && !alert.tripIds.includes(leg.trip.tripId)) return false
    const overlaps = !alert.periods.length || alert.periods.some(period =>
      (period.start ?? -Infinity) <= leg.arrive && (period.end ?? Infinity) > leg.depart)
    return overlaps && leg.trip.calls.slice(leg.trip.calls.indexOf(leg.from), leg.trip.calls.indexOf(leg.to) + 1)
      .some(call => warnsAt(alert, stationKey(stationName(call.station)), leg.trip.line))
  })) ?? []
  const canceledCount = failures.filter(failure => failure.kind === 'canceled').length
  const finalThreateningStation = final
    ? transferMargins(final, buffer).slice().sort((a, b) => a.margin - b.margin)[0]?.station : undefined
  const finalThreateningLeg = finalThreateningStation ? stationName(finalThreateningStation) : undefined
  const selection = origin && destination && origin !== destination

  const mode = <label className="journey-mode">Journey mode
    <select value={includeBuses ? 'multi' : 'rail'} onChange={event => setIncludeBuses(event.target.value === 'multi')}>
      <option value="rail">Rail only</option><option value="multi">Rail and bus</option>
    </select>
  </label>
  if (includeBuses) return <>{mode}<MultimodalPanel location={location} /></>
  return <>{mode}<div className="journey-panel">
    <div className="journey-controls">
      <LocationOrigin {...location} {...boarding} />
      {!boarding.enabled && <label>Origin<select value={manualOrigin} onChange={event => { setOrigin(event.target.value); setLimit(pageSize) }}>
        <option value="">Choose a station</option>{selectOptions}
      </select></label>}
      <button type="button" className="board-button" aria-label="Swap origin and destination" disabled={boarding.enabled || !origin || !destination}
        onClick={() => { setOrigin(destination); setDestination(origin); setLimit(pageSize) }}>
        <ArrowLeftRight size={15} aria-hidden="true" /> Reverse
      </button>
      <label>Destination<select value={destination} onChange={event => { setDestination(event.target.value); setLimit(pageSize) }}>
        <option value="">Choose a station</option>{selectOptions}
      </select></label>
      <label>Minimum transfer buffer
        <select value={buffer} onChange={event => {
          const value = Number(event.target.value)
          setBuffer(value)
          setLimit(pageSize)
          try { localStorage.setItem(bufferKey, String(value)) } catch { /* use the current selection */ }
        }}>
          {Array.from({ length: 30 }, (_, index) => index + 1).map(value => <option key={value} value={value}>{value} min</option>)}
        </select>
      </label>
    </div>
    {!data && !loadFailed && <p role="status">Loading MARTA timetable…</p>}
    {loadFailed && <p role="status"><strong>UNVERIFIED</strong> · Timetable unavailable.
      {' '}<button type="button" onClick={() => { setLoadFailed(false); setAttempt(attempt + 1) }}>Retry</button>
    </p>}
    {origin && destination && origin === destination && <p>Choose two different stations.</p>}
    {selection && timetable && !timetable.covered && <p role="status"><strong>UNVERIFIED</strong> · No published timetable covers this service night.</p>}
    {result && evidence && timetable && <>
      <p className="journey-context">Atlanta service night {timetable.serviceDate} · through <ClockTime at={timetable.cutoff} /></p>
      <p>{evidence.railFresh ? 'Live arrival feed available. Unmatched times use GTFS.' : 'Arrival predictions unavailable. Using scheduled times.'}
        {!evidence.alertsFresh && ' Alert coverage is incomplete.'}</p>
      {(!evidence.alertsFresh || relevantAlerts.length > 0) && <p><strong>UNVERIFIED</strong> ·
        {relevantAlerts.length ? ' Official disruption notices may affect this route.' : ' Some disruptions may be missing.'}</p>}
      {relevantAlerts.length > 0 && <ul>{relevantAlerts.map(alert => <li key={alert.id}>
        <a href={alert.url} target="_blank" rel="noreferrer">{alert.title || alert.text}</a>
      </li>)}</ul>}
      {walkWarning && <p role="status"><strong>AT RISK</strong> · The final train leaves at <ClockTime at={last.depart} />,
        but it is unlikely to be reachable from your current location in the estimated walking time.</p>}
      {final ? <>
        <p>{remaining.length} remaining viable {remaining.length === 1 ? 'departure' : 'departures'} to {stationName(destination)}.</p>
        <p>{boarding.choice ? 'Time to start the estimated walk' : 'Time until destination Cosmic Silence'}{' '}
          <Countdown until={boardingCutoff(final.depart, boarding.choice)} now={now} /></p>
        <JourneyCard key={final.legs[0].from.id} journey={final} buffer={buffer} walkMs={boarding.choice?.walkMs ?? 0}
          liveFresh={evidence?.railFresh ?? false} alertsFresh={evidence?.alertsFresh ?? false}
          originalScheduledDepart={result.scheduledFinalDepart ?? last?.depart ?? final.depart} revisedFinalDepart={final.depart}
          promotionReason={canceledCount
            ? `${canceledCount} confirmed cancellation(s)`
            : 'No confirmed schedule change'}
          threateningLeg={finalThreateningLeg} final />
        <p>Transfers use the selected buffer. Connecting trains may leave as shown without waiting.</p>
        {remaining.length > 1 && <details><summary>Alternative journeys ({remaining.length - 1})</summary>
          {remaining.slice(0, -1).slice(0, limit).map(journey =>
            <JourneyCard key={journey.legs[0].from.id} journey={journey} buffer={buffer} walkMs={boarding.choice?.walkMs ?? 0}
              liveFresh={evidence?.railFresh ?? false} alertsFresh={evidence?.alertsFresh ?? false} />)}
          {remaining.length - 1 > limit && <button type="button" onClick={() => setLimit(limit + pageSize)}>More alternatives</button>}
        </details>}
      </> : walkWarning ? <p>No complete journey remains reachable with the estimated walk to this station.</p>
      : <p role="status"><strong>{!timetable.trips.length ? 'UNVERIFIED' : otherDepartures.length ? 'STRANDFINITY' : 'COSMIC SILENCE'}</strong> ·
        {!timetable.trips.length
          ? ' No active published trips were found for this service day. End of service is unverified.'
          : otherDepartures.length
            ? ' Trains can still be boarded, but none can complete this route with the current timetable and transfer buffer.'
            : ' No boardable trains remain at this origin in the current service night.'}
        {last && <> Last viable boarding time was <ClockTime at={last.depart} />.</>}
      </p>}
      {final && otherDepartures.some(departure => departure.depart > final.depart) &&
        <p><strong>STRANDFINITY</strong> · Later trains leave {stationName(origin)}, but they cannot complete this route.</p>}
      {failures.length > 0 && <details open={!final || undefined}>
        <summary>Unavailable trains or connections ({failures.length})</summary>
        <ul className="journey-failures">{failures.slice(0, limit).map((failure, index) => <Failure
          key={failure.boarding.id + '/' + index} failure={failure} />)}</ul>
        {failures.length > limit && <button type="button" onClick={() => setLimit(limit + pageSize)}>More connections</button>}
      </details>}
    </>}
  </div></>
}
