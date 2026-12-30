import type { DatabaseSync, SQLInputValue } from 'node:sqlite'
import { alertStatus } from '../../shared/alerts.ts'
import type { AlertSource, RailAlert } from '../../shared/alerts.ts'
import type { LifecycleEvent, LifecycleEventKind, LifecycleFilter, LifecycleIncident, LifecyclePage, LifecycleStatus } from '../../shared/lifecycle.ts'

interface Notice {
  id: number
  incident_id: number
  document: string
  signature: string
  first_seen: number
  last_seen: number
  status: LifecycleStatus
  misses: number
  closed_at: number | null
}

const sorted = (items: string[]) => [...new Set(items)].sort()
const normalize = (value: string) => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase()

function scope(alert: RailAlert) {
  return [
    alert.category, sorted(alert.lines), sorted(alert.stations), sorted(alert.tripIds),
    sorted(alert.segments.map(segment => JSON.stringify(sorted(segment)))),
    sorted((alert.selectors ?? []).map(({ routeId, stopId, tripId, serviceDate }) =>
      JSON.stringify([routeId, stopId, tripId, serviceDate]))),
    sorted(alert.calls.map(call => JSON.stringify([call.tripId, call.serviceDate, call.station, call.kind, call.scheduledDeparture]))),
  ]
}

function matchKey(alert: RailAlert) {
  const words = normalize(alert.text || alert.title)
  const datedTrip = alert.selectors?.some(selector => selector.tripId && selector.serviceDate)
  const specific = alert.stations.length > 0 || alert.lines.length > 0
  if (!datedTrip && (!specific || words.length < 24)) return null
  return JSON.stringify([words, scope(alert), alert.causeCode, alert.effectCode])
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).sort().join(',') + ']'
  if (value !== null && typeof value === 'object') {
    return '{' + Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => JSON.stringify(key) + ':' + canonical(item)).join(',') + '}'
  }
  return JSON.stringify(value)
}

export function alertContentSignature(alert: RailAlert) {
  const { publishedAt, sourceTimes, ...content } = alert
  // Trip Updates repeat the same instruction with a new producer timestamp on each poll.
  return canonical({
    ...content, publishedAt: alert.source === 'GTFS trip updates' ? null : publishedAt,
    sourceTimes: sourceTimes && { ...sourceTimes, updateTimestamp: undefined },
  })
}

export function finalPeriodEnd(alert: RailAlert) {
  return alert.periods.length && alert.periods.every(period => period.end !== null)
    ? Math.max(...alert.periods.map(period => period.end!)) : null
}

function sameWindow(first: RailAlert, second: RailAlert) {
  const range = (alert: RailAlert) => sorted(alert.periods.map(period => JSON.stringify([period.start, period.end])))
  const datedTrip = first.selectors?.some(selector => selector.tripId && selector.serviceDate)
  return (datedTrip || first.periods.some(period => period.start !== null || period.end !== null))
    && JSON.stringify(range(first)) === JSON.stringify(range(second))
}

function samePeriodStarts(first: RailAlert, second: RailAlert) {
  return canonical(first.periods.map(period => period.start)) === canonical(second.periods.map(period => period.start))
}

function extended(first: RailAlert, second: RailAlert) {
  const before = finalPeriodEnd(first)
  const after = finalPeriodEnd(second)
  const longer = before !== null && after !== null && after > before
    && second.periods.length === first.periods.length
    && second.periods.every((period, index) => period.end! >= first.periods[index].end!
      && period.start === first.periods[index].start)
  const listingExtended = first.listingExpiresAt !== null && second.listingExpiresAt !== null
    && second.listingExpiresAt > first.listingExpiresAt && JSON.stringify(first.periods) === JSON.stringify(second.periods)
  return second.source !== 'GTFS trip updates' && (longer || listingExtended)
    && JSON.stringify(scope(first)) === JSON.stringify(scope(second))
    && (second.sourceId !== null || matchKey(first) !== null && matchKey(first) === matchKey(second))
}

export class AlertLifecycle {
  private statements = new Map<string, ReturnType<DatabaseSync['prepare']>>()
  private db: DatabaseSync
  private renewalWindow: number
  private gapAfter: number

