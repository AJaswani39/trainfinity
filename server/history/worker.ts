import { parentPort, workerData } from 'node:worker_threads'
import { HistoryDatabase } from './database.ts'
import type { HistoryFilter } from './database.ts'
import type { RailData } from '../../shared/rail.ts'
import type { AlertConflict, AlertSource, RailAlert } from '../../shared/alerts.ts'
import type { LifecycleFilter } from '../../shared/lifecycle.ts'
import type { BusHistoryUpdate, BusVehicle } from '../../shared/bus.ts'
import { BusHistory } from './busHistory.ts'
import { BusReportArchive } from './busReports.ts'
import { BusTrendArchive } from './busTrend.ts'
import type { TrendQuery } from '../../shared/history.ts'
import type { HistoryStartupProgress } from './startup.ts'

export type HistoryCommand =
  | { kind: 'success'; at: number; data: RailData }
  | { kind: 'failure'; at: number }
  | { kind: 'alerts'; at: number; sources: Partial<Record<AlertSource, RailAlert[] | null>> }
  | { kind: 'alert-conflicts'; at: number; conflicts: AlertConflict[] }
  | { kind: 'history'; filter: HistoryFilter; limit: number; ascending?: boolean }
  | { kind: 'path'; trainId: string; runId?: number; before?: number }
  | { kind: 'stats' }
  | { kind: 'storage'; fresh?: boolean }
  | { kind: 'alert-lifecycle'; filter: LifecycleFilter }
  | { kind: 'alert-timeline'; incident: number; before?: number }
  | { kind: 'bus-positions'; at: number; vehicles: BusVehicle[] }
  | { kind: 'bus-sample'; at: number; vehicles: BusVehicle[]; updates: BusHistoryUpdate[] }
  | { kind: 'close' }
  | { kind: 'coverage' }
  | { kind: 'rail-cancellation-summary' }
  | { kind: 'delay'; latestServiceDay?: boolean; from?: string | null; to?: string | null; line?: string | null; direction?: string | null; station?: string | null; mode?: 'rail' | 'bus' | null }
  | { kind: 'cancellations'; latestServiceDay?: boolean; from?: string | null; to?: string | null; line?: string | null; direction?: string | null; station?: string | null; mode?: 'rail' | 'bus' | null }
  | { kind: 'promotions'; latestServiceDay?: boolean; from?: string | null; to?: string | null; line?: string | null; direction?: string | null; station?: string | null; destination?: string | null; mode?: 'rail' | 'bus' | null }
  | { kind: 'predictions'; latestServiceDay?: boolean; from?: string | null; to?: string | null; line?: string | null; direction?: string | null; station?: string | null; mode?: 'rail' | 'bus' | null; finalTripsOnly?: boolean }
  | { kind: 'reliability'; latestServiceDay?: boolean; from?: string | null; to?: string | null; line?: string | null; direction?: string | null; station?: string | null; destination?: string | null; transferStation?: string | null; incomingRoute?: string | null; connectingRoute?: string | null; transferMode?: 'rail-to-rail' | 'rail-to-bus' | 'bus-to-rail' | 'bus-to-bus' | null; timeOfDay?: string | null; dayOfWeek?: string | null; finalConnectionsOnly?: boolean; evidenceQuality?: 'all' | 'observed' | 'predicted' | 'scheduled'; mode?: 'rail' | 'bus' | null }
  | { kind: 'trends'; query: TrendQuery }
  | { kind: 'warm-trend-day' }

const readOnly = workerData.readOnly === true
parentPort?.postMessage({ activeCommand: 'startup' })
const startupProgress = (startup: HistoryStartupProgress) => parentPort?.postMessage({ startup })
startupProgress({ phase: 'opening', state: 'started' })
const database = new HistoryDatabase(workerData, readOnly, startupProgress)
let busHistory: BusHistory | undefined
let busReports: BusReportArchive | undefined
let busTrends: BusTrendArchive | undefined
let recentCoverage: { report: ReturnType<HistoryDatabase['coverageReport']>; expiresAt: number } | undefined

function loadCoverage() {
  if (recentCoverage && recentCoverage.expiresAt > Date.now()) return recentCoverage.report
  const report = database.coverageReport()
  if (readOnly) recentCoverage = { report, expiresAt: Date.now() + workerData.reportCacheTtl }
  return report
}

