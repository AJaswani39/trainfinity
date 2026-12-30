import { usePanelActive } from '../panelActivity.ts'
import { ReportStatus } from './components/ReportStatus.tsx'
import { useReportFilters } from './unifiedFilters.ts'
import { AlertsPanel } from '../AlertsPanel.tsx'
import { useServiceAlerts } from '../useServiceAlerts.ts'
import { HistorySection, HistoryTable } from './components/HistorySection.tsx'
import { memo } from 'react'
import { AlertTriangle } from 'lucide-react'
import type { CancellationReport } from '../../shared/history.ts'
import { androidBuild } from '../transitApi.ts'
import { number } from '../format.ts'
import { HistoryWarnings } from './components/HistoryWarnings.tsx'
import { HistoryMetric } from './components/HistoryMetric.tsx'
import { HistoryFilters, type HistoryFilterField } from './components/HistoryFilters.tsx'
import { ExportButton } from './components/ExportButton.tsx'
import { useHistoryReport } from './useHistory.ts'

const noticeTime = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short' })
function Time({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{noticeTime.format(at)}</time>
}

function percent(value: number | null) {
  return value === null ? '—' : (value * 100).toFixed(2) + '%'
}

function EvidenceLink({ url, text }: { url: string | null; text: string }) {
  if (!url) return <span>{text}</span>
  return <a href={url} rel="noreferrer" target={androidBuild ? '_blank' : undefined} className="evidence-link">{text}</a>
}

const initialFilters: Record<string, string> = { mode: 'rail', line: '', direction: '', station: '', from: '', to: '', latestServiceDay: '1' }

const filterFields: HistoryFilterField[] = [
  { type: 'mode' },
  { type: 'line' },
  { type: 'direction' },
  { type: 'station' },
  { type: 'from' },
  { type: 'to' },
]

export const CancellationHistory = memo(function CancellationHistory() {
  const [applied, setApplied] = useReportFilters(initialFilters, 'cancellations')
  const { data: report, error, isLoading, stale } = useHistoryReport<CancellationReport>('/api/history/cancellations', applied)

  const filters = <HistoryFilters
    fields={filterFields}
    initialFilters={initialFilters}
    appliedFilters={applied}
    onApply={(next) => {
      setApplied(next)
    }}
    className="cancellation-filters"
  />
  if (!report) return <>{filters}<ReportStatus label="Cancellation report" error={error} isLoading={isLoading} stale={stale} /></>

  const { summary, byRoute, byStation, byDirection, byHour, byDayOfWeek, finalTrips, consecutiveSequences, reinstatements, records, warnings, serviceRange } = report

  return (
    <section className="cancellation-dashboard" aria-label="Historical cancellation analysis">
      <h2>
        <AlertTriangle size={20} aria-hidden="true" /> Cancellation history
      </h2>
      <ReportStatus label="Cancellation report" error={error} generatedAt={report.generatedAt} cache={report.cache} stale={stale} />
      <ExportButton kind="cancellations" params={applied} />

      {filters}

      <div className="cancellation-grid">
        <HistoryMetric variant="coverage" label={applied.mode === 'rail' ? 'Affected scheduled departures' : 'Confirmed cancellations'} value={number(summary.confirmed)} note={applied.mode === 'rail' ? 'Distinct departure opportunities affected by confirmed cancellation notices. Separate notices remain in the history below.' : 'Confirmed cancellation and skipped-stop records.'} />
        {applied.mode === 'rail' && <HistoryMetric variant="coverage" label="Cancellation notices / versions" value={number(summary.noticeCount ?? records.length)} note="Separate notices, meaningful updates and reappearing notices are preserved. Unchanged repeated polls are grouped." />}
        <HistoryMetric variant="coverage" label="Full-trip cancellations" value={number(summary.fullTrip)} note="Whole trip cancelled (trip-level alert scope)." />
        <HistoryMetric variant="coverage" label="Partial-trip cancellations" value={number(summary.partialTrip)} note="Part of trip cancelled or skipped stops." />
        <HistoryMetric variant="coverage" label="Short-turn services" value={number(summary.shortTurn)} note="Partial cancellations where the same train run continued in service." />
        <HistoryMetric variant="coverage" label="Final-trip cancellations" value={number(summary.finalTrip)} note="Cancellations affecting the last scheduled departure of a service day." />
        <HistoryMetric variant="coverage" label="Consecutive cancellations" value={number(summary.consecutive)} note={`${summary.sequences} consecutive sequence(s) of two or more cancelled trips.`} />
        <HistoryMetric variant="coverage" label="Confirmed reinstatements" value={number(summary.reinstatements)} note="Cancelled trips with later Scheduled or Prediction received evidence for the same departure." />
        <HistoryMetric variant="coverage" label="Cancellation rate" value={percent(summary.rate)} note={summary.rateSupported ? `${summary.confirmed} of ${summary.scheduledDepartures} scheduled departure(s) in range.` : 'Unsupported — historical coverage or denominator is insufficient.'} />
      </div>
      {applied.mode === 'bus' && <p className="cancellation-note">Bus directions name the scheduled terminal (Toward …), using verified trip and timetable matches. They are not compass bearings or proof of vehicle operation. Unmatched trips remain Unknown.</p>}

      <HistorySection className="cancellation-section" title="Cancellations by route">
        <HistoryTable>
          <thead>
            <tr><th>Route / line</th><th>{applied.mode === 'rail' ? 'Affected departures' : 'Cancellations'}</th>{applied.mode === 'rail' && <th>Notices / versions</th>}<th>Full trip</th><th>Partial trip</th><th>Final trip</th></tr>
          </thead>
          <tbody>
            {byRoute.map(group => (
              <tr key={group.label}>
                <td>{group.label}</td>
                <td>{number(group.cancellations)}</td>
                {applied.mode === 'rail' && <td>{number(group.notices ?? group.cancellations)}</td>}
                <td>{number(group.fullTrip)}</td>
                <td>{number(group.partialTrip)}</td>
                <td>{number(group.finalTrip)}</td>
              </tr>
            ))}
          </tbody>
        </HistoryTable>
      </HistorySection>

      <section className="cancellation-section">
        <h3>Cancellations by time of day</h3>
        <HistoryTable>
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
        </HistoryTable>
        <p className="cancellation-note">Bucketed by the cancelled departure's scheduled Atlanta hour. Hours without cancellations are omitted.</p>
      </section>

      <section className="cancellation-section">
        <h3>Cancellations by day of week</h3>
        <HistoryTable>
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
        </HistoryTable>
      </section>

      <section className="cancellation-section">
        <h3>Cancellations by direction</h3>
        <HistoryTable>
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
        </HistoryTable>
      </section>

      <section className="cancellation-section">
        <h3>Cancellations by station</h3>
        <HistoryTable>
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
        </HistoryTable>
      </section>

      <section className="cancellation-section">
        <h3>{applied.mode === 'rail' ? 'Notices affecting final scheduled departures' : 'Final-trip cancellations'}</h3>
        {finalTrips.length === 0 ? <p>No confirmed cancellations affected final scheduled trips.</p> : (
          <HistoryTable>
            <thead>
              <tr><th>At</th><th>Station</th><th>Line</th><th>Direction</th><th>Destination</th><th>Service date</th><th>Evidence</th></tr>
            </thead>
            <tbody>
              {finalTrips.map(record => (
                <tr key={JSON.stringify([record.id, record.stationId ?? record.station, record.tripId, record.scheduledDeparture])}>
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
          </HistoryTable>
        )}
      </section>

      <section className="cancellation-section">
        <h3>Consecutive cancellation events</h3>
        {consecutiveSequences.length === 0 ? <p>No consecutive cancelled trips detected.</p> : (
          <HistoryTable>
            <thead>
              <tr><th>Line</th><th>Direction</th>{applied.mode === 'bus' && <th>Destination</th>}<th>Station / stop</th><th>From</th><th>To</th><th>Cancelled trips</th></tr>
            </thead>
            <tbody>
              {consecutiveSequences.map(sequence => (
                <tr key={JSON.stringify([sequence.line, sequence.direction, sequence.destination, sequence.stationId ?? sequence.station, sequence.from, sequence.to, sequence.records])}>
                  <td>{sequence.line}</td>
                  <td>{sequence.direction}</td>
                  {applied.mode === 'bus' && <td>{sequence.destination ?? 'Unknown'}</td>}
                  <td>{sequence.station ?? '—'}</td>
                  <td><Time at={sequence.from} /></td>
                  <td><Time at={sequence.to} /></td>
                  <td>{number(sequence.trips)}</td>
                </tr>
              ))}
            </tbody>
          </HistoryTable>
        )}
        <p className="cancellation-note">A sequence is two or more consecutive cancelled scheduled departures at the same station, line and direction.</p>
      </section>

      <section className="cancellation-section">
        <h3>Confirmed reinstatements</h3>
        {reinstatements.length === 0 ? <p>No confirmed cancellations were followed by reinstatement evidence.</p> : (
          <HistoryTable>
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
          </HistoryTable>
        )}
        <p className="cancellation-note">An expired alert alone is not a reinstatement; reinstatements require later Scheduled or Prediction received evidence for the same departure.</p>
      </section>

      <section className="cancellation-section">
        <h3>Cancellation records and evidence</h3>
        <p>{applied.mode === 'rail' ? `${number(summary.noticeCount ?? records.length)} preserved notice version(s) affecting ${number(summary.confirmed)} scheduled departure(s). Separate notices and cancellation episodes remain visible.` : `${number(summary.confirmed)} confirmed cancellation record(s).`}</p>
        {records.length === 0 ? <p>No confirmed cancellations match these filters.</p> : (
          <HistoryTable className="cancellation-evidence-table">
            <thead>
              <tr><th>{applied.mode === 'rail' ? 'First observed' : 'At'}</th>{applied.mode === 'rail' && <th>Notice / version</th>}<th>Station</th><th>Line</th><th>Direction</th><th>Destination</th><th>Service date</th><th>Type</th><th>Repeated observations</th><th>Final trip</th><th>Reinstated</th><th>Evidence</th></tr>
            </thead>
            <tbody>
              {records.map(record => (
                <tr key={JSON.stringify([record.id, record.stationId ?? record.station, record.tripId, record.scheduledDeparture])}>
                  <td><Time at={record.at} />{record.lastObservedAt != null && record.lastObservedAt !== record.at && <p>Last observed: <Time at={record.lastObservedAt} /></p>}</td>
                  {applied.mode === 'rail' && <td>{record.noticeSource ?? 'Source not recorded'}{record.alertId && <p>{record.alertId}</p>}{record.alertTitle && <p>{record.alertTitle}</p>}{record.alertText && <p>{record.alertText}</p>}</td>}
                  <td>{record.station ?? '—'}</td>
                  <td>{record.line}</td>
                  <td title={record.directionUnavailableReason ?? undefined}>{record.direction}{record.directionUnavailableReason && <p>{record.directionUnavailableReason}</p>}</td>
                  <td>{record.destination}</td>
                  <td>{record.serviceDate}</td>
                  <td>{record.type}</td>
                  <td>{record.observations && record.observations.length > 1 ? <details><summary>{number(record.duplicates)} unchanged repeats</summary><ul>{record.observations.map(item => <li key={item.id}><Time at={item.at} /></li>)}</ul></details> : number(record.duplicates)}</td>
                  <td>{record.finalTrip ? 'Yes' : '—'}</td>
                  <td>{record.reinstatedAt !== null ? <Time at={record.reinstatedAt} /> : '—'}</td>
                  <td>{record.alertId ? <EvidenceLink url={record.evidenceUrl} text={'Alert ' + record.alertId} /> : 'General disruption'}</td>
                </tr>
              ))}
            </tbody>
          </HistoryTable>
        )}
      </section>

      <section className="cancellation-section">
        <h3>Scope and coverage</h3>
        <HistoryTable>
          <tbody>
            <tr><td>Mode</td><td>{report.scope.mode}</td></tr>
            <tr><td>Line / route</td><td>{report.scope.line ?? 'All'}</td></tr>
            <tr><td>Direction</td><td>{report.scope.direction ?? 'All'}</td></tr>
            <tr><td>Station</td><td>{report.scope.station ?? 'All'}</td></tr>
            <tr><td>Range</td><td>{serviceRange.from && serviceRange.to ? `${serviceRange.from} → ${serviceRange.to}` : 'All retained history'}</td></tr>
            <tr><td>Service days</td><td>{number(serviceRange.days)}</td></tr>
            <tr><td>Scheduled departures</td><td>{number(summary.scheduledDepartures)}</td></tr>
          </tbody>
        </HistoryTable>
      </section>

      <section className="cancellation-section">
        <h3>Data quality warnings</h3>
        <HistoryWarnings warnings={warnings} />
      </section>

      <section className="cancellation-section">
        <h3>Metric support</h3>
        <HistoryTable>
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
        </HistoryTable>
        <p className="cancellation-note">Missing predictions are not cancellations; expired alerts are not reinstatements; backend downtime is not service downtime; simulated records are excluded.</p>
      </section>
    </section>
  )
})

export function LiveAlertsDashboard() {
  const active = usePanelActive()
  const { snapshot, unavailable, now } = useServiceAlerts(active)
  return <>
    <p className="panel-note">Live rail alerts and retained-history cancellation counts cover the rail network.</p>
    <AlertsPanel snapshot={snapshot} unavailable={unavailable} now={now} />
  </>
}

export default function KeenchhfinityDashboard() {
  return <><LiveAlertsDashboard /><CancellationHistory /></>
}
