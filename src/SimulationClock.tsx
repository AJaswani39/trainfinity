import { useEffect, useState } from 'react'
import { advanceSimulation, disableSimulation, enableSimulation, formatAtlantaDateTime,
  parseAtlantaDateTime, useSimulationClock } from './simulation.ts'

export default function SimulationClock() {
  const clock = useSimulationClock()
  const [draft, setDraft] = useState(() => formatAtlantaDateTime(clock.enabled ? clock.now : Date.now()))
  useEffect(() => {
    if (clock.enabled) setDraft(formatAtlantaDateTime(clock.now))
  }, [clock.enabled, clock.now])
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
  </section>
}
