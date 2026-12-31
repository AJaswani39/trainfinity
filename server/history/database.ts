import { historyTiming } from './timing.ts'
import type { HistoryStartupProgress } from './startup.ts'
import { PersistentCoverageStore } from './coverageStore.ts'
import { CoverageEventCache, rollupCoverageEvents, type CoverageEventBucket, type CoverageDaySignature, type CoverageBucketStore } from './coverageRollup.ts'
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { SQLInputValue } from 'node:sqlite'
import { dayMs } from '../../shared/atlantaTime.ts'
const defaultStorageBudgetBytes = 128 * 1024 * 1024
// Split aggregates only for the large tables whose timestamp bounds have an index.
const storageTables: readonly (readonly [name: string, column: string, indexedBounds?: boolean])[] = [
  ['train_runs', 'first_seen'], ['positions', 'at', true], ['departures', 'first_seen'], ['events', 'at', true],
  ['gaps', 'start'], ['service_alerts', 'first_seen'], ['alert_monitors', 'last_sample'],
  ['lifecycle_notices', 'first_seen'], ['lifecycle_events', 'at'], ['lifecycle_gaps', 'start'],
  ['bus_positions', 'observed_at'], ['monitor_state', 'last_attempt'], ['storage_snapshots', 'at'],
]

// Keep raw date bounds indexable while accepting historical compact YYYYMMDD rows.
export function reportDateConditions(conditions: string[], values: SQLInputValue[], from: string | null, to: string | null) {
  if (from === null && to === null) return
  const compact = "length(e.service_date) = 8 AND e.service_date NOT GLOB '*[^0-9]*'"
  const isoBounds: string[] = []
  const compactBounds: string[] = []
  const isoValues: SQLInputValue[] = []
  const compactValues: SQLInputValue[] = []
  for (const [bound, operator] of [[from, '>='], [to, '<=']] as const) {
    if (bound === null) continue
    isoBounds.push(`e.service_date ${operator} ?`)
    isoValues.push(bound)
    compactBounds.push(`e.service_date ${operator} ?`)
    compactValues.push(bound.replaceAll('-', ''))
  }
  // The branches are disjoint, including for open-ended ranges.
  conditions.push(`((${isoBounds.join(' AND ')} AND NOT (${compact}))
    OR (${compactBounds.join(' AND ')} AND (${compact})))`)
  values.push(...isoValues, ...compactValues)
}

function validCoordinates(latitude: unknown, longitude: unknown) {
  return typeof latitude === 'number' && typeof longitude === 'number' && Number.isFinite(latitude)
    && Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180
    && !(latitude === 0 && longitude === 0)
}

function simulatedValue(value: unknown) {
  return !!value && typeof value === 'object' && (value as Record<string, unknown>).simulated === true
}
import { historyServiceDate } from '../../shared/historyDate.ts'
import { stationKey } from '../../shared/stationNames.ts'
import { atlantaHour } from '../../shared/atlantaTime.ts'
import { alertSources, alertStatus } from '../../shared/alerts.ts'
import type { AlertCall, AlertConflict, AlertSource, RailAlert } from '../../shared/alerts.ts'
import type { HistoryEvent, HistoryGap, HistoryKind, HistoryPage, HistoryStats, StorageReport, StorageTable, TrainPath, TrainRun, CoverageReport, CoverageTotals, DelayReport, DelayScope, DelayStats, DelayGroup, DelayCoverage, DataQualityWarning, CancellationReport, CancellationRecord, CancellationGroup, CancellationScope, PromotionReport, PromotionScope, PredictionReport, PredictionScope, PredictionAccuracyStats } from '../../shared/history.ts'
import type { RailArrival, RailData, Train } from '../../shared/rail.ts'
import type { LifecycleFilter } from '../../shared/lifecycle.ts'
import type { BusVehicle } from '../../shared/bus.ts'
import { railStations } from '../../src/railNetwork.ts'
import { migrate } from './migrations.ts'
import { HistorySchedule } from './schedule.ts'
import type { PublishedSchedule } from './schedule.ts'
import { buildCoverageReport, type CoverageReportInputs, normalizeServiceDate, mergeDateStats, mergeDateCount } from './coverage.ts'
import { AlertLifecycle, alertContentSignature } from './lifecycle.ts'
import { cancellationDepartureKey, parseCancellationRows, buildCancellationReport, type CancellationInput, type ScheduledInput, type PositionInput, type ReinstatementInput, groupKey } from './cancellations.ts'
import { buildPromotionReport } from './promotions.ts'
import { buildPredictionReport, type PredictionInput, type VerifiedObservationInput } from './predictions.ts'
import { buildReliabilityReport, buildTransferConnections, buildCascadingStrandEvents, buildHistoricalRescues, buildServiceWindowReductions, type ReliabilityReportInputs } from './reliability.ts'
import { buildTrendReport, resolveTrendWindows, type DelayPatternObservation, type TrendDelaySummary } from './trends.ts'
import type { ReliabilityScope, TrendReport, TrendQuery } from '../../shared/history.ts'

interface Context {
  id: number
  service_date: string
  line: string
  direction: string
  destination: string
  train_id: string | null
  last_seen: number
}

interface Run extends Context {
  misses: number
}

interface DepartureRecord extends Context {
  station: string
  run_id: number | null
  source_at: number
  target_at: number
  delay: number | null
  state: string
  inferred: number
  misses: number
  schedule_key: string | null
}

interface Monitor {
  last_attempt: number
  last_success: number | null
  healthy: number
  owner_pid: number | null
  lease_until: number | null
}

interface Position {
  at: number
  latitude: number
  longitude: number
}

export interface HistoryFilter {
  station?: string
  line?: string
  destination?: string
  date?: string
  before?: number
  through?: number
  departure?: number
}

interface Settings {
  path: string
  retentionDays: number
  gapAfter: number
  alertGapAfter?: number
  alertRenewalWindow?: number
  storageBudgetBytes?: number
}

interface DelayReportParams {
  latestServiceDay?: boolean
  from?: string | null
  to?: string | null
  line?: string | null
  direction?: string | null
  station?: string | null
  mode?: 'rail' | 'bus' | null
}

type ReportDateScope = Pick<DelayScope, 'from' | 'to' | 'line' | 'direction' | 'station'>

interface TrendDay {
  expiresAt: number
  scheduled: ScheduledInput[]
  delays: DelayObservation[]
}

interface DelayObservation {
  departureId: number
  scheduledAt: number
  serviceDate: string
  line: string
  direction: string
  destination: string
  station: string | null
  runId: number | null
  predictedDelay: number | null
  observedDelay: number | null
}


const stations = new Map(railStations.map(station => [stationKey(station.name), station.position]))
const sameTrain = (run: Context, data: Pick<Train, 'line' | 'direction' | 'destination'>) =>
  run.line === data.line && run.direction === data.direction && stationKey(run.destination) === stationKey(data.destination)

const eventSelect = `SELECT e.id, e.departure_id departureId, e.run_id runId, e.kind, e.certainty, e.source,
  e.at, e.target_at targetAt, e.previous_at previousAt, e.delay, e.previous_delay previousDelay,
  e.station, e.train_id trainId, e.service_date serviceDate, e.line, e.direction, e.destination,
  COALESCE(d.first_seen, r.first_seen, e.at) firstSeen, COALESCE(d.last_seen, r.last_seen, e.at) lastSeen,
  e.alert_data alertJson
  FROM events e LEFT JOIN departures d ON d.id = e.departure_id LEFT JOIN train_runs r ON r.id = e.run_id`

export class HistoryDatabase {
  private db: DatabaseSync
  private statements = new Map<string, ReturnType<DatabaseSync['prepare']>>()
  private timetable = new HistorySchedule()
  private nextPrune = 0
  private maintenanceRunning = false
  private snapshotDue = false
  private pendingSnapshotAt: number | undefined
  private storageCache: { at: number; report: StorageReport } | undefined
  private trendDays = new Map<string, TrendDay>()
  private coverageEvents = new CoverageEventCache()
  private persistentCoverage: PersistentCoverageStore | undefined
  private persistentCoverageDisabled = false
  private settings: Settings
  private lifecycle: AlertLifecycle

  constructor(settings: Settings, readOnly = false, progress?: (event: HistoryStartupProgress) => void) {
    this.settings = settings
    if (!readOnly && this.settings.path !== ':memory:') mkdirSync(dirname(this.settings.path), { recursive: true })
    this.db = new DatabaseSync(this.settings.path, { readOnly })
    try {
      if (readOnly) {
        this.db.exec('PRAGMA busy_timeout=2000')
      } else {
        this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=2000; PRAGMA foreign_keys=ON; PRAGMA journal_size_limit=16777216')
        migrate(this.db, this.settings.path, progress)
      }
      this.lifecycle = new AlertLifecycle(this.db, settings.alertRenewalWindow ?? 30 * 60_000,
        settings.alertGapAfter ?? 250_000)
      const lastCleanup = Number(this.meta('last_cleanup_at') ?? 0)
      if (Number.isSafeInteger(lastCleanup) && lastCleanup > 0) this.nextPrune = lastCleanup + 3_600_000
    } catch (error) { this.db.close(); throw error }
  }

  private statement(sql: string) {
    let stmt = this.statements.get(sql)
    if (!stmt) {
      if (this.statements.size >= 128) this.statements.clear()
      stmt = this.db.prepare(sql)
      this.statements.set(sql, stmt)
    }
    return stmt
  }

