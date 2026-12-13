import { useEffect, useState } from 'react'
import { Timer } from 'lucide-react'
import { alertStatus } from '../shared/alerts.ts'
import { atlantaZone } from '../shared/atlantaTime.ts'
import { lifecycleStatuses } from '../shared/lifecycle.ts'
import type { LifecycleEvent, LifecycleIncident, LifecycleNotice, LifecyclePage, LifecycleStatus } from '../shared/lifecycle.ts'
import { AlertDetails } from './AlertsPanel.tsx'
import { isSmallString, useDisplayPreference } from './useDisplayPreferences.ts'
import { fetchApi } from './transitApi.ts'
import { isDisconnected, useConnectivity } from './connectivity.ts'

const dates = new Intl.DateTimeFormat('en-US', {
  timeZone: atlantaZone, month: 'short', day: 'numeric', year: 'numeric',
  hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
})

function duration(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  const clock = [Math.floor(seconds / 3600) % 24, Math.floor(seconds / 60) % 60, seconds % 60]
    .map(value => String(value).padStart(2, '0')).join(':')
  return seconds >= 86_400 ? Math.floor(seconds / 86_400) + 'd ' + clock : clock
}

async function read<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetchApi(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) })
  if (!response.ok) throw new Error('Alert history unavailable')
  return response.json() as Promise<T>
}

function NoticeTiming({ notice }: { notice: LifecycleNotice }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const { alert } = notice
  const status = notice.status === 'withdrawn' ? 'withdrawn' : alertStatus(alert, now)
  const current = alert.periods.filter(period => (period.start === null || period.start <= now)
    && (period.end === null || period.end > now))
  const next = alert.periods.filter(period => period.start !== null && period.start > now)
    .sort((a, b) => a.start! - b.start!)[0]
  const end = status === 'upcoming' ? next?.end ?? null
    : current.length && current.every(period => period.end !== null) ? Math.max(...current.map(period => period.end!)) : null
  const listingOnly = end === null && alert.listingExpiresAt !== null &&
    alert.listingExpiresAt > now && (status === 'active' || status === 'upcoming')
  return <span className="ttl-timing">
    <span>Age since first seen {duration(now - notice.firstSeen)}</span>
    {status === 'active' || status === 'upcoming' ? <span>
      {end !== null && alert.source !== 'GTFS trip updates'
        ? (alert.periodBasis === 'website listing' ? 'Official listing expires in ' : 'Official window ends in ') + duration(end - now)
        : listingOnly ? 'Official listing expires in ' + duration(alert.listingExpiresAt! - now)
          : 'No official expiration supplied'}
    </span> : <span>{status === 'expired' && alert.source === 'GTFS trip updates' ? 'Tracking window ended' : status}</span>}
  </span>
}

function Timeline({ incident }: { incident: number }) {
  const { status, epoch } = useConnectivity()
  const disconnected = isDisconnected(status)
  const [before, setBefore] = useState<number>()
  const [page, setPage] = useState<{ events: LifecycleEvent[]; next: number | null }>()
  const [error, setError] = useState(false)
  useEffect(() => {
    if (disconnected) return
    const abort = new AbortController()
    const url = '/api/history/alert-lifecycle/timeline?incident=' + incident + (before ? '&before=' + before : '')
    async function load() {
      try {
        const result = await read<NonNullable<typeof page>>(url, abort.signal)
        if (!abort.signal.aborted) { setPage(result); setError(false) }
      } catch {
        if (!abort.signal.aborted) setError(true)
      }
    }
    void load()
    const timer = window.setInterval(() => void load(), 60_000)
    return () => { abort.abort(); window.clearInterval(timer) }
  }, [incident, before, disconnected, epoch])

  return <>
    {error && <p role="status">Timeline refresh failed.</p>}
    {!page && !error && <p role="status">Loading timeline…</p>}
    {page && <>
      {!page.events.length && <p>No revisions in the retention window.</p>}
      <ol className="ttl-events">{page.events.map(event => <li key={event.id}>
        <details>
          <summary>
            {event.kind === 'Extended' ? 'Confirmed extension'
              : event.kind === 'Renewal linked' ? 'Inferred renewal'
                : event.kind === 'Duplicate linked' ? 'Inferred duplicate'
                  : event.kind === 'Withdrawn' ? 'Withdrawn from feed (inferred)'
                    : event.kind === 'Expired' && event.alert.source === 'GTFS trip updates' ? 'Tracking window ended' : event.kind}
            {' · '}{dates.format(event.at)}
          </summary>
          <p>Notice #{event.alertRecordId}{event.relatedRecordId !== null && ' linked to #' + event.relatedRecordId}</p>
          <AlertDetails alert={event.alert} />
          {event.alert.sourceTimes && <details><summary>Original timestamp fields</summary>
            <pre>{JSON.stringify(event.alert.sourceTimes, null, 2)}</pre></details>}
        </details>
      </li>)}</ol>
      {before && <button type="button" onClick={() => setBefore(undefined)}>Latest revisions</button>}
      {page.next !== null && <button type="button" onClick={() => setBefore(page.next!)}>Older revisions</button>}
    </>}
  </>
}