  constructor(db: DatabaseSync, renewalWindow: number, gapAfter: number) {
    this.db = db
    this.renewalWindow = renewalWindow
    this.gapAfter = gapAfter
  }

  private stmt(sql: string) {
    let statement = this.statements.get(sql)
    if (!statement) {
      statement = this.db.prepare(sql)
      this.statements.set(sql, statement)
    }
    return statement
  }

  private all<T>(sql: string, ...args: SQLInputValue[]) {
    return this.stmt(sql).all(...args) as T[]
  }

  private event(row: Pick<Notice, 'id' | 'incident_id' | 'document'>, at: number, kind: LifecycleEventKind, related?: number) {
    this.stmt('INSERT INTO lifecycle_events(incident_id,notice_id,at,kind,related_id,document) VALUES(?,?,?,?,?,?)')
      .run(row.incident_id, row.id, at, kind, related ?? null, row.document)
  }

  private close(row: Notice, at: number, status: 'expired' | 'withdrawn') {
    this.stmt('UPDATE lifecycle_notices SET status=?,closed_at=?,misses=0 WHERE id=?').run(status, at, row.id)
    this.event(row, at, status === 'expired' ? 'Expired' : 'Withdrawn')
  }

  cancellationVersion(source: AlertSource, alertId: string): { id: number; at: number } | null {
    const row = this.stmt(`SELECT e.id,e.at FROM lifecycle_notices n JOIN lifecycle_events e
      ON e.incident_id=n.incident_id AND e.notice_id=n.id
      WHERE n.id=(SELECT id FROM lifecycle_notices WHERE source=? AND alert_id=? ORDER BY id DESC LIMIT 1)
        AND e.kind IN ('Observed','Reappeared','Modified','Extended')
      ORDER BY e.id DESC LIMIT 1`).get(source, alertId)
    return row ? { id: Number(row.id), at: Number(row.at) } : null
  }

  record(source: AlertSource, at: number, alerts: RailAlert[] | null, lastSample?: number) {
    const late = lastSample !== undefined && at - lastSample > this.gapAfter
    if (late || alerts === null) {
      this.stmt('INSERT OR IGNORE INTO lifecycle_gaps(source,start) VALUES(?,?)').run(source, late ? lastSample! : at)
      this.stmt('UPDATE lifecycle_notices SET misses=0 WHERE source=? AND misses>0').run(source)
    }

    const open = this.all<Notice>("SELECT * FROM lifecycle_notices WHERE source=? AND status IN ('active','upcoming')", source)
    const incoming = new Map((alerts ?? []).filter(alert => alert.source === source).map(alert => [alert.id, alert]))
    for (const row of open) {
      const previous = JSON.parse(row.document) as RailAlert
      const updated = incoming.get(previous.id)
      const status = previous.periods.length === 0 ? 'active' : alertStatus(previous, at)
      if (status === 'expired') {
        this.close(row, at, 'expired')
      } else if (status !== row.status) {
        this.stmt('UPDATE lifecycle_notices SET status=? WHERE id=?').run(status, row.id)
      }
      if (alerts === null || updated || status === 'expired') continue
      if (previous.listingExpiresAt !== null && previous.listingExpiresAt <= at) continue
      if (!late && row.misses >= 1) this.close(row, at, 'withdrawn')
      else this.stmt('UPDATE lifecycle_notices SET misses=1 WHERE id=?').run(row.id)
    }
    if (alerts === null) return

    const gap = this.stmt('UPDATE lifecycle_gaps SET end=? WHERE source=? AND end IS NULL').run(at, source).changes > 0
    for (const alert of incoming.values()) this.observe(alert, at, gap)
  }