  readSnapshot<T>(read: () => T): T {
    this.db.exec('BEGIN')
    try {
      const result = read()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private one<T>(sql: string, ...params: SQLInputValue[]) {
    return this.statement(sql).get(...params) as T | undefined
  }

  private all<T>(sql: string, ...params: SQLInputValue[]) {
    return this.statement(sql).all(...params) as T[]
  }

  private run(sql: string, ...params: SQLInputValue[]) {
    return this.statement(sql).run(...params)
  }

  private meta(key: string) {
    const row = this.one<{ value: string }>('SELECT value FROM storage_meta WHERE key=?', key)
    return row?.value
  }

  private setMeta(key: string, value: string) {
    this.run(`INSERT INTO storage_meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, key, value)
  }

  private metaNumber(key: string) {
    const value = this.meta(key)
    if (value === undefined) return null
    const number = Number(value)
    return Number.isSafeInteger(number) ? number : null
  }

  private fileBytes(suffix: string) {
    if (this.settings.path === ':memory:') return 0
    try { return statSync(this.settings.path + suffix).size } catch (error) { console.error(error); return 0 }
  }

  private recordSnapshot(at: number) {
    const databaseBytes = this.fileBytes('')
    const walBytes = this.fileBytes('-wal')
    const shmBytes = this.fileBytes('-shm')
    const row = this.one<{ records: number }>(`SELECT (SELECT count(*) FROM train_runs)+(SELECT count(*) FROM positions)
      +(SELECT count(*) FROM departures)+(SELECT count(*) FROM events)+(SELECT count(*) FROM gaps)
      +(SELECT count(*) FROM service_alerts)+(SELECT count(*) FROM alert_monitors)+(SELECT count(*) FROM lifecycle_notices)
      +(SELECT count(*) FROM lifecycle_events)+(SELECT count(*) FROM lifecycle_gaps)+(SELECT count(*) FROM bus_positions)
      +(SELECT count(*) FROM monitor_state) AS records`)
    this.run('INSERT INTO storage_snapshots(at,total_bytes,database_bytes,wal_bytes,records) VALUES(?,?,?,?,?)',
      at, databaseBytes + walBytes + shmBytes, databaseBytes, walBytes, Number(row?.records ?? 0))
    this.run('DELETE FROM storage_snapshots WHERE at<?', at - Math.max(this.settings.retentionDays + 7, 35) * dayMs)
  }

  private afterCommit() {
    try {
      if (this.snapshotDue) {
        this.snapshotDue = false
        const at = this.pendingSnapshotAt ?? Date.now()
        this.pendingSnapshotAt = undefined
        this.recordSnapshot(at)
      }
      if (this.settings.path !== ':memory:' && !this.maintenanceRunning) {
        const walBytes = this.fileBytes('-wal')
        const lastCheckpoint = this.metaNumber('last_checkpoint_at') ?? 0
        if (walBytes > 8 * 1024 * 1024 && Date.now() - lastCheckpoint > 300_000) {
          const result = this.one<{ busy: number }>('PRAGMA wal_checkpoint(PASSIVE)')
          if (!result?.busy) this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
          this.setMeta('last_checkpoint_at', String(Date.now()))
        }
      }
      const lastIntegrity = this.metaNumber('last_integrity_at') ?? 0
      if (Date.now() - lastIntegrity > 7 * dayMs) {
        const rows = this.all<{ quick_check: string }>('PRAGMA quick_check(1)')
        const status = rows.length === 1 && rows[0].quick_check === 'ok' ? 'ok' : 'failed'
        const violations = this.all('PRAGMA foreign_key_check').length
        this.setMeta('last_integrity_status', status)
        this.setMeta('last_integrity_at', String(Date.now()))
        this.setMeta('last_fk_violations', String(violations))
      }
    } catch (error) { console.error(error); void 0 }
  }

  private batch(work: () => void) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      work()
      this.db.exec('COMMIT')
    } catch (error) {
      try { this.db.exec('ROLLBACK') } catch (error) { console.error(error); void 0 }
      throw error
    }
    this.afterCommit()
  }

  private monitor() {
    return this.one<Monitor>('SELECT last_attempt,last_success,healthy,owner_pid,lease_until FROM monitor_state WHERE id=1')
  }

  private anotherMonitorOwnsLease(previous: Monitor | undefined, at: number) {
    if (!previous?.owner_pid || previous.owner_pid === process.pid || (previous.lease_until ?? 0) <= at) return false
    try {
      process.kill(previous.owner_pid, 0)
      return true
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== 'ESRCH'
    }
  }

  private openGap(start: number, reason: string, scope = 'feed') {
    this.run('INSERT OR IGNORE INTO gaps(start,reason,scope) VALUES(?,?,?)', start, reason, scope)
  }

  private setMonitor(at: number, success: number | null, healthy: number) {
    this.run(`INSERT INTO monitor_state(id,last_attempt,last_success,healthy,owner_pid,lease_until)
      VALUES (1,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET last_attempt=excluded.last_attempt,
      last_success=excluded.last_success,healthy=excluded.healthy,owner_pid=excluded.owner_pid,lease_until=excluded.lease_until`,
    at, success, healthy, process.pid, at + this.settings.gapAfter)
  }

  start(at: number) {
    this.batch(() => {
      const monitor = this.monitor()
      if (this.anotherMonitorOwnsLease(monitor, at)) return
      if (monitor && monitor.last_attempt < at) {
        this.openGap(monitor.last_success ?? monitor.last_attempt, 'Monitoring restarted')
        this.run('UPDATE monitor_state SET healthy=0,owner_pid=?,lease_until=? WHERE id=1',
          process.pid, at + this.settings.gapAfter)
      }
      this.prune(at)
    })
  }

  failure(at: number) {
    this.batch(() => {
      const previous = this.monitor()
      if (this.anotherMonitorOwnsLease(previous, at) || (previous && previous.last_attempt >= at)) return
      this.openGap(previous?.last_success ?? previous?.last_attempt ?? at, 'MARTA refresh unavailable')
      this.setMonitor(at, previous?.last_success ?? null, 0)
      this.prune(at)
    })
  }

  success(at: number, data: RailData) {
    if (simulatedValue(data)) return
    const published = this.timetable.at(at, data.arrivals)
    this.batch(() => {
      const previous = this.monitor()
      if (this.anotherMonitorOwnsLease(previous, at) || (previous && previous.last_attempt >= at)) return
      const continuous = !!previous?.healthy && previous.owner_pid === process.pid && at - previous.last_attempt <= this.settings.gapAfter
      if (previous?.healthy && !continuous) this.openGap(previous.last_success ?? previous.last_attempt, 'No successful monitoring samples')
      this.run("UPDATE gaps SET end=? WHERE end IS NULL AND scope='feed'", at)

      // Runs and predictions left unobserved across a gap close without outcome events.
      if (!continuous) {
        this.run('UPDATE train_runs SET active=0 WHERE active=1')
        this.run("UPDATE departures SET state='closed' WHERE state='active'")
      }

      if (data.trains === null) {
        this.openGap(previous?.last_success ?? at, 'Train positions unavailable', 'positions')
        this.run('UPDATE train_runs SET active=0 WHERE active=1')
      } else {
        this.run("UPDATE gaps SET end=? WHERE end IS NULL AND scope='positions'", at)
      }
      const runs = data.trains === null ? new Map<string, Run>() : this.recordTrains(at, data.trains)
      this.recordPredictions(at, data.arrivals, runs, data.trains ?? [], published.matches, continuous)
      for (const schedule of published.scheduled) this.recordScheduled(at, schedule)
      this.setMonitor(at, at, 1)
      this.prune(at)
    })
  }

  private event(kind: HistoryKind, at: number, context: Context, details: {
    departure?: number; run?: number | null; station?: string; target?: number; previous?: number;
    delay?: number | null; previousDelay?: number | null;
    source?: HistoryEvent['source']; certainty?: HistoryEvent['certainty']
  } = {}) {
    const source = details.source ?? 'MARTA'
    if (source !== 'MARTA' && source !== 'GTFS' && source !== 'Monitor' && source !== 'Client') throw new Error('Unsupported history event source')
    this.run(`INSERT INTO events(departure_id,run_id,kind,certainty,source,at,target_at,previous_at,delay,
      previous_delay,station,train_id,service_date,line,direction,destination) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    details.departure ?? null, details.run ?? null, kind, details.certainty ?? 'observed', source,
    at, details.target ?? null, details.previous ?? null, details.delay ?? null, details.previousDelay ?? null,
    details.station ?? null, context.train_id, context.service_date, context.line, context.direction, context.destination)
  }

  private recordTrains(at: number, trains: Train[]) {
    const active = new Map(this.all<Run>('SELECT * FROM train_runs WHERE active=1').map(run => [run.train_id, run]))
    const current = new Map<string, Run>()
    for (const train of trains) {
      if (simulatedValue(train) || typeof train.id !== 'string' || !train.id
        || !validCoordinates(train.latitude, train.longitude)) continue
      let run = active.get(train.id)
      let last = run && this.one<Position>(
        'SELECT at,latitude,longitude FROM positions WHERE run_id=? ORDER BY at DESC, id DESC LIMIT 1', run.id)
      active.delete(train.id)
      const reported = train.observedAt ?? at
      const serviceDate = historyServiceDate(reported)
      const distance = last ? Math.hypot((train.latitude - last.latitude) * 111320, (train.longitude - last.longitude) * 92300) : 0
      const discontinuity = run && last && reported >= last.at && distance > Math.max(2000, (at - run.last_seen) * 0.05 + 500)
      if (run && (run.service_date !== serviceDate || !sameTrain(run, train) || at - run.last_seen > 10 * 60_000 || discontinuity)) {
        this.endRun(at, run)
        run = undefined
        last = undefined
      }
      if (!run) {
        if (train.observedAt !== undefined && this.one(`SELECT 1 FROM positions p JOIN train_runs r ON r.id=p.run_id
          WHERE r.train_id=? AND p.at=? AND p.latitude=? AND p.longitude=? LIMIT 1`,
        train.id, reported, train.latitude, train.longitude)) continue
        run = this.one<Run>(`INSERT INTO train_runs(train_id,service_date,line,direction,destination,first_seen,last_seen)
          VALUES(?,?,?,?,?,?,?) RETURNING *`, train.id, serviceDate, train.line, train.direction, train.destination, at, at)!
      }
      this.run('UPDATE train_runs SET last_seen=?,misses=0 WHERE id=?', at, run.id)
      if (!last || (reported >= last.at && (train.latitude !== last.latitude || train.longitude !== last.longitude))) {
        this.run('INSERT OR IGNORE INTO positions(run_id,at,latitude,longitude) VALUES(?,?,?,?)',
          run.id, reported, train.latitude, train.longitude)
      }
      current.set(train.id, run)
    }
    for (const run of active.values()) {
      if (run.misses >= 1) this.endRun(at, run)
      else this.run('UPDATE train_runs SET misses=misses+1 WHERE id=?', run.id)
    }
    return current
  }

  private endRun(at: number, run: Run) {
    this.run('UPDATE train_runs SET active=0 WHERE id=?', run.id)
    this.event('Train last observed', at, run, { run: run.id, target: run.last_seen, source: 'Monitor' })
  }

  private recordScheduled(at: number, schedule: PublishedSchedule) {
    const found = this.one<DepartureRecord>('SELECT * FROM departures WHERE schedule_key=?', schedule.key)
    if (found) {
      if (found.state === 'scheduled') this.run('UPDATE departures SET last_seen=? WHERE id=?', at, found.id)
      return found
    }
    const row = this.one<DepartureRecord>(`INSERT INTO departures(source_key,schedule_key,service_date,station,line,direction,
      destination,first_seen,last_seen,source_at,target_at,state) VALUES(?,?,?,?,?,?,?,?,?,?,?, 'scheduled') RETURNING *`,
    schedule.key, schedule.key, schedule.serviceDate ?? historyServiceDate(schedule.target),
    schedule.station, schedule.line, schedule.direction, schedule.destination, at, at, at, schedule.target)!
    this.event('Scheduled', at, row, { departure: row.id, station: row.station, target: schedule.target, source: schedule.source })
    return row
  }

  private recordPredictions(at: number, arrivals: RailArrival[], runs: Map<string, Run>, trains: Train[],
    matches: Map<string, PublishedSchedule>, continuous: boolean) {
    const active = new Map(this.all<DepartureRecord>("SELECT * FROM departures WHERE state='active'").map(row => [row.id, row]))
    const positions = new Map(trains.map(train => [train.id, train]))
    for (const arrival of arrivals) {
      if (!arrival.realtime) continue
      const candidate = arrival.trainId ? runs.get(arrival.trainId) : undefined
      const run = candidate && sameTrain(candidate, arrival) ? candidate : undefined
      const schedule = matches.get(arrival.id)
      const serviceDate = run?.service_date ?? schedule?.serviceDate ?? historyServiceDate(arrival.arrivalAt)
      let row = this.one<DepartureRecord>(
        'SELECT * FROM departures WHERE source_key=? AND service_date=? ORDER BY id DESC LIMIT 1', arrival.id, serviceDate)
      if (row && row.state !== 'active') {
        if (arrival.observedAt <= row.source_at) continue
        if (arrival.arrivalAt <= at) continue
        if (arrival.arrivalAt === row.target_at) {
          this.run("UPDATE departures SET state='active',run_id=? WHERE id=?", run?.id ?? row.run_id, row.id)
          row.run_id = run?.id ?? row.run_id
          if (row.state === 'withdrawn') this.event('Prediction received', at, row, { departure: row.id,
            run: row.run_id, station: row.station, target: row.target_at, delay: arrival.delaySeconds })
        } else {
          row = undefined
        }
      }
      if (row?.run_id && run && row.run_id !== run.id) {
        active.delete(row.id)
        this.run("UPDATE departures SET state='closed' WHERE id=?", row.id)
        row = undefined
      }

      const delay = arrival.delaySeconds ?? null
      if (!row && !continuous && arrival.arrivalAt <= at) continue
      if (!row) {
        const scheduled = schedule ? this.recordScheduled(at, schedule) : undefined
        row = scheduled?.state === 'scheduled' ? this.one<DepartureRecord>(`UPDATE departures SET source_key=?,service_date=?,
          train_id=?,run_id=?,last_seen=?,source_at=?,target_at=?,delay=?,state='active' WHERE id=? RETURNING *`,
        arrival.id, serviceDate, arrival.trainId, run?.id ?? null, at, arrival.observedAt, arrival.arrivalAt, delay, scheduled.id)!
          : this.one<DepartureRecord>(`INSERT INTO departures(source_key,service_date,station,line,direction,destination,
            train_id,run_id,first_seen,last_seen,source_at,target_at,delay,state) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?, 'active') RETURNING *`,
          arrival.id, serviceDate, arrival.station, arrival.line, arrival.direction, arrival.destination,
          arrival.trainId, run?.id ?? null, at, at, arrival.observedAt, arrival.arrivalAt, delay)!
        this.event('Prediction received', at, row, { departure: row.id, run: row.run_id, station: row.station, target: row.target_at, delay })
      } else {
        active.delete(row.id)
        if (arrival.observedAt < row.source_at) continue
        const details = { departure: row.id, run: run?.id ?? row.run_id, station: row.station,
          target: arrival.arrivalAt, previous: row.target_at, delay, previousDelay: row.delay }
        if (row.target_at !== arrival.arrivalAt) this.event('Prediction updated', at, row, details)
        if (row.delay !== null && delay !== null && row.delay !== delay) {
          this.event(delay > row.delay ? 'Delay increased' : 'Delay decreased', at, row, details)
        }
        row = this.one<DepartureRecord>(`UPDATE departures SET run_id=?, last_seen=?, source_at=?, target_at=?, delay=?, misses=0
          WHERE id=? RETURNING *`, details.run, at, arrival.observedAt, arrival.arrivalAt, delay, row.id)!

        if (schedule && !row.schedule_key) {
          const linked = this.recordScheduled(at, schedule)
          if (linked.state === 'scheduled') {
            this.run('UPDATE events SET departure_id=? WHERE departure_id=?', row.id, linked.id)
            this.run('DELETE FROM departures WHERE id=?', linked.id)
            this.run('UPDATE departures SET schedule_key=? WHERE id=?', schedule.key, row.id)
          }
        }
      }

      const train = run && arrival.trainId ? positions.get(arrival.trainId) : undefined
      if (train) this.inferArrival(at, row, train)
      if (row.target_at <= at) this.closePrediction(at, row, 'Prediction expired')
    }
    for (const row of active.values()) {
      if (row.target_at <= at) this.closePrediction(at, row, 'Prediction expired')
      else if (row.misses >= 1) this.closePrediction(at, row, 'Prediction withdrawn')
      else this.run('UPDATE departures SET misses=misses+1 WHERE id=?', row.id)
    }
  }

  private inferArrival(at: number, row: DepartureRecord, train: Train) {
    const station = stations.get(row.station)
    if (!station || row.inferred || train.observedAt === undefined || Math.abs(train.observedAt - at) > 90_000
      || Math.abs(train.observedAt - row.target_at) > 45_000) return
    const metres = Math.hypot((train.latitude - station[0]) * 111320, (train.longitude - station[1]) * 92300)
    if (metres > 80) return
    this.run('UPDATE departures SET inferred=1 WHERE id=?', row.id)
    this.event('Arrival inferred', at, row, { departure: row.id, run: row.run_id, station: row.station,
      target: train.observedAt, source: 'Monitor', certainty: 'inferred' })
  }

  private closePrediction(at: number, row: DepartureRecord, kind: 'Prediction expired' | 'Prediction withdrawn') {
    this.run('UPDATE departures SET state=? WHERE id=?', kind === 'Prediction expired' ? 'expired' : 'withdrawn', row.id)
    this.event(kind, at, row, { departure: row.id, run: row.run_id, station: row.station, target: row.target_at,
      delay: row.delay, source: 'Monitor', certainty: 'inferred' })
  }

  private alertEvent(kind: HistoryKind, at: number,
    alert: Pick<RailAlert, 'id' | 'stations' | 'lines' | 'calls'> & Partial<RailAlert>,
    call?: AlertCall, conflict?: AlertConflict, noticeVersion?: { id: number; at: number } | null) {
    const evidence = call ? { ...alert, calls: [call], ...(noticeVersion == null ? {} : { historyNoticeVersion: noticeVersion.id }) } : alert
    const key = call && JSON.stringify([kind, kind === 'Confirmed cancellation'
      ? ['notice-v2', alert.source, alert.id, noticeVersion?.id, call.line, call.direction, call.destination] : kind === 'Prediction-alert conflict' ? alert.id : '',
      call.tripId, call.serviceDate, call.station, call.scheduledDeparture])
    if (kind === 'Confirmed cancellation' && call && key) {
      const legacyKey = JSON.stringify([kind, '', call.tripId, call.serviceDate, call.station, call.scheduledDeparture])
      const legacy = this.one<{ id: number; at: number; alertData: string }>('SELECT id,at,alert_data AS alertData FROM events WHERE alert_key=?', legacyKey)
      if (legacy?.alertData && noticeVersion && legacy.at >= noticeVersion.at && alertContentSignature(JSON.parse(legacy.alertData) as RailAlert)
        === alertContentSignature({ ...alert, calls: [call] } as RailAlert)) {
        // Adopt the new identity without replacing the archived document or creating a new notice on upgrade.
        this.run('UPDATE events SET alert_key=? WHERE id=?', key, legacy.id)
      }
    }
    this.run(`INSERT OR IGNORE INTO events(kind,certainty,source,at,target_at,previous_at,station,train_id,service_date,
      line,direction,destination,alert_data,alert_key) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    kind, conflict ? 'inferred' : 'observed', conflict ? 'Monitor' : 'MARTA', at,
    call?.scheduledDeparture ?? null, conflict?.predictionAt ?? null,
    call?.station ?? (alert.stations.length === 1 ? alert.stations[0] : null), conflict?.trainId ?? null,
    call?.serviceDate ?? historyServiceDate(at), call?.line ?? alert.lines.join(', '), call?.direction ?? '',
    call?.destination ?? '', JSON.stringify(evidence), key ?? null)
  }

  recordAlerts(at: number, samples: Partial<Record<AlertSource, RailAlert[] | null>>) {
    this.batch(() => {
      if (this.anotherMonitorOwnsLease(this.monitor(), at)) return
      for (const source of alertSources) {
        const alerts = samples[source]
        if (alerts === undefined) continue
        const latest = this.one<{ last_sample: number }>('SELECT last_sample FROM alert_monitors WHERE source=?', source)
        if (latest && latest.last_sample >= at) continue
        this.run(`INSERT INTO alert_monitors(source,last_sample) VALUES(?,?)
          ON CONFLICT(source) DO UPDATE SET last_sample=excluded.last_sample`, source, at)
        this.lifecycle.record(source, at, alerts, latest?.last_sample)
        if (latest && at - latest.last_sample > (this.settings.alertGapAfter ?? 250_000)) {
          this.run('UPDATE service_alerts SET misses=0 WHERE source=? AND active=1 AND misses>0', source)
        }
        if (alerts === null) {
          this.run('UPDATE service_alerts SET misses=0 WHERE source=? AND active=1 AND misses>0', source)
          continue
        }
        const known = new Map(this.all<{ id: string; document: string; misses: number; active: number }>(
          'SELECT id,document,misses,active FROM service_alerts WHERE source=?', source).map(row => [row.id, row]))
        for (const alert of alerts) {
          if (alert.source !== source) continue
          const previous = known.get(alert.id)
          known.delete(alert.id)
          const document = JSON.stringify(alert)
          if (!previous || !previous.active) this.alertEvent('Alert observed', at, alert)
          else if (previous.document !== document
            && JSON.stringify({ ...JSON.parse(previous.document), publishedAt: null }) !== JSON.stringify({ ...alert, publishedAt: null })) {
            this.alertEvent('Alert modified', at, alert)
          }
          this.run(`INSERT INTO service_alerts(id,source,document,first_seen,last_seen) VALUES(?,?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET document=excluded.document,last_seen=excluded.last_seen,active=1,misses=0`,
          alert.id, source, document, at, at)
          const noticeVersion = alert.calls.some(call => call.kind === 'cancellation')
            ? this.lifecycle.cancellationVersion(source, alert.id) : null
          for (const call of alert.calls) {
            if (call.kind === 'cancellation' && alertStatus(alert, call.scheduledDeparture) === 'active') {
              this.alertEvent('Confirmed cancellation', at, alert, call, undefined, noticeVersion)
            }
          }
        }
        for (const row of known.values()) {
          if (!row.active) continue
          const alert = JSON.parse(row.document) as RailAlert
          const status = alertStatus(alert, at)
          if (status === 'expired') {
            this.run('UPDATE service_alerts SET active=0 WHERE id=?', row.id)
          } else if (alert.listingExpiresAt === null || alert.listingExpiresAt > at) {
            if (row.misses >= 1) {
              this.run('UPDATE service_alerts SET active=0 WHERE id=?', row.id)
              this.alertEvent('Alert withdrawn', at, alert)
            } else this.run('UPDATE service_alerts SET misses=misses+1 WHERE id=?', row.id)
          }
        }
      }
      this.prune(at)
    })
  }

  recordAlertConflicts(at: number, conflicts: AlertConflict[]) {
    this.batch(() => {
      if (this.anotherMonitorOwnsLease(this.monitor(), at)) return
      for (const conflict of conflicts) {
        const item = this.one<{ document: string }>('SELECT document FROM service_alerts WHERE id=? AND active=1', conflict.alertId)
        if (!item) continue
        this.alertEvent('Prediction-alert conflict', at, JSON.parse(item.document) as RailAlert, conflict.call, conflict)
      }
    })
  }

  private prune(at: number) {
    if (this.maintenanceRunning || at < this.nextPrune) return
    this.maintenanceRunning = true
    try {
      const cutoff = at - this.settings.retentionDays * dayMs
      let deleted = 0
      const expire = (sql: string) => {
        for (let chunk = 0; chunk < 250; chunk++) {
          const removed = Number(this.run(sql, cutoff, 2000).changes)
          deleted += removed
          if (!removed) break
        }
      }
      expire('DELETE FROM events WHERE rowid IN (SELECT rowid FROM events WHERE at<? LIMIT ?)')
      expire(`DELETE FROM departures WHERE rowid IN (SELECT rowid FROM departures WHERE last_seen<?
        AND NOT EXISTS (SELECT 1 FROM events WHERE departure_id=departures.id) LIMIT ?)`)
      expire('DELETE FROM positions WHERE rowid IN (SELECT rowid FROM positions WHERE at<? LIMIT ?)')
      expire('DELETE FROM bus_positions WHERE rowid IN (SELECT rowid FROM bus_positions WHERE observed_at<? LIMIT ?)')
      expire(`DELETE FROM train_runs WHERE rowid IN (SELECT rowid FROM train_runs WHERE last_seen<?
        AND NOT EXISTS (SELECT 1 FROM events WHERE run_id=train_runs.id) LIMIT ?)`)
      expire('DELETE FROM gaps WHERE rowid IN (SELECT rowid FROM gaps WHERE end<? LIMIT ?)')
      expire('DELETE FROM service_alerts WHERE rowid IN (SELECT rowid FROM service_alerts WHERE last_seen<? LIMIT ?)')
      deleted += this.lifecycle.prune(cutoff)
      this.run('UPDATE gaps SET start=? WHERE start < ?', cutoff, cutoff)
      this.nextPrune = at + 3600_000
      this.setMeta('last_cleanup_at', String(at))
      this.setMeta('last_cleanup_deleted', String(deleted))
      this.snapshotDue = true
      this.pendingSnapshotAt = at
    } finally {
      this.maintenanceRunning = false
    }
  }

  alertLifecycle(filter: LifecycleFilter) {
    return this.lifecycle.page(filter)
  }

  alertTimeline(incident: number, before = Number.MAX_SAFE_INTEGER) {
    return this.lifecycle.timeline(incident, before)
  }

  history(filter: HistoryFilter, limit: number, ascending = false): HistoryPage {
    const common: string[] = []
    const commonParams: SQLInputValue[] = []
    if (filter.departure) { common.push('e.departure_id=?'); commonParams.push(filter.departure) }
    if (filter.destination) { common.push('instr(upper(e.destination),upper(?))>0'); commonParams.push(filter.destination) }
    if (filter.date) { common.push('e.service_date=?'); commonParams.push(filter.date) }
    if (filter.before) { common.push(ascending ? 'e.id > ?' : 'e.id < ?'); commonParams.push(filter.before) }
    if (filter.through) { common.push('e.id <= ?'); commonParams.push(filter.through) }
    const special: string[] = []
    const specialParams: SQLInputValue[] = []
    const columns: string[] = []
    const columnParams: SQLInputValue[] = []
    if (filter.station) {
      special.push("(e.station=? OR EXISTS (SELECT 1 FROM json_each(e.alert_data,'$.stations') WHERE value=?))")
      specialParams.push(filter.station, filter.station)
      columns.push('e.station=?')
      columnParams.push(filter.station)
    }
    if (filter.line) {
      special.push("(e.line=? OR EXISTS (SELECT 1 FROM json_each(e.alert_data,'$.lines') WHERE value=?))")
      specialParams.push(filter.line, filter.line)
      columns.push('e.line=?')
      columnParams.push(filter.line)
    }
    const fetch = (extra: string[], extraParams: SQLInputValue[], count = limit + 1, notIndexed = false) => {
      const clauses = [...common, ...extra]
      const select = notIndexed ? eventSelect.replace('FROM events e', 'FROM events e NOT INDEXED') : eventSelect
      return this.all<HistoryEvent & { alertJson: string | null }>(
        select + (clauses.length ? ' WHERE ' + clauses.join(' AND ') : '')
          + (ascending ? ' ORDER BY e.id ASC' : ' ORDER BY e.id DESC') + ' LIMIT ?',
        ...commonParams, ...extraParams, count)
    }
    const ordered = (rows: (HistoryEvent & { alertJson: string | null })[]) => rows
      .sort((left, right) => ascending ? left.id - right.id : right.id - left.id).slice(0, limit + 1)
    const primary = () => {
      if (!ascending) {
        const top = filter.before ? filter.before - 1
          : Number(this.one<{ top: number }>('SELECT max(id) AS top FROM events')?.top ?? 0)
        const probeStart = top - 100_000
        const probe = fetch(['e.alert_data IS NULL', ...columns, 'e.id>?'], [...columnParams, probeStart], limit + 1, true)
        if (probe.length > limit || probeStart <= 0) return probe
        return ordered([...probe, ...fetch(['e.alert_data IS NULL', ...columns, 'e.id<=?'],
          [...columnParams, probeStart], limit + 1 - probe.length)])
      }
      const probeEnd = (filter.before ?? 0) + 100_000
      const probe = fetch(['e.alert_data IS NULL', ...columns, 'e.id<?'], [...columnParams, probeEnd], limit + 1, true)
      if (probe.length > limit) return probe
      return ordered([...probe, ...fetch(['e.alert_data IS NULL', ...columns, 'e.id>=?'],
        [...columnParams, probeEnd], limit + 1 - probe.length)])
    }
    const raw = special.length
      ? ordered([...primary(), ...fetch(['e.alert_data IS NOT NULL', ...special], specialParams)])
      : fetch([], [])
    const events = raw
      .map(({ alertJson, ...event }) => alertJson ? { ...event, alert: JSON.parse(alertJson) as RailAlert } : event)
    const hasMore = events.length > limit
    if (hasMore) events.pop()
    return { events, next: hasMore ? events.at(-1)!.id : null }
  }

  trainPath(trainId: string, runId?: number, before?: number): TrainPath | undefined {
    const run = this.one<TrainRun>(`SELECT id,train_id trainId, service_date serviceDate,line,direction,destination,
      first_seen firstSeen,last_seen lastSeen FROM train_runs WHERE ${runId ? 'id=?' : 'train_id=? AND active=1'}
      ORDER BY last_seen DESC,id DESC LIMIT 1`, runId ?? trainId)
    if (!run) return undefined
    const points = this.all<TrainPath['points'][number] & { id: number }>(
      'SELECT id,at,latitude,longitude FROM positions WHERE run_id=? AND id<? ORDER BY id DESC LIMIT 1001', run.id, before ?? Number.MAX_SAFE_INTEGER)
    const hasMore = points.length > 1000
    if (hasMore) points.pop()
    const next = hasMore ? points.at(-1)!.id : null
    return { run, points: points.reverse(), next }
  }

  recordBusPositions(at: number, vehicles: BusVehicle[]) {
    this.batch(() => {
      this.prune(at)
      const budget = this.settings.storageBudgetBytes ?? 128 * 1024 * 1024
      const pageSize = this.one<{ page_size: number }>('PRAGMA page_size')!.page_size
      const used = () => (this.one<{ page_count: number }>('PRAGMA page_count')!.page_count
        - this.one<{ freelist_count: number }>('PRAGMA freelist_count')!.freelist_count) * pageSize
      const trim = () => {
        for (let count = 0; count < 4 && used() >= budget; count++) {
          if (!this.run(`DELETE FROM bus_positions WHERE id IN
            (SELECT id FROM bus_positions ORDER BY observed_at,id LIMIT 4096)`).changes) break
        }
      }
      trim()
      if (used() >= budget) return
      for (const vehicle of vehicles) {
        if (simulatedValue(vehicle) || typeof vehicle.id !== 'string' || !vehicle.id
          || !validCoordinates(vehicle.latitude, vehicle.longitude)) continue
        const last = this.one<{ observed_at: number; latitude: number; longitude: number; route_id: string | null; trip_id: string | null }>(
          'SELECT observed_at,latitude,longitude,route_id,trip_id FROM bus_positions WHERE vehicle_id=? ORDER BY observed_at DESC LIMIT 1',
          vehicle.id)
        if (last && (last.observed_at >= vehicle.observedAt || last.latitude === vehicle.latitude && last.longitude === vehicle.longitude
          && last.route_id === vehicle.routeId && last.trip_id === vehicle.tripId)) continue
        this.run(`INSERT OR IGNORE INTO bus_positions(vehicle_id,observed_at,route_id,trip_id,service_date,latitude,longitude)
          VALUES(?,?,?,?,?,?,?)`, vehicle.id, vehicle.observedAt, vehicle.routeId, vehicle.tripId,
        historyServiceDate(vehicle.observedAt), vehicle.latitude, vehicle.longitude)
      }
      trim()
    })
  }

  private busArchivePositionStats() {
    if (this.settings.path === ':memory:' || !existsSync(this.settings.path + '.bus.sqlite')) {
      return { count: Number(this.one<{ n: number }>('SELECT count(*) AS n FROM bus_positions')?.n ?? 0),
        routes: [] as { routeId: string | null; positions: number; vehicles: number; firstObserved: number; lastObserved: number }[],
        duplicates: 0 }
    }
    const archive = new DatabaseSync(this.settings.path + '.bus.sqlite', { readOnly: true })
    try {
      archive.exec('PRAGMA busy_timeout=2000')
      const count = Number(archive.prepare('SELECT count(*) AS n FROM positions').get()?.n ?? 0)
      const routes = archive.prepare(`SELECT route_id AS routeId, count(*) AS positions,
        count(DISTINCT vehicle_id) AS vehicles, MIN(observed_at) AS firstObserved, MAX(observed_at) AS lastObserved
        FROM positions GROUP BY route_id`).all() as { routeId: string | null; positions: number; vehicles: number; firstObserved: number; lastObserved: number }[]
      const duplicates = Number(archive.prepare(`SELECT count(*) AS n FROM
        (SELECT 1 FROM positions GROUP BY vehicle_id,observed_at HAVING count(*)>1)`).get()?.n ?? 0)
      return { count, routes, duplicates }
    } finally {
      archive.close()
    }
  }

  stats(): HistoryStats {
    const counts = this.one<Pick<HistoryStats, 'departures' | 'positions' | 'busPositions' | 'runs' | 'events' | 'since'>>(`SELECT
      (SELECT count(*) FROM departures) departures, (SELECT count(*) FROM positions) positions,
      0 busPositions,
      (SELECT count(*) FROM train_runs) runs, (SELECT count(*) FROM events) events,
      (SELECT min(at) FROM events) since`)!
    counts.busPositions = this.busArchivePositionStats().count
    let bytes = 0
    if (this.settings.path !== ':memory:') {
      for (const suffix of ['', '-wal', '-shm']) bytes += statSync(this.settings.path + suffix, { throwIfNoEntry: false })?.size ?? 0
    }
    return { ...counts, generatedAt: Date.now(), bytes, retentionDays: this.settings.retentionDays,
      gaps: this.all<HistoryGap>('SELECT start,end,reason FROM gaps ORDER BY start DESC LIMIT 100') }
  }

  private lastCollectedAt(mode: 'rail' | 'bus'): number {
    if (mode === 'bus') {
      const row = this.one<{ max: number | null }>('SELECT MAX(observed_at) AS max FROM bus_positions')
      if (row?.max) return row.max
    }
    const row = this.one<{ max: number | null }>('SELECT MAX(at) AS max FROM events')
    return row?.max ?? 0
  }

  private static readonly distributionBuckets: { bucket: string; lo: number; hi: number }[] = [
    { bucket: '< -5 min', lo: -Infinity, hi: -5 * 60 },
    { bucket: '-5 to 0 min', lo: -5 * 60, hi: 0 },
    { bucket: '0 to 5 min', lo: 0, hi: 5 * 60 },
    { bucket: '5 to 10 min', lo: 5 * 60, hi: 10 * 60 },
    { bucket: '10 to 15 min', lo: 10 * 60, hi: 15 * 60 },
    { bucket: '15 to 30 min', lo: 15 * 60, hi: 30 * 60 },
    { bucket: '30 to 60 min', lo: 30 * 60, hi: 60 * 60 },
    { bucket: '> 60 min', lo: 60 * 60, hi: Infinity },
  ]

  private static readonly dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

  private scheduledEventIndex({ from, to, line, station }: ReportDateScope) {
    if ((from === null && to === null) || line !== null || station !== null) return ''
    // The general kind index can otherwise scan every retained Scheduled event.
    // Keep network-wide date windows on the existing scheduled-date index;
    // leave selective filters and older read-only schemas to the query planner.
    const version = Number(this.one<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0)
    return version >= 8 ? ' INDEXED BY events_scheduled_date_target' : ''
  }

  private readDelayObservations({ from, to, line, direction, station }: ReportDateScope): DelayObservation[] {
    const conditions: string[] = ["s.kind = 'Scheduled'", 's.source <> ?']
    const values: SQLInputValue[] = ['Simulation']
    if (from !== null) { conditions.push('s.service_date >= ?'); values.push(from) }
    if (to !== null) { conditions.push('s.service_date <= ?'); values.push(to) }
    if (line !== null) { conditions.push('s.line = ?'); values.push(line) }
    if (direction !== null) { conditions.push('s.direction = ?'); values.push(direction) }
    if (station !== null) { conditions.push('s.station = ?'); values.push(station) }
    conditions.push('NOT EXISTS (SELECT 1 FROM events c WHERE c.departure_id = s.departure_id AND c.kind = ?)')
    values.push('Confirmed cancellation')

    const rows = this.all<DelayObservation & { predictedDelaySeconds: number | null; observedAt: number | null }>(`
      SELECT
        s.departure_id AS departureId,
        s.target_at AS scheduledAt,
        s.service_date AS serviceDate,
        s.station, s.line, s.direction, s.destination,
        d.run_id AS runId,
        (
          SELECT p.delay FROM events p
          WHERE p.departure_id = s.departure_id
            AND p.kind IN ('Prediction received','Prediction updated','Delay increased','Delay decreased')
            AND p.source <> 'Simulation'
          ORDER BY p.at DESC, p.id DESC LIMIT 1
        ) AS predictedDelaySeconds,
        (
          SELECT o.target_at FROM events o
          WHERE o.departure_id = s.departure_id
            AND o.kind = 'Arrival inferred' AND o.source <> 'Simulation'
          ORDER BY o.at DESC, o.id DESC LIMIT 1
        ) AS observedAt
      FROM events s${this.scheduledEventIndex({ from, to, line, direction, station })}
      LEFT JOIN departures d ON d.id = s.departure_id
      WHERE ${conditions.join(' AND ')}
      ORDER BY s.service_date, s.departure_id
    `, ...values)

    const observations: DelayObservation[] = []
    for (const row of rows) {
      const predictedDelay = row.predictedDelaySeconds === null
        ? null : Math.round(Number(row.predictedDelaySeconds) * 100) / 100
      const observedDelay = row.observedAt === null || row.scheduledAt === null
        ? null : Math.round((row.observedAt - row.scheduledAt) / 1000)
      observations.push({
        departureId: row.departureId, scheduledAt: row.scheduledAt, serviceDate: row.serviceDate,
        line: row.line, direction: row.direction, destination: row.destination, station: row.station,
        runId: row.runId, predictedDelay, observedDelay,
      })
    }

    return observations
  }

  delayReport(params: DelayReportParams): DelayReport
  delayReport(params: DelayReportParams, summaryOnly: true): TrendDelaySummary
  delayReport(params: DelayReportParams, summaryOnly = false): DelayReport | TrendDelaySummary {
    const generatedAt = Date.now()
    const mode = params.mode ?? 'rail'
    const line = params.line ? String(params.line).toUpperCase() : null
    const direction = params.direction ? String(params.direction).toUpperCase() : null
    const station = params.station ?? null
    const { from, to } = this.reportServiceDates(params)
    const scope: DelayScope = { mode, line, direction, station, from, to }
    const observations = (summaryOnly ? this.readTrendDays(scope, 'delays') : undefined) ?? this.readDelayObservations(scope)
    const serviceDates = [...new Set(observations.map(o => o.serviceDate))].sort()
    const serviceRange = {
      from: from !== null ? from : serviceDates[0] ?? null,
      to: to !== null ? to : serviceDates.at(-1) ?? null,
      days: serviceDates.length,
    }

    const delayStats = (values: number[]): DelayStats => {
      const sorted = [...values].sort((left, right) => left - right)
      const count = sorted.length
      if (count === 0) return { sampleSize: 0, median: null, p90: null, min: null, max: null, early: 0 }
      const mid = Math.floor(count / 2)
      const median = count % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
      const p90Index = Math.min(Math.max(Math.ceil(0.9 * count) - 1, 0), count - 1)
      return {
        sampleSize: count,
        median: Math.round(median * 100) / 100,
        p90: sorted[p90Index],
        min: sorted[0],
        max: sorted[count - 1],
        early: sorted.filter(value => value < 0).length,
      }
    }

    const departures = observations.length
    const withObserved = observations.filter(o => o.observedDelay !== null).length
    const withPredicted = observations.filter(o => o.predictedDelay !== null).length
    const coverage: DelayCoverage = {
      departures,
      withObserved,
      withPredicted,
      observedCoverage: departures > 0 ? withObserved / departures : 0,
      predictedCoverage: departures > 0 ? withPredicted / departures : 0,
    }

    const warnings: DataQualityWarning[] = []
    if (departures === 0) {
      warnings.push({ code: 'no-delay-data', severity: 'info',
        message: 'No scheduled departures match the selected date range and filters.' })
    } else {
      if (coverage.observedCoverage > 0 && coverage.observedCoverage < 0.1) {
        warnings.push({ code: 'observed-delays-sparse', severity: 'warning',
          message: 'Observed delays are sparse; most delay records are predictions, and observed delays rely on inferred arrivals rather than confirmed departure times.' })
      }
      if (coverage.observedCoverage > 0) {
        warnings.push({ code: 'observed-delays-inferred', severity: 'info',
          message: 'Observed delays are derived from inferred train arrivals at stations; MARTA provides no confirmed arrival or departure times.' })
      }
      if (from !== null && to !== null && serviceDates.length > 0) {
        let missing = 0
        let current = new Date(from + 'T00:00:00Z')
        const end = new Date(to + 'T00:00:00Z')
        const present = new Set(serviceDates)
        while (current <= end) {
          const code = current.toISOString().slice(0, 10)
          if (!present.has(code)) missing++
          current = new Date(current.getTime() + dayMs)
        }
        if (missing > 0) {
          warnings.push({ code: 'service-days-missing', severity: 'warning',
            message: `${missing} service day(s) in the requested range have no scheduled departures recorded.` })
        }
      }
    }
    if (mode === 'bus' && departures === 0) {
      warnings.push({ code: 'no-bus-delay-data', severity: 'warning',
        message: 'No bus delay observations are available; bus schedule and position history has not been collected.' })
    }

    const summary = {
      observed: delayStats(observations.map(o => o.observedDelay).filter((value): value is number => value !== null)),
      predicted: delayStats(observations.map(o => o.predictedDelay).filter((value): value is number => value !== null)),
    }
    if (summaryOnly) return { summary, coverage, warnings }

    const groupStats = (keyOf: (o: DelayObservation) => string | null, sortNumeric = false): DelayGroup[] => {
      const groups = new Map<string, { observed: number[]; predicted: number[] }>()
      for (const o of observations) {
        const label = keyOf(o)
        if (label === null) continue
        let group = groups.get(label)
        if (!group) { group = { observed: [], predicted: [] }; groups.set(label, group) }
        if (o.observedDelay !== null) group.observed.push(o.observedDelay)
        if (o.predictedDelay !== null) group.predicted.push(o.predictedDelay)
      }
      return [...groups.entries()]
        .map(([label, group]) => ({ label, observed: delayStats(group.observed), predicted: delayStats(group.predicted) }))
        .sort((left, right) => sortNumeric ? Number(left.label.slice(0, 2)) - Number(right.label.slice(0, 2)) : left.label.localeCompare(right.label))
    }

    const byLine = groupStats(o => o.line)
    const byDirection = groupStats(o => o.direction)
    const byStation = groupStats(o => o.station)
    const byHour = groupStats(o => String(atlantaHour(o.scheduledAt)).padStart(2, '0') + ':00', true)
    const byDayOfWeek = groupStats(o => {
      const index = new Date(o.serviceDate + 'T00:00:00Z').getUTCDay()
      return String(index)
    }).map(group => ({ label: HistoryDatabase.dayNames[Number(group.label)], observed: group.observed, predicted: group.predicted }))
    .sort((left, right) => HistoryDatabase.dayNames.indexOf(left.label) - HistoryDatabase.dayNames.indexOf(right.label))

    const byRun = new Map<number, DelayObservation>()
    for (const o of observations) {
      if (o.runId === null) continue
      const current = byRun.get(o.runId)
      if (current === undefined || o.scheduledAt > current.scheduledAt) byRun.set(o.runId, o)
    }
    const finalTrips = [...byRun.values()]
    const finalTripObserved = delayStats(finalTrips.map(o => o.observedDelay).filter((value): value is number => value !== null))
    const finalTripPredicted = delayStats(finalTrips.map(o => o.predictedDelay).filter((value): value is number => value !== null))

    const delayDistribution = HistoryDatabase.distributionBuckets.map(bucket => ({
      bucket: bucket.bucket,
      observed: observations.filter(o => o.observedDelay !== null && o.observedDelay! >= bucket.lo && o.observedDelay! < bucket.hi).length,
      predicted: observations.filter(o => o.predictedDelay !== null && o.predictedDelay! >= bucket.lo && o.predictedDelay! < bucket.hi).length,
    }))

    return {
      generatedAt,
      lastCollectedAt: this.lastCollectedAt(mode),
      serviceRange,
      scope,
      summary: { ...summary, finalTripObserved, finalTripPredicted },
      byLine, byDirection, byStation, byHour, byDayOfWeek,
      delayDistribution,
      coverage,
      warnings,
    }
  }

  private reportSimulationCount(from: string | null, to: string | null, line: string | null,
    direction: string | null, station: string | null, destination: string | null = null) {
    const conditions = ["e.source = 'Simulation'"]
    const values: SQLInputValue[] = []
    for (const [column, value] of [['line', line], ['direction', direction], ['station', station], ['destination', destination]]) {
      if (value !== null) { conditions.push(`e.${column} = ?`); values.push(value) }
    }
    reportDateConditions(conditions, values, from, to)
    return Number(this.one<{ n: number }>(`SELECT count(*) AS n FROM events e WHERE ${conditions.join(' AND ')}`, ...values)?.n ?? 0)
  }

  private reportReinstatements(cancellations: CancellationInput[], exactDeparture = false) {
    // Distinct keys prevent a prediction being returned twice for renewed notices.
    const keys = new Set<string>()
    for (const row of parseCancellationRows(cancellations)) {
      const target = row.call ? row.call.scheduledDeparture : row.targetAt
      if (exactDeparture && (row.station === null || target === null)) continue
      keys.add(JSON.stringify([row.serviceDate, row.station ?? '', row.line, row.direction,
        exactDeparture ? target : row.destination]))
    }
    if (keys.size === 0) return []
    // json_each keeps the statement bounded even for large retained-history reports.
    return this.all<ReinstatementInput & { serviceDate: string; station: string | null; line: string;
      direction: string; destination: string; targetAt: number }>(`
      SELECT e.id, e.at, e.kind, e.service_date AS serviceDate, e.station, e.line, e.direction,
        e.destination, e.target_at AS targetAt
      FROM json_each(?) wanted JOIN events e
        ON e.service_date = json_extract(wanted.value, '$[0]')
        AND COALESCE(e.station, '') = json_extract(wanted.value, '$[1]')
        AND e.line = json_extract(wanted.value, '$[2]')
        AND e.direction = json_extract(wanted.value, '$[3]')
        AND ${exactDeparture ? 'e.target_at' : 'e.destination'} = json_extract(wanted.value, '$[4]')
      WHERE e.kind = 'Prediction received' AND e.source <> 'Simulation' AND e.target_at IS NOT NULL
    `, '[' + [...keys].join(',') + ']')
  }

  railCancellationSummary(): import('../../shared/history.ts').RailCancellationSummary {
    // The Storage grouping index also starts with kind; keep this ordered, narrow scan
    // on its dedicated partial index. Older read-only archives may predate that index.
    const schemaVersion = Number(this.one<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0)
    const cancellationIndex = schemaVersion >= 10 ? ' INDEXED BY events_cancellation_at' : ''
    const rows = this.all<CancellationInput>(`
      SELECT e.id, e.at, e.service_date AS serviceDate, e.station, e.line, e.direction, e.destination,
        e.target_at AS targetAt, e.run_id AS runId, e.departure_id AS departureId, e.alert_data AS alertData
      FROM events e${cancellationIndex} WHERE e.kind = 'Confirmed cancellation' AND e.source <> 'Simulation'
      ORDER BY e.at ASC, e.id ASC
    `)
    const counts = new Map<string, Set<string>>()
    for (const row of parseCancellationRows(rows)) {
      const departures = counts.get(row.line) ?? new Set<string>()
      departures.add(cancellationDepartureKey({ ...row, targetAt: row.call?.scheduledDeparture ?? row.targetAt }))
      counts.set(row.line, departures)
    }
    return {
      generatedAt: Date.now(),
      byRoute: [...counts].map(([label, departures]) => ({ label, cancellations: departures.size }))
        .sort((left, right) => left.label.localeCompare(right.label)),
    }
  }

  cancellationReport(params: {
    latestServiceDay?: boolean
    from?: string | null
    to?: string | null
    line?: string | null
    direction?: string | null
    station?: string | null
    mode?: 'rail' | 'bus' | null
  }): CancellationReport {
    const generatedAt = Date.now()
    const schemaVersion = Number(this.one<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0)
    const mode = params.mode ?? 'rail'
    const line = params.line ? String(params.line).toUpperCase() : null
    const direction = params.direction ? String(params.direction).toUpperCase() : null
    const station = params.station ?? null
    const { from, to } = this.reportServiceDates(params)
    const scope: CancellationScope = { mode, line, direction, station, from, to }

    if (mode === 'bus') {
      const clientCancelConditions: string[] = ["e.kind = 'Confirmed cancellation'", "e.source = 'Client'"]
      const clientCancelValues: SQLInputValue[] = []
      if (line !== null) { clientCancelConditions.push('e.line = ?'); clientCancelValues.push(line) }
      if (direction !== null) { clientCancelConditions.push('e.direction = ?'); clientCancelValues.push(direction) }
      if (station !== null) { clientCancelConditions.push('e.station = ?'); clientCancelValues.push(station) }
      if (from !== null) { clientCancelConditions.push('e.service_date >= ?'); clientCancelValues.push(from) }
      if (to !== null) { clientCancelConditions.push('e.service_date <= ?'); clientCancelValues.push(to) }

      const clientCancellations = this.all<{ id: number; at: number; service_date: string; station: string | null; line: string; direction: string; destination: string; alert_data: string | null }>(
        `SELECT e.id, e.at, e.service_date, e.station, e.line, e.direction, e.destination, e.alert_data
         FROM events e WHERE ${clientCancelConditions.join(' AND ')} ORDER BY e.at ASC, e.id ASC`,
        ...clientCancelValues)

      const records: CancellationRecord[] = clientCancellations.map(row => {
        let alertText: string | null = null
        let alertId: string | null = null
        try {
          const data = JSON.parse(row.alert_data ?? '{}')
          alertText = data.alertText ?? null
          alertId = data.id ?? null
        } catch { /* ignore */ }
        return {
          id: row.id,
          at: row.at,
          alertId,
          alertUrl: null,
          alertTitle: 'Client-reported cancellation',
          alertText,
          tripId: null,
          serviceDate: row.service_date,
          station: row.station,
          line: row.line,
          direction: row.direction,
          destination: row.destination,
          scheduledArrival: null,
          scheduledDeparture: null,
          type: 'full-trip',
          shortTurn: false,
          finalTrip: false,
          tripSpecific: false,
          duplicates: 0,
          reinstated: false,
          reinstatedAt: null,
          evidenceUrl: null,
        }
      })

      const byRoute = new Map<string, CancellationGroup>()
      for (const record of records) {
        const g = byRoute.get(record.line) ?? { label: record.line, cancellations: 0, fullTrip: 0, partialTrip: 0, finalTrip: 0 }
        g.cancellations++
        g.fullTrip++
        byRoute.set(record.line, g)
      }

      const byStation = new Map<string | null, CancellationGroup>()
      for (const record of records) {
        const key = record.station ?? '(unknown)'
        const g = byStation.get(key) ?? { label: key, cancellations: 0, fullTrip: 0, partialTrip: 0, finalTrip: 0 }
        g.cancellations++
        g.fullTrip++
        byStation.set(key, g)
      }

      const serviceDates = [...new Set(records.map(r => r.serviceDate))]
      const serviceRange = {
        from, to,
        days: from !== null && to !== null
          ? Math.round((new Date(to + 'T00:00:00Z').getTime() - new Date(from + 'T00:00:00Z').getTime()) / dayMs) + 1
          : serviceDates.length,
      }

      const warnings: DataQualityWarning[] = records.length === 0
        ? [{ code: 'no-bus-cancellation-data', severity: 'info',
          message: 'No client-reported bus cancellations have been recorded yet.' }]
        : []

      return {
        generatedAt, schemaVersion, scope,
        serviceRange,
        summary: { confirmed: records.length, fullTrip: records.length, partialTrip: 0, shortTurn: 0, finalTrip: 0,
          consecutive: 0, sequences: 0, reinstatements: 0, rate: null, rateSupported: false, scheduledDepartures: 0 },
        byRoute: [...byRoute.values()],
        byStation: [...byStation.values()],
        byDirection: [],
        byHour: [],
        byDayOfWeek: [],
        finalTrips: [],
        consecutiveSequences: [],
        reinstatements: [],
        records,
        warnings,
        metricSupport: [],
        lastCollectedAt: this.lastCollectedAt('bus'),
      }
    }

    const cancelConditions: string[] = ["e.kind = 'Confirmed cancellation'", 'e.source <> ?']
    const cancelValues: SQLInputValue[] = ['Simulation']
    if (line !== null) { cancelConditions.push('e.line = ?'); cancelValues.push(line) }
    if (direction !== null) { cancelConditions.push('e.direction = ?'); cancelValues.push(direction) }
    if (station !== null) { cancelConditions.push('e.station = ?'); cancelValues.push(station) }

    reportDateConditions(cancelConditions, cancelValues, from, to)
    const allCancellations = this.all<CancellationInput>(`
      SELECT e.id, e.at, e.service_date AS serviceDate, e.station, e.line, e.direction, e.destination,
        e.target_at AS targetAt, e.run_id AS runId, e.departure_id AS departureId, e.alert_data AS alertData
      FROM events e WHERE ${cancelConditions.join(' AND ')} ORDER BY e.at ASC, e.id ASC
    `, ...cancelValues)

    const cancellations = allCancellations.filter(row => {
      const serviceDate = normalizeServiceDate(row.serviceDate)
      return (from === null || serviceDate >= from) && (to === null || serviceDate <= to)
    })

    const schedConditions: string[] = ["s.kind = 'Scheduled'", 's.source <> ?']
    const schedValues: SQLInputValue[] = ['Simulation']
    if (from !== null) { schedConditions.push('s.service_date >= ?'); schedValues.push(from) }
    if (to !== null) { schedConditions.push('s.service_date <= ?'); schedValues.push(to) }
    if (line !== null) { schedConditions.push('s.line = ?'); schedValues.push(line) }
    if (direction !== null) { schedConditions.push('s.direction = ?'); schedValues.push(direction) }
    if (station !== null) { schedConditions.push('s.station = ?'); schedValues.push(station) }
    // Cancellation classification uses timetable/run identity, not prediction timing.
    // Avoid two unused correlated event lookups for every retained departure.
    const scheduled = this.all<ScheduledInput>(`
      SELECT s.id, s.target_at AS targetAt, s.service_date AS serviceDate, s.station, s.line, s.direction,
        s.destination, d.run_id AS runId
      FROM events s
      LEFT JOIN departures d ON d.id = s.departure_id
      WHERE ${schedConditions.join(' AND ')} ORDER BY s.service_date, s.target_at, s.id
    `, ...schedValues)

    let missingServiceDays = 0
    if (from !== null && to !== null) {
      const scheduledDates = new Set(scheduled.map(row => row.serviceDate))
      let current = new Date(from + 'T00:00:00Z')
      const end = new Date(to + 'T00:00:00Z')
      while (current <= end) {
        if (!scheduledDates.has(current.toISOString().slice(0, 10))) missingServiceDays++
        current = new Date(current.getTime() + dayMs)
      }
    }

    const cancelledRunIds = new Set(cancellations.map(row => row.runId))
    const runIds = [...new Set(scheduled.map(row => row.runId)
      .filter((value): value is number => value !== null && cancelledRunIds.has(value)))]
    const positions = runIds.length > 0 ? this.all<PositionInput>(
      `SELECT run_id AS runId, MAX(at) AS at FROM positions WHERE run_id IN (${runIds.map(() => '?').join(',')}) GROUP BY run_id`,
      ...runIds) : []

    const reinstatementRows = this.reportReinstatements(cancellations, true)
    const reinstatements = new Map<string, ReinstatementInput[]>()
    for (const row of reinstatementRows) {
      const key = groupKey(row.serviceDate, row.station, row.line, row.direction, row.targetAt)
      const entry = reinstatements.get(key)
      if (entry) entry.push({ id: row.id, at: row.at, kind: row.kind })
      else reinstatements.set(key, [{ id: row.id, at: row.at, kind: row.kind }])
    }
    for (const entry of reinstatements.values()) entry.sort((left, right) => left.at - right.at || left.id - right.id)

    const simulatedRecords = this.reportSimulationCount(from, to, line, direction, station)

    const openFeedGaps = Number(this.one<{ n: number }>('SELECT count(*) AS n FROM gaps WHERE scope=? AND end IS NULL', 'feed')?.n ?? 0)

    const serviceRange = {
      from, to,
      days: from !== null && to !== null
        ? Math.round((new Date(to + 'T00:00:00Z').getTime() - new Date(from + 'T00:00:00Z').getTime()) / dayMs) + 1
        : scheduled.length > 0 ? [...new Set(scheduled.map(row => row.serviceDate))].length : 0,
    }

    return {
      ...buildCancellationReport({
        generatedAt, schemaVersion, scope, serviceRange,
        cancellations, scheduled,
        positions: positions.map(row => ({ runId: row.runId, at: row.at })),
        reinstatements,
        simulatedRecords,
        openFeedGaps,
        missingServiceDays,
      }),
      lastCollectedAt: this.lastCollectedAt('rail'),
    }
  }

  promotionReport(params: {
    latestServiceDay?: boolean
    from?: string | null
    to?: string | null
    line?: string | null
    direction?: string | null
    station?: string | null
    destination?: string | null
    mode?: 'rail' | 'bus' | null
  }): PromotionReport {
    const generatedAt = Date.now()
    const schemaVersion = Number(this.one<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0)
    const mode = params.mode ?? 'rail'
    const line = params.line ? String(params.line).toUpperCase() : null
    const direction = params.direction ? String(params.direction).toUpperCase() : null
    const station = params.station ?? null
    const destination = params.destination ?? null
    const { from, to } = this.reportServiceDates(params)
    const scope: PromotionScope = { mode, line, direction, station, destination, from, to }

    const emptyBusReport = (): PromotionReport => ({
      generatedAt, lastCollectedAt: this.lastCollectedAt('bus'), schemaVersion, scope,
      serviceRange: { from, to, days: 0 },
      summary: { totalPromotions: 0, routeLevel: 0, stationLevel: 0, destinationLevel: 0, journeyLevel: 0,
        chainedPromotions: 0, retroactiveDeathGates: 0, cascadingTransferFailures: 0, deathGateReversals: 0,
        historicalReconstructions: 0, observedInRealTime: 0, averageServiceWindowReductionMs: null,
        medianServiceWindowReductionMs: null, maxServiceWindowReductionMs: null, scheduledDepartures: 0 },
      byRoute: [], byStation: [], byDirection: [], byDestination: [], byHour: [], byDayOfWeek: [],
      chainedSequences: [], retroactiveDeathGates: [], cascadingTransferFailures: [], deathGateReversals: [],
      records: [],
      warnings: [{ code: 'no-bus-promotion-data', severity: 'info',
        message: 'No bus promotion data is available; bus schedule and position history has not been collected.' }],
      metricSupport: [],
      observationCoverage: { totalServiceDays: 0, daysWithPromotions: 0, daysWithObservations: 0, sampleSize: 0, completeness: 0 },
    })

    if (mode === 'bus') return emptyBusReport()

    const cancelConditions: string[] = ["e.kind = 'Confirmed cancellation'", 'e.source <> ?']
    const cancelValues: SQLInputValue[] = ['Simulation']
    if (line !== null) { cancelConditions.push('e.line = ?'); cancelValues.push(line) }
    if (direction !== null) { cancelConditions.push('e.direction = ?'); cancelValues.push(direction) }
    if (station !== null) { cancelConditions.push('e.station = ?'); cancelValues.push(station) }
    if (destination !== null) { cancelConditions.push('e.destination = ?'); cancelValues.push(destination) }

    reportDateConditions(cancelConditions, cancelValues, from, to)
    const allCancellations = this.all<CancellationInput>(`
      SELECT e.id, e.at, e.service_date AS serviceDate, e.station, e.line, e.direction, e.destination,
        e.target_at AS targetAt, e.run_id AS runId, e.departure_id AS departureId, e.alert_data AS alertData
      FROM events e WHERE ${cancelConditions.join(' AND ')} ORDER BY e.at ASC, e.id ASC
    `, ...cancelValues)

    const cancellations = allCancellations.filter(row => {
      const serviceDate = normalizeServiceDate(row.serviceDate)
      return (from === null || serviceDate >= from) && (to === null || serviceDate <= to)
    })

    const schedConditions: string[] = ["s.kind = 'Scheduled'", 's.source <> ?']
    const schedValues: SQLInputValue[] = ['Simulation']
    if (from !== null) { schedConditions.push('s.service_date >= ?'); schedValues.push(from) }
    if (to !== null) { schedConditions.push('s.service_date <= ?'); schedValues.push(to) }
    if (line !== null) { schedConditions.push('s.line = ?'); schedValues.push(line) }
    if (direction !== null) { schedConditions.push('s.direction = ?'); schedValues.push(direction) }
    if (station !== null) { schedConditions.push('s.station = ?'); schedValues.push(station) }
    if (destination !== null) { schedConditions.push('s.destination = ?'); schedValues.push(destination) }
    const scheduled = this.all<ScheduledInput>(`
      SELECT s.id, s.target_at AS targetAt, s.service_date AS serviceDate, s.station, s.line, s.direction,
        s.destination, d.run_id AS runId,
        (
          SELECT p.delay FROM events p
          WHERE p.departure_id = s.departure_id
            AND p.kind IN ('Prediction received','Prediction updated','Delay increased','Delay decreased')
            AND p.source <> 'Simulation'
          ORDER BY p.at DESC, p.id DESC LIMIT 1
        ) AS predictedDelaySeconds,
        (
          SELECT o.target_at FROM events o
          WHERE o.departure_id = s.departure_id
            AND o.kind = 'Arrival inferred' AND o.source <> 'Simulation'
          ORDER BY o.at DESC, o.id DESC LIMIT 1
        ) AS observedTargetAt
      FROM events s
      LEFT JOIN departures d ON d.id = s.departure_id
      WHERE ${schedConditions.join(' AND ')} ORDER BY s.service_date, s.target_at, s.id
    `, ...schedValues)
    for (const row of scheduled) {
      const r = row as ScheduledInput & { predictedDelaySeconds: number | null; observedTargetAt: number | null }
      if (r.predictedDelaySeconds !== null && r.predictedDelaySeconds !== undefined) {
        row.predictedTargetAt = row.targetAt + Math.round(Number(r.predictedDelaySeconds) * 1000)
      } else {
        row.predictedTargetAt = null
      }
      row.observedTargetAt = r.observedTargetAt ?? null
    }

    let missingServiceDays = 0
    if (from !== null && to !== null) {
      const scheduledDates = new Set(scheduled.map(row => row.serviceDate))
      let current = new Date(from + 'T00:00:00Z')
      const end = new Date(to + 'T00:00:00Z')
      while (current <= end) {
        if (!scheduledDates.has(current.toISOString().slice(0, 10))) missingServiceDays++
        current = new Date(current.getTime() + dayMs)
      }
    }

    const runIds = [...new Set(scheduled.map(row => row.runId).filter((value): value is number => value !== null))]
    const positions = runIds.length > 0 ? this.all<PositionInput>(
      `SELECT run_id AS runId, MAX(at) AS at FROM positions WHERE run_id IN (${runIds.map(() => '?').join(',')}) GROUP BY run_id`,
      ...runIds) : []

    const reinstatementRows = this.reportReinstatements(cancellations)
    const reinstatements = new Map<string, ReinstatementInput[]>()
    for (const row of reinstatementRows) {
      const key = row.line + '|' + row.direction + '|' + row.destination + '|' + row.serviceDate + '|' + (row.station ?? '')
      const entry = reinstatements.get(key)
      if (entry) entry.push({ id: row.id, at: row.at, kind: row.kind })
      else reinstatements.set(key, [{ id: row.id, at: row.at, kind: row.kind }])
    }
    for (const entry of reinstatements.values()) entry.sort((left, right) => left.at - right.at || left.id - right.id)

    const simulatedRecords = this.reportSimulationCount(from, to, line, direction, station, destination)

    const openFeedGaps = Number(this.one<{ n: number }>('SELECT count(*) AS n FROM gaps WHERE scope=? AND end IS NULL', 'feed')?.n ?? 0)

    const serviceRange = {
      from, to,
      days: from !== null && to !== null
        ? Math.round((new Date(to + 'T00:00:00Z').getTime() - new Date(from + 'T00:00:00Z').getTime()) / dayMs) + 1
        : scheduled.length > 0 ? [...new Set(scheduled.map(row => row.serviceDate))].length : 0,
    }

    return {
      ...buildPromotionReport({
        generatedAt, schemaVersion, scope, serviceRange,
        cancellations, scheduled,
        positions: positions.map(row => ({ runId: row.runId, at: row.at })),
        reinstatements,
        simulatedRecords,
        openFeedGaps,
        missingServiceDays,
      }),
      lastCollectedAt: this.lastCollectedAt('rail'),
    }
  }

  storageReport(fresh = false): StorageReport {
    if (!fresh && this.storageCache && Date.now() - this.storageCache.at < 60_000) return this.storageCache.report
    const timing = historyTiming('storage')
    const pageSize = Number(this.one<{ page_size: number }>('PRAGMA page_size')?.page_size ?? 0)
    const pageCount = Number(this.one<{ page_count: number }>('PRAGMA page_count')?.page_count ?? 0)
    const freelistPages = Number(this.one<{ freelist_count: number }>('PRAGMA freelist_count')?.freelist_count ?? 0)
    const schemaVersion = Number(this.one<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0)
    const databaseBytes = this.settings.path === ':memory:' ? pageCount * pageSize : this.fileBytes('')
    const walBytes = this.fileBytes('-wal')
    const shmBytes = this.fileBytes('-shm')
    const totalBytes = databaseBytes + walBytes + shmBytes
    const occupiedBytes = Math.max(pageCount - freelistPages, 0) * pageSize
    const budgetBytes = this.settings.storageBudgetBytes ?? defaultStorageBudgetBytes
    timing.mark('fileAndPageStats')
    const tables: StorageTable[] = storageTables.map(([name, column, indexedBounds]) => {
      // One SQL statement keeps the count and endpoints on the same snapshot.
      // Separate scalar aggregates let SQLite count a compact index and seek its bounds.
      const row = this.one<{ records: number; oldest: number | null; newest: number | null }>(
        indexedBounds
          ? `SELECT (SELECT count(*) FROM ${name}) AS records,
              (SELECT min(${column}) FROM ${name}) AS oldest,
              (SELECT max(${column}) FROM ${name}) AS newest`
          : `SELECT count(*) AS records, min(${column}) AS oldest, max(${column}) AS newest FROM ${name}`)!
      timing.mark(`table:${name}`)
      return { name, records: Number(row.records),
        oldest: typeof row.oldest === 'number' ? row.oldest : null,
        newest: typeof row.newest === 'number' ? row.newest : null }
    })
    const eventsByKind = this.all<{ kind: string; certainty: 'observed' | 'inferred'; source: string; records: number }>(
      'SELECT kind,certainty,source,count(*) AS records FROM events GROUP BY kind,certainty,source')
      .map(row => ({ ...row, records: Number(row.records) }))
    timing.mark('eventsByKind')
    const duplicateCount = (phase: string, sql: string) => {
      const count = Number(this.one<{ n: number }>(sql)?.n ?? 0)
      timing.mark(phase)
      return count
    }
    const snapshots = this.all<{ at: number; total_bytes: number; records: number }>(
      'SELECT at,total_bytes,records FROM storage_snapshots ORDER BY at')
      .map(row => ({ at: Number(row.at), totalBytes: Number(row.total_bytes), records: Number(row.records) }))
    const totalRecords = tables.reduce((sum, table) => sum + table.records, 0)
      - (tables.find(table => table.name === 'storage_snapshots')?.records ?? 0)
    let growth: StorageReport['growth'] = { bytesPerDay: null, rowsPerDay: null, basedOnDays: null, source: 'insufficient' }
    const firstSnapshot = snapshots[0]
    const lastSnapshot = snapshots.at(-1)
    if (firstSnapshot && lastSnapshot && snapshots.length > 1) {
      const basedOnDays = (lastSnapshot.at - firstSnapshot.at) / dayMs
      if (basedOnDays >= 1 / 24) {
        growth = { bytesPerDay: Math.round((lastSnapshot.totalBytes - firstSnapshot.totalBytes) / basedOnDays),
          rowsPerDay: Math.round((lastSnapshot.records - firstSnapshot.records) / basedOnDays),
          basedOnDays, source: 'snapshots' }
      }
    }
    if (growth.source === 'insufficient') {
      const retained = tables.find(table => table.name === 'events')
      if (retained && retained.oldest !== null && retained.newest !== null) {
        const basedOnDays = (retained.newest - retained.oldest) / dayMs
        if (basedOnDays > 0.05) {
          growth = { bytesPerDay: Math.round(totalBytes / basedOnDays),
            rowsPerDay: Math.round(totalRecords / basedOnDays), basedOnDays, source: 'retained-span' }
        }
      }
    }
    timing.mark('snapshotsAndGrowth')
    const report: StorageReport = {
      generatedAt: Date.now(), schemaVersion, databaseBytes, walBytes, shmBytes, totalBytes,
      pageSize, pageCount, freelistPages, freeBytes: freelistPages * pageSize, occupiedBytes,
      budgetBytes, budgetUtilization: budgetBytes > 0 ? occupiedBytes / budgetBytes : null,
      retentionDays: this.settings.retentionDays, tables, eventsByKind,
      cancellations: eventsByKind.filter(row => row.kind === 'Confirmed cancellation')
        .reduce((sum, row) => sum + row.records, 0),
      promotionsRecorded: eventsByKind.filter(row => row.kind.toLowerCase().includes('promotion'))
        .reduce((sum, row) => sum + row.records, 0),
      simulatedRecords: eventsByKind.filter(row => row.source === 'Simulation')
        .reduce((sum, row) => sum + row.records, 0),
      duplicates: {
        positions: duplicateCount('duplicatePositions', 'SELECT count(*) AS n FROM (SELECT 1 FROM positions GROUP BY run_id,at,latitude,longitude HAVING count(*)>1)'),
        busPositions: duplicateCount('duplicateBusPositions', 'SELECT count(*) AS n FROM (SELECT 1 FROM bus_positions GROUP BY vehicle_id,observed_at HAVING count(*)>1)'),
        alertEvents: duplicateCount('duplicateAlertEvents', 'SELECT count(*) AS n FROM (SELECT 1 FROM events WHERE alert_key IS NOT NULL GROUP BY alert_key HAVING count(*)>1)'),
      },
      integrity: { status: this.meta('last_integrity_status') ?? null,
        checkedAt: this.metaNumber('last_integrity_at'), foreignKeyViolations: this.metaNumber('last_fk_violations') },
      cleanup: { lastAt: this.metaNumber('last_cleanup_at'), lastDeleted: this.metaNumber('last_cleanup_deleted') ?? 0,
        running: this.maintenanceRunning },
      growth,
    }
    this.storageCache = { at: Date.now(), report }
    timing.mark('reportAssembly')
    timing.finish({ fresh, totalRecords, schemaVersion })
    return report
  }

  private coverageBucketStore(): CoverageBucketStore | undefined {
    if (this.settings.path === ':memory:' || this.persistentCoverageDisabled) return undefined
    const disable = (error: unknown) => {
      console.warn('[history] persistent coverage cache unavailable; using raw history', { error })
      this.persistentCoverageDisabled = true
      try { this.persistentCoverage?.close() } catch { /* Raw history remains available. */ }
      this.persistentCoverage = undefined
    }
    if (!this.persistentCoverage) {
      try {
        const sourceId = this.meta('coverage_source_id')
        if (!sourceId) return undefined // Read-only access to a pre-migration database.
        const file = statSync(this.settings.path)
        const identity = JSON.stringify(['coverage-v1', sourceId, String(file.dev), String(file.ino), file.birthtimeMs])
        this.persistentCoverage = new PersistentCoverageStore(this.settings.path + '.coverage.sqlite', identity)
      } catch (error) { disable(error); return undefined }
    }
    return {
      read: days => {
        try { return this.persistentCoverage?.read(days) ?? new Map() }
        catch (error) { disable(error); return new Map() }
      },
      write: (days, retainedDates) => {
        try { this.persistentCoverage?.write(days, retainedDates) }
        catch (error) { disable(error) }
      },
    }
  }

  coverageReport(): CoverageReport {
    const timing = historyTiming('coverage')
    const generatedAt = Date.now()
    const schemaVersion = Number(this.one<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0)

    // Writers update these small per-day counters in the same transaction as raw events.
    const signatures = schemaVersion >= 9
      ? this.all<CoverageDaySignature>(`SELECT service_date AS serviceDate,records,last_id AS lastId,revision
          FROM coverage_day_state WHERE records>0 ORDER BY service_date`)
      : this.all<CoverageDaySignature>(`SELECT service_date AS serviceDate,count(*) AS records,max(id) AS lastId,0 AS revision
          FROM events GROUP BY service_date ORDER BY service_date`)
    timing.mark('daySignatures')
    const eventStats = rollupCoverageEvents(this.coverageEvents.load(signatures, dates =>
      this.all<CoverageEventBucket>(`
        SELECT service_date AS serviceDate, line, kind, certainty, source,
          at - ((at % 3600000 + 3600000) % 3600000) AS hour,
          count(*) AS records, min(at) AS firstObserved, max(at) AS lastObserved
        FROM events ${dates ? 'WHERE service_date IN (SELECT value FROM json_each(?))' : 'NOT INDEXED'}
        GROUP BY service_date, line, kind, certainty, source, hour
      `, ...(dates ? [JSON.stringify(dates)] : [])), this.coverageBucketStore()))
    timing.mark('eventRollupAndCache')
    const { period, eventDays, eventHourBuckets, eventsByLine, byKind } = eventStats
    const totals = this.one<CoverageTotals>(`SELECT
      ? AS events,
      (SELECT count(*) FROM departures) AS departures,
      (SELECT count(*) FROM positions) AS positions,
      0 AS busPositions,
      (SELECT count(*) FROM train_runs) AS runs,
      (SELECT count(*) FROM service_alerts) AS alerts`, eventStats.events)!
    timing.mark('railTotals')
    const busArchive = this.busArchivePositionStats()
    totals.busPositions = busArchive.count
    timing.mark('busArchiveStats')

    const dateCount = eventDays.length
    const dateStats = mergeDateStats(eventDays)
    const predictionsByDate = mergeDateCount(eventDays.filter(row => row.predictions > 0)
      .map(row => ({ serviceDate: row.serviceDate, n: row.predictions })))
    const cancellationsByDate = mergeDateCount(eventDays.filter(row => row.cancellations > 0)
      .map(row => ({ serviceDate: row.serviceDate, n: row.cancellations })))
    const cancellationRecords = this.all<{ id: number; at: number; station: string | null; line: string; direction: string; destination: string; serviceDate: string }>(
      "SELECT id, at, station, line, direction, destination, service_date AS serviceDate FROM events WHERE kind='Confirmed cancellation' ORDER BY at DESC LIMIT 50")

    const gaps = this.all<{ id: number; start: number; end: number | null; reason: string; scope: string }>(
      'SELECT id, start, end, reason, scope FROM gaps ORDER BY start DESC')

    timing.mark('dateStatsCancellationsAndGaps')
    const runsByLine = this.all<{ line: string; runs: number; firstObserved: number; lastObserved: number }>(
      'SELECT line, count(*) AS runs, MIN(first_seen) AS firstObserved, MAX(last_seen) AS lastObserved FROM train_runs GROUP BY line')
    // Count once per run before joining, then reuse these counts for sample sizes.
    const positionCounts = this.all<{ runId: number; line: string | null; n: number }>(`
      SELECT p.runId, r.line, p.n
      FROM (SELECT run_id AS runId, count(*) AS n FROM positions GROUP BY run_id) p
      LEFT JOIN train_runs r ON r.id = p.runId ORDER BY p.runId
    `)
    const positionsByLine = new Map<string, number>()
    for (const row of positionCounts) {
      if (row.line !== null) positionsByLine.set(row.line, (positionsByLine.get(row.line) ?? 0) + row.n)
    }
    const departuresByLine = new Map<string, number>()
    const departuresByState = new Map<string, number>()
    for (const row of this.all<{ line: string; state: string; n: number }>(
      'SELECT line, state, count(*) AS n FROM departures GROUP BY line, state ORDER BY line, state')) {
      departuresByLine.set(row.line, (departuresByLine.get(row.line) ?? 0) + row.n)
      departuresByState.set(row.state, (departuresByState.get(row.state) ?? 0) + row.n)
    }
    const lineStats: { line: string; events: number; runs: number; positions: number; departures: number; firstObserved: number | null; lastObserved: number | null }[] = []
    for (const run of runsByLine) {
      lineStats.push({
        line: run.line, events: eventsByLine.get(run.line) ?? 0, runs: run.runs,
        positions: positionsByLine.get(run.line) ?? 0, departures: departuresByLine.get(run.line) ?? 0,
        firstObserved: run.firstObserved, lastObserved: run.lastObserved,
      })
    }
    for (const [line, events] of eventsByLine) {
      if (!lineStats.some(row => row.line === line)) {
        lineStats.push({ line, events, runs: 0, positions: positionsByLine.get(line) ?? 0, departures: departuresByLine.get(line) ?? 0, firstObserved: null, lastObserved: null })
      }
    }

    timing.mark('railLineStats')
    const routeStats = busArchive.routes.length ? busArchive.routes
      : this.all<{ routeId: string | null; positions: number; vehicles: number; firstObserved: number; lastObserved: number }>(
        'SELECT route_id AS routeId, count(*) AS positions, count(DISTINCT vehicle_id) AS vehicles, MIN(observed_at) AS firstObserved, MAX(observed_at) AS lastObserved FROM bus_positions GROUP BY route_id')

    const departureStates = [...departuresByState].map(([state, n]) => ({ state, n }))
      .sort((a, b) => a.state < b.state ? -1 : a.state > b.state ? 1 : 0)

    timing.mark('routesAndDepartureStates')
    const duplicateCount = (sql: string) => Number(this.one<{ n: number }>(sql)?.n ?? 0)
    const duplicates = {
      positions: duplicateCount('SELECT count(*) AS n FROM (SELECT 1 FROM positions GROUP BY run_id,at,latitude,longitude HAVING count(*)>1)'),
      busPositions: busArchive.duplicates,
      alertEvents: duplicateCount('SELECT count(*) AS n FROM (SELECT 1 FROM events WHERE alert_key IS NOT NULL GROUP BY alert_key HAVING count(*)>1)'),
    }

    timing.mark('duplicateChecks')
    const integrity = { status: this.meta('last_integrity_status') ?? null, fkViolations: this.metaNumber('last_fk_violations') }

    const simulatedRecords = byKind.reduce((count, row) => count + (row.source === 'Simulation' ? row.records : 0), 0)

    let calendarStart: string | null = null
    let calendarEnd: string | null = null
    let withinCalendar = 0
    let outsideCalendar = 0
    try {
      const calendar = JSON.parse(readFileSync(new URL('../../src/data/martaSchedule.json', import.meta.url), 'utf8')).calendar as Record<string, [string, string, number[]]>
      const format = (value: string) => `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`
      const starts = Object.values(calendar).map(([start]) => format(start))
      const ends = Object.values(calendar).map(([, end]) => format(end))
      if (starts.length > 0 && ends.length > 0) {
        calendarStart = [...starts].sort()[0]
        calendarEnd = [...ends].sort().pop() ?? null
        withinCalendar = dateStats.filter(row => {
          const serviceDate = normalizeServiceDate(row.serviceDate)
          return calendarStart !== null && calendarEnd !== null && serviceDate >= calendarStart && serviceDate <= calendarEnd
        }).reduce((sum, row) => sum + row.events, 0)
        outsideCalendar = totals.events - withinCalendar
      }
    } catch (error) { console.error(error) /* No bundled GTFS calendar available to validate attribution against. */ }

    timing.mark('integrityAndCalendar')
    const monitor = this.one<{ lastSuccess: number | null; lastAttempt: number | null; healthy: number | null }>(
      'SELECT last_success AS lastSuccess, last_attempt AS lastAttempt, healthy FROM monitor_state WHERE id=1')
    const alertMonitors = this.all<{ source: string; lastSample: number | null }>('SELECT source, last_sample AS lastSample FROM alert_monitors')
    const newestDeparture = this.one<{ n: number | null }>('SELECT MAX(last_seen) AS n FROM departures')?.n ?? null

    const positionsPerRun = positionCounts.map(row => row.n)
    const departuresPerLine = [...departuresByLine.values()]

    timing.mark('monitorAndRunStats')
    const inputs: CoverageReportInputs = {
      generatedAt,
      lastCollectedAt: this.lastCollectedAt('rail'),
      schemaVersion,
      observationPeriod: { first: period.first, last: period.last },
      dateCount,
      totals,
      eventHourBuckets,
      dateStats: dateStats.map(row => ({ serviceDate: row.serviceDate, events: row.events, firstObserved: row.firstObserved, lastObserved: row.lastObserved })),
      predictionsByDate: predictionsByDate.map(row => ({ serviceDate: row.serviceDate, n: row.n })),
      cancellationsByDate: cancellationsByDate.map(row => ({ serviceDate: row.serviceDate, n: row.n })),
      cancellationRecords,
      gaps: gaps.map(row => ({ id: row.id, start: row.start, end: row.end, reason: row.reason, scope: row.scope })),
      lineStats: lineStats.map(row => ({ line: row.line, events: row.events, runs: row.runs, positions: row.positions, departures: row.departures, firstObserved: row.firstObserved, lastObserved: row.lastObserved })),
      routeStats: routeStats.map(row => ({ routeId: row.routeId, positions: row.positions, vehicles: row.vehicles, firstObserved: row.firstObserved, lastObserved: row.lastObserved })),
      byKind, departureStates, duplicates, integrity, simulatedRecords,
      calendarStart, calendarEnd, withinCalendar, outsideCalendar,
      monitor: monitor ?? null, alertMonitors, newestDeparture,
      eventsPerDay: dateStats.map(row => row.events),
      positionsPerRun,
      departuresPerLine,
    }
    const report = buildCoverageReport(inputs)
    timing.mark('reportAssembly')
    timing.finish({ schemaVersion, serviceDays: dateCount, events: totals.events })
    return report
  }

  private readTrendSchedule({ from, to, line, direction, station }: ReportDateScope): ScheduledInput[] {
    const scheduledConditions = ["s.kind = 'Scheduled'", "s.source <> ?", "s.service_date >= ?", "s.service_date <= ?"]
    const scheduledValues: SQLInputValue[] = ['Simulation', from, to]
    if (line !== null) { scheduledConditions.push('s.line = ?'); scheduledValues.push(line) }
    if (direction !== null) { scheduledConditions.push('s.direction = ?'); scheduledValues.push(direction) }
    if (station !== null) { scheduledConditions.push('s.station = ?'); scheduledValues.push(station) }

    return this.all<ScheduledInput>(`
      SELECT s.id, s.target_at AS targetAt, s.service_date AS serviceDate, s.station, s.line, s.direction,
        s.destination, d.run_id AS runId
      FROM events s${this.scheduledEventIndex({ from, to, line, direction, station })} LEFT JOIN departures d ON d.id = s.departure_id
      WHERE ${scheduledConditions.join(' AND ')} ORDER BY s.service_date, s.target_at, s.id
    `, ...scheduledValues)
  }

  private readTrendDays<Key extends 'scheduled' | 'delays'>(scope: ReportDateScope, key: Key): TrendDay[Key][number][] | undefined {
    if (!scope.from || !scope.to || this.trendDays.size === 0) return undefined
    const now = Date.now()
    const rows: TrendDay[Key][number][] = []
    for (let day = Date.parse(scope.from); day <= Date.parse(scope.to); day += dayMs) {
      const cached = this.trendDays.get(new Date(day).toISOString().slice(0, 10))
      if (!cached || cached.expiresAt <= now) return undefined
      for (const row of cached[key]) {
        if (scope.line !== null && scope.line !== row.line) continue
        if (scope.direction !== null && scope.direction !== row.direction) continue
        if (scope.station !== null && scope.station !== row.station) continue
        rows.push(row)
      }
    }
    return rows
  }

  warmNextTrendDay(now = Date.now()): void {
    const today = historyServiceDate(now)
    const warmDays = Math.min(28, this.settings.retentionDays)
    const earliest = new Date(Date.parse(today) - (warmDays - 1) * dayMs).toISOString().slice(0, 10)
    for (const date of this.trendDays.keys()) {
      if (date < earliest || date > today) this.trendDays.delete(date)
    }
    for (let instant = Date.parse(today); instant >= Date.parse(earliest); instant -= dayMs) {
      const date = new Date(instant).toISOString().slice(0, 10)
      const cached = this.trendDays.get(date)
      if (cached && cached.expiresAt > now) continue
      const timing = historyTiming('warm-trend-day')
      const scope = { from: date, to: date, line: null, direction: null, station: null }
      const facts = this.readSnapshot(() => {
        timing.mark('snapshotBegin')
        const scheduled = this.readTrendSchedule(scope)
        timing.mark('schedule')
        const delays = this.readDelayObservations(scope)
        timing.mark('delayObservations')
        return { scheduled, delays }
      })
      this.trendDays.set(date, { ...facts, expiresAt: Date.now() + (date === today ? 60_000 : 600_000) })
      timing.mark('snapshotEndAndCache')
      timing.finish({ serviceDate: date, scheduled: facts.scheduled.length, delays: facts.delays.length })
      return
    }
  }

  trendReport(params: TrendQuery, loadCoverage = () => this.coverageReport()): TrendReport {
    const generatedAt = Date.now()
    const schemaVersion = Number(this.one<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0)
    const mode = params.mode ?? 'rail'
    const line = params.line ? String(params.line).toUpperCase() : null
    const direction = params.direction ? String(params.direction).toUpperCase() : null
    const station = params.station ?? null
    const newest = this.newestScheduledServiceDate()
    const { currentWindow, previousWindow, anchor } = resolveTrendWindows(params, newest)
    const unionFrom = previousWindow.from
    const unionTo = currentWindow.to
    const atStart = Date.parse(`${unionFrom}T00:00:00Z`) - 2 * dayMs
    const atEnd = Date.parse(`${unionTo}T00:00:00Z`) + 3 * dayMs
    const scheduledScope = { from: unionFrom, to: unionTo, line, direction, station }
    const scheduled = this.readTrendDays(scheduledScope, 'scheduled') ?? this.readTrendSchedule(scheduledScope)

    const cancellationConditions = ["e.kind = 'Confirmed cancellation'", "e.source <> ?", "e.at >= ?", "e.at <= ?"]
    const cancellationValues: SQLInputValue[] = ['Simulation', atStart, atEnd]
    if (line !== null) { cancellationConditions.push('e.line = ?'); cancellationValues.push(line) }
    if (direction !== null) { cancellationConditions.push('e.direction = ?'); cancellationValues.push(direction) }
    if (station !== null) { cancellationConditions.push('e.station = ?'); cancellationValues.push(station) }
    const cancellations = this.all<CancellationInput>(`
      SELECT e.id, e.at, e.service_date AS serviceDate, e.station, e.line, e.direction, e.destination,
        e.target_at AS targetAt, e.run_id AS runId, e.departure_id AS departureId, e.alert_data AS alertData
      FROM events e WHERE ${cancellationConditions.join(' AND ')} ORDER BY e.at ASC, e.id ASC
    `, ...cancellationValues)

    const reinstatementConditions = ["e.kind = 'Prediction received'", "e.source <> ?", "e.target_at IS NOT NULL", "e.service_date >= ?", "e.service_date <= ?"]
    const reinstatementValues: SQLInputValue[] = ['Simulation', unionFrom, unionTo]
    if (line !== null) { reinstatementConditions.push('e.line = ?'); reinstatementValues.push(line) }
    if (direction !== null) { reinstatementConditions.push('e.direction = ?'); reinstatementValues.push(direction) }
    if (station !== null) { reinstatementConditions.push('e.station = ?'); reinstatementValues.push(station) }
    const reinstatementRows = cancellations.length === 0 ? [] : this.all<ReinstatementInput & {
      serviceDate: string; station: string | null; line: string; direction: string; destination: string | null; targetAt: number
    }>(`
      SELECT e.id, e.at, e.kind, e.service_date AS serviceDate, e.station, e.line, e.direction, e.destination,
        e.target_at AS targetAt
      FROM events e WHERE ${reinstatementConditions.join(' AND ')} ORDER BY e.at ASC, e.id ASC
    `, ...reinstatementValues)
    const reinstatements = new Map<string, ReinstatementInput[]>()
    for (const row of reinstatementRows) {
      const key = `${row.line}|${row.direction}|${row.destination ?? ''}|${normalizeServiceDate(row.serviceDate)}|${row.station ?? ''}`
      const entry = reinstatements.get(key)
      if (entry) entry.push({ id: row.id, at: row.at, kind: row.kind })
      else reinstatements.set(key, [{ id: row.id, at: row.at, kind: row.kind }])
    }
    for (const entry of reinstatements.values()) entry.sort((left, right) => left.at - right.at || left.id - right.id)

    const runIds = [...new Set(scheduled.map(row => row.runId).filter((value): value is number => value !== null))]
    const positions: PositionInput[] = []
    for (let index = 0; index < runIds.length; index += 900) {
      const chunk = runIds.slice(index, index + 900)
      positions.push(...this.all<PositionInput>(
        `SELECT run_id AS runId, MAX(at) AS at FROM positions WHERE run_id IN (${chunk.map(() => '?').join(',')}) GROUP BY run_id`,
        ...chunk,
      ))
    }

    interface TrendDelayRow {
      departureId: number | null
      observedAt: number
      serviceDate: string
      line: string
      direction: string
      destination: string
      station: string | null
      scheduledAt: number | null
      at: number
    }
    const delayConditions = ["e.kind = 'Arrival inferred'", "e.source <> ?", "e.service_date >= ?", "e.service_date <= ?"]
    const delayValues: SQLInputValue[] = ['Simulation', unionFrom, unionTo]
    if (line !== null) { delayConditions.push('e.line = ?'); delayValues.push(line) }
    if (direction !== null) { delayConditions.push('e.direction = ?'); delayValues.push(direction) }
    if (station !== null) { delayConditions.push('e.station = ?'); delayValues.push(station) }
    const delayRows = this.all<TrendDelayRow>(`
      SELECT e.departure_id AS departureId, e.target_at AS observedAt, e.service_date AS serviceDate,
        e.line, e.direction, e.destination, e.station,
        (SELECT s.target_at FROM events s WHERE s.departure_id = e.departure_id AND s.kind = 'Scheduled'
          ORDER BY s.id LIMIT 1) AS scheduledAt,
        e.at AS at
      FROM events e WHERE ${delayConditions.join(' AND ')} ORDER BY e.at ASC, e.id ASC
    `, ...delayValues)
    const delayByDeparture = new Map<string, DelayPatternObservation>()
    for (const row of delayRows) {
      if (row.scheduledAt === null) continue
      const key = row.departureId !== null
        ? `dep:${row.departureId}`
        : `${row.serviceDate}|${row.line}|${row.direction}|${row.destination}|${row.station ?? ''}|${row.scheduledAt}`
      const existing = delayByDeparture.get(key)
      if (existing && existing.at >= row.at) continue
      delayByDeparture.set(key, {
        departureId: row.departureId,
        serviceDate: normalizeServiceDate(row.serviceDate),
        line: row.line,
        direction: row.direction,
        destination: row.destination,
        station: row.station,
        delayMinutes: (row.observedAt - row.scheduledAt) / 60_000,
        scheduledAt: row.scheduledAt,
        at: row.at,
      })
    }

    const simulatedRecords = Number(this.one<{ n: number }>(
      `SELECT count(*) AS n FROM events WHERE source='Simulation' AND at BETWEEN ? AND ?`,
      atStart, atEnd,
    )?.n ?? 0)
    const openFeedGaps = Number(this.one<{ n: number }>(
      `SELECT count(*) AS n FROM gaps WHERE scope='feed' AND end IS NULL`,
    )?.n ?? 0)
    const coverage = loadCoverage()
    const currentDelay = this.delayReport({ from: currentWindow.from, to: currentWindow.to, line, direction, station, mode }, true)
    const previousDelay = this.delayReport({ from: previousWindow.from, to: previousWindow.to, line, direction, station, mode }, true)

    return buildTrendReport({
      generatedAt,
      lastCollectedAt: this.lastCollectedAt(mode === 'bus' ? 'bus' : 'rail'),
      schemaVersion,
      query: params,
      currentWindow,
      previousWindow,
      anchor,
      scheduled,
      cancellations,
      reinstatements,
      positions,
      delayObservations: [...delayByDeparture.values()],
      currentDelay,
      previousDelay,
      coverage,
      simulatedRecords,
      openFeedGaps,
    })
  }

  private newestScheduledServiceDate(): string {
    const row = this.one<{ serviceDate: string }>(
      `SELECT service_date AS serviceDate FROM events WHERE kind = 'Scheduled' ORDER BY service_date DESC LIMIT 1`,
    )
    return row ? normalizeServiceDate(row.serviceDate) : historyServiceDate(Date.now())
  }

  private reportServiceDates(params: { from?: string | null; to?: string | null; latestServiceDay?: boolean }) {
    const latest = params.latestServiceDay && !params.from && !params.to ? this.newestScheduledServiceDate() : null
    return { from: params.from ?? latest, to: params.to ?? latest }
  }

  predictionReport(params: {
    latestServiceDay?: boolean
    from?: string | null
    to?: string | null
    line?: string | null
    direction?: string | null
    station?: string | null
    mode?: 'rail' | 'bus' | null
    finalTripsOnly?: boolean
  }): PredictionReport {
    const generatedAt = Date.now()
    const schemaVersion = Number(this.one<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0)
    const mode = params.mode ?? 'rail'
    const line = params.line ? String(params.line).toUpperCase() : null
    const direction = params.direction ? String(params.direction).toUpperCase() : null
    const station = params.station ?? null
    const { from, to } = this.reportServiceDates(params)
    const finalTripsOnly = params.finalTripsOnly ?? false
    const scope: PredictionScope = { mode, line, direction, station, from, to, finalTripsOnly }

    const emptyHorizons: Record<1 | 3 | 5 | 10 | 15 | 30, PredictionAccuracyStats> = {
      1: { sampleSize: 0, meanAbsoluteErrorSeconds: null, medianAbsoluteErrorSeconds: null, rmseSeconds: null, p90AbsoluteErrorSeconds: null, biasSeconds: null },
      3: { sampleSize: 0, meanAbsoluteErrorSeconds: null, medianAbsoluteErrorSeconds: null, rmseSeconds: null, p90AbsoluteErrorSeconds: null, biasSeconds: null },
      5: { sampleSize: 0, meanAbsoluteErrorSeconds: null, medianAbsoluteErrorSeconds: null, rmseSeconds: null, p90AbsoluteErrorSeconds: null, biasSeconds: null },
      10: { sampleSize: 0, meanAbsoluteErrorSeconds: null, medianAbsoluteErrorSeconds: null, rmseSeconds: null, p90AbsoluteErrorSeconds: null, biasSeconds: null },
      15: { sampleSize: 0, meanAbsoluteErrorSeconds: null, medianAbsoluteErrorSeconds: null, rmseSeconds: null, p90AbsoluteErrorSeconds: null, biasSeconds: null },
      30: { sampleSize: 0, meanAbsoluteErrorSeconds: null, medianAbsoluteErrorSeconds: null, rmseSeconds: null, p90AbsoluteErrorSeconds: null, biasSeconds: null },
    }

    const emptyBusReport = (): PredictionReport => ({
      generatedAt, lastCollectedAt: this.lastCollectedAt('bus'), schemaVersion, scope,
      serviceRange: { from, to, days: 0 },
      summary: {
        totalPredictionsAnalyzed: 0,
        totalTripStopEvents: 0,
        accuracyAvailable: false,
        stabilityAvailable: false,
        cancellationIntegrationAvailable: false,
        finalTripIntegrationAvailable: false,
      },
      accuracyByHorizon: [{ label: 'All', horizons: emptyHorizons }],
      accuracyByRoute: [], accuracyByStation: [], accuracyByDirection: [], accuracyByHour: [], accuracyByDayOfWeek: [],
      stabilityByRoute: [], stabilityByStation: [],
      cancellationPredictions: {
        confirmedCancellationsWithPredictions: 0,
        predictionsPersistingAfterCancellation: 0,
        countdownResetsAfterCancellation: 0,
        predictionsReappearingForCancelledTrips: 0,
        reinstatementPredictions: 0,
        meanPersistenceMs: null,
        medianPersistenceMs: null,
      },
      finalTripPredictions: {
        originalFinalDepartures: 0,
        promotedUltimateDepartures: 0,
        finalViableJourneyPredictions: 0,
        instabilityNearDeathGates: 0,
        predictionsPersistingForCancelledUltimateTrips: 0,
        predictionChangesAffectingFinalConnections: 0,
      },
      observationCoverage: { totalServiceDays: 0, daysWithPredictions: 0, daysWithVerifiedObservations: 0, predictionSampleSize: 0, verifiedObservationSampleSize: 0, completeness: 0 },
      warnings: [{ code: 'no-bus-prediction-data', severity: 'info', message: 'No bus prediction data is available; bus schedule and position history has not been collected.' }],
      metricSupport: [],
    })

    if (mode === 'bus') return emptyBusReport()

    const predConditions: string[] = [
      "e.kind IN ('Prediction received','Prediction updated','Delay increased','Delay decreased','Prediction expired','Prediction withdrawn')",
      'e.source <> ?'
    ]
    const predValues: SQLInputValue[] = ['Simulation']
    if (line !== null) { predConditions.push('e.line = ?'); predValues.push(line) }
    if (direction !== null) { predConditions.push('e.direction = ?'); predValues.push(direction) }
    if (station !== null) { predConditions.push('e.station = ?'); predValues.push(station) }
    if (from !== null) { predConditions.push('e.service_date >= ?'); predValues.push(from) }
    if (to !== null) { predConditions.push('e.service_date <= ?'); predValues.push(to) }

    const allPredictions = this.all<PredictionInput>(`
      SELECT e.id, e.at, e.service_date AS serviceDate, e.station, e.line, e.direction, e.destination,
        e.target_at AS targetAt, e.previous_at AS previousAt, e.delay, e.previous_delay AS previousDelay,
        e.run_id AS runId, e.departure_id AS departureId, e.kind, e.certainty, e.source, e.train_id AS trainId
      FROM events e WHERE ${predConditions.join(' AND ')} ORDER BY e.at ASC, e.id ASC
    `, ...predValues)

    const predictions = allPredictions.filter(row => {
      const serviceDate = normalizeServiceDate(row.serviceDate)
      return (from === null || serviceDate >= from) && (to === null || serviceDate <= to)
    })

    const obsConditions: string[] = ["e.kind = 'Arrival inferred'", 'e.source <> ?']
    const obsValues: SQLInputValue[] = ['Simulation']
    if (line !== null) { obsConditions.push('e.line = ?'); obsValues.push(line) }
    if (direction !== null) { obsConditions.push('e.direction = ?'); obsValues.push(direction) }
    if (station !== null) { obsConditions.push('e.station = ?'); obsValues.push(station) }
    if (from !== null) { obsConditions.push('e.service_date >= ?'); obsValues.push(from) }
    if (to !== null) { obsConditions.push('e.service_date <= ?'); obsValues.push(to) }

    const allObservations = this.all<VerifiedObservationInput>(`
      SELECT e.id, e.at, e.service_date AS serviceDate, e.station, e.line, e.direction, e.destination,
        e.target_at AS targetAt, e.departure_id AS departureId, e.run_id AS runId
      FROM events e WHERE ${obsConditions.join(' AND ')} ORDER BY e.at ASC, e.id ASC
    `, ...obsValues)

    const verifiedObservations = allObservations.filter(row => {
      const serviceDate = normalizeServiceDate(row.serviceDate)
      return (from === null || serviceDate >= from) && (to === null || serviceDate <= to)
    })

    const cancelConditions: string[] = ["e.kind = 'Confirmed cancellation'", 'e.source <> ?']
    const cancelValues: SQLInputValue[] = ['Simulation']
    if (line !== null) { cancelConditions.push('e.line = ?'); cancelValues.push(line) }
    if (direction !== null) { cancelConditions.push('e.direction = ?'); cancelValues.push(direction) }
    if (station !== null) { cancelConditions.push('e.station = ?'); cancelValues.push(station) }

    reportDateConditions(cancelConditions, cancelValues, from, to)
    const allCancellations = this.all<CancellationInput>(`
      SELECT e.id, e.at, e.service_date AS serviceDate, e.station, e.line, e.direction, e.destination,
        e.target_at AS targetAt, e.run_id AS runId, e.departure_id AS departureId, e.alert_data AS alertData
      FROM events e WHERE ${cancelConditions.join(' AND ')} ORDER BY e.at ASC, e.id ASC
    `, ...cancelValues)

    const cancellations = allCancellations.filter(row => {
      const serviceDate = normalizeServiceDate(row.serviceDate)
      return (from === null || serviceDate >= from) && (to === null || serviceDate <= to)
    })

    const schedConditions: string[] = ["s.kind = 'Scheduled'", 's.source <> ?']
    const schedValues: SQLInputValue[] = ['Simulation']
    if (from !== null) { schedConditions.push('s.service_date >= ?'); schedValues.push(from) }
    if (to !== null) { schedConditions.push('s.service_date <= ?'); schedValues.push(to) }
    if (line !== null) { schedConditions.push('s.line = ?'); schedValues.push(line) }
    if (direction !== null) { schedConditions.push('s.direction = ?'); schedValues.push(direction) }
    if (station !== null) { schedConditions.push('s.station = ?'); schedValues.push(station) }
    const scheduled = this.all<ScheduledInput>(`
      SELECT s.id, s.target_at AS targetAt, s.service_date AS serviceDate, s.station, s.line, s.direction,
        s.destination, d.run_id AS runId
      FROM events s
      LEFT JOIN departures d ON d.id = s.departure_id
      WHERE ${schedConditions.join(' AND ')} ORDER BY s.service_date, s.target_at, s.id
    `, ...schedValues)

    let missingServiceDays = 0
    if (from !== null && to !== null) {
      const scheduledDates = new Set(scheduled.map(row => row.serviceDate))
      let current = new Date(from + 'T00:00:00Z')
      const end = new Date(to + 'T00:00:00Z')
      while (current <= end) {
        if (!scheduledDates.has(current.toISOString().slice(0, 10))) missingServiceDays++
        current = new Date(current.getTime() + dayMs)
      }
    }

    const reinstatementRows = this.reportReinstatements(cancellations)
    const reinstatements = new Map<string, ReinstatementInput[]>()
    for (const row of reinstatementRows) {
      const key = row.line + '|' + row.direction + '|' + row.destination + '|' + row.serviceDate + '|' + (row.station ?? '')
      const entry = reinstatements.get(key)
      if (entry) entry.push({ id: row.id, at: row.at, kind: row.kind })
      else reinstatements.set(key, [{ id: row.id, at: row.at, kind: row.kind }])
    }
    for (const entry of reinstatements.values()) entry.sort((left, right) => left.at - right.at || left.id - right.id)

    const simulatedRecords = this.reportSimulationCount(from, to, line, direction, station)

    const openFeedGaps = Number(this.one<{ n: number }>('SELECT count(*) AS n FROM gaps WHERE scope=? AND end IS NULL', 'feed')?.n ?? 0)

    const serviceRange = {
      from, to,
      days: from !== null && to !== null
        ? Math.round((new Date(to + 'T00:00:00Z').getTime() - new Date(from + 'T00:00:00Z').getTime()) / dayMs) + 1
        : scheduled.length > 0 ? [...new Set(scheduled.map(row => row.serviceDate))].length : 0,
    }

    return {
      ...buildPredictionReport({
        generatedAt, schemaVersion, scope, serviceRange,
        predictions,
        verifiedObservations,
        cancellations,
        scheduled,
        positions: [],
        reinstatements,
        simulatedRecords,
        openFeedGaps,
        missingServiceDays,
      }),
      lastCollectedAt: this.lastCollectedAt('rail'),
    }
  }

  reliabilityReport(params: {
    latestServiceDay?: boolean
    from?: string | null
    to?: string | null
    line?: string | null
    direction?: string | null
    station?: string | null
    destination?: string | null
    transferStation?: string | null
    incomingRoute?: string | null
    connectingRoute?: string | null
    transferMode?: 'rail-to-rail' | 'rail-to-bus' | 'bus-to-rail' | 'bus-to-bus' | null
    timeOfDay?: string | null
    dayOfWeek?: string | null
    finalConnectionsOnly?: boolean
    evidenceQuality?: 'all' | 'observed' | 'predicted' | 'scheduled'
    mode?: 'rail' | 'bus' | null
  }): import('../../shared/history.ts').ReliabilityReport {
    const generatedAt = Date.now()
    const schemaVersion = Number(this.one<{ user_version: number }>('PRAGMA user_version')?.user_version ?? 0)
    const mode = params.mode ?? 'rail'
    const line = params.line ? String(params.line).toUpperCase() : null
    const direction = params.direction ? String(params.direction).toUpperCase() : null
    const station = params.station ?? null
    const destination = params.destination ?? null
    const transferStation = params.transferStation ?? null
    const incomingRoute = params.incomingRoute ?? null
    const connectingRoute = params.connectingRoute ?? null
    const transferMode = params.transferMode ?? null
    const timeOfDay = params.timeOfDay ?? null
    const dayOfWeek = params.dayOfWeek ?? null
    const finalConnectionsOnly = params.finalConnectionsOnly ?? false
    const evidenceQuality = params.evidenceQuality ?? 'all'
    const { from, to } = this.reportServiceDates(params)
    const scope: ReliabilityScope = { mode, line, direction, station, destination, from, to, transferStation, incomingRoute, connectingRoute, transferMode, timeOfDay, dayOfWeek, finalConnectionsOnly, evidenceQuality }

    const emptyBusReport = (): import('../../shared/history.ts').ReliabilityReport => ({
      generatedAt, lastCollectedAt: this.lastCollectedAt('bus'), schemaVersion, scope,
      serviceRange: { from, to, days: 0 },
      summary: {
        totalConnectionsAnalyzed: 0, scheduledFeasible: 0, predictedFeasible: 0, observedFeasible: 0, observedInfeasible: 0,
        medianScheduledMarginMs: null, medianPredictedMarginMs: null, medianObservedMarginMs: null,
        p10ScheduledMarginMs: null, p10PredictedMarginMs: null, p10ObservedMarginMs: null,
        negativeScheduledMargins: 0, negativePredictedMargins: 0, negativeObservedMargins: 0,
        cancellationRelatedFailures: 0, delayRelatedFailures: 0, finalConnectionVulnerabilities: 0,
        cascadingJourneyFailures: 0, historicalRescues: 0, serviceWindowReductions: 0, observationCoverage: 0,
      },
      connectionsByTransferStation: [], connectionsByIncomingRoute: [], connectionsByConnectingRoute: [],
      connectionsByTransferMode: [], connectionsByHour: [], connectionsByDayOfWeek: [],
      historicalReliability: {
        observedFeasibleCount: 0, observedInfeasibleCount: 0, observedFeasibleRate: null, observedInfeasibleRate: null,
        medianTransferMarginMs: null, p10TransferMarginMs: null,
        cancellationFailureCount: 0, delayFailureCount: 0, finalConnectionVulnerabilityCount: 0,
        sampleSize: 0, observationCoverage: 0, evidenceQuality: 'insufficient',
      },
      cascadingStrandEvents: [], historicalRescues: [], serviceWindowReductions: [],
      riskClassificationCounts: { comfortable: 0, narrow: 0, critical: 0, infeasible: 0, unknown: 0 },
      transferMarginDistribution: [],
      warnings: [{ code: 'no-bus-connection-data', severity: 'info', message: 'No bus connection data is available; bus schedule and position history has not been collected.' }],
      metricSupport: [],
      observationCoverage: { totalServiceDays: 0, daysWithConnections: 0, sampleSize: 0, completeness: 0 },
    })

    if (mode === 'bus') return emptyBusReport()

    const cancelConditions: string[] = ["e.kind = 'Confirmed cancellation'", 'e.source <> ?']
    const cancelValues: SQLInputValue[] = ['Simulation']
    if (line !== null) { cancelConditions.push('e.line = ?'); cancelValues.push(line) }
    if (direction !== null) { cancelConditions.push('e.direction = ?'); cancelValues.push(direction) }
    if (station !== null) { cancelConditions.push('e.station = ?'); cancelValues.push(station) }
    if (destination !== null) { cancelConditions.push('e.destination = ?'); cancelValues.push(destination) }

    reportDateConditions(cancelConditions, cancelValues, from, to)
    const allCancellations = this.all<CancellationInput>(`
      SELECT e.id, e.at, e.service_date AS serviceDate, e.station, e.line, e.direction, e.destination,
        e.target_at AS targetAt, e.run_id AS runId, e.departure_id AS departureId, e.alert_data AS alertData
      FROM events e WHERE ${cancelConditions.join(' AND ')} ORDER BY e.at ASC, e.id ASC
    `, ...cancelValues)

    const cancellations = allCancellations.filter(row => {
      const serviceDate = normalizeServiceDate(row.serviceDate)
      return (from === null || serviceDate >= from) && (to === null || serviceDate <= to)
    })

    const schedConditions: string[] = ["s.kind = 'Scheduled'", 's.source <> ?']
    const schedValues: SQLInputValue[] = ['Simulation']
    if (from !== null) { schedConditions.push('s.service_date >= ?'); schedValues.push(from) }
    if (to !== null) { schedConditions.push('s.service_date <= ?'); schedValues.push(to) }
    if (line !== null) { schedConditions.push('s.line = ?'); schedValues.push(line) }
    if (direction !== null) { schedConditions.push('s.direction = ?'); schedValues.push(direction) }
    if (station !== null) { schedConditions.push('s.station = ?'); schedValues.push(station) }
    if (destination !== null) { schedConditions.push('s.destination = ?'); schedValues.push(destination) }
    const scheduled = this.all<ScheduledInput>(`
      SELECT s.id, s.target_at AS targetAt, s.service_date AS serviceDate, s.station, s.line, s.direction,
        s.destination, d.run_id AS runId,
        (
          SELECT p.delay FROM events p
          WHERE p.departure_id = s.departure_id
            AND p.kind IN ('Prediction received','Prediction updated','Delay increased','Delay decreased')
            AND p.source <> 'Simulation'
          ORDER BY p.at DESC, p.id DESC LIMIT 1
        ) AS predictedDelaySeconds,
        (
          SELECT o.target_at FROM events o
          WHERE o.departure_id = s.departure_id
            AND o.kind = 'Arrival inferred' AND o.source <> 'Simulation'
          ORDER BY o.at DESC, o.id DESC LIMIT 1
        ) AS observedTargetAt
      FROM events s
      LEFT JOIN departures d ON d.id = s.departure_id
      WHERE ${schedConditions.join(' AND ')} ORDER BY s.service_date, s.target_at, s.id
    `, ...schedValues)
    for (const row of scheduled) {
      const r = row as ScheduledInput & { predictedDelaySeconds: number | null; observedTargetAt: number | null }
      if (r.predictedDelaySeconds !== null && r.predictedDelaySeconds !== undefined) {
        row.predictedTargetAt = row.targetAt + Math.round(Number(r.predictedDelaySeconds) * 1000)
      } else {
        row.predictedTargetAt = null
      }
      row.observedTargetAt = r.observedTargetAt ?? null
    }

    let missingServiceDays = 0
    if (from !== null && to !== null) {
      const scheduledDates = new Set(scheduled.map(row => row.serviceDate))
      let current = new Date(from + 'T00:00:00Z')
      const end = new Date(to + 'T00:00:00Z')
      while (current <= end) {
        if (!scheduledDates.has(current.toISOString().slice(0, 10))) missingServiceDays++
        current = new Date(current.getTime() + dayMs)
      }
    }

    const runIds = [...new Set(scheduled.map(row => row.runId).filter((value): value is number => value !== null))]
    const positions = runIds.length > 0 ? this.all<PositionInput>(
      `SELECT run_id AS runId, MAX(at) AS at FROM positions WHERE run_id IN (${runIds.map(() => '?').join(',')}) GROUP BY run_id`,
      ...runIds) : []

    const reinstatementRows = this.reportReinstatements(cancellations)
    const reinstatements = new Map<string, ReinstatementInput[]>()
    for (const row of reinstatementRows) {
      const key = row.line + '|' + row.direction + '|' + row.destination + '|' + row.serviceDate + '|' + (row.station ?? '')
      const entry = reinstatements.get(key)
      if (entry) entry.push({ id: row.id, at: row.at, kind: row.kind })
      else reinstatements.set(key, [{ id: row.id, at: row.at, kind: row.kind }])
    }
    for (const entry of reinstatements.values()) entry.sort((left, right) => left.at - right.at || left.id - right.id)

    const simulatedRecords = this.reportSimulationCount(from, to, line, direction, station, destination)

    const openFeedGaps = Number(this.one<{ n: number }>('SELECT count(*) AS n FROM gaps WHERE scope=? AND end IS NULL', 'feed')?.n ?? 0)

    const serviceRange = {
      from, to,
      days: from !== null && to !== null
        ? Math.round((new Date(to + 'T00:00:00Z').getTime() - new Date(from + 'T00:00:00Z').getTime()) / dayMs) + 1
        : scheduled.length > 0 ? [...new Set(scheduled.map(row => row.serviceDate))].length : 0,
    }

    const promotionsInputs: import('./promotions.ts').PromotionReportInputs = {
      generatedAt, schemaVersion, scope: { mode, line, direction, station, destination, from, to }, serviceRange,
      cancellations, scheduled,
      positions: positions.map(row => ({ runId: row.runId, at: row.at })),
      reinstatements,
      simulatedRecords,
      openFeedGaps,
      missingServiceDays,
    }

    const connections = buildTransferConnections(scheduled, promotionsInputs)
    const cascadingEvents = buildCascadingStrandEvents(connections, scheduled, promotionsInputs)
    const rescues = buildHistoricalRescues(connections, scheduled)
    const serviceWindowReductions = buildServiceWindowReductions(promotionsInputs)

    const reliabilityInputs: ReliabilityReportInputs = {
      generatedAt, schemaVersion, scope, serviceRange,
      connections, cascadingEvents, rescues, serviceWindowReductions,
      simulatedRecords, openFeedGaps, missingServiceDays,
    }

    return {
      ...buildReliabilityReport(reliabilityInputs),
      lastCollectedAt: this.lastCollectedAt('rail'),
    }
  }

  checkpointNow() {
    if (this.settings.path === ':memory:') return
    const result = this.one<{ busy: number }>('PRAGMA wal_checkpoint(PASSIVE)')
    if (!result?.busy) this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    this.setMeta('last_checkpoint_at', String(Date.now()))
  }

  close() {
    try { this.persistentCoverage?.close() }
    finally { this.persistentCoverage = undefined; this.db.close() }
  }
}
