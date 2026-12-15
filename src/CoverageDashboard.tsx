import { memo, useEffect, useState } from 'react'
import { Database, Route, Train, Bus, Clock } from 'lucide-react'
import { atlantaZone } from '../shared/atlantaTime.ts'
import type { CoverageReport, DataQualityWarning } from '../shared/history.ts'
import { subscribePoll } from './pollfinity.ts'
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

async function coverageJson<T>(signal?: AbortSignal): Promise<T> {
  const response = await fetchApi('/api/history/coverage', { signal })
  if (!response.ok) throw new Error('Coverage is unavailable')
  return response.json() as Promise<T>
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

function CoverageMetric({ icon: Icon, label, value, note }: { icon: React.ComponentType<{ size?: number }>; label: string; value: React.ReactNode; note?: string }) {
  return (
    <div className="coverage-metric">
      <Icon size={18} aria-hidden="true" />
      <div>
        <div className="coverage-metric-value">{value}</div>
        <div className="coverage-metric-label">{label}</div>
        {note && <div className="coverage-metric-note">{note}</div>}
      </div>
    </div>
  )
}

export default memo(function CoverageDashboard() {
  const [report, setReport] = useState<CoverageReport>()
  const [failed, setFailed] = useState(false)
  const { status } = useConnectivity()
  const disconnected = isDisconnected(status)
  useEffect(() => {
    if (disconnected) return
    return subscribePoll('/api/history/coverage', {
      intervalMs: 30_000,
      run: signal => coverageJson<CoverageReport>(signal),
      onResult: (data, error) => {
        if (error) setFailed(true)
        else { setReport(data as CoverageReport); setFailed(false) }
      },
    })
  }, [disconnected])

  if (failed && !report) return <p>Coverage report unavailable.</p>
  if (!report) return <p>Loading coverage report…</p>

  const completeDays = report.coverageByDate.filter(day => day.complete).length
  const incompleteDays = report.coverageByDate.filter(day => !day.complete).length
  const openGaps = report.gaps.filter(gap => gap.end === null).length

  return (
    <section className="coverage-dashboard" aria-label="Data coverage and integrity">
      <h2><Database size={20} /> Coveragefinity — Historical Data Integrity and Coverage</h2>
      <p className="coverage-generated">Report generated <Time at={report.generatedAt} /></p>

      <div className="coverage-grid">
        <CoverageMetric icon={Clock} label="Observation period" value={
          report.observationPeriod.firstDate && report.observationPeriod.lastDate
            ? `${report.observationPeriod.firstDate} → ${report.observationPeriod.lastDate} ({report.observationPeriod.days} service day(s))`
            : 'No observations recorded'
        } note="Earliest to latest retained event timestamp." />
        <CoverageMetric icon={Database} label="Total recorded observations" value={number(report.totals.events)} note="History events across all sources and kinds." />
        <CoverageMetric icon={Train} label="Rail coverage" value={
          `${report.rail.totalLines} line(s) · ${report.rail.totalRuns.toLocaleString()} run(s) · ${report.rail.totalPositions.toLocaleString()} position(s)`
        } note="RED, GOLD, BLUE, GREEN." />
        <CoverageMetric icon={Bus} label="Bus coverage" value={
          `${report.bus.totalPositions.toLocaleString()} position(s) across ${report.bus.totalRoutes} route(s)`
        } note="No bus position history collected yet." />
        <CoverageMetric icon={Route} label="Coverage by route" value={
          `${report.rail.lines.length} rail line(s) · ${report.bus.routes.length} bus route(s)`
        } note="Per-line and per-route observation counts below." />
        <CoverageMetric icon={Clock} label="Complete / incomplete days" value={
          `${completeDays} complete · ${incompleteDays} incomplete`
        } note="A day is incomplete when a monitoring gap overlaps it or it lacks full-day observations." />
      </div>

      <section className="coverage-section">
        <h3>Confirmed cancellation records</h3>
        <p>{number(report.cancellations.confirmed)} explicitly confirmed cancellation(s) recorded.</p>
        {report.cancellations.records.length > 0 && (
          <table>
            <thead><tr><th>At</th><th>Station</th><th>Line</th><th>Direction</th><th>Destination</th><th>Service date</th></tr></thead>
            <tbody>
              {report.cancellations.records.map(record => (
                <tr key={record.id}>
                  <td><Time at={record.at} /></td>
                  <td>{record.station ?? '—'}</td>
                  <td>{record.line}</td>
                  <td>{record.direction}</td>
                  <td>{record.destination}</td>
                  <td>{record.serviceDate}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="coverage-note">Absence of observations is not interpreted as a cancellation.</p>
      </section>

      <section className="coverage-section">
        <h3>Available prediction records</h3>
        <p>
          {number(report.predictions.received)} received · {number(report.predictions.updated)} updated ·
          {number(report.predictions.expired)} expired · {number(report.predictions.withdrawn)} withdrawn
        </p>
        <p>
          {number(report.predictions.delayIncreased)} delay increased · {number(report.predictions.delayDecreased)} delay decreased
        </p>
        <p className="coverage-note">Predictions are not treated as confirmed departures; MARTA provides no confirmed arrival or departure times.</p>
      </section>

      <section className="coverage-section">
        <h3>Known collection gaps</h3>
        <p>
          {report.gaps.length} gap(s) recorded · {openGaps} open · {report.backendDowntime.incidents} backend downtime incident(s)
          {report.backendDowntime.totalMinutes !== null && ` · about ${report.backendDowntime.totalMinutes.toLocaleString()} minute(s) of backend downtime`}
        </p>
        {report.gaps.length > 0 && (
          <table>
            <thead><tr><th>Reason</th><th>Scope</th><th>Start</th><th>End</th><th>Backend downtime</th><th>Minutes</th></tr></thead>
            <tbody>
              {report.gaps.slice(0, 50).map(gap => (
                <tr key={gap.id}>
                  <td>{gap.reason}</td>
                  <td>{gap.scope}</td>
                  <td><Time at={gap.start} /></td>
                  <td>{gap.end === null ? 'Ongoing' : <Time at={gap.end} />}</td>
                  <td>{gap.backendDowntime ? 'Yes' : 'No'}</td>
                  <td>{gap.minutes === null ? '—' : gap.minutes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="coverage-note">Service downtime is not inferred from missing observations or backend downtime.</p>
      </section>

      <section className="coverage-section">
        <h3>Complete and incomplete observation days</h3>
        <table>
          <thead><tr><th>Service date</th><th>Observations</th><th>First</th><th>Last</th><th>Predictions</th><th>Confirmed cancellations</th><th>Status</th><th>Reason</th></tr></thead>
          <tbody>
            {report.coverageByDate.map(day => (
              <tr key={day.serviceDate}>
                <td>{day.serviceDate}</td>
                <td>{number(day.events)}</td>
                <td>{day.firstObserved === null ? '—' : <Time at={day.firstObserved} />}</td>
                <td>{day.lastObserved === null ? '—' : <Time at={day.lastObserved} />}</td>
                <td>{number(day.predictions)}</td>
                <td>{number(day.confirmedCancellations)}</td>
                <td>{day.complete ? 'Complete' : 'Incomplete'}</td>
                <td>{day.reason ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="coverage-section">
        <h3>Rail coverage by line</h3>
        <table>
          <thead><tr><th>Line</th><th>Events</th><th>Runs</th><th>Positions</th><th>Departures</th><th>First observed</th><th>Last observed</th></tr></thead>
          <tbody>
            {report.rail.lines.map(line => (
              <tr key={line.line}>
                <td>{line.line}</td>
                <td>{number(line.events)}</td>
                <td>{number(line.runs)}</td>
                <td>{number(line.positions)}</td>
                <td>{number(line.departures)}</td>
                <td>{line.firstObserved === null ? '—' : <Time at={line.firstObserved} />}</td>
                <td>{line.lastObserved === null ? '—' : <Time at={line.lastObserved} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="coverage-section">
        <h3>Bus coverage by route</h3>
        {report.bus.routes.length === 0 ? <p>No bus route observations collected.</p> : (
          <table>
            <thead><tr><th>Route</th><th>Positions</th><th>Vehicles</th><th>First observed</th><th>Last observed</th></tr></thead>
            <tbody>
              {report.bus.routes.map(route => (
                <tr key={String(route.routeId)}>
                  <td>{String(route.routeId)}</td>
                  <td>{number(route.positions)}</td>
                  <td>{number(route.vehicles)}</td>
                  <td>{route.firstObserved === null ? '—' : <Time at={route.firstObserved} />}</td>
                  <td>{route.lastObserved === null ? '—' : <Time at={route.lastObserved} />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="coverage-section">
        <h3>Data quality warnings</h3>
        <Warnings warnings={report.warnings} />
      </section>

      <section className="coverage-section">
        <h3>Event classification</h3>
        <p>
          {number(report.classification.scheduled)} scheduled · {number(report.classification.predicted)} predicted ·
          {number(report.classification.observed)} observed · {number(report.classification.inferred)} inferred ·
          {number(report.classification.alerts)} alert events
        </p>
        <p className="coverage-note">Scheduled, predicted, and observed events are distinguished; predictions are never treated as confirmed departures.</p>
      </section>
    </section>
  )
})