if (!readOnly) {
  const started = Date.now()
  startupProgress({ phase: 'monitor', state: 'started' })
  database.start(started)
  startupProgress({ phase: 'monitor', state: 'completed', elapsedMs: Date.now() - started })
}
parentPort?.postMessage({ ready: true })
parentPort?.postMessage({ activeCommand: null })
parentPort?.on('message', ({ id, command, enqueuedAt, deadline }: {
  id?: number; command: HistoryCommand; enqueuedAt?: number; deadline?: number
}) => {
  const started = Date.now()
  const queueMs = enqueuedAt === undefined ? 0 : started - enqueuedAt
  if (deadline !== undefined && started >= deadline) {
    console.warn('[history] job expired in queue', {
      at: new Date().toISOString(), id, command, queueMs, deadline,
    })
    parentPort?.postMessage({ id, failed: true })
    return
  }
  parentPort?.postMessage({ activeCommand: command.kind })
  try {
    const run = () => runCommand(command)
    const result = readOnly && command.kind !== 'close' && command.kind !== 'warm-trend-day'
      ? database.readSnapshot(run) : run()
    if (id !== undefined) parentPort?.postMessage({ id, result })
  } catch (error) {
    console.error('[history] job failed', {
      at: new Date().toISOString(), id, command, readOnly, queueMs,
      runMs: Date.now() - started, error,
    })
    parentPort?.postMessage({ id, failed: true })
  } finally {
    parentPort?.postMessage({ activeCommand: null })
    const elapsed = Date.now() - started
    if (queueMs > 1000 || elapsed > 1000) {
      console.warn('[history] slow job', {
        at: new Date().toISOString(), id, command, readOnly, queueMs, runMs: elapsed,
      })
    }
  }
})

function getBusReports() {
  busReports ??= new BusReportArchive(workerData.path === ':memory:' ? ':memory:' : workerData.path + '.bus.sqlite')
  return busReports
}

function runCommand(command: HistoryCommand): unknown {
  let result: unknown
  switch (command.kind) {
    case 'success': database.success(command.at, command.data); break
    case 'failure': database.failure(command.at); break
    case 'alerts': database.recordAlerts(command.at, command.sources); break
    case 'alert-conflicts': database.recordAlertConflicts(command.at, command.conflicts); break
    case 'history': result = database.history(command.filter, command.limit, command.ascending); break
    case 'path': result = database.trainPath(command.trainId, command.runId, command.before); break
    case 'stats': result = database.stats(); break
    case 'storage': result = database.storageReport(command.fresh); break
    case 'alert-lifecycle': result = database.alertLifecycle(command.filter); break
    case 'alert-timeline': result = database.alertTimeline(command.incident, command.before); break
    case 'bus-positions': database.recordBusPositions(command.at, command.vehicles); break
    case 'bus-sample': {
      if (readOnly) throw new Error('Bus samples require the history writer')
      busHistory ??= new BusHistory(workerData.path === ':memory:' ? ':memory:' : workerData.path + '.bus.sqlite', workerData.retentionDays)
      busHistory.record(command.at, command.vehicles, command.updates)
      break
    }
    case 'coverage': result = loadCoverage(); break
    case 'delay': result = command.mode === 'bus' ? getBusReports().delay(command) : database.delayReport(command); break
    case 'rail-cancellation-summary': result = database.railCancellationSummary(); break
    case 'cancellations': result = command.mode === 'bus' ? getBusReports().cancellations(command) : database.cancellationReport(command); break
    case 'promotions': result = command.mode === 'bus' ? getBusReports().promotions(command) : database.promotionReport(command); break
    case 'predictions': result = command.mode === 'bus' ? getBusReports().prediction(command) : database.predictionReport(command); break
    case 'reliability': result = command.mode === 'bus' ? getBusReports().reliability(command) : database.reliabilityReport(command); break
    case 'trends':
      if (command.query.mode === 'bus') {
        busTrends ??= new BusTrendArchive(workerData.path + '.bus.sqlite')
        result = busTrends.report(command.query)
      } else result = database.trendReport(command.query, loadCoverage)
      break
    case 'warm-trend-day': if (readOnly) database.warmNextTrendDay(); break
    case 'close': {
      if (!readOnly) {
        try { database.checkpointNow() } catch (error) { console.error(error); void 0 }
      }
      busHistory?.close()
      database.close()
      break
    }
  }
  return result
}
