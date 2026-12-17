import { memo, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { AlertTriangle } from 'lucide-react'
import { atlantaZone } from '../shared/atlantaTime.ts'
import { stationKey } from '../shared/stationNames.ts'
import type { CancellationReport, DataQualityWarning } from '../shared/history.ts'
import { railLines, railStations } from './railNetwork.ts'
import { isDisconnected, useConnectivity } from './connectivity.ts'
import { androidBuild, fetchApi } from './transitApi.ts'

const clock = new Intl.DateTimeFormat('en-US', {
  timeZone: atlantaZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
})

function Time({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{clock.format(at)}</time>
}

function number(value: number | null) {
  return value === null ? '—' : value.toLocaleString()
}

function percent(value: number | null) {
  return value === null ? '—' : (value * 100).toFixed(2) + '%'
}

async function cancellationJson<T>(query: string, signal?: AbortSignal): Promise<T> {
  const response = await fetchApi('/api/history/cancellations' + query, { signal })
  if (!response.ok) throw new Error('Cancellation report is unavailable')
  return response.json() as Promise<T>
}

interface CancellationFilters {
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

function CancellationMetric({ label, value, note }: { label: string; value: React.ReactNode; note?: string }) {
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

function EvidenceLink({ url, text }: { url: string | null; text: string }) {
  if (!url) return <span>{text}</span>
  return <a href={url} rel="noreferrer" target={androidBuild ? '_blank' : undefined} className="evidence-link">{text}</a>
}

export default memo(function CancellationDashboard() {
  const initial: CancellationFilters = { mode: 'rail', line: '', direction: '', station: '', from: '', to: '' }
  const [filters, setFilters] = useState<CancellationFilters>(initial)
  const [report, setReport] = useState<CancellationReport>()
  const [failed, setFailed] = useState(false)
  const { status } = useConnectivity()
  const disconnected = isDisconnected(status)
  const abort = useRef<AbortController | null>(null)
  const [applied, setApplied] = useState<CancellationFilters>(initial)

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
    void cancellationJson<CancellationReport>('?' + query, abort.current.signal).then(data => {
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

  if (failed && !report) return <p>Cancellation report unavailable.</p>
  if (!report) return <p>Loading cancellation report…</p>

  const { summary, byRoute, byStation, byDirection, byHour, byDayOfWeek, finalTrips, consecutiveSequences, reinstatements, records, warnings, serviceRange } = report

  return (
    <section className="cancellation-dashboard" aria-label="Historical cancellation analysis">
      <h2>
        <AlertTriangle size={20} aria-hidden="true" /> Cancellationfinity — Historical Cancellation Analysis
      </h2>
      <p className="cancellation-generated">Report generated <Time at={report.generatedAt} /></p>

      <form className="cancellation-filters" onSubmit={apply}>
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

      <div className="cancellation-grid">
        <CancellationMetric label="Confirmed cancellations" value={number(summary.confirmed)} note="Explicitly confirmed trip cancellations, deduplicated across repeated and renewed alerts." />
        <CancellationMetric label="Full-trip cancellations" value={number(summary.fullTrip)} note="Whole trip cancelled (trip-level alert scope)." />
        <CancellationMetric label="Partial-trip cancellations" value={number(summary.partialTrip)} note="Part of trip cancelled or skipped stops." />
        <CancellationMetric label="Short-turn services" value={number(summary.shortTurn)} note="Partial cancellations where the same train run continued in service." />
        <CancellationMetric label="Final-trip cancellations" value={number(summary.finalTrip)} note="Cancellations affecting the last scheduled departure of a service day." />
        <CancellationMetric label="Consecutive cancellations" value={number(summary.consecutive)} note={`${summary.sequences} consecutive sequence(s) of two or more cancelled trips.`} />
        <CancellationMetric label="Confirmed reinstatements" value={number(summary.reinstatements)} note="Cancelled trips with later Scheduled or Prediction received evidence for the same departure." />
        <CancellationMetric label="Cancellation rate" value={percent(summary.rate)} note={summary.rateSupported ? `${summary.confirmed} of ${summary.scheduledDepartures} scheduled departure(s) in range.` : 'Unsupported — historical coverage or denominator is insufficient.'} />
      </div>

      <section className="cancellation-section">
        <h3>Cancellations by route</h3>
        <table>
          <thead>
            <tr><th>Route / line</th><th>Cancellations</th><th>Full trip</th><th>Partial trip</th><th>Final trip</th></tr>
          </thead>
          <tbody>
            {byRoute.map(group => (
              <tr key={group.label}>
                <td>{group.label}</td>
                <td>{number(group.cancellations)}</td>
                <td>{number(group.fullTrip)}</td>
                <td>{number(group.partialTrip)}</td>
                <td>{number(group.finalTrip)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="cancellation-section">
        <h3>Cancellations by time of day</h3>
        <table>
          <thead>
            <tr><th>Hour (Atlanta)</th><th>Cancellations</th><th>Full trip</th><th>Partial trip</th><th>Final trip</th></tr>
          </thead>
          <tbody>
            {byHour.map(group => (
              <tr key={group.label}>
                <td>{group.label}</td>
                <td>{number(group.cancellations)}</td>
                <td>{number(group.fullTrip)}</td>
                <td>{number(group.partialTrip)}</td>
                <td>{number(group.finalTrip)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="cancellation-note">Bucketed by the cancelled departure's scheduled Atlanta hour. Hours without cancellations are omitted.</p>
      </section>

      <section className="cancellation-section">
        <h3>Cancellations by day of week</h3>
        <table>
          <thead>
            <tr><th>Day</th><th>Cancellations</th><th>Full trip</th><th>Partial trip</th><th>Final trip</th></tr>
          </thead>
          <tbody>
            {byDayOfWeek.map(group => (
              <tr key={group.label}>
                <td>{group.label}</td>
                <td>{number(group.cancellations)}</td>
                <td>{number(group.fullTrip)}</td>
                <td>{number(group.partialTrip)}</td>
                <td>{number(group.finalTrip)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="cancellation-section">
        <h3>Cancellations by direction</h3>
        <table>
          <thead>
            <tr><th>Direction</th><th>Cancellations</th><th>Full trip</th><th>Partial trip</th><th>Final trip</th></tr>
          </thead>
          <tbody>
            {byDirection.map(group => (
              <tr key={group.label}>
                <td>{group.label}</td>
                <td>{number(group.cancellations)}</td>
                <td>{number(group.fullTrip)}</td>
                <td>{number(group.partialTrip)}</td>
                <td>{number(group.finalTrip)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="cancellation-section">
        <h3>Cancellations by station</h3>
        <table>
          <thead>
            <tr><th>Station</th><th>Cancellations</th><th>Full trip</th><th>Partial trip</th><th>Final trip</th></tr>
          </thead>
          <tbody>
            {byStation.map(group => (
              <tr key={group.label}>
                <td>{group.label}</td>
                <td>{number(group.cancellations)}</td>
                <td>{number(group.fullTrip)}</td>
                <td>{number(group.partialTrip)}</td>
                <td>{number(group.finalTrip)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="cancellation-section">
        <h3>Final-trip cancellations</h3>
        {finalTrips.length === 0 ? <p>No confirmed cancellations affected final scheduled trips.</p> : (
          <table>
            <thead>
              <tr><th>At</th><th>Station</th><th>Line</th><th>Direction</th><th>Destination</th><th>Service date</th><th>Evidence</th></tr>
            </thead>
            <tbody>
              {finalTrips.map(record => (
                <tr key={record.id}>
                  <td><Time at={record.at} /></td>
                  <td>{record.station ?? '—'}</td>
                  <td>{record.line}</td>
                  <td>{record.direction}</td>
                  <td>{record.destination}</td>
                  <td>{record.serviceDate}</td>
                  <td>{record.alertId ? <EvidenceLink url={record.evidenceUrl} text={'Alert ' + record.alertId} /> : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="cancellation-section">
        <h3>Consecutive cancellation events</h3>
        {consecutiveSequences.length === 0 ? <p>No consecutive cancelled trips detected.</p> : (
          <table>
            <thead>
              <tr><th>Line</th><th>Direction</th><th>Station</th><th>From</th><th>To</th><th>Cancelled trips</th></tr>
            </thead>
            <tbody>
              {consecutiveSequences.map(sequence => (
                <tr key={sequence.from + '/' + sequence.to}>
                  <td>{sequence.line}</td>
                  <td>{sequence.direction}</td>
                  <td>{sequence.station ?? '—'}</td>
                  <td><Time at={sequence.from} /></td>
                  <td><Time at={sequence.to} /></td>
                  <td>{number(sequence.trips)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="cancellation-note">A sequence is two or more consecutive cancelled scheduled departures at the same station, line and direction.</p>
      </section>

      <section className="cancellation-section">
        <h3>Confirmed reinstatements</h3>
        {reinstatements.length === 0 ? <p>No confirmed cancellations were followed by reinstatement evidence.</p> : (
          <table>
            <thead>
              <tr><th>Cancelled at</th><th>Reinstated at</th><th>Station</th><th>Line</th><th>Direction</th><th>Evidence</th></tr>
            </thead>
            <tbody>
              {reinstatements.map(item => (
                <tr key={item.cancellationId + '/' + item.reinstatedAt}>
                  <td><Time at={item.at} /></td>
                  <td><Time at={item.reinstatedAt} /></td>
                  <td>{item.station ?? '—'}</td>
                  <td>{item.line}</td>
                  <td>{item.direction}</td>
                  <td>{item.evidence.map((evidence, index) => (
                    <span key={index}>{evidence.kind} <Time at={evidence.at} /> {index < item.evidence.length - 1 && <span>, </span>}</span>
                  ))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="cancellation-note">An expired alert alone is not a reinstatement; reinstatements require later Scheduled or Prediction received evidence for the same departure.</p>
      </section>

      <section className="cancellation-section">
        <h3>Cancellation records and evidence</h3>
        <p>{number(report.summary.confirmed)} confirmed cancellation record(s) after deduplication.</p>
        {records.length === 0 ? <p>No confirmed cancellations match these filters.</p> : (
          <table>
            <thead>
              <tr><th>At</th><th>Station</th><th>Line</th><th>Direction</th><th>Destination</th><th>Service date</th><th>Type</th><th>Duplicates</th><th>Final trip</th><th>Reinstated</th><th>Evidence</th></tr>
            </thead>
            <tbody>
              {records.map(record => (
                <tr key={record.id}>
                  <td><Time at={record.at} /></td>
                  <td>{record.station ?? '—'}</td>
                  <td>{record.line}</td>
                  <td>{record.direction}</td>
                  <td>{record.destination}</td>
                  <td>{record.serviceDate}</td>
                  <td>{record.type}</td>
                  <td>{number(record.duplicates)}</td>
                  <td>{record.finalTrip ? 'Yes' : '—'}</td>
                  <td>{record.reinstated ? <Time at={record.reinstatedAt!} /> : '—'}</td>
                  <td>{record.alertId ? <EvidenceLink url={record.evidenceUrl} text={'Alert ' + record.alertId} /> : 'General disruption'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="cancellation-section">
        <h3>Scope and coverage</h3>
        <table>
          <tbody>
            <tr><td>Mode</td><td>{report.scope.mode}</td></tr>
            <tr><td>Line / route</td><td>{report.scope.line ?? 'All'}</td></tr>
            <tr><td>Direction</td><td>{report.scope.direction ?? 'All'}</td></tr>
            <tr><td>Station</td><td>{report.scope.station ?? 'All'}</td></tr>
            <tr><td>Range</td><td>{serviceRange.from && serviceRange.to ? `${serviceRange.from} → ${serviceRange.to}` : 'All retained history'}</td></tr>
            <tr><td>Service days</td><td>{number(serviceRange.days)}</td></tr>
            <tr><td>Scheduled departures</td><td>{number(summary.scheduledDepartures)}</td></tr>
          </tbody>
        </table>
      </section>

      <section className="cancellation-section">
        <h3>Data quality warnings</h3>
        <Warnings warnings={warnings} />
      </section>

      <section className="cancellation-section">
        <h3>Metric support</h3>
        <table>
          <thead><tr><th>Metric</th><th>Supported</th><th>Basis</th><th>Limitation</th></tr></thead>
          <tbody>
            {report.metricSupport.map(item => (
              <tr key={item.metric}>
                <td>{item.metric}</td>
                <td>{item.supported ? 'Yes' : 'No'}</td>
                <td>{item.basis}</td>
                <td>{item.limitation ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="cancellation-note">Missing predictions are not cancellations; expired alerts are not reinstatements; backend downtime is not service downtime; simulated records are excluded.</p>
      </section>
    </section>
  )
})
