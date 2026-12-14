import { useEffect, useState } from 'react'
import { advanceSimulation, disableSimulation, enableSimulation, formatAtlantaDateTime,
  parseAtlantaDateTime, useSimulationClock } from './simulation.ts'
import { addDisruptionEvent, resetDisruptions, setAlertExpired, setBackendOffline,
  setStalePredictions, setTripDisruption, removeTripDisruption,
  useDisruptions, useWatchedJourney } from './store.ts'
import { useAppDispatch } from './store.ts'

export default function SimulationClock() {
  const clock = useSimulationClock()
  const watched = useWatchedJourney()
  const disruptions = useDisruptions()
  const dispatch = useAppDispatch()
  const [draft, setDraft] = useState(() => formatAtlantaDateTime(clock.enabled ? clock.now : Date.now()))
  const [selectedLeg, setSelectedLeg] = useState('')
  const [departureDelay, setDepartureDelay] = useState(5)
  const [arrivalDelay, setArrivalDelay] = useState(5)
  const [shortTurnStation, setShortTurnStation] = useState('')
  const [consecutiveCount, setConsecutiveCount] = useState(2)
  useEffect(() => {
    if (clock.enabled) setDraft(formatAtlantaDateTime(clock.now))
  }, [clock.enabled, clock.now])
  function log(text: string) {
    dispatch(addDisruptionEvent({ id: text + '/' + Date.now(), at: clock.now || Date.now(), text }))
  }
  const selected = watched?.legs.find(leg => leg.tripKey === selectedLeg) ?? watched?.legs[0]
  return <section className="simulation-panel" aria-label="Development simulated clock">
    <strong>DEVELOPMENT SIMULATOR</strong>
    {clock.enabled && <span className="simulation-banner" role="status">
      SIMULATION MODE — LIVE PREDICTIONS DISABLED
    </span>}
    <div className="simulation-controls">
      <label>Date and time
        <input type="datetime-local" value={draft} onChange={event => setDraft(event.target.value)} />
      </label>
      {clock.enabled
        ? <>
          <button type="button" onClick={() => disableSimulation()}>Use real time</button>
          {[1, 5, 15].map(minutes => <button key={minutes} type="button"
            onClick={() => advanceSimulation(minutes as 1 | 5 | 15)}>+{minutes} min</button>)}
        </>
        : <button type="button" onClick={() => {
          const instant = parseAtlantaDateTime(draft)
          if (instant !== undefined) enableSimulation(instant)
        }}>Use simulated time</button>}
    </div>
    {clock.enabled && <>
      <div className="disruption-controls">
        {watched && <label>Selected trip
          <select value={selectedLeg} onChange={event => setSelectedLeg(event.target.value)}>
            {watched.legs.map(leg => <option key={leg.tripKey} value={leg.tripKey}>
              {leg.mode === 'bus' ? 'Bus ' : ''}{leg.route} · {leg.from} → {leg.to}
            </option>)}
          </select>
        </label>}
        {selected && <>
          <button type="button" onClick={() => {
            const disruption = { id: selected.tripKey, mode: selected.mode, tripKey: selected.tripKey,
              route: selected.route, canceled: true, departureDelayMs: 0, arrivalDelayMs: 0 }
            dispatch(setTripDisruption(disruption)); log('Cancelled ' + selected.route + ' trip ' + selected.tripKey)
          }}>Cancel trip</button>
          <button type="button" onClick={() => {
            dispatch(removeTripDisruption(selected.tripKey)); log('Reinstated ' + selected.route + ' trip ' + selected.tripKey)
          }}>Reinstate trip</button>
          <label>Departure delay
            <select value={departureDelay} onChange={event => setDepartureDelay(Number(event.target.value))}>
              {[1, 5, 10, 15, 30].map(minutes => <option key={minutes} value={minutes}>+{minutes} min</option>)}
            </select>
          </label>
          <label>Arrival delay
            <select value={arrivalDelay} onChange={event => setArrivalDelay(Number(event.target.value))}>
              {[1, 5, 10, 15, 30].map(minutes => <option key={minutes} value={minutes}>+{minutes} min</option>)}
            </select>
          </label>
          <button type="button" onClick={() => {
            dispatch(setTripDisruption({ id: selected.tripKey, mode: selected.mode, tripKey: selected.tripKey,
              route: selected.route, canceled: false, departureDelayMs: departureDelay * 60_000,
              arrivalDelayMs: arrivalDelay * 60_000 }))
            log('Delayed ' + selected.route + ' by ' + departureDelay + ' min departure / ' + arrivalDelay + ' min arrival')
          }}>Apply delay</button>
          <label>Short-turn at
            <input value={shortTurnStation} onChange={event => setShortTurnStation(event.target.value)} placeholder="Intermediate station" />
          </label>
          <button type="button" disabled={selected.mode !== 'rail' || !shortTurnStation.trim()}
            onClick={() => {
              dispatch(setTripDisruption({ id: selected.tripKey, mode: selected.mode, tripKey: selected.tripKey,
                route: selected.route, canceled: false, departureDelayMs: 0, arrivalDelayMs: 0,
                shortTurnStation: shortTurnStation.trim() }))
              log(selected.route + ' short-turn at ' + shortTurnStation.trim())
            }}>Apply short-turn</button>
          <label>Consecutive cancellations
            <select value={consecutiveCount} onChange={event => setConsecutiveCount(Number(event.target.value))}>
              {[2, 3, 4, 5].map(count => <option key={count} value={count}>{count} trips</option>)}
            </select>
          </label>
          <button type="button" onClick={() => {
            for (let index = 0; index < consecutiveCount; index++) {
              dispatch(setTripDisruption({ id: selected.tripKey + '/consecutive/' + index,
                mode: selected.mode, tripKey: index === 0 ? selected.tripKey : selected.tripKey + '/next/' + index,
                route: selected.route, canceled: true, departureDelayMs: 0, arrivalDelayMs: 0 }))
            }
            log('Cancelled ' + consecutiveCount + ' consecutive ' + selected.route + ' trips')
          }}>Cancel consecutive</button>
        </>}
        <button type="button" onClick={() => {
          dispatch(setStalePredictions(!disruptions.stalePredictions))
          log(disruptions.stalePredictions ? 'Restored live prediction freshness' : 'Marked live predictions stale')
        }}>{disruptions.stalePredictions ? 'Restore predictions' : 'Make predictions stale'}</button>
        <button type="button" onClick={() => {
          dispatch(setBackendOffline(!disruptions.backendOffline))
          log(disruptions.backendOffline ? 'Restored backend connectivity' : 'Simulated backend connectivity loss')
        }}>{disruptions.backendOffline ? 'Restore backend' : 'Lose backend'}</button>
        <button type="button" onClick={() => {
          dispatch(setAlertExpired(!disruptions.alertExpired))
          log(disruptions.alertExpired ? 'Restored service alert coverage' : 'Expired service alerts')
        }}>{disruptions.alertExpired ? 'Restore alerts' : 'Expire alerts'}</button>
        <button type="button" onClick={() => {
          dispatch(resetDisruptions()); log('Reset all simulated disruptions')
        }}>Reset disruptions</button>
      </div>
      <div className="disruption-log" aria-label="Simulation event log">
        <strong>Simulation event log</strong>
        <ol>{[...disruptions.events].reverse().map(event =>
          <li key={event.id}>{formatAtlantaDateTime(event.at)} · {event.text}</li>)}</ol>
      </div>
    </>}
  </section>
}
