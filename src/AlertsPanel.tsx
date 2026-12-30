import { ReportFreshness } from './history/components/ReportFreshness.tsx'
import { memo, useMemo } from 'react'
import { AlertTriangle } from 'lucide-react'
import { alertSources, alertStatus } from '../shared/alerts.ts'
import type { AlertCategory, AlertSnapshot, RailAlert } from '../shared/alerts.ts'
import type { RailCancellationSummary } from '../shared/history.ts'
import { stationKey } from '../shared/stationNames.ts'
import { railStations } from './railNetwork.ts'
import { useDisplayPreference } from './useDisplayPreferences.ts'
import { atlantaDate } from './format.ts'
import { useHistoryReport } from './history/useHistory.ts'

const cancellationParams = {}

const stationNames = new Map(railStations.map(station => [stationKey(station.name), station.name]))
const categories: Record<AlertCategory, string> = {
  cancellation: 'Cancellations', delay: 'Delays', 'skipped stop': 'Skipped stops', 'station closure': 'Station closures',
  disruption: 'General disruptions',
}
const severityLabels = { severe: 'Severe', warning: 'Warning', info: 'Information' }
const severityRank = { severe: 0, warning: 1, info: 2 }

function DateText({ value }: { value: number }) {
  return <time dateTime={new Date(value).toISOString()}>{atlantaDate.format(value)}</time>
}

export function AlertDetails({ alert, fresh = true }: { alert: RailAlert; fresh?: boolean }) {
  const stations = [...new Set([...alert.stations, ...alert.calls.map(call => call.station)])]
  return (
    <details className="official-alert">
      <summary>Official alert{alert.title ? ' · ' + alert.title : ''}</summary>
      <p>{alert.text || alert.title}</p>
      <dl>
        <dt>Source</dt><dd>{alert.source}{alert.sourceId ? ' · ' + alert.sourceId : ''}{fresh ? '' : ' · cached'}</dd>
        <dt>Published</dt><dd>{alert.publishedAt !== null ? <DateText value={alert.publishedAt} /> : 'Time not supplied'}</dd>
        {alert.periods.map((period, index) => <div key={index}>
          <dt>Effective</dt><dd>{period.start !== null ? <DateText value={period.start} /> : 'Start not supplied'}</dd>
          <dt>{alert.source === 'GTFS trip updates' ? 'Tracking window ends'
            : alert.periodBasis === 'website listing' ? 'Listing-based window ends' : 'Service expiration'}</dt>
          <dd>{period.end !== null ? <DateText value={period.end} /> : 'End not supplied'}</dd>
        </div>)}
        {alert.listingExpiresAt !== null && <><dt>Notice listing expires</dt><dd><DateText value={alert.listingExpiresAt} /></dd></>}
        {alert.lines.length > 0 && <><dt>Rail lines</dt><dd>{alert.lines.join(', ')}</dd></>}
        {stations.length > 0 && <><dt>Affected stations</dt><dd>{stations.map(station => stationNames.get(station) ?? station).join(', ')}</dd></>}
        {alert.tripIds.length > 0 && <><dt>Trip IDs</dt><dd>{alert.tripIds.join(', ')}</dd></>}
        {alert.category === 'cancellation' && alert.calls.length === 0 && (
          <><dt>Trip association</dt><dd>No uniquely matched departure in the current timetable.</dd></>
        )}
      </dl>
      <a href={alert.url} target="_blank" rel="noreferrer">View at MARTA</a>
    </details>
  )
}