function Incident({ incident }: { incident: LifecycleIncident }) {
  const [open, setOpen] = useState(false)
  const newest = incident.notices[0]
  return <article className="alert-card ttl-incident">
    <strong>{incident.lines.join(' / ') || 'Rail network'} · {incident.status}</strong>
    {incident.extensions > 1 && <span className="ttl-repeat">Repeated extensions</span>}
    <p>{newest.alert.title || newest.alert.text}</p>
    <NoticeTiming notice={newest} />
    <p>Observed span {duration(incident.lastSeen - incident.firstSeen)} · {incident.noticeCount} notices</p>
    <p>{incident.extensions} extensions · {incident.modifications} modifications · {incident.renewals} inferred renewals
      {incident.duplicates > 0 && ' · ' + incident.duplicates + ' inferred duplicates'}</p>
    <details onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>Lifecycle timeline</summary>
      {open && <>
        <p>First seen {dates.format(incident.firstSeen)}<br />Last seen {dates.format(incident.lastSeen)}</p>
        {incident.notices.map(notice => <div key={notice.id} className="ttl-notice">
          <strong>Notice #{notice.id} · {notice.status}</strong>
          {notice.id !== newest.id && <NoticeTiming notice={notice} />}
          <AlertDetails alert={notice.alert} />
        </div>)}
        {incident.noticeCount > incident.notices.length && <p>Older notice versions are in the timeline.</p>}
        <Timeline incident={incident.id} />
      </>}
    </details>
  </article>
}

export default function TTLPanel() {
  const { status: connection, epoch } = useConnectivity()
  const disconnected = isDisconnected(connection)
  const [line, setLine] = useDisplayPreference('ttl-line', '', isSmallString)
  const [status, setStatus] = useDisplayPreference('ttl-status', '', (value): value is LifecycleStatus | '' =>
    value === '' || lifecycleStatuses.some(status => status === value))
  const [minimum, setMinimum] = useDisplayPreference('ttl-minimum', '', isSmallString)
  const [offset, setOffset] = useState(0)
  const [page, setPage] = useState<LifecyclePage>()
  const [error, setError] = useState(false)
  useEffect(() => {
    if (disconnected) return
    const abort = new AbortController()
    const query = new URLSearchParams({ line, status, minutes: minimum, offset: String(offset) })
    async function load() {
      try {
        const result = await read<LifecyclePage>('/api/history/alert-lifecycle?' + query, abort.signal)
        if (!abort.signal.aborted) { setPage(result); setError(false) }
      } catch {
        if (!abort.signal.aborted) setError(true)
      }
    }
    void load()
    const timer = window.setInterval(() => void load(), 60_000)
    return () => { abort.abort(); window.clearInterval(timer) }
  }, [line, status, minimum, offset, disconnected, epoch])

  function reset() { setOffset(0); setPage(undefined); setError(false) }

  return <div className="ttl-content">
    <div className="alert-filters">
      <label>Line<select value={line} onChange={event => { reset(); setLine(event.target.value) }}>
        <option value="">All lines</option>
        {['RED', 'GOLD', 'BLUE', 'GREEN'].map(value => <option key={value}>{value}</option>)}
      </select></label>
      <label>Status<select value={status} onChange={event => { reset(); setStatus(event.target.value as typeof status) }}>
        <option value="">All statuses</option>
        {lifecycleStatuses.map(value => <option key={value}>{value}</option>)}
      </select></label>
      <label>Observed span<select value={minimum} onChange={event => { reset(); setMinimum(event.target.value) }}>
        <option value="">Any duration</option><option value="30">30 min or more</option>
        <option value="120">2 hours or more</option><option value="1440">1 day or more</option>
      </select></label>
    </div>
    <p>Expiration and withdrawal leave service restoration unverified.</p>
    {error && <p role="status">Lifecycle refresh failed. {page && 'Showing previously loaded history.'}</p>}
    {!page && !error && <p role="status">Loading alert lifecycle…</p>}
    {!!page?.gaps.length && <details className="ttl-gaps">
      <summary><Timer size={13} /> Monitoring gaps ({page.gaps.length})</summary>
      <ul>{page.gaps.map(gap => <li key={gap.source + gap.start}>
        {gap.source} · {dates.format(gap.start)} → {gap.end === null ? 'Ongoing' : dates.format(gap.end)}
      </li>)}</ul>
    </details>}
    {page && !page.incidents.length && <p>No retained incidents match these filters.</p>}
    {page?.incidents.map(incident => <Incident key={incident.id} incident={incident} />)}
    {offset > 0 && <button type="button" onClick={() => { setPage(undefined); setOffset(Math.max(0, offset - 20)) }}>Previous incidents</button>}
    {page?.next != null && <button type="button" onClick={() => { setPage(undefined); setOffset(page.next!) }}>More incidents</button>}
  </div>
}