  private observe(alert: RailAlert, at: number, gap: boolean) {
    const previous = this.stmt('SELECT * FROM lifecycle_notices WHERE source=? AND alert_id=? ORDER BY id DESC LIMIT 1')
      .get(alert.source, alert.id) as unknown as Notice | undefined
    const document = JSON.stringify(alert)
    const fingerprint = alertContentSignature(alert)
    const key = matchKey(alert)
    const status = alert.periods.length === 0 ? 'active' : alertStatus(alert, at)
    const old = previous && JSON.parse(previous.document) as RailAlert | undefined
    if (previous && old) {
      const isExtension = extended(old, alert)
      const stillClosed = previous.status === 'expired' && status === 'expired' && samePeriodStarts(old, alert)
      const retained = previous.status === 'active' || previous.status === 'upcoming'
      const recentExtension = isExtension && !gap && previous.status !== 'withdrawn'
        && at - (finalPeriodEnd(old) ?? at) <= this.renewalWindow
      if (retained || stillClosed || recentExtension) {
        const changed = previous.signature !== fingerprint
        this.stmt('UPDATE lifecycle_notices SET document=?,signature=?,match_key=?,last_seen=?,status=?,misses=0,closed_at=? WHERE id=?')
          .run(document, fingerprint, key, at, status, status === 'expired' ? previous.closed_at ?? at : null, previous.id)
        if (changed) this.event({ ...previous, document }, at, isExtension ? 'Extended' : 'Modified')
        return
      }
    }

    const related = key && status !== 'expired' ? this.related(alert, key, at, gap) : null
    const insert = this.stmt(`INSERT INTO lifecycle_notices(incident_id,source,alert_id,document,signature,match_key,first_seen,last_seen,status,closed_at)
      VALUES(0,?,?,?,?,?,?,?,?,?)`).run(alert.source, alert.id, document, fingerprint, key, at, at, status, status === 'expired' ? at : null)
    const id = Number(insert.lastInsertRowid)
    const incident = related?.row.incident_id ?? id
    this.stmt('UPDATE lifecycle_notices SET incident_id=? WHERE id=?').run(incident, id)
    const row = { id, incident_id: incident, document }
    this.event(row, at, previous ? 'Reappeared' : 'Observed')
    if (status === 'expired') this.event(row, at, 'Expired')
    if (related) this.event(row, at, related.kind, related.row.id)
  }

  private related(alert: RailAlert, key: string, at: number, gap: boolean) {
    const matches = new Map<number, { row: Notice; kind: 'Duplicate linked' | 'Renewal linked' }>()
    const rows = this.all<Notice>(`SELECT * FROM lifecycle_notices n WHERE match_key=?
      AND NOT EXISTS(SELECT 1 FROM lifecycle_gaps g WHERE g.source=n.source AND g.end IS NULL)
      AND last_seen>=? ORDER BY last_seen DESC`, key, at - this.renewalWindow - this.gapAfter)
    for (const row of rows) {
      const old = JSON.parse(row.document) as RailAlert
      const end = finalPeriodEnd(old)
      const duplicate = !gap && old.id !== alert.id && (row.status === 'active' || row.status === 'upcoming')
        && alertStatus(old, at) !== 'expired' && at - row.last_seen <= this.gapAfter && sameWindow(old, alert)
      const renewal = !gap && row.status === 'expired' && end !== null && at - end >= 0
        && (alert.stations.length > 0 || alert.selectors?.some(selector => selector.tripId && selector.serviceDate))
        && old.source !== 'GTFS trip updates' && row.first_seen < end && at - end <= this.renewalWindow
        && end - row.last_seen <= this.gapAfter
        && alert.periods.some(period => (period.start ?? at) >= end && (period.start ?? at) <= end + this.renewalWindow)
        && !this.stmt('SELECT 1 FROM lifecycle_gaps WHERE source=? AND start<=? AND (end IS NULL OR end>=?) LIMIT 1')
          .get(old.source, at, row.last_seen)
      if (duplicate || renewal) {
        const match = matches.get(row.incident_id)
        if (!match || duplicate && match.kind !== 'Duplicate linked') {
          matches.set(row.incident_id, { row, kind: duplicate ? 'Duplicate linked' : 'Renewal linked' })
        }
      }
    }
    return matches.size === 1 ? matches.values().next().value : null
  }

