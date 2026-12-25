// YOUR WAY BACK — unified passenger-facing return-journey intelligence interface.
// Orchestrates existing Trainfinity intelligence services without replacing them.

import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { atlantaZone } from '../shared/atlantaTime.ts'
import scheduleUrl from './data/martaSchedule.json?url'
import tripsUrl from './data/martaAlertIndex.json?url'
import type { RailSchedule } from './departures.ts'
import type { RailTripIndex } from '../shared/railTrips.ts'
import { materializeJourneys, journeyEvidence, minuteMs, operatingDay } from './journeyTimetable.ts'
import { railStations } from './railNetwork.ts'
import { evaluateReturnJourney, RETURN_JOURNEY_TYPES, type ReturnJourneyRequest, type ReturnJourneyType,
  type ReturnJourneyEvaluation, validateReturnJourneyRequest } from './returnJourney.ts'
import type { ReturnJourneyInputs } from './returnJourney.ts'
import type { BusDeparture } from '../server/lastBusfinity.ts'
import { useBusCatalog } from './useBus.ts'
import { useRailSnapshot, useRailFailed, useRailPending } from './store.ts'
import { useServiceAlerts } from './useServiceAlerts.ts'
import { useNowTick } from './useNow.ts'
import { getSimulationNow } from './simulation.ts'

const stations = new Map(railStations.map(station => [station.id, station.name]))
const stationName = (id: string) => stations.get(id) ?? id
const stationOptions = [...railStations].sort((a, b) => a.name.localeCompare(b.name))
const time = new Intl.DateTimeFormat('en-US', {
  timeZone: atlantaZone, weekday: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
})
type StaticData = [RailSchedule, RailTripIndex]
let dataRequest: Promise<StaticData> | undefined

async function read<T>(url: string): Promise<T> {
  const response = await fetch(url, { signal: AbortSignal.timeout(12_000) })
  if (!response.ok) throw new Error('Timetable unavailable')
  return (await response.json()) as T
}

function loadData() {
  dataRequest ??= Promise.all([read<RailSchedule>(scheduleUrl), read<RailTripIndex>(tripsUrl)]).catch(error => {
    dataRequest = undefined
    throw error
  })
  return dataRequest
}

const minutes = (ms: number) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(ms / minuteMs)

