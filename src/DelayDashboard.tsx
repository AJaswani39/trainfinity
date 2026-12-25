import { memo, useEffect, useRef, useState } from 'react'
import { Clock } from 'lucide-react'
import type { DelayReport } from '../shared/history.ts'
import { isDisconnected, useConnectivity } from './connectivity.ts'
import { fetchJson } from './transitApi.ts'
import { atlantaDate, number } from './format.ts'
import { HistoryWarnings } from './components/HistoryWarnings.tsx'
import { HistoryMetric } from './components/HistoryMetric.tsx'
import { HistoryFilters, type HistoryFilterField } from './components/HistoryFilters.tsx'

function Time({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{atlantaDate.format(at)}</time>
}

function secondsToMinutes(seconds: number | null) {
  return seconds === null ? '—' : (seconds / 60).toFixed(1) + ' min'
}

async function delayJson<T>(query: string, signal?: AbortSignal): Promise<T> {
  return fetchJson<T>('/api/history/delay' + query, { signal })
}

function DistributionBars({ distribution }: { distribution: { bucket: string; observed: number; predicted: number }[] }) {
  const total = Math.max(1, ...distribution.flatMap(item => [item.observed, item.predicted]))
  return (
    <table>
      <thead>
        <tr><th>Delay bucket</th><th>Observed</th><th>Predicted</th></tr>
      </thead>
      <tbody>
        {distribution.map(item => {
          const observedWidth = Math.round((item.observed / total) * 100)
          const predictedWidth = Math.round((item.predicted / total) * 100)
          return (
            <tr key={item.bucket}>
              <td>{item.bucket}</td>
              <td>
                <div className="delay-bar">
                  <div className="delay-bar-observed" style={{ width: Math.max(observedWidth, 1) }} />
                </div>
                {item.observed}
              </td>
              <td>
                <div className="delay-bar">
                  <div className="delay-bar-predicted" style={{ width: Math.max(predictedWidth, 1) }} />
                </div>
                {item.predicted}
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}

const initialFilters: Record<string, string> = { mode: 'rail', line: '', direction: '', station: '', from: '', to: '' }

const filterFields: HistoryFilterField[] = [
  { type: 'mode' },
  { type: 'line' },
  { type: 'direction' },
  { type: 'station' },
  { type: 'from' },
  { type: 'to' },
]

export default memo(function DelayDashboard() {
  const [applied, setApplied] = useState<Record<string, string>>({ ...initialFilters })
  const [report, setReport] = useState<DelayReport>()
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
    }).toString()
    void delayJson<DelayReport>('?' + query, abort.current.signal).then(data => {
      if (abort.current?.signal.aborted) return
      setReport(data); setFailed(false)
    }, () => {
      if (abort.current?.signal.aborted) return
      setFailed(true)
    })
    return () => abort.current?.abort()
  }, [applied, disconnected])

  if (failed && !report) return <p>Delay report unavailable.</p>
  if (!report) return <p>Loading delay report…</p>

  const { summary, byLine, byDirection, byStation, byHour, byDayOfWeek, delayDistribution, coverage, warnings, serviceRange } = report
  const observed = summary.observed
  const predicted = summary.predicted

  return (
    <section className="delay-dashboard" aria-label="Historical delay analysis">
      <h2>
        <Clock size={20} aria-hidden="true" /> Delayfinity — Historical Delay Analysis
      </h2>
      <p className="delay-generated">Report generated <Time at={report.generatedAt} /></p>

      <HistoryFilters
        fields={filterFields}
        initialFilters={initialFilters}
        onApply={(next) => {
          setApplied(next)
          setReport(undefined)
          setFailed(false)
        }}
        className="delay-filters"
      />

      <div className="delay-grid">
        <HistoryMetric variant="coverage" label="Median delay (observed)" value={secondsToMinutes(observed.median)} note={`${observed.sampleSize.toLocaleString()} observed departure(s)`} />
        <HistoryMetric variant="coverage" label="90th percentile (observed)" value={secondsToMinutes(observed.p90)} note="Observed departures only." />
        <HistoryMetric variant="coverage" label="Largest observed delay" value={secondsToMinutes(observed.max)} note="Maximum recorded observed delay." />
        <HistoryMetric variant="coverage" label="Median delay (predicted)" value={secondsToMinutes(predicted.median)} note={`${predicted.sampleSize.toLocaleString()} predicted departure(s), deduplicated per trip.`} />
        <HistoryMetric variant="coverage" label="90th percentile (predicted)" value={secondsToMinutes(predicted.p90)} note="Latest prediction per departure." />
        <HistoryMetric variant="coverage" label="Early departures (observed)" value={number(observed.early)} note="Departures ahead of schedule." />
      </div>

      <section className="delay-section">
        <h3>Final-trip delays</h3>
        <div className="delay-grid">
          <HistoryMetric variant="coverage" label="Median final-trip delay (observed)" value={secondsToMinutes(summary.finalTripObserved.median)} note={`${summary.finalTripObserved.sampleSize.toLocaleString()} train run(s)`} />
          <HistoryMetric variant="coverage" label="90th percentile (observed)" value={secondsToMinutes(summary.finalTripObserved.p90)} note="Final scheduled stop of each train run." />
          <HistoryMetric variant="coverage" label="Largest final-trip delay (observed)" value={secondsToMinutes(summary.finalTripObserved.max)} note="" />
          <HistoryMetric variant="coverage" label="Median final-trip delay (predicted)" value={secondsToMinutes(summary.finalTripPredicted.median)} note={`${summary.finalTripPredicted.sampleSize.toLocaleString()} train run(s)`} />
          <HistoryMetric variant="coverage" label="90th percentile (predicted)" value={secondsToMinutes(summary.finalTripPredicted.p90)} note="" />
          <HistoryMetric variant="coverage" label="Largest final-trip delay (predicted)" value={secondsToMinutes(summary.finalTripPredicted.max)} note="" />
        </div>
        <p className="delay-note">A train run's final trip is its last scheduled stop. Runs are only included when matched to a recorded train position.</p>
      </section>

      <section className="delay-section">
        <h3>Delay distribution</h3>
        <p>Buckets show observed vs. predicted departures for the selected scope.</p>
        <DistributionBars distribution={delayDistribution} />
      </section>

      <section className="delay-section">
        <h3>Delay by time of day</h3>
        <table>
          <thead>
            <tr><th>Hour (Atlanta)</th><th>Observed median</th><th>Observed p90</th><th>Observed max</th><th>Samples</th><th>Predicted median</th><th>Predicted p90</th><th>Predicted max</th><th>Samples</th></tr>
          </thead>
          <tbody>
            {byHour.map(group => (
              <tr key={group.label}>
                <td>{group.label}</td>
                <td>{secondsToMinutes(group.observed.median)}</td>
                <td>{secondsToMinutes(group.observed.p90)}</td>
                <td>{secondsToMinutes(group.observed.max)}</td>
                <td>{number(group.observed.sampleSize)}</td>
                <td>{secondsToMinutes(group.predicted.median)}</td>
                <td>{secondsToMinutes(group.predicted.p90)}</td>
                <td>{secondsToMinutes(group.predicted.max)}</td>
                <td>{number(group.predicted.sampleSize)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="delay-note">Bucketed by the scheduled departure's Atlanta hour. Hours without departures are omitted.</p>
      </section>

      <section className="delay-section">
        <h3>Delay by route / rail line</h3>
        <table>
          <thead>
            <tr><th>Route / line</th><th>Observed median</th><th>Observed p90</th><th>Observed max</th><th>Samples</th><th>Predicted median</th><th>Predicted p90</th><th>Predicted max</th><th>Samples</th></tr>
          </thead>
          <tbody>
            {byLine.map(group => (
              <tr key={group.label}>
                <td>{group.label}</td>
                <td>{secondsToMinutes(group.observed.median)}</td>
                <td>{secondsToMinutes(group.observed.p90)}</td>
                <td>{secondsToMinutes(group.observed.max)}</td>
                <td>{number(group.observed.sampleSize)}</td>
                <td>{secondsToMinutes(group.predicted.median)}</td>
                <td>{secondsToMinutes(group.predicted.p90)}</td>
                <td>{secondsToMinutes(group.predicted.max)}</td>
                <td>{number(group.predicted.sampleSize)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="delay-section">
        <h3>Delay by direction</h3>
        <table>
          <thead>
            <tr><th>Direction</th><th>Observed median</th><th>Observed p90</th><th>Samples</th><th>Predicted median</th><th>Predicted p90</th><th>Samples</th></tr>
          </thead>
          <tbody>
            {byDirection.map(group => (
              <tr key={group.label}>
                <td>{group.label}</td>
                <td>{secondsToMinutes(group.observed.median)}</td>
                <td>{secondsToMinutes(group.observed.p90)}</td>
                <td>{number(group.observed.sampleSize)}</td>
                <td>{secondsToMinutes(group.predicted.median)}</td>
                <td>{secondsToMinutes(group.predicted.p90)}</td>
                <td>{number(group.predicted.sampleSize)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="delay-section">
        <h3>Delay by day of week</h3>
        <table>
          <thead>
            <tr><th>Day</th><th>Observed median</th><th>Observed p90</th><th>Samples</th><th>Predicted median</th><th>Predicted p90</th><th>Samples</th></tr>
          </thead>
          <tbody>
            {byDayOfWeek.map(group => (
              <tr key={group.label}>
                <td>{group.label}</td>
                <td>{secondsToMinutes(group.observed.median)}</td>
                <td>{secondsToMinutes(group.observed.p90)}</td>
                <td>{number(group.observed.sampleSize)}</td>
                <td>{secondsToMinutes(group.predicted.median)}</td>
                <td>{secondsToMinutes(group.predicted.p90)}</td>
                <td>{number(group.predicted.sampleSize)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="delay-section">
        <h3>Delay by station / stop</h3>
        <table>
          <thead>
            <tr><th>Station / stop</th><th>Observed median</th><th>Observed p90</th><th>Samples</th><th>Predicted median</th><th>Predicted p90</th><th>Samples</th></tr>
          </thead>
          <tbody>
            {byStation.map(group => (
              <tr key={group.label}>
                <td>{group.label}</td>
                <td>{secondsToMinutes(group.observed.median)}</td>
                <td>{secondsToMinutes(group.observed.p90)}</td>
                <td>{number(group.observed.sampleSize)}</td>
                <td>{secondsToMinutes(group.predicted.median)}</td>
                <td>{secondsToMinutes(group.predicted.p90)}</td>
                <td>{number(group.predicted.sampleSize)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="delay-section">
        <h3>Sample sizes and coverage</h3>
        <table>
          <thead><tr><th>Measure</th><th>Value</th></tr></thead>
          <tbody>
            <tr><td>Scheduled departures in range</td><td>{number(coverage.departures)}</td></tr>
            <tr><td>With observed delay</td><td>{number(coverage.withObserved)}</td></tr>
            <tr><td>Observed coverage</td><td>{(coverage.observedCoverage * 100).toFixed(1)}%</td></tr>
            <tr><td>With predicted delay</td><td>{number(coverage.withPredicted)}</td></tr>
            <tr><td>Predicted coverage</td><td>{(coverage.predictedCoverage * 100).toFixed(1)}%</td></tr>
            <tr><td>Service days</td><td>{number(serviceRange.days)}</td></tr>
            <tr><td>Range</td><td>{serviceRange.from && serviceRange.to ? `${serviceRange.from} → ${serviceRange.to}` : '—'}</td></tr>
          </tbody>
        </table>
      </section>

      <section className="delay-section">
        <h3>Data quality warnings</h3>
        <HistoryWarnings warnings={warnings} />
      </section>

      <p className="delay-note">Predicted delays come from MARTA predictions and are never treated as observed departures. Cancellations are not counted as delays; missing observations are not treated as on-time service.</p>
    </section>
  )
})
