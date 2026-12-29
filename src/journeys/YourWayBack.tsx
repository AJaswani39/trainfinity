// YOUR WAY BACK — unified passenger-facing return-journey intelligence interface.
// Orchestrates existing Trainfinity intelligence services without replacing them.

import { memo, useCallback, useMemo, useState, useId } from 'react'
import { time } from '../format.ts'
import { railStations } from '../railNetwork.ts'
import { RETURN_JOURNEY_TYPES, validateReturnJourneyRequest } from './returnJourney.ts'
import type { ReturnJourneyType, ReturnJourneyEvaluation } from './returnJourney.ts'
import { buildReturnJourneyRequest, isReturnJourneyForm } from './returnJourneyForm.ts'
import type { ReturnJourneyForm } from './returnJourneyForm.ts'
import { useBusCatalog } from '../useBus.ts'
import { useDisplayPreference, isTransferBuffer } from '../useDisplayPreferences.ts'
import { useAppDispatch, watchJourney } from '../store.ts'
import { useReturnJourney } from './useReturnJourney.ts'
import { createWatchedJourney } from './journeyWatch.ts'
import { minuteMs } from './journeyTimetable.ts'

const stations = new Map(railStations.map(station => [station.id, station.name]))
const stationOptions = [...railStations].sort((a, b) => a.name.localeCompare(b.name))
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

function emptyForm(): ReturnJourneyForm {
  return { originId: '', destinationId: '', journeyType: 'PARKED_CAR', busRoute: '', walkingMinutes: '' }
}

function BusStopPicker({ label, value, onChange, options }: {
  label: string; value: string; onChange: (id: string) => void; options: { id: string; name: string }[]
}) {
  const id = useId()
  const [query, setQuery] = useState('')
  const term = query.trim().toLowerCase()
  const matches = term.length < 2 ? [] : options.filter(option =>
    (option.name + ' ' + option.id).toLowerCase().includes(term)).slice(0, 30)
  return <div className="your-way-back-field">
    <label htmlFor={id}>{label}</label>
    <input id={id} type="search" value={query} placeholder="Search stop name or ID"
      onChange={event => setQuery(event.target.value)} />
    {term.length >= 2 && <select aria-label={label + ' search results'} value={value}
      onChange={event => onChange(event.target.value)}>
      <option value="">Choose a matching stop</option>
      {value && !matches.some(option => option.id === value) &&
        <option value={value}>{options.find(option => option.id === value)?.name ?? value}</option>}
      {matches.map(option => <option key={option.id} value={option.id}>{option.name} · {option.id}</option>)}
    </select>}
    {value && <p>Selected: {options.find(option => option.id === value)?.name ?? value}</p>}
    {term.length >= 2 && !matches.length && <p role="status">No matching stops.</p>}
    {matches.length === 30 && <p>Showing the first 30 matches. Refine your search.</p>}
  </div>
}