function ClockTime({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{time.format(at)}</time>
}

const typeLabels: Record<ReturnJourneyType, string> = {
  PARKED_CAR: 'My car is parked at a station',
  PICKUP: 'Someone is picking me up',
  WALKING: 'I am walking from a station or stop',
  CONNECTING_BUS: 'I am connecting to a bus',
  BUS_ONLY: 'I am traveling by bus',
}

interface ReturnJourneyForm {
  originId: string
  destinationId: string
  journeyType: ReturnJourneyType
  busRoute: string
  busDirection: string
  busBoardingStopId: string
  busDestinationStopId: string
  walkingMinutes: string
}

function emptyForm(): ReturnJourneyForm {
  return { originId: '', destinationId: '', journeyType: 'PARKED_CAR', busRoute: '', busDirection: '', busBoardingStopId: '', busDestinationStopId: '', walkingMinutes: '' }
}

function mapBusDepartures(board: { departures: { id: string; route: string; destination: string; scheduled: number; expected: number; basis: string; status?: string }[] }, stopId: string, serviceDate: string): BusDeparture[] {
  return board.departures.map(departure => ({
    tripId: departure.id, routeId: departure.route, stopId, direction: '', destination: departure.destination,
    serviceDate, scheduledTime: departure.scheduled, predictedTime: departure.expected ?? null,
    cancelled: departure.status === 'canceled', realTimeKnown: departure.basis !== 'scheduled',
  }))
}

const YourWayBack = memo(function YourWayBack() {
  const snapshot = useRailSnapshot()
  const railFailed = useRailFailed()
  const railPending = useRailPending()
  const { snapshot: alerts } = useServiceAlerts()
  const catalog = useBusCatalog(true)
  const now = useNowTick(1_000)
  const [data, setData] = useState<StaticData>()
  const [loadFailed, setLoadFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [form, setForm] = useState<ReturnJourneyForm>(emptyForm)
  const [buffer, setBuffer] = useState(5)
  const [busData, setBusData] = useState<{ departures: { id: string; route: string; destination: string; scheduled: number; expected: number; basis: string; status?: string }[] } | null>(null)
  const [busFailed, setBusFailed] = useState(false)

  useEffect(() => {
    let active = true
    void loadData().then(value => { if (active) setData(value) }, () => { if (active) setLoadFailed(true) })
    return () => { active = false }
  }, [attempt])

  const day = operatingDay(now)
  const clockMinute = Math.floor(now / minuteMs) * minuteMs
  const railStatus = snapshot?.status
  const railRefreshedAt = snapshot?.lastSuccessfulRefresh
  const railArrivals = snapshot?.arrivals
  const railEvidenceInput = useMemo(() => railStatus && railRefreshedAt && railArrivals
    ? { status: railStatus, lastSuccessfulRefresh: railRefreshedAt, arrivals: railArrivals } : undefined,
  [railStatus, railRefreshedAt, railArrivals])
  const timetable = useMemo(() => data ? materializeJourneys(data[1], data[0], stations, day) : undefined, [data, day])
  const evidence = useMemo(() => {
    if (!timetable?.covered) return undefined
    return journeyEvidence(timetable, stations, clockMinute, railEvidenceInput, alerts)
  }, [timetable, clockMinute, railEvidenceInput, alerts])

  const origin = form.originId
  const destination = form.destinationId
  const journeyType = form.journeyType
  const selection = origin && destination && origin !== destination
  const busNeeded = journeyType === 'CONNECTING_BUS' || journeyType === 'BUS_ONLY'
  const busStopForBoard = journeyType === 'CONNECTING_BUS' || journeyType === 'BUS_ONLY' ? form.busBoardingStopId : ''

  const refreshBus = useCallback(async () => {
    if (!busStopForBoard) return
    try {
      const response = await fetch('/api/bus/stops/' + encodeURIComponent(busStopForBoard), { signal: AbortSignal.timeout(12_000) })
      if (!response.ok) { setBusFailed(true); setBusData(null); return }
      const board = await response.json()
      setBusData(board)
      setBusFailed(false)
    } catch { setBusFailed(true); setBusData(null) }
  }, [busStopForBoard])

  useEffect(() => {
    if (busNeeded && busStopForBoard) void refreshBus()
  }, [busNeeded, busStopForBoard, refreshBus])

  const busDepartures: BusDeparture[] = useMemo(() => {
    if (!busData) return []
    const serviceDate = timetable?.serviceDate ?? new Date(now).toISOString().slice(0, 10)
    return mapBusDepartures(busData, busStopForBoard || 'unknown', serviceDate)
  }, [busData, busStopForBoard, now, timetable])

  const inputs: ReturnJourneyInputs = useMemo(() => ({
    railTimetable: timetable ?? null, railEvidence: evidence ?? null, busDepartures,
    stationNames: stations, walkingDurationsMs: new Map(), transferBufferMinutes: buffer,
    historicalReliability: null,
  }), [timetable, evidence, busDepartures, buffer])

  const request: ReturnJourneyRequest = useMemo(() => ({
    originId: origin, originName: stationName(origin), originMode: 'rail',
    endpointId: destination, endpointName: stationName(destination), endpointMode: 'rail',
    journeyType,
    segments: [{ originId: origin, originName: stationName(origin), destinationId: destination, destinationName: stationName(destination), mode: 'rail', required: true }],
    ...(journeyType === 'CONNECTING_BUS' ? { busConnection: { routeId: form.busRoute, direction: form.busDirection, stopId: form.busBoardingStopId, stopName: form.busBoardingStopId, destinationStopId: form.busDestinationStopId, destinationStopName: form.busDestinationStopId } } : {}),
    requestedDeparture: undefined,
    transferPreferences: journeyType === 'WALKING' && form.walkingMinutes ? { maxWalkingMinutes: Number(form.walkingMinutes) || undefined } : undefined,
    walkingDurationMs: journeyType === 'WALKING' && form.walkingMinutes ? (Number(form.walkingMinutes) || 0) * minuteMs : undefined,
  }), [origin, destination, journeyType, form.busRoute, form.busDirection, form.busBoardingStopId, form.busDestinationStopId, form.walkingMinutes])

  const evaluation: ReturnJourneyEvaluation | undefined = useMemo(() => {
    if (!selection || !timetable || !evidence) return undefined
    const errors = validateReturnJourneyRequest(request)
    if (errors.length) return undefined
    return evaluateReturnJourney(request, inputs, getSimulationNow())
  }, [request, inputs, selection, timetable, evidence])

  const handleTypeChange = useCallback((next: ReturnJourneyType) => {
    setForm(current => ({
      ...current, journeyType: next,
      ...(next === 'CONNECTING_BUS' || next === 'BUS_ONLY' ? {} : { busRoute: '', busDirection: '', busStop: '' }),
    }))
    setBusData(null)
    setBusFailed(false)
  }, [])

  const handleOriginChange = useCallback((value: string) => setForm(current => ({ ...current, originId: value })), [])
  const handleDestinationChange = useCallback((value: string) => setForm(current => ({ ...current, destinationId: value })), [])
  const handleBusRouteChange = useCallback((value: string) => setForm(current => ({ ...current, busRoute: value })), [])
  const handleBusDirectionChange = useCallback((value: string) => setForm(current => ({ ...current, busDirection: value })), [])
  const handleBusBoardingStopChange = useCallback((value: string) => setForm(current => ({ ...current, busBoardingStopId: value })), [])
  const handleBusDestinationStopChange = useCallback((value: string) => setForm(current => ({ ...current, busDestinationStopId: value })), [])
  const handleWalkingChange = useCallback((value: string) => setForm(current => ({ ...current, walkingMinutes: value })), [])

  const busRouteOptions = useMemo(() => {
    const routes = catalog.data?.routes ?? {}
    return Object.entries(routes).map(([id, route]) => ({ id, name: route[1] }))
  }, [catalog.data])

  const busDirectionOptions = ['N', 'S', 'E', 'W']
  const busStopOptions = useMemo(() => {
    const stops = catalog.data?.stops ?? {}
    return Object.entries(stops).map(([id, stop]) => ({ id, name: stop[0] }))
  }, [catalog.data])

  const statusLabels: Record<ReturnJourneyEvaluation['status'], string> = {
    RETURN_JOURNEY_AVAILABLE: 'Return journey available',
    RETURN_JOURNEY_AT_RISK: 'Return journey at risk',
    FINAL_RETURN_OPPORTUNITY_APPROACHING: 'Final return opportunity approaching',
    EARLIER_DEPARTURE_REQUIRED: 'Earlier departure required',
    NO_REMAINING_SCHEDULED_RETURN_JOURNEY: 'No remaining scheduled return journey',
    NO_SUPPORTED_VIABLE_RETURN_JOURNEY: 'No supported viable return journey',
    RETURN_JOURNEY_STATUS_UNKNOWN: 'Return journey status unknown',
    INSUFFICIENT_DATA: 'Insufficient data',
  }

  if (!data && !loadFailed) {
    return <section className="journey-panel" aria-label="Your Way Back"><p role="status">Loading MARTA timetable…</p></section>
  }
  if (loadFailed) {
    return <section className="journey-panel" aria-label="Your Way Back"><p role="status"><strong>UNVERIFIED</strong> · Timetable unavailable.
      <button type="button" onClick={() => { setLoadFailed(false); setAttempt(attempt + 1) }}>Retry</button></p></section>
  }
  if (!timetable?.covered) {
    return <section className="journey-panel" aria-label="Your Way Back"><p role="status"><strong>UNVERIFIED</strong> · No published timetable covers this service night.</p></section>
  }

  return (
    <section className="journey-panel your-way-back" aria-label="Your Way Back">
      <header className="your-way-back-header">
        <h1>YOUR WAY BACK</h1>
        <p>Where are you heading back to?</p>
      </header>

      <div className="your-way-back-controls">
        <div className="your-way-back-field">
          <label>Origin station<span aria-hidden="true">*</span></label>
          <select value={origin} onChange={event => handleOriginChange(event.target.value)} disabled={!selection && false}>
            <option value="">Choose a station</option>
            {stationOptions.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
          </select>
        </div>
        <div className="your-way-back-field">
          <label>Destination<span aria-hidden="true">*</span></label>
          <select value={destination} onChange={event => handleDestinationChange(event.target.value)}>
            <option value="">Choose a station or stop</option>
            {stationOptions.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
          </select>
        </div>
        <div className="your-way-back-field">
          <label>Return journey type</label>
          <select value={journeyType} onChange={event => handleTypeChange(event.target.value as ReturnJourneyType)}>
            {RETURN_JOURNEY_TYPES.map(type => <option key={type} value={type}>{typeLabels[type]}</option>)}
          </select>
        </div>
        <div className="your-way-back-field your-way-back-field-bus" style={{ display: busNeeded ? '' : 'none' }}>
          <label>Connecting bus route</label>
          <select value={form.busRoute} onChange={event => handleBusRouteChange(event.target.value)}>
            <option value="">Choose a route</option>
            {busRouteOptions.map(route => <option key={route.id} value={route.id}>{route.name}</option>)}
          </select>
        </div>
        <div className="your-way-back-field your-way-back-field-bus" style={{ display: busNeeded ? '' : 'none' }}>
          <label>Direction</label>
          <select value={form.busDirection} onChange={event => handleBusDirectionChange(event.target.value)}>
            <option value="">Any</option>
            {busDirectionOptions.map(direction => <option key={direction} value={direction}>{direction}</option>)}
          </select>
        </div>
        <div className="your-way-back-field your-way-back-field-bus" style={{ display: busNeeded ? '' : 'none' }}>
          <label>Boarding stop</label>
          <select value={form.busBoardingStopId} onChange={event => handleBusBoardingStopChange(event.target.value)}>
            <option value="">Choose a stop</option>
            {busStopOptions.map(stop => <option key={stop.id} value={stop.id}>{stop.name}</option>)}
          </select>
        </div>
        <div className="your-way-back-field your-way-back-field-bus" style={{ display: busNeeded ? '' : 'none' }}>
          <label>Destination stop</label>
          <select value={form.busDestinationStopId} onChange={event => handleBusDestinationStopChange(event.target.value)}>
            <option value="">Choose a stop</option>
            {busStopOptions.map(stop => <option key={stop.id} value={stop.id}>{stop.name}</option>)}
          </select>
        </div>
        <div className="your-way-back-field" style={{ display: journeyType === 'WALKING' ? '' : 'none' }}>
          <label>Estimated walking time (minutes)</label>
          <input type="number" min="0" value={form.walkingMinutes} onChange={event => handleWalkingChange(event.target.value)} />
        </div>
        <div className="your-way-back-field">
          <label>Minimum transfer buffer (minutes)</label>
          <select value={buffer} onChange={event => setBuffer(Number(event.target.value))}>
            {Array.from({ length: 30 }, (_, index) => index + 1).map(value => <option key={value} value={value}>{value} min</option>)}
          </select>
        </div>
        {selection && origin === destination && <p>Choose a different destination.</p>}
        {!selection && <p role="status">Select an origin and destination to evaluate your return journey.</p>}
      </div>

      {selection && origin !== destination && timetable && evidence && <>
        <div className="your-way-back-result">
          <h2>Can I still get back?</h2>
          {evaluation ? <>
            <div className="your-way-back-status">
              <span className={'status-badge status-' + evaluation.status.toLowerCase().replace(/\s/g, '-')}>{statusLabels[evaluation.status]}</span>
              {evaluation.deathGate !== 'RETURN OPPORTUNITY REMAINING' && <span className="death-gate">{evaluation.deathGate}</span>}
            </div>
            <div className="your-way-back-metrics">
              <div className="your-way-back-metric">
                <span className="label">Latest supported departure</span>
                <span className="value">{evaluation.latestViablePredictedDeparture != null ? <ClockTime at={evaluation.latestViablePredictedDeparture} /> : '—'}</span>
              </div>
              {evaluation.latestViableScheduledDeparture != null && evaluation.latestViableScheduledDeparture !== evaluation.latestViablePredictedDeparture && <div className="your-way-back-metric">
                <span className="label">Latest scheduled departure</span>
                <span className="value"><ClockTime at={evaluation.latestViableScheduledDeparture} /></span>
              </div>}
              {evaluation.recommendedEarlierDeparture != null && <div className="your-way-back-metric your-way-back-metric-warning">
                <span className="label">Recommended earlier departure</span>
                <span className="value"><ClockTime at={evaluation.recommendedEarlierDeparture} /></span>
              </div>}
            </div>
            {evaluation.limitingSegment && <div className="your-way-back-limiting">
              <strong>Limiting connection:</strong> {evaluation.limitingSegment.originName} → {evaluation.limitingSegment.destinationName} ({evaluation.limitingSegment.route})
              {evaluation.limitingFactor && <span> · {evaluation.limitingFactor}</span>}
            </div>}
            {evaluation.confirmedCancellations.length > 0 && <div className="your-way-back-cancellations">
              <strong>Confirmed cancellation(s):</strong> {evaluation.confirmedCancellations.join(', ')}
            </div>}
            <div className="your-way-back-rescue">
              <h3>Alternatives</h3>
              <ul>{evaluation.rescue.filter(option => option.valid).map(option => <li key={option.label}>{option.label} · {option.description}</li>)}
                {evaluation.rescue.filter(option => !option.valid).length > 0 && <li><em>A different station cannot substitute for your destination.</em></li>}
              </ul>
            </div>
            {evaluation.freshness.evidenceLabels.length > 0 && <div className="your-way-back-evidence">
              <h3>Evidence</h3>
              <ul>{evaluation.freshness.evidenceLabels.map(label => <li key={label}>{label}</li>)}
                {evaluation.freshness.limitations.map(limitation => <li key={limitation}><em>{limitation}</em></li>)}
              </ul>
            </div>}
          </> : <p role="status">Validating selections…</p>}

          <h3>Journey timeline</h3>
          {evaluation ? <>
            <ol className="your-way-back-timeline">
              {evaluation.segments.map(segment => (
                <li key={segment.index} className={`segment ${segment.limiting ? 'limiting' : ''} ${segment.cancelled ? 'cancelled' : ''}`}>
                  <div className="segment-header">
                    <strong>{segment.route}</strong>
                    <span className="segment-times"><ClockTime at={segment.depart} /> → <ClockTime at={segment.arrive} /></span>
                    <span className="segment-basis">{segment.departureBasis}</span>
                    {segment.cancelled && <span className="segment-cancelled">CANCELLED</span>}
                    {segment.limiting && <span className="segment-limiting">LIMITING</span>}
                  </div>
                  <div className="segment-detail">
                    {stationName(segment.originId)} → {stationName(segment.destinationId)}
                    {segment.transfers.length > 0 && <span> · {segment.transfers.length} transfer(s)</span>}
                  </div>
                  {segment.transfers.map((transfer, index) => (
                    <div key={index} className="segment-transfer">
                      Transfer at {transfer.station} · {minutes(transfer.marginMs)} min margin · {transfer.risk}
                      {transfer.cancelled && <span className="segment-cancelled"> CANCELLED</span>}
                    </div>
                  ))}
                </li>
              ))}
            </ol>
            {evaluation.remainingEligibleDepartures.length > 0 && <p>
              {evaluation.remainingEligibleDepartures.length} remaining eligible departure{s(evaluation.remainingEligibleDepartures.length)}.
            </p>}
          </> : <p role="status">No journey timeline available.</p>}
        </div>
      </>}

      {railPending && <p role="status">Refreshing rail feed…</p>}
      {railFailed && <p role="status">Rail feed unavailable. Showing scheduled times only.</p>}
      {busNeeded && busFailed && <p role="status">Bus departures unavailable.</p>}
    </section>
  )
})

function s(count: number) {
  return count === 1 ? '' : 's'
}

export default YourWayBack
