import { memo, useEffect, useRef, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import type { PredictionReport, PredictionHorizon, PredictionAccuracyStats } from '../shared/history.ts'
import { isDisconnected, useConnectivity } from './connectivity.ts'
import { fetchJson } from './transitApi.ts'
import { atlantaDate, number } from './format.ts'
import { HistoryWarnings } from './components/HistoryWarnings.tsx'
import { HistoryMetric } from './components/HistoryMetric.tsx'
import { HistoryFilters, type HistoryFilterField } from './components/HistoryFilters.tsx'

function Time({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{atlantaDate.format(at)}</time>
}

function seconds(value: number | null) {
  return value === null ? '—' : value.toFixed(1) + ' s'
}

function ms(value: number | null) {
  return value === null ? '—' : (value / 1000).toFixed(1) + ' s'
}

const HORIZONS: PredictionHorizon[] = [1, 3, 5, 10, 15, 30]

async function predictionJson<T>(query: string, signal?: AbortSignal): Promise<T> {
  return fetchJson<T>('/api/history/predictions' + query, { signal })
}

const initialFilters: Record<string, string> = { mode: 'rail', line: '', direction: '', station: '', from: '', to: '', finalTripsOnly: 'false' }

const filterFields: HistoryFilterField[] = [
  { type: 'mode' },
  { type: 'line' },
  { type: 'direction' },
  { type: 'station' },
  { type: 'from' },
  { type: 'to' },
  {
    type: 'custom',
    render: ({ filters, setFilters }) => (
      <label className="checkbox-label">
        <input
          type="checkbox"
          checked={filters.finalTripsOnly === 'true'}
          onChange={event => setFilters({ ...filters, finalTripsOnly: String(event.target.checked) })}
        />
        Final trips only
      </label>
    ),
  },
]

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
  const [applied, setApplied] = useState<Record<string, string>>({ ...initialFilters })
  const [report, setReport] = useState<PredictionReport>()
  const [failed, setFailed] = useState(false)
  const { status } = useConnectivity()
  const disconnected = isDisconnected(status)
  const abort = useRef<AbortController | null>(null)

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
      finalTripsOnly: applied.finalTripsOnly,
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

  if (failed && !report) return <p>Prediction report unavailable.</p>
  if (!report) return <p>Loading prediction report…</p>

  const { summary, accuracyByHorizon, accuracyByRoute, accuracyByStation, accuracyByDirection, accuracyByHour, accuracyByDayOfWeek, stabilityByRoute, stabilityByStation, cancellationPredictions, finalTripPredictions, observationCoverage, warnings, metricSupport, serviceRange } = report

  return (
    <section className="prediction-dashboard" aria-label="Historical prediction analysis">
      <h2>
        <AlertTriangle size={20} aria-hidden="true" /> Predictionfinity — Historical Prediction Analysis
      </h2>
      <p className="prediction-generated">Report generated <Time at={report.generatedAt} /></p>

      <HistoryFilters
        fields={filterFields}
        initialFilters={initialFilters}
        onApply={(next) => {
          setApplied(next)
          setReport(undefined)
          setFailed(false)
        }}
        className="prediction-filters"
      />

      <div className="prediction-grid">
        <HistoryMetric variant="prediction" label="Total predictions analyzed" value={number(summary.totalPredictionsAnalyzed)} />
        <HistoryMetric variant="prediction" label="Unique trip-stop-events" value={number(summary.totalTripStopEvents)} />
        <HistoryMetric variant="prediction" label="Accuracy available" value={summary.accuracyAvailable ? 'Yes' : 'No'} note={summary.accuracyAvailable ? 'Verified observations exist' : 'No Arrival inferred events in range'} />
        <HistoryMetric variant="prediction" label="Stability available" value={summary.stabilityAvailable ? 'Yes' : 'No'} />
        <HistoryMetric variant="prediction" label="Cancellation integration" value={summary.cancellationIntegrationAvailable ? 'Yes' : 'No'} note={summary.cancellationIntegrationAvailable ? 'Confirmed cancellations recorded' : 'No confirmed cancellations in range'} />
        <HistoryMetric variant="prediction" label="Final-trip integration" value={summary.finalTripIntegrationAvailable ? 'Yes' : 'No'} note={summary.finalTripIntegrationAvailable ? 'Final trips identified' : 'No final trips in range'} />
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
          <HistoryMetric variant="prediction" label="Confirmed cancellations with predictions" value={number(cancellationPredictions.confirmedCancellationsWithPredictions)} />
          <HistoryMetric variant="prediction" label="Predictions persisting after cancellation" value={number(cancellationPredictions.predictionsPersistingAfterCancellation)} />
          <HistoryMetric variant="prediction" label="Countdown resets after cancellation" value={number(cancellationPredictions.countdownResetsAfterCancellation)} />
          <HistoryMetric variant="prediction" label="Predictions reappearing for cancelled trips" value={number(cancellationPredictions.predictionsReappearingForCancelledTrips)} />
          <HistoryMetric variant="prediction" label="Reinstatement predictions" value={number(cancellationPredictions.reinstatementPredictions)} />
          <HistoryMetric variant="prediction" label="Mean persistence after cancellation" value={ms(cancellationPredictions.meanPersistenceMs)} />
          <HistoryMetric variant="prediction" label="Median persistence after cancellation" value={ms(cancellationPredictions.medianPersistenceMs)} />
        </div>
        <p className="prediction-note">Persistence measured from cancellation announcement to last prediction for the same trip-stop-event. Polling intervals and collection gaps mean exact disappearance times are not claimed; only observation intervals are available. Repeated/renewed cancellation alerts are deduplicated.</p>
      </section>

      <section className="prediction-section">
        <h3>Final-Trip Prediction Statistics</h3>
        <div className="prediction-grid">
          <HistoryMetric variant="prediction" label="Original final scheduled departures" value={number(finalTripPredictions.originalFinalDepartures)} />
          <HistoryMetric variant="prediction" label="Promoted ultimate departures" value={number(finalTripPredictions.promotedUltimateDepartures)} />
          <HistoryMetric variant="prediction" label="Final viable journey predictions" value={number(finalTripPredictions.finalViableJourneyPredictions)} />
          <HistoryMetric variant="prediction" label="Instability near Death Gates" value={number(finalTripPredictions.instabilityNearDeathGates)} />
          <HistoryMetric variant="prediction" label="Predictions persisting for cancelled ultimate trips" value={number(finalTripPredictions.predictionsPersistingForCancelledUltimateTrips)} />
          <HistoryMetric variant="prediction" label="Prediction changes affecting final connections" value={number(finalTripPredictions.predictionChangesAffectingFinalConnections)} />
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
            <tr><td>Final trips only</td><td>{applied.finalTripsOnly === 'true' ? 'Yes' : 'No'}</td></tr>
            <tr><td>Range</td><td>{serviceRange.from && serviceRange.to ? `${serviceRange.from} → ${serviceRange.to}` : 'All retained history'}</td></tr>
            <tr><td>Service days</td><td>{number(serviceRange.days)}</td></tr>
          </tbody>
        </table>
      </section>

      <section className="prediction-section">
        <h3>Data Quality Warnings</h3>
        <HistoryWarnings warnings={warnings} />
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