const YourWayBack = memo(function YourWayBack() {
  const catalog = useBusCatalog(true)
  const dispatch = useAppDispatch()
  const [form, setForm] = useDisplayPreference('return-planner', emptyForm, isReturnJourneyForm)
  const [buffer, setBuffer] = useDisplayPreference('return-buffer', 5, isTransferBuffer)
  const origin = form.originId
  const destination = form.destinationId
  const journeyType = form.journeyType
  const selection = origin && destination && (journeyType === 'CONNECTING_BUS' || origin !== destination)
  const busNeeded = journeyType === 'CONNECTING_BUS' || journeyType === 'BUS_ONLY'
  const request = useMemo(() => buildReturnJourneyRequest(form, stations, catalog.data), [form, catalog.data])
  const { evaluation, loading, error, retry } = useReturnJourney(request, buffer)
  const errors = validateReturnJourneyRequest(request)
  const handleTypeChange = useCallback((next: ReturnJourneyType) => setForm(current => ({
    ...emptyForm(), journeyType: next,
    originId: (current.journeyType === 'BUS_ONLY') === (next === 'BUS_ONLY') ? current.originId : '',
    destinationId: (current.journeyType === 'BUS_ONLY' || current.journeyType === 'CONNECTING_BUS')
      === (next === 'BUS_ONLY' || next === 'CONNECTING_BUS') ? current.destinationId : '',
  })), [setForm])
  const handleOriginChange = useCallback((value: string) => setForm(current => ({ ...current, originId: value })), [setForm])
  const handleDestinationChange = useCallback((value: string) => setForm(current => ({ ...current, destinationId: value })), [setForm])
  const handleBusRouteChange = useCallback((value: string) => setForm(current => ({ ...current, busRoute: value })), [setForm])
  const handleWalkingChange = useCallback((value: string) => setForm(current => ({ ...current, walkingMinutes: value })), [setForm])

  const busRouteOptions = useMemo(() => {
    const routes = catalog.data?.routes ?? {}
    return Object.entries(routes).map(([id, route]) => ({ id, name: route[0] + ' · ' + route[1] }))
  }, [catalog.data])

  const busStopOptions = useMemo(() => {
    const stops = catalog.data?.stops ?? {}
    const route = form.busRoute
    return Object.entries(stops)
      .filter(([, stop]) => !route || stop[3].includes(route))
      .map(([id, stop]) => ({ id, name: stop[0] }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }, [catalog.data, form.busRoute])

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

  return (
    <section className="journey-panel your-way-back" aria-label="Journey planner">
      <header className="your-way-back-header">
        <h1>Journey planner</h1>
        <p>Where are you heading back to?</p>
      </header>

      <div className="your-way-back-controls">
        <div className="your-way-back-field">
          <label htmlFor="return-type">Return journey type</label>
          <select id="return-type" value={journeyType} onChange={event => handleTypeChange(event.target.value as ReturnJourneyType)}>
            {RETURN_JOURNEY_TYPES.map(type => <option key={type} value={type}>{typeLabels[type]}</option>)}
          </select>
        </div>
        {busNeeded && <div className="your-way-back-field">
          <label htmlFor="return-stop-route">Find stops on route (optional)</label>
          <select id="return-stop-route" value={form.busRoute} onChange={event => handleBusRouteChange(event.target.value)}>
            <option value="">All routes</option>
            {busRouteOptions.map(route => <option key={route.id} value={route.id}>{route.name}</option>)}
          </select>
        </div>}
        {journeyType === 'BUS_ONLY'
          ? <BusStopPicker label="Origin bus stop" value={origin} onChange={handleOriginChange} options={busStopOptions} />
          : <div className="your-way-back-field">
            <label htmlFor="return-origin">Origin station</label>
            <select id="return-origin" value={origin} onChange={event => handleOriginChange(event.target.value)}>
              <option value="">Choose a station</option>
              {stationOptions.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
            </select>
          </div>}
        {busNeeded
          ? <BusStopPicker label="Final destination bus stop" value={destination} onChange={handleDestinationChange} options={busStopOptions} />
          : <div className="your-way-back-field">
            <label htmlFor="return-destination">Destination station</label>
            <select id="return-destination" value={destination} onChange={event => handleDestinationChange(event.target.value)}>
              <option value="">Choose a station</option>
              {stationOptions.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
            </select>
          </div>}
        {busNeeded && <p>The planner selects the routes and transfer stops needed to reach your final stop.</p>}
        {busNeeded && catalog.failed && <p role="status">Bus stop catalog unavailable.
          <button type="button" onClick={catalog.retry}>Retry catalog</button></p>}
        <div className="your-way-back-field" style={{ display: journeyType === 'WALKING' ? '' : 'none' }}>
          <label htmlFor="return-walk">Estimated walking time (minutes)</label>
          <input id="return-walk" type="number" min="0" value={form.walkingMinutes} onChange={event => handleWalkingChange(event.target.value)} />
        </div>
        <div className="your-way-back-field">
          <label htmlFor="return-buffer">Minimum transfer buffer (minutes)</label>
          <select id="return-buffer" value={buffer} onChange={event => setBuffer(Number(event.target.value))}>
            {Array.from({ length: 30 }, (_, index) => index + 1).map(value => <option key={value} value={value}>{value} min</option>)}
          </select>
        </div>
        {origin && destination && origin === destination && journeyType !== 'CONNECTING_BUS' && <p>Choose a different destination.</p>}
        {!selection && <p role="status">Select an origin and destination to evaluate your return journey.</p>}
      </div>

      {selection && errors.length > 0 && <ul role="status">{errors.map(error => <li key={error.field}>{error.message}</li>)}</ul>}
      {loading && <p role="status">Planning your return journey…</p>}
      {selection && !errors.length && !!evaluation && <>
        <div className="your-way-back-result">
          <h2>Can I still get back?</h2>
          {evaluation ? <>
            <div className="your-way-back-status">
              <span className={'status-badge status-' + evaluation.status.toLowerCase().replace(/\s/g, '-')}>{statusLabels[evaluation.status]}</span>
              {evaluation.deathGate !== 'RETURN OPPORTUNITY REMAINING' && <span className="death-gate">{evaluation.deathGate}</span>}
            </div>
            {evaluation.viable && evaluation.freshness.predictionsFresh && <button type="button" className="board-button"
              onClick={() => dispatch(watchJourney(createWatchedJourney(evaluation, evaluation.itineraries.at(-1)!, buffer)))}>
              Watch this journey</button>}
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
                    {segment.originName} → {segment.destinationName}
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

      {error && <p role="status">Journey refresh unavailable. Retained results are unverified.
        <button type="button" onClick={retry}>Retry</button></p>}
    </section>
  )
})

function s(count: number) {
  return count === 1 ? '' : 's'
}

export default YourWayBack
