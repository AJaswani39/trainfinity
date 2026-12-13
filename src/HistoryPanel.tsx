import { memo, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { atlantaZone } from '../shared/atlantaTime.ts'
import { stationKey } from '../shared/stationNames.ts'
import type { HistoryEvent, HistoryPage, HistoryStats } from '../shared/history.ts'
import { railLines, railStations } from './railNetwork.ts'
import { AlertDetails } from './AlertsPanel.tsx'
import { isSmallString, useDisplayPreference } from './useDisplayPreferences.ts'
import { androidBuild, apiUrl, fetchApi } from './transitApi.ts'
import { isDisconnected, useConnectivity } from './connectivity.ts'

const clock = new Intl.DateTimeFormat('en-US', {
  timeZone: atlantaZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
  timeZoneName: 'short',
})
const stationLabels = new Map(railStations.map(station => [stationKey(station.name), station.name]))

interface Filters {
  station: string
  line: string
  destination: string
  date: string
}

function isFilters(value: unknown): value is Filters {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return ['station', 'line', 'destination', 'date'].every(key => isSmallString(record[key]))
}

function search(filters: Filters) {
  return new URLSearchParams(Object.entries(filters).filter(([, value]) => value))
}

async function historyJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetchApi(url, { signal })
  if (!response.ok) throw new Error('History is unavailable')
  return response.json() as Promise<T>
}

function Time({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{clock.format(at)}</time>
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

function DepartureEvents({ id }: { id: number }) {
  const [events, setEvents] = useState<HistoryEvent[]>([])
  const [next, setNext] = useState<number | null>(null)
  const [cursor, setCursor] = useState<number>()
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    const abort = new AbortController()
    void historyJson<HistoryPage>('/api/history?departure=' + id + (cursor ? '&before=' + cursor : ''), abort.signal).then(page => {
      if (abort.signal.aborted) return
      setEvents(current => cursor ? [...current, ...page.events] : page.events)
      setNext(page.next)
      setLoading(false)
    }, () => {
      if (abort.signal.aborted) return
      setFailed(true)
      setLoading(false)
    })
    return () => abort.abort()
  }, [id, cursor])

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

function HistoryEntry({ event, onPath }: { event: HistoryEvent; onPath: (runId: number) => void }) {
  const [expanded, setExpanded] = useState(false)
  const name = event.station ? stationLabels.get(event.station) ?? event.station : undefined
  return (
    <li className="history-entry">
      <div><strong>{event.kind}</strong><Time at={event.at} /></div>
      <span>{name ? name + ' · ' : ''}{event.line} · {event.destination}{event.trainId ? ' · Train ' + event.trainId : ''}</span>
      <EventDescription event={event} />
      {event.alert && <AlertDetails alert={event.alert} />}
      {event.runId !== null && <button type="button" className="board-button" onClick={() => onPath(event.runId!)}>Show train path</button>}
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
}

function HistoryOverview() {
  const [stats, setStats] = useState<HistoryStats>()
  const [failed, setFailed] = useState(false)
  const { status, epoch } = useConnectivity()
  const disconnected = isDisconnected(status)
  useEffect(() => {
    if (disconnected) return
    const abort = new AbortController()
    const refresh = () => {
      void historyJson<HistoryStats>('/api/history/stats', abort.signal)
        .then(data => { if (!abort.signal.aborted) { setStats(data); setFailed(false) } },
          () => { if (!abort.signal.aborted) setFailed(true) })
    }
    refresh()
    const timer = window.setInterval(refresh, 30_000)
    return () => { abort.abort(); window.clearInterval(timer) }
  }, [disconnected, epoch])

  if (failed && !stats) return <p>Database statistics unavailable.</p>
  if (!stats) return <p>Loading database statistics…</p>
  return (
    <div className="history-overview">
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
    </div>
  )
}

export default memo(function HistoryPanel({ station, onPath }: { station?: string; onPath: (runId: number) => void }) {
  const initial = { station: station ?? '', line: '', destination: '', date: '' }
  const [filters, setFilters] = useDisplayPreference('history/' + (station ?? 'all'), initial, isFilters)
  const [draft, setDraft] = useState<Filters>(filters)
  const [events, setEvents] = useState<HistoryEvent[]>([])
  const [next, setNext] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const query = search(filters).toString()

  useEffect(() => {
    const abort = new AbortController()
    void historyJson<HistoryPage>('/api/history?' + query, abort.signal).then(page => {
      if (abort.signal.aborted) return
      setEvents(page.events)
      setNext(page.next)
      setLoading(false)
    }, () => {
      if (abort.signal.aborted) return
      setFailed(true)
      setLoading(false)
    })
    return () => abort.abort()
  }, [query])

  function apply(event: FormEvent) {
    event.preventDefault()
    if (search(draft).toString() === query) return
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
    void historyJson<HistoryPage>('/api/history?' + query + '&before=' + next)
      .then(page => {
        setEvents(current => [...current, ...page.events])
        setNext(page.next)
      }, () => setFailed(true)).finally(() => setLoading(false))
  }

  return (
    <div className="history-panel">
      {!station && <HistoryOverview />}
      <form className="history-filters" onSubmit={apply}>
        {!station && <label>Station<select value={draft.station} onChange={event => setDraft({ ...draft, station: event.target.value })}>
          <option value="">All stations</option>
          {railStations.map(item => <option key={item.id}>{item.name}</option>)}
        </select></label>}
        <label>Rail line<select value={draft.line} onChange={event => setDraft({ ...draft, line: event.target.value })}>
          <option value="">All lines</option>{railLines.map(line => <option key={line.code} value={line.code}>{line.name}</option>)}
        </select></label>
        <label>Destination<input type="search" value={draft.destination} onChange={event => setDraft({ ...draft, destination: event.target.value })} /></label>
        <label>Service date<input type="date" value={draft.date} onChange={event => setDraft({ ...draft, date: event.target.value })} /></label>
        <button className="board-button" type="submit" disabled={loading}>Apply filters</button>
      </form>
      <div className="history-exports">
        <a href={apiUrl('/api/history/export?' + query + '&format=csv')} target={androidBuild ? '_blank' : undefined} rel="noreferrer">Export CSV</a>
        <a href={apiUrl('/api/history/export?' + query + '&format=json')} target={androidBuild ? '_blank' : undefined} rel="noreferrer">Export JSON</a>
      </div>
      <p>Newest events first</p>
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