export const AlertsPanel = memo(function AlertsPanel({ snapshot, unavailable, now }: {
  snapshot?: AlertSnapshot; unavailable: boolean; now: number
}) {
  const [category, setCategory] = useDisplayPreference('alert-category', '', (value): value is AlertCategory | '' =>
    typeof value === 'string' && (value === '' || Object.hasOwn(categories, value)))
  const [status, setStatus] = useDisplayPreference('alert-status', 'active',
    (value): value is 'active' | 'upcoming' | 'expired' => value === 'active' || value === 'upcoming' || value === 'expired')
  const { data: cancellationReport, error: cancellationError, isLoading: cancellationsLoading } =
    useHistoryReport<RailCancellationSummary>('/api/history/rail-cancellation-summary', cancellationParams)
  const { groups, failed, upcoming, conflicts, activeCancellations } = useMemo(() => {
    const alerts = snapshot?.alerts ?? []
    const visible = alerts.filter(alert => (!category || alert.category === category)
      && alertStatus(alert, now) === status)
    const groups = new Map<string, RailAlert[]>()
    for (const alert of [...visible].sort((a, b) => severityRank[a.severity] - severityRank[b.severity])) {
      const key = severityLabels[alert.severity] + ' · ' + (alert.lines.join(' / ') || 'Rail network')
      const group = groups.get(key) ?? []
      group.push(alert)
      groups.set(key, group)
    }
    const failedSources = snapshot ? alertSources.filter(source => !snapshot.sources[source].fresh) : []
    const upcomingCount = alerts.filter(alert => alertStatus(alert, now) === 'upcoming').length
    const activeCancellations = alerts.filter(alert => alert.category === 'cancellation' && alertStatus(alert, now) === 'active').length
    const visibleIds = new Set(visible.map(alert => alert.id))
    const visibleConflicts = (snapshot?.conflicts ?? []).filter(conflict => visibleIds.has(conflict.alertId))
    return { groups, failed: failedSources, upcoming: upcomingCount, conflicts: visibleConflicts, activeCancellations }
  }, [snapshot, category, status, now])
  const mostCancelledLine = cancellationReport && [...cancellationReport.byRoute].sort((a, b) =>
    b.cancellations - a.cancellations || a.label.localeCompare(b.label))[0]

  return (
    <section className="panel alerts-panel" aria-label="Service alerts">
      <h2><AlertTriangle size={17} /> Service alerts
        <span className="alert-cancellation-count" aria-label={`${snapshot ? activeCancellations : 0} active cancellation notices`}>
          {snapshot ? activeCancellations : '—'} active cancellations
        </span>
      </h2>
      <section className="alert-cancellation-analysis" aria-label="Historical rail cancellation analysis">
        <h3>Most cancelled rail line</h3>
        {!cancellationReport && <p role="status">{cancellationError ? 'Cancellation history unavailable.'
          : cancellationsLoading ? 'Loading cancellation history…' : 'Cancellation history unavailable.'}</p>}
        {cancellationReport && mostCancelledLine
          ? <p>{mostCancelledLine.label} · {mostCancelledLine.cancellations} affected rail departures in retained history.</p>
          : cancellationReport && <p>No confirmed rail cancellations in retained history.</p>}
        {cancellationReport && <>
          <p className="panel-note">Counts generated <time dateTime={new Date(cancellationReport.generatedAt).toISOString()}>{atlantaDate.format(cancellationReport.generatedAt)}</time>.</p>
          <ReportFreshness cache={cancellationReport.cache} />
        </>}
      </section>
      <div className="alert-filters">
        <label>When<select aria-label="Alert status" value={status} onChange={e => setStatus(e.target.value as typeof status)}>
          <option value="active">Active</option><option value="upcoming">Upcoming ({upcoming})</option><option value="expired">Expired</option>
        </select></label>
        <label>Type<select aria-label="Alert type" value={category} onChange={e => setCategory(e.target.value as typeof category)}>
          <option value="">All alerts</option>
          {Object.entries(categories).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
      </div>
      {unavailable || failed.length ? <p role="status">{!snapshot || failed.length === alertSources.length
        ? 'Alert feeds unavailable. Showing cached notices if available.'
        : 'Some feeds are unavailable: ' + failed.join(', ') + '.'}</p>
        : !snapshot && <p role="status">Loading MARTA alerts…</p>}
      {groups.size === 0 && snapshot && failed.length < alertSources.length && <p>No {status} alerts match these filters.</p>}
      <div className="alert-groups">
        {[...groups].map(([group, alerts]) => <section key={group}>
          <h3>{group}</h3>
          {alerts.map(alert => <div className="alert-card" key={alert.id}>
            <strong>{categories[alert.category]}</strong>
            <p>{alert.title || alert.text}</p>
            <AlertDetails alert={alert} fresh={snapshot?.sources[alert.source].fresh} />
          </div>)}
        </section>)}
      </div>
      {conflicts.length > 0 && <section className="alert-groups" aria-label="Prediction conflicts">
        <h3>Possible prediction conflicts</h3>
        <ul>{conflicts.map(conflict => <li key={conflict.alertId + '/' + conflict.call.tripId + '/' + conflict.call.station}>
          {stationNames.get(conflict.call.station) ?? conflict.call.station} · {conflict.call.line}
          {conflict.trainId ? ' · Train ' + conflict.trainId : ''} · prediction <DateText value={conflict.predictionAt} />
        </li>)}</ul>
      </section>}
    </section>
  )
})