  prune(cutoff: number) {
    let deleted = 0
    const expire = (sql: string) => {
      for (let chunk = 0; chunk < 250; chunk++) {
        const result = this.stmt(sql).run(cutoff, 2000)
        deleted += Number(result.changes)
        if (!Number(result.changes)) break
      }
    }
    expire('DELETE FROM lifecycle_events WHERE rowid IN (SELECT rowid FROM lifecycle_events WHERE at<? LIMIT ?)')
    expire('DELETE FROM lifecycle_notices WHERE rowid IN (SELECT rowid FROM lifecycle_notices WHERE last_seen<? LIMIT ?)')
    expire('DELETE FROM lifecycle_gaps WHERE rowid IN (SELECT rowid FROM lifecycle_gaps WHERE end<? LIMIT ?)')
    this.stmt('UPDATE lifecycle_gaps SET start=? WHERE start<?').run(cutoff, cutoff)
    return deleted
  }

  page(filter: LifecycleFilter): LifecyclePage {
    const offset = filter.offset ?? 0
    const rows = this.all<{ id: number; firstSeen: number; lastSeen: number; status: LifecycleStatus; noticeCount: number }>(`
      WITH summaries AS (
        SELECT incident_id id, MIN(first_seen) firstSeen, MAX(last_seen) lastSeen, COUNT(*) noticeCount,
          CASE WHEN MAX(status='active') THEN 'active' WHEN MAX(status='upcoming') THEN 'upcoming'
            WHEN MAX(status='withdrawn' AND closed_at=last_closure) THEN 'withdrawn' ELSE 'expired' END status
        FROM (SELECT *, MAX(closed_at) OVER (PARTITION BY incident_id) last_closure FROM lifecycle_notices)
        GROUP BY incident_id
      )
      SELECT * FROM summaries s WHERE (? IS NULL OR s.status=?) AND s.lastSeen-s.firstSeen>=?
        AND (? IS NULL OR EXISTS(SELECT 1 FROM lifecycle_notices n, json_each(n.document,'$.lines') line
          WHERE n.incident_id=s.id AND line.value=?))
      ORDER BY s.lastSeen DESC,s.id DESC LIMIT 21 OFFSET ?`,
    filter.status ?? null, filter.status ?? null, filter.minimumDuration ?? 0, filter.line ?? null, filter.line ?? null, offset)
    const incidents: LifecycleIncident[] = rows.slice(0, 20).map(row => {
      const counts = new Map(this.all<{ kind: string; count: number }>(
        'SELECT kind,COUNT(*) count FROM lifecycle_events WHERE incident_id=? GROUP BY kind', row.id)
        .map(count => [count.kind, count.count]))
      const notices = this.all<Notice>(`SELECT * FROM lifecycle_notices WHERE incident_id=?
        ORDER BY CASE status WHEN 'active' THEN 0 WHEN 'upcoming' THEN 1 ELSE 2 END,last_seen DESC,id DESC LIMIT 20`, row.id)
        .map(notice => ({ id: notice.id, alert: JSON.parse(notice.document) as RailAlert, status: notice.status,
          firstSeen: notice.first_seen, lastSeen: notice.last_seen }))
      const lines = this.all<{ value: string }>(`SELECT DISTINCT line.value FROM lifecycle_notices n,
        json_each(n.document,'$.lines') line WHERE n.incident_id=? ORDER BY line.value`, row.id).map(line => line.value)
      return { ...row, lines, notices, modifications: counts.get('Modified') ?? 0, extensions: counts.get('Extended') ?? 0,
        renewals: counts.get('Renewal linked') ?? 0, duplicates: counts.get('Duplicate linked') ?? 0 }
    })
    return { incidents, next: rows.length > 20 ? offset + 20 : null,
      gaps: this.all<LifecyclePage['gaps'][number]>('SELECT source,start,end FROM lifecycle_gaps ORDER BY start DESC LIMIT 20')
        .map(gap => ({ ...gap })) }
  }

  timeline(incident: number, before: number) {
    const rows = this.all<Omit<LifecycleEvent, 'alert'> & { document: string }>(`SELECT id,notice_id alertRecordId,at,kind,
      related_id relatedRecordId,document FROM lifecycle_events WHERE incident_id=? AND id<? ORDER BY id DESC LIMIT 31`, incident, before)
    const events = rows.slice(0, 30).map(({ document, ...row }) => ({ ...row, alert: JSON.parse(document) as RailAlert }))
    return { events, next: rows.length > 30 ? events.at(-1)!.id : null }
  }
}
