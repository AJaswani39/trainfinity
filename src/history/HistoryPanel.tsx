import { UnifiedFilters } from './unifiedFilters.ts'
import { usePanelActive } from '../panelActivity.ts'
import { memo, useContext, useEffect, useMemo, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { stationKey } from '../../shared/stationNames.ts'
import type { HistoryEvent, HistoryPage, HistoryStats, StorageReport } from '../../shared/history.ts'
import { railLines, railStations } from '../railNetwork.ts'
import { AlertDetails } from '../AlertsPanel.tsx'
import { isSmallString, useDisplayPreference } from '../useDisplayPreferences.ts'
import { atlantaDateSeconds } from '../format.ts'
import { androidBuild, apiUrl, fetchJson } from '../transitApi.ts'
import { saveHistoryEvents } from '../persistence.ts'
import { useHistoryReport } from './useHistory.ts'
import { ReportStatus } from './components/ReportStatus.tsx'
import { subscribePoll } from '../pollfinity.ts'

const stationLabels = new Map(railStations.map(station => [stationKey(station.name), station.name]))

interface Filters {
  station: string
  line: string
  destination: string
  date: string
}

/**
 * @param value unknown value to check
 * @returns true if the value is a Filters object, false otherwise
 */
function isFilters(value: unknown): value is Filters {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return ['station', 'line', 'destination', 'date'].every(key => isSmallString(record[key]))
}

function search(filters: Filters) {
  return new URLSearchParams(Object.entries(filters).filter(([, value]) => value))
}

/**
 * @param url API endpoint to fetch
 * @param signal optional AbortSignal to cancel the request
 * @returns a promise that resolves with the parsed JSON response
 * @throws an error if the response is not ok
 */
async function historyJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  return fetchJson<T>(url, { signal })
}

/**
 * @param at timestamp in milliseconds since the epoch
 * @returns a JSX element displaying the formatted time and date
 */
