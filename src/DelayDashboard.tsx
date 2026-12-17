import { memo, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { Clock } from 'lucide-react'
import { atlantaZone } from '../shared/atlantaTime.ts'
import { stationKey } from '../shared/stationNames.ts'
import type { DelayReport, DataQualityWarning } from '../shared/history.ts'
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

function secondsToMinutes(seconds: number | null) {
  return seconds === null ? '—' : (seconds / 60).toFixed(1) + ' min'
}

async function delayJson<T>(query: string, signal?: AbortSignal): Promise<T> {
  const response = await fetchApi('/api/history/delay' + query, { signal })
  if (!response.ok) throw new Error('Delay report is unavailable')
  return response.json() as Promise<T>
}

interface DelayFilters {
  mode: string
  line: string
  direction: string
  station: string
  from: string
  to: string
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

function DelayMetric({ label, value, note }: { label: string; value: React.ReactNode; note?: string }) {
  return (
    <div className="coverage-metric">
      <div>
        <div className="coverage-metric-value">{value}</div>
        <div className="coverage-metric-label">{label}</div>
        {note && <div className="coverage-metric-note">{note}</div>}
      </div>
    </div>
  )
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

export default memo(function DelayDashboard() {
  const initial: DelayFilters = { mode: 'rail', line: '', direction: '', station: '', from: '', to: '' }
  const [filters, setFilters] = useState<DelayFilters>(initial)
  const [report, setReport] = useState<DelayReport>()
  const [failed, setFailed] = useState(false)
  const { status } = useConnectivity()
  const disconnected = isDisconnected(status)
  const abort = useRef<AbortController | null>(null)
  const [applied, setApplied] = useState<DelayFilters>(initial)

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

      <form className="delay-filters" onSubmit={apply}>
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
        <button className="board-button" type="submit">Apply filters</button>
        {JSON.stringify(applied) !== JSON.stringify(filters) && <button className="board-button" type="button" onClick={() => setFilters(applied)}>Reset</button>}
      </form>

      <div className="delay-grid">
        <DelayMetric label="Median delay (observed)" value={secondsToMinutes(observed.median)} note={`${observed.sampleSize.toLocaleString()} observed departure(s)`} />
        <DelayMetric label="90th percentile (observed)" value={secondsToMinutes(observed.p90)} note="Observed departures only." />
        <DelayMetric label="Largest observed delay" value={secondsToMinutes(observed.max)} note="Maximum recorded observed delay." />
        <DelayMetric label="Median delay (predicted)" value={secondsToMinutes(predicted.median)} note={`${predicted.sampleSize.toLocaleString()} predicted departure(s), deduplicated per trip.`} />
        <DelayMetric label="90th percentile (predicted)" value={secondsToMinutes(predicted.p90)} note="Latest prediction per departure." />
        <DelayMetric label="Early departures (observed)" value={number(observed.early)} note="Departures ahead of schedule." />
      </div>

      <section className="delay-section">
        <h3>Final-trip delays</h3>
        <div className="delay-grid">
          <DelayMetric label="Median final-trip delay (observed)" value={secondsToMinutes(summary.finalTripObserved.median)} note={`${summary.finalTripObserved.sampleSize.toLocaleString()} train run(s)`} />
          <DelayMetric label="90th percentile (observed)" value={secondsToMinutes(summary.finalTripObserved.p90)} note="Final scheduled stop of each train run." />
          <DelayMetric label="Largest final-trip delay (observed)" value={secondsToMinutes(summary.finalTripObserved.max)} note="" />
          <DelayMetric label="Median final-trip delay (predicted)" value={secondsToMinutes(summary.finalTripPredicted.median)} note={`${summary.finalTripPredicted.sampleSize.toLocaleString()} train run(s)`} />
          <DelayMetric label="90th percentile (predicted)" value={secondsToMinutes(summary.finalTripPredicted.p90)} note="" />
          <DelayMetric label="Largest final-trip delay (predicted)" value={secondsToMinutes(summary.finalTripPredicted.max)} note="" />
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
        <Warnings warnings={warnings} />
      </section>

      <p className="delay-note">Predicted delays come from MARTA predictions and are never treated as observed departures. Cancellations are not counted as delays; missing observations are not treated as on-time service.</p>
    </section>
  )
})
