import { memo, useEffect, useRef, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import type { CancellationReport } from '../shared/history.ts'
import { isDisconnected, useConnectivity } from './connectivity.ts'
import { androidBuild, fetchJson } from './transitApi.ts'
import { atlantaDate, number } from './format.ts'
import { HistoryWarnings } from './components/HistoryWarnings.tsx'
import { HistoryMetric } from './components/HistoryMetric.tsx'
import { HistoryFilters, type HistoryFilterField } from './components/HistoryFilters.tsx'

function Time({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{atlantaDate.format(at)}</time>
}

function percent(value: number | null) {
  return value === null ? '—' : (value * 100).toFixed(2) + '%'
}

async function cancellationJson<T>(query: string, signal?: AbortSignal): Promise<T> {
  return fetchJson<T>('/api/history/cancellations' + query, { signal })
}

function EvidenceLink({ url, text }: { url: string | null; text: string }) {
  if (!url) return <span>{text}</span>
  return <a href={url} rel="noreferrer" target={androidBuild ? '_blank' : undefined} className="evidence-link">{text}</a>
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

export default memo(function CancellationDashboard() {
  const [applied, setApplied] = useState<Record<string, string>>({ ...initialFilters })
  const [report, setReport] = useState<CancellationReport>()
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
    void cancellationJson<CancellationReport>('?' + query, abort.current.signal).then(data => {
      if (abort.current?.signal.aborted) return
      setReport(data); setFailed(false)
    }, () => {
      if (abort.current?.signal.aborted) return
      setFailed(true)
    })
    return () => abort.current?.abort()
  }, [applied, disconnected])

  if (failed && !report) return <p>Cancellation report unavailable.</p>
  if (!report) return <p>Loading cancellation report…</p>

  const { summary, byRoute, byStation, byDirection, byHour, byDayOfWeek, finalTrips, consecutiveSequences, reinstatements, records, warnings, serviceRange } = report

  return (
    <section className="cancellation-dashboard" aria-label="Historical cancellation analysis">
      <h2>
        <AlertTriangle size={20} aria-hidden="true" /> Cancellationfinity — Historical Cancellation Analysis
      </h2>
      <p className="cancellation-generated">Report generated <Time at={report.generatedAt} /></p>

      <HistoryFilters
        fields={filterFields}
        initialFilters={initialFilters}
        onApply={(next) => {
          setApplied(next)
          setReport(undefined)
          setFailed(false)
        }}
        className="cancellation-filters"
      />

      <div className="cancellation-grid">
        <HistoryMetric variant="coverage" label="Confirmed cancellations" value={number(summary.confirmed)} note="Explicitly confirmed trip cancellations, deduplicated across repeated and renewed alerts." />
        <HistoryMetric variant="coverage" label="Full-trip cancellations" value={number(summary.fullTrip)} note="Whole trip cancelled (trip-level alert scope)." />
        <HistoryMetric variant="coverage" label="Partial-trip cancellations" value={number(summary.partialTrip)} note="Part of trip cancelled or skipped stops." />
        <HistoryMetric variant="coverage" label="Short-turn services" value={number(summary.shortTurn)} note="Partial cancellations where the same train run continued in service." />
        <HistoryMetric variant="coverage" label="Final-trip cancellations" value={number(summary.finalTrip)} note="Cancellations affecting the last scheduled departure of a service day." />
        <HistoryMetric variant="coverage" label="Consecutive cancellations" value={number(summary.consecutive)} note={`${summary.sequences} consecutive sequence(s) of two or more cancelled trips.`} />
        <HistoryMetric variant="coverage" label="Confirmed reinstatements" value={number(summary.reinstatements)} note="Cancelled trips with later Scheduled or Prediction received evidence for the same departure." />
        <HistoryMetric variant="coverage" label="Cancellation rate" value={percent(summary.rate)} note={summary.rateSupported ? `${summary.confirmed} of ${summary.scheduledDepartures} scheduled departure(s) in range.` : 'Unsupported — historical coverage or denominator is insufficient.'} />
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
                  <td>{record.reinstatedAt !== null ? <Time at={record.reinstatedAt} /> : '—'}</td>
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
        <HistoryWarnings warnings={warnings} />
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