function Time({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{atlantaDateSeconds.format(at)}</time>
}

function EventDescription({ event }: { event: HistoryEvent }) {
  return <>
    <span className="history-certainty">{event.certainty} · {event.source}</span>
    {event.targetAt !== null && <span>{event.kind === 'Train last observed' ? 'Last seen '
      : event.kind === 'Arrival inferred' ? 'Coordinate report ' : 'Listed time '}
      {event.previousAt !== null && <><Time at={event.previousAt} /> → </>}<Time at={event.targetAt} /></span>}
    {(event.delay !== null || event.previousDelay !== null) && <span>Delay {event.previousDelay !== null ? event.previousDelay + ' → ' : ''}{event.delay ?? 'unavailable'} s</span>}
  </>
}

/**
 * @param id departure record ID to fetch events for
 * @returns a JSX element displaying the list of events for the departure record
 */
function DepartureEvents({ id }: { id: number }) {
  const active = usePanelActive()
  const [events, setEvents] = useState<HistoryEvent[]>([])
  const [next, setNext] = useState<number | null>(null)
  const [cursor, setCursor] = useState<number>()
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const path = useMemo(() => '/api/history?departure=' + id + (cursor ? '&before=' + cursor : ''), [id, cursor])

  useEffect(() => {
    if (!active) return
    return subscribePoll(path, {
      intervalMs: 0,
      run: signal => historyJson<HistoryPage>(path, signal),
      onResult: (data, error) => {
        if (error) {
          setFailed(true)
          setLoading(false)
        } else {
          const page = data as HistoryPage
          setEvents(current => cursor ? [...current, ...page.events] : page.events)
          void saveHistoryEvents(page.events)
          setNext(page.next)
          setLoading(false)
          setFailed(false)
        }
      },
    })
  }, [path, cursor, active])

  return <>
    <ol className="history-record-events">
      {events.map(event => <li key={event.id}><strong>{event.kind}</strong><Time at={event.at} /><EventDescription event={event} /></li>)}
    </ol>
    {loading && <p>Loading departure record…</p>}
    {failed && <p>Departure record unavailable.</p>}
    {next && <button className="board-button" type="button" disabled={loading} onClick={() => {
      setLoading(true); setFailed(false); setCursor(next)
    }}>Earlier record events</button>}
  </>
}

/**
 * @param event history event to display
 * @param onPath callback function to show the train path for the event's run ID
 * @returns a JSX element displaying the history event details
 */
const HistoryEntry = memo(function HistoryEntry({ event, onPath }: { event: HistoryEvent; onPath: (runId: number) => void }) {
  const [expanded, setExpanded] = useState(false)
  const name = event.station ? stationLabels.get(event.station) ?? event.station : undefined
  return (
    <li className="history-entry">
      <div><strong>{event.kind}</strong><Time at={event.at} /></div>
      <span>{name ? name + ' · ' : ''}{event.line} · {event.destination}{event.trainId ? ' · Train ' + event.trainId : ''}</span>
      <EventDescription event={event} />
      {event.alert && <AlertDetails alert={event.alert} />}
      {event.runId !== null && <button type="button" className="board-button" onClick={() => { if (event.runId !== null) onPath(event.runId) }}>Show train path</button>}
      {event.departureId !== null && (
        <details onToggle={change => setExpanded(change.currentTarget.open)}>
          <summary>Departure record</summary>
          <span>First seen <Time at={event.firstSeen} /></span>
          <span>Last seen <Time at={event.lastSeen} /></span>
          {expanded && <DepartureEvents id={event.departureId} />}
        </details>
      )}
    </li>
  )
})

/**
 * @param bytes number of bytes to format
 * @returns a string representing the formatted byte size with appropriate units
 */
function formatBytes(bytes: number) {
  const sign = bytes < 0 ? '-' : ''
  let value = Math.abs(bytes)
  for (const unit of ['B', 'KB', 'MB', 'GB']) {
    if (value < 1024 || unit === 'GB') return sign + value.toLocaleString(undefined, { maximumFractionDigits: unit === 'B' ? 0 : 1 }) + ' ' + unit
    value /= 1024
  }
  return sign + value.toFixed(1) + ' GB'
}
/**
 * @returns a JSX element displaying an overview of the storage report, including total size, budget utilization, growth, cleanup status, retention, integrity, and event counts
 */
function StorageOverview() {
  const [expanded, setExpanded] = useState(true)
  const { data: report, error, stale } = useHistoryReport<StorageReport>('/api/history/storage', {}, { enabled: expanded })
  const failed = !!error

  const toggleStorage = (event: React.SyntheticEvent<HTMLDetailsElement>) => {
    if (event.target === event.currentTarget) setExpanded(event.currentTarget.open)
  }
  if (!report) return <details className="storage-overview" open={expanded} onToggle={toggleStorage}>
    <summary>Storage</summary><p role="status">{failed ? 'Storage report unavailable.' : 'Loading storage report...'}</p>
  </details>
  const scheduled = report.eventsByKind.filter(row => row.kind === 'Scheduled').reduce((sum, row) => sum + row.records, 0)
  const predicted = report.eventsByKind.filter(row => ['Prediction received', 'Prediction updated', 'Delay increased', 'Delay decreased'].includes(row.kind))
    .reduce((sum, row) => sum + row.records, 0)
  const inferred = report.eventsByKind.filter(row => row.certainty === 'inferred').reduce((sum, row) => sum + row.records, 0)
  const utilization = report.budgetUtilization === null ? null : Math.round(report.budgetUtilization * 100)
  return (
    <details className="storage-overview" open={expanded} onToggle={toggleStorage}>
      <summary>Storage</summary>
      <p>Total database size {formatBytes(report.totalBytes)} ({formatBytes(report.databaseBytes)} database
        {report.walBytes > 0 && <> · {formatBytes(report.walBytes)} WAL</>}
        {report.shmBytes > 0 && <> · {formatBytes(report.shmBytes)} shared memory</>})</p>
      <p>Storage budget {utilization === null ? 'unavailable' : utilization + '% utilized'} — {formatBytes(report.occupiedBytes)} occupied of {formatBytes(report.budgetBytes)}
        {utilization !== null && utilization > 100 && ' (over budget: bus position writes pause first; rail history is retained)'}</p>
      <p>Estimated daily storage growth {report.growth.bytesPerDay === null ? 'insufficient data'
        : formatBytes(report.growth.bytesPerDay) + '/day'} {report.growth.rowsPerDay !== null && report.growth.rowsPerDay !== undefined
        ? '· ' + report.growth.rowsPerDay.toLocaleString() + ' records/day' : ''}
        {report.growth.basedOnDays !== null ? ' · based on ' + report.growth.source + ' over ' + report.growth.basedOnDays.toFixed(1) + ' days' : ''}</p>
      <p>Last successful cleanup {report.cleanup.lastAt === null ? 'not recorded yet' : <Time at={report.cleanup.lastAt} />}
        {report.cleanup.lastAt !== null && ' · ' + report.cleanup.lastDeleted.toLocaleString() + ' records removed'}{report.cleanup.running && ' · cleanup running'}</p>
      <p>Retention {report.retentionDays} days configured for all history tables · schema version {report.schemaVersion}</p>
      <p>Integrity {report.integrity.status ?? 'not checked yet'}{report.integrity.checkedAt !== null && <> · checked <Time at={report.integrity.checkedAt} /></>}
        {report.integrity.foreignKeyViolations !== null && ' · ' + report.integrity.foreignKeyViolations + ' foreign key violations'}</p>
      <p>{scheduled.toLocaleString()} scheduled · {predicted.toLocaleString()} predicted · {inferred.toLocaleString()} inferred events
        · {report.cancellations.toLocaleString()} confirmed cancellations retained
        · {report.promotionsRecorded.toLocaleString()} promotion events recorded
        · {report.simulatedRecords.toLocaleString()} simulated records</p>
      <p>Exact duplicates found: {report.duplicates.positions.toLocaleString()} train positions
        · {report.duplicates.busPositions.toLocaleString()} bus positions
        · {report.duplicates.alertEvents.toLocaleString()} alert events</p>
      <details>
        <summary>Records per table ({report.tables.length})</summary>
        <ul>
          {report.tables.map(table => <li key={table.name}>{table.name}: {table.records.toLocaleString()} records
            {table.oldest !== null && table.newest !== null && <> · <Time at={table.oldest} /> → <Time at={table.newest} /></>}</li>)}
        </ul>
      </details>
      <details>
        <summary>Event kinds ({report.eventsByKind.length})</summary>
        <ul>
          {report.eventsByKind.map(row => <li key={row.kind + '/' + row.certainty + '/' + row.source}>
            {row.kind} · {row.certainty} · {row.source}: {row.records.toLocaleString()}</li>)}
        </ul>
      </details>
      <ReportStatus label="Storage report" generatedAt={report.generatedAt} error={error} stale={stale} />
    </details>
  )
}

/**
 * @returns a JSX element displaying an overview of the history statistics, including total size, retention, event counts, and monitoring gaps
 */
function HistoryOverview() {
  const { data: stats, error, stale } = useHistoryReport<HistoryStats>('/api/history/stats', {})
  const failed = !!error

  if (failed && !stats) return <p>Database statistics unavailable.</p>
  if (!stats) return <p>Loading database statistics…</p>
  return (
    <div className="history-overview">
      {error && <p role="alert">Database statistics refresh failed. Showing the last successful values.</p>}
      {stale && !error && <p role="status">Database statistics may be stale — backend unavailable, showing the last successful values.</p>}
      <p>{(stats.bytes / 1024).toLocaleString(undefined, { maximumFractionDigits: 0 })} KB on disk · {stats.retentionDays}-day retention</p>
      <p>{stats.departures.toLocaleString()} departure records · {stats.events.toLocaleString()} events</p>
      <p>{stats.positions.toLocaleString()} position observations across {stats.runs.toLocaleString()} train runs</p>
      <p>{stats.busPositions.toLocaleString()} bus position observations</p>
      {stats.since !== null && <p>Earliest retained event <Time at={stats.since} /></p>}
      <details open={stats.gaps.some(gap => gap.end === null) || undefined}>
        <summary>Monitoring gaps ({stats.gaps.length}{stats.gaps.length === 100 ? '+' : ''})</summary>
        {stats.gaps.length === 0 ? <p>No recorded gaps.</p> : <ul>
          {stats.gaps.map(gap => <li key={gap.start + '/' + gap.reason}>
            {gap.reason} · <Time at={gap.start} /> → {gap.end === null ? 'Ongoing' : <Time at={gap.end} />}
          </li>)}
        </ul>}
      </details>
      <StorageOverview />
    </div>
  )
}

/**
 * @param station optional station name to filter history events by
 * @param onPath callback function to show the train path for a given run ID
 * @returns a JSX element displaying the history panel with filters, export options, and a timeline of history events
 */
export default memo(function HistoryPanel({ station, onPath }: { station?: string; onPath: (runId: number) => void }) {
  const shared = useContext(UnifiedFilters)
  const initial = { station: station ?? '', line: '', destination: '', date: '' }
  const [filters, setFilters] = useDisplayPreference('history/' + (station ?? 'all'), initial, isFilters)
  const [draft, setDraft] = useState<Filters>(filters)
  const [events, setEvents] = useState<HistoryEvent[]>([])
  const [next, setNext] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const scope = shared && !station ? { ...filters, line: shared.filters.mode === 'rail' ? shared.filters.line : '', station: shared.filters.mode === 'rail' ? shared.filters.station : '' } : filters
  const query = search(scope).toString()
  const active = usePanelActive()
  const currentQuery = useRef(query)
  const generation = useRef(0)
  const pagination = useRef<AbortController | null>(null)
  const [previousQuery, setPreviousQuery] = useState(query)
  if (previousQuery !== query) {
    setPreviousQuery(query)
    setEvents([]); setNext(null); setLoading(true); setFailed(false)
  }
  useEffect(() => {
    currentQuery.current = query
    generation.current++
    return () => { pagination.current?.abort() }
  }, [query, active])

  useEffect(() => {
    if (!active) return
    const abort = new AbortController()
    void historyJson<HistoryPage>('/api/history?' + query, abort.signal).then(page => {
      if (abort.signal.aborted) return
      setFailed(false)
      setEvents(page.events)
      void saveHistoryEvents(page.events)
      setNext(page.next)
      setLoading(false)
    }, () => {
      if (abort.signal.aborted) return
      setFailed(true)
      setLoading(false)
    })
    return () => abort.abort()
  }, [query, active])

  function apply(event: FormEvent) {
    event.preventDefault()
    if (search({ ...draft, ...(shared && !station ? { line: scope.line, station: scope.station } : {}) }).toString() === query) return
    setLoading(true)
    setFailed(false)
    setNext(null)
    setEvents([])
    setFilters(draft)
  }

  function loadMore() {
    if (!next) return
    setLoading(true)
    setFailed(false)
    pagination.current?.abort()
    const controller = new AbortController()
    pagination.current = controller
    const requestGeneration = generation.current
    const current = () => !controller.signal.aborted && requestGeneration === generation.current && currentQuery.current === query
    void historyJson<HistoryPage>('/api/history?' + query + '&before=' + next, controller.signal)
      .then(page => {
        if (!current()) return
        setEvents(current => [...current, ...page.events])
        void saveHistoryEvents(page.events)
        setNext(page.next)
      }, () => { if (current()) setFailed(true) }).finally(() => { if (current()) setLoading(false) })
  }

  return (
    <div className="history-panel">
      {!station && <HistoryOverview />}
      <form className="history-filters" onSubmit={apply}>
        {!station && !shared && <label>Station<select value={draft.station} onChange={event => setDraft({ ...draft, station: event.target.value })}>
          <option value="">All stations</option>
          {railStations.map(item => <option key={item.id}>{item.name}</option>)}
        </select></label>}
        {!shared && <label>Rail line<select value={draft.line} onChange={event => setDraft({ ...draft, line: event.target.value })}>
          <option value="">All lines</option>{railLines.map(line => <option key={line.code} value={line.code}>{line.name}</option>)}
        </select></label>}
        <label>Destination<input type="search" value={draft.destination} onChange={event => setDraft({ ...draft, destination: event.target.value })} /></label>
        <label>Service date<input type="date" value={draft.date} onChange={event => setDraft({ ...draft, date: event.target.value })} /></label>
        <button className="board-button" type="submit" disabled={loading}>Apply filters</button>
      </form>
      <div className="history-exports">
        <a href={apiUrl('/api/history/export?' + query + '&format=csv')} target={androidBuild ? '_blank' : undefined} rel="noreferrer">Export CSV</a>
        <a href={apiUrl('/api/history/export?' + query + '&format=json')} target={androidBuild ? '_blank' : undefined} rel="noreferrer">Export JSON</a>
      </div>
      <p>Newest events first{shared && ". Shared rail line and station apply; bus mode shows the full event archive. This endpoint supports a single service date, not a date range."}</p>
      {loading && <p role="status">Loading history…</p>}
      {failed && <p role="status">History unavailable.</p>}
      {!loading && !failed && events.length === 0 && <p>No history matches these filters.</p>}
      <ol className="history-timeline">
        {events.map(event => <HistoryEntry key={event.id} event={event} onPath={onPath} />)}
      </ol>
      {next && <button className="board-button" type="button" disabled={loading} onClick={loadMore}>Earlier events</button>}
    </div>
  )
})
