import { memo, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { AlertTriangle } from 'lucide-react'
import { atlantaZone } from '../shared/atlantaTime.ts'
import { stationKey } from '../shared/stationNames.ts'
import type { PredictionReport, DataQualityWarning, PredictionHorizon, PredictionAccuracyStats } from '../shared/history.ts'
import { railLines, railStations } from './railNetwork.ts'
import { isDisconnected, useConnectivity } from './connectivity.ts'
import { fetchApi } from './transitApi.ts'

const clock = new Intl.DateTimeFormat('en-US', {
  timeZone: atlantaZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
})

function Time({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{clock.format(at)}</time>
}

function number(value: number | null) {
  return value === null ? '—' : value.toLocaleString()
}

function seconds(value: number | null) {
  return value === null ? '—' : value.toFixed(1) + ' s'
}

function ms(value: number | null) {
  return value === null ? '—' : (value / 1000).toFixed(1) + ' s'
}

const HORIZONS: PredictionHorizon[] = [1, 3, 5, 10, 15, 30]

async function predictionJson<T>(query: string, signal?: AbortSignal): Promise<T> {
  const response = await fetchApi('/api/history/predictions' + query, { signal })
  if (!response.ok) throw new Error('Prediction report is unavailable')
  return response.json() as Promise<T>
}

interface PredictionFilters {
  mode: string
  line: string
  direction: string
  station: string
  from: string
  to: string
  finalTripsOnly: boolean
}

function SeverityBadge({ severity }: { severity: DataQualityWarning['severity'] }) {
  const label = { info: 'Info', warning: 'Warning', error: 'Error' }[severity]
  return <span className={`severity severity-${severity}`}>{label}</span>
}

function Warnings({ warnings }: { warnings: DataQualityWarning[] }) {
  if (warnings.length === 0) return <p>No data quality warnings.</p>
  return (
    <ul>
      {warnings.map(warning => (
        <li key={warning.code}>
          <SeverityBadge severity={warning.severity} /> {warning.message} <span className="warning-code">({warning.code})</span>
        </li>
      ))}
    </ul>
  )
}

function PredictionMetric({ label, value, note }: { label: string; value: React.ReactNode; note?: string }) {
  return (
    <div className="prediction-metric">
      <div>
        <div className="prediction-metric-value">{value}</div>
        <div className="prediction-metric-label">{label}</div>
        {note && <div className="prediction-metric-note">{note}</div>}
      </div>
    </div>
  )
}

function AccuracyHorizonTable({ group }: { group: { label: string; horizons: Record<PredictionHorizon, PredictionAccuracyStats> } }) {
  return (
    <table className="prediction-table">
      <thead>
        <tr>
          <th>Horizon</th>
          <th>Sample</th>
          <th>MAE</th>
          <th>Median AE</th>
          <th>RMSE</th>
          <th>P90 AE</th>
          <th>Bias</th>
        </tr>
      </thead>
      <tbody>
        {HORIZONS.map(horizon => {
          const stats = group.horizons[horizon]
          return (
            <tr key={horizon}>
              <td>{horizon} min</td>
              <td>{number(stats.sampleSize)}</td>
              <td>{seconds(stats.meanAbsoluteErrorSeconds)}</td>
              <td>{seconds(stats.medianAbsoluteErrorSeconds)}</td>
              <td>{seconds(stats.rmseSeconds)}</td>
              <td>{seconds(stats.p90AbsoluteErrorSeconds)}</td>
              <td>{seconds(stats.biasSeconds)}</td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

function AccuracyGroupTable({ groups, title }: { groups: { label: string; horizons: Record<PredictionHorizon, PredictionAccuracyStats> }[]; title: string }) {
  return (
    <section className="prediction-section">
      <h3>{title} ({groups.length})</h3>
      {groups.length === 0 ? <p>No data.</p> : (
        <div className="prediction-table-wrapper">
          <table className="prediction-table">
            <thead>
              <tr>
                <th>{title}</th>
                <th colSpan={7}>1 min / 3 min / 5 min / 10 min / 15 min / 30 min</th>
              </tr>
              <tr>
                <th></th>
                <th>Sample</th>
                <th>MAE</th>
                <th>Med AE</th>
                <th>RMSE</th>
                <th>P90</th>
                <th>Bias</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {groups.map(group => (
                <tr key={group.label}>
                  <td>{group.label}</td>
                  {HORIZONS.map(horizon => {
                    const stats = group.horizons[horizon]
                    return (
                      <td key={horizon} className="horizon-cell">
                        <div className="horizon-stats">
                          <div className="stat-row"><span className="stat-label">Sample:</span> {number(stats.sampleSize)}</div>
                          <div className="stat-row"><span className="stat-label">MAE:</span> {seconds(stats.meanAbsoluteErrorSeconds)}</div>
                          <div className="stat-row"><span className="stat-label">Med:</span> {seconds(stats.medianAbsoluteErrorSeconds)}</div>
                          <div className="stat-row"><span className="stat-label">RMSE:</span> {seconds(stats.rmseSeconds)}</div>
                          <div className="stat-row"><span className="stat-label">P90:</span> {seconds(stats.p90AbsoluteErrorSeconds)}</div>
                          <div className="stat-row"><span className="stat-label">Bias:</span> {seconds(stats.biasSeconds)}</div>
                        </div>
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="prediction-note">Signed error = predicted − observed. MAE = Mean Absolute Error. Med = Median Absolute Error. RMSE = Root Mean Squared Error. P90 = 90th percentile absolute error. Bias = mean signed error (positive = late predictions).</p>
    </section>
  )
}

function StabilityTable({ groups, title }: { groups: { label: string; stats: { totalPredictions: number; suddenChanges: number; countdownResets: number; frozenPredictions: number; disappearingPredictions: number; reappearingPredictions: number; oscillationEvents: number; persistingBeyondTarget: number } }[]; title: string }) {
  return (
    <section className="prediction-section">
      <h3>{title} ({groups.length})</h3>
      {groups.length === 0 ? <p>No data.</p> : (
        <table className="prediction-table">
          <thead>
            <tr>
              <th>{title}</th>
              <th>Total Predictions</th>
              <th>Sudden Changes</th>
              <th>Countdown Resets</th>
              <th>Frozen</th>
              <th>Disappearing</th>
              <th>Reappearing</th>
              <th>Oscillations</th>
              <th>Persisting Beyond</th>
            </tr>
          </thead>
          <tbody>
            {groups.map(group => (
              <tr key={group.label}>
                <td>{group.label}</td>
                <td>{number(group.stats.totalPredictions)}</td>
                <td>{number(group.stats.suddenChanges)}</td>
                <td>{number(group.stats.countdownResets)}</td>
                <td>{number(group.stats.frozenPredictions)}</td>
                <td>{number(group.stats.disappearingPredictions)}</td>
                <td>{number(group.stats.reappearingPredictions)}</td>
                <td>{number(group.stats.oscillationEvents)}</td>
                <td>{number(group.stats.persistingBeyondTarget)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="prediction-note">Sudden change: target timestamp shift &gt;60s exceeding 2× elapsed time. Countdown reset: target shift &gt;120s forward. Frozen: target unchanged for &gt;5 min while polling continues. Disappearing: gap &gt;3 min after last prediction before target. Reappearing: prediction returns within 30 min after disappearing. Oscillation: 3+ direction reversals of target timestamp. Persisting beyond: prediction continues &gt;60s past target time.</p>
    </section>
  )
}

export default memo(function PredictionDashboard() {
  const initial: PredictionFilters = { mode: 'rail', line: '', direction: '', station: '', from: '', to: '', finalTripsOnly: false }
  const [filters, setFilters] = useState<PredictionFilters>(initial)
  const [report, setReport] = useState<PredictionReport>()
  const [failed, setFailed] = useState(false)
  const { status } = useConnectivity()
  const disconnected = isDisconnected(status)
  const abort = useRef<AbortController | null>(null)
  const [applied, setApplied] = useState<PredictionFilters>(initial)

  useEffect(() => {
    if (disconnected) return
    abort.current = new AbortController()
    const query = new URLSearchParams({
      mode: applied.mode,
      line: applied.line,
      direction: applied.direction,
      station: applied.station,
      from: applied.from,
      to: applied.to,
      finalTripsOnly: String(applied.finalTripsOnly),
    }).toString()
    void predictionJson<PredictionReport>('?' + query, abort.current.signal).then(data => {
      if (abort.current?.signal.aborted) return
      setReport(data); setFailed(false)
    }, () => {
      if (abort.current?.signal.aborted) return
      setFailed(true)
    })
    return () => abort.current?.abort()
  }, [applied, disconnected])

  function apply(event: FormEvent) {
    event.preventDefault()
    setApplied(filters)
    setReport(undefined)
    setFailed(false)
  }

  const modeOptions = [
    { value: 'rail', label: 'Rail' },
    { value: 'bus', label: 'Bus' },
  ]
  const stationOptions = [...railStations].sort((first, second) => first.name.localeCompare(second.name))

  if (failed && !report) return <p>Prediction report unavailable.</p>
  if (!report) return <p>Loading prediction report…</p>

  const { summary, accuracyByHorizon, accuracyByRoute, accuracyByStation, accuracyByDirection, accuracyByHour, accuracyByDayOfWeek, stabilityByRoute, stabilityByStation, cancellationPredictions, finalTripPredictions, observationCoverage, warnings, metricSupport, serviceRange } = report

  return (
    <section className="prediction-dashboard" aria-label="Historical prediction analysis">
      <h2>
        <AlertTriangle size={20} aria-hidden="true" /> Predictionfinity — Historical Prediction Analysis
      </h2>
      <p className="prediction-generated">Report generated <Time at={report.generatedAt} /></p>

      <form className="prediction-filters" onSubmit={apply}>
        <label>
          Mode
          <select value={filters.mode} onChange={event => setFilters({ ...filters, mode: event.target.value })}>
            {modeOptions.map(option => (
              <option key={option.value} value={option.value}>{option.label}</option>
            ))}
          </select>
        </label>
        <label>
          Line / route
          <select value={filters.line} onChange={event => setFilters({ ...filters, line: event.target.value })}>
            <option value="">All</option>
            {railLines.map(line => (
              <option key={line.code} value={line.code}>{line.name} ({line.code})</option>
            ))}
          </select>
        </label>
        <label>
          Direction
          <select value={filters.direction} onChange={event => setFilters({ ...filters, direction: event.target.value })}>
            <option value="">All</option>
            <option value="N">Northbound</option>
            <option value="S">Southbound</option>
            <option value="E">Eastbound</option>
            <option value="W">Westbound</option>
          </select>
        </label>
        <label>
          Station / stop
          <select value={filters.station} onChange={event => setFilters({ ...filters, station: event.target.value })}>
            <option value="">All</option>
            {stationOptions.map(station => (
              <option key={station.id} value={stationKey(station.name)}>{station.name}</option>
            ))}
          </select>
        </label>
        <label>
          From
          <input type="date" value={filters.from} onChange={event => setFilters({ ...filters, from: event.target.value })} />
        </label>
        <label>
          To
          <input type="date" value={filters.to} onChange={event => setFilters({ ...filters, to: event.target.value })} />
        </label>
        <label className="checkbox-label">
          <input type="checkbox" checked={filters.finalTripsOnly} onChange={event => setFilters({ ...filters, finalTripsOnly: event.target.checked })} />
          Final trips only
        </label>
        <button className="board-button" type="submit">Apply filters</button>
        {JSON.stringify(applied) !== JSON.stringify(filters) && <button className="board-button" type="button" onClick={() => setFilters(applied)}>Reset</button>}
      </form>

      <div className="prediction-grid">
        <PredictionMetric label="Total predictions analyzed" value={number(summary.totalPredictionsAnalyzed)} />
        <PredictionMetric label="Unique trip-stop-events" value={number(summary.totalTripStopEvents)} />
        <PredictionMetric label="Accuracy available" value={summary.accuracyAvailable ? 'Yes' : 'No'} note={summary.accuracyAvailable ? 'Verified observations exist' : 'No Arrival inferred events in range'} />
        <PredictionMetric label="Stability available" value={summary.stabilityAvailable ? 'Yes' : 'No'} />
        <PredictionMetric label="Cancellation integration" value={summary.cancellationIntegrationAvailable ? 'Yes' : 'No'} note={summary.cancellationIntegrationAvailable ? 'Confirmed cancellations recorded' : 'No confirmed cancellations in range'} />
        <PredictionMetric label="Final-trip integration" value={summary.finalTripIntegrationAvailable ? 'Yes' : 'No'} note={summary.finalTripIntegrationAvailable ? 'Final trips identified' : 'No final trips in range'} />
      </div>

      <section className="prediction-section">
        <h3>Prediction Accuracy by Forecast Horizon</h3>
        {accuracyByHorizon.length === 0 || accuracyByHorizon[0].horizons[1].sampleSize === 0 ? (
          <p>No verified observations available for accuracy calculation. Accuracy requires Arrival inferred events matched to predictions.</p>
        ) : (
          <AccuracyHorizonTable group={accuracyByHorizon[0]} />
        )}
        <p className="prediction-note">One representative prediction per trip-stop-event per horizon. Forecast horizon windows: prediction timestamp must be within the horizon window before the predicted target time. Duplicate polling snapshots deduplicated by keeping the latest prediction per trip-stop-event per horizon.</p>
      </section>

      <AccuracyGroupTable groups={accuracyByRoute} title="Route" />
      <AccuracyGroupTable groups={accuracyByStation} title="Station" />
      <AccuracyGroupTable groups={accuracyByDirection} title="Direction" />
      <AccuracyGroupTable groups={accuracyByHour} title="Hour of Day" />
      <AccuracyGroupTable groups={accuracyByDayOfWeek} title="Day of Week" />

      <StabilityTable groups={stabilityByRoute} title="Route" />
      <StabilityTable groups={stabilityByStation} title="Station" />

      <section className="prediction-section">
        <h3>Cancellation-Related Prediction Anomalies</h3>
        <div className="prediction-grid">
          <PredictionMetric label="Confirmed cancellations with predictions" value={number(cancellationPredictions.confirmedCancellationsWithPredictions)} />
          <PredictionMetric label="Predictions persisting after cancellation" value={number(cancellationPredictions.predictionsPersistingAfterCancellation)} />
          <PredictionMetric label="Countdown resets after cancellation" value={number(cancellationPredictions.countdownResetsAfterCancellation)} />
          <PredictionMetric label="Predictions reappearing for cancelled trips" value={number(cancellationPredictions.predictionsReappearingForCancelledTrips)} />
          <PredictionMetric label="Reinstatement predictions" value={number(cancellationPredictions.reinstatementPredictions)} />
          <PredictionMetric label="Mean persistence after cancellation" value={ms(cancellationPredictions.meanPersistenceMs)} />
          <PredictionMetric label="Median persistence after cancellation" value={ms(cancellationPredictions.medianPersistenceMs)} />
        </div>
        <p className="prediction-note">Persistence measured from cancellation announcement to last prediction for the same trip-stop-event. Polling intervals and collection gaps mean exact disappearance times are not claimed; only observation intervals are available. Repeated/renewed cancellation alerts are deduplicated.</p>
      </section>

      <section className="prediction-section">
        <h3>Final-Trip Prediction Statistics</h3>
        <div className="prediction-grid">
          <PredictionMetric label="Original final scheduled departures" value={number(finalTripPredictions.originalFinalDepartures)} />
          <PredictionMetric label="Promoted ultimate departures" value={number(finalTripPredictions.promotedUltimateDepartures)} />
          <PredictionMetric label="Final viable journey predictions" value={number(finalTripPredictions.finalViableJourneyPredictions)} />
          <PredictionMetric label="Instability near Death Gates" value={number(finalTripPredictions.instabilityNearDeathGates)} />
          <PredictionMetric label="Predictions persisting for cancelled ultimate trips" value={number(finalTripPredictions.predictionsPersistingForCancelledUltimateTrips)} />
          <PredictionMetric label="Prediction changes affecting final connections" value={number(finalTripPredictions.predictionChangesAffectingFinalConnections)} />
        </div>
        <p className="prediction-note">Integrates with LastTrainfinity (original final departures) and Promotionfinity (promoted ultimate departures). Death Gate = promotion of a final scheduled departure due to confirmed cancellation. Distinction preserved between scheduled, predicted, observed, and confirmed cancelled events.</p>
      </section>

      <section className="prediction-section">
        <h3>Observation Coverage</h3>
        <table>
          <thead><tr><th>Measure</th><th>Value</th></tr></thead>
          <tbody>
            <tr><td>Total service days in range</td><td>{number(observationCoverage.totalServiceDays)}</td></tr>
            <tr><td>Days with predictions</td><td>{number(observationCoverage.daysWithPredictions)}</td></tr>
            <tr><td>Days with verified observations</td><td>{number(observationCoverage.daysWithVerifiedObservations)}</td></tr>
            <tr><td>Prediction sample size</td><td>{number(observationCoverage.predictionSampleSize)}</td></tr>
            <tr><td>Verified observation sample size</td><td>{number(observationCoverage.verifiedObservationSampleSize)}</td></tr>
            <tr><td>Verified observation completeness</td><td>{(observationCoverage.completeness * 100).toFixed(1)}%</td></tr>
            <tr><td>Service date range</td><td>{serviceRange.from && serviceRange.to ? `${serviceRange.from} → ${serviceRange.to}` : 'All retained history'}</td></tr>
          </tbody>
        </table>
      </section>

      <section className="prediction-section">
        <h3>Scope</h3>
        <table>
          <tbody>
            <tr><td>Mode</td><td>{report.scope.mode}</td></tr>
            <tr><td>Line / route</td><td>{report.scope.line ?? 'All'}</td></tr>
            <tr><td>Direction</td><td>{report.scope.direction ?? 'All'}</td></tr>
            <tr><td>Station</td><td>{report.scope.station ?? 'All'}</td></tr>
            <tr><td>Final trips only</td><td>{report.scope.finalTripsOnly ? 'Yes' : 'No'}</td></tr>
            <tr><td>Range</td><td>{serviceRange.from && serviceRange.to ? `${serviceRange.from} → ${serviceRange.to}` : 'All retained history'}</td></tr>
            <tr><td>Service days</td><td>{number(serviceRange.days)}</td></tr>
          </tbody>
        </table>
      </section>

      <section className="prediction-section">
        <h3>Data Quality Warnings</h3>
        <Warnings warnings={warnings} />
      </section>

      <section className="prediction-section">
        <h3>Metric Support</h3>
        <table>
          <thead><tr><th>Metric</th><th>Supported</th><th>Basis</th><th>Limitation</th></tr></thead>
          <tbody>
            {metricSupport.map(item => (
              <tr key={item.metric}>
                <td>{item.metric}</td>
                <td>{item.supported ? 'Yes' : 'No'}</td>
                <td>{item.basis}</td>
                <td>{item.limitation ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="prediction-note">Missing predictions are not cancellations; expired alerts are not reinstatements; backend downtime is not service downtime; simulated records are excluded. Verified accuracy requires Arrival inferred observations; stability analyzes all predictions. No missing observations are fabricated.</p>
      </section>
    </section>
  )
})