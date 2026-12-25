import { parentPort, workerData } from 'node:worker_threads'
import { HistoryDatabase } from './database.ts'
import type { HistoryFilter } from './database.ts'
import type { RailData } from '../../shared/rail.ts'
import type { AlertConflict, AlertSource, RailAlert } from '../../shared/alerts.ts'
import type { LifecycleFilter } from '../../shared/lifecycle.ts'
import type { BusVehicle } from '../../shared/bus.ts'
import type { TrendQuery } from '../../shared/history.ts'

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
  | { kind: 'close' }
  | { kind: 'coverage' }
  | { kind: 'delay'; from?: string | null; to?: string | null; line?: string | null; direction?: string | null; station?: string | null; mode?: 'rail' | 'bus' | null }
  | { kind: 'cancellations'; from?: string | null; to?: string | null; line?: string | null; direction?: string | null; station?: string | null; mode?: 'rail' | 'bus' | null }
  | { kind: 'promotions'; from?: string | null; to?: string | null; line?: string | null; direction?: string | null; station?: string | null; destination?: string | null; mode?: 'rail' | 'bus' | null }
  | { kind: 'predictions'; from?: string | null; to?: string | null; line?: string | null; direction?: string | null; station?: string | null; mode?: 'rail' | 'bus' | null; finalTripsOnly?: boolean }
  | { kind: 'reliability'; from?: string | null; to?: string | null; line?: string | null; direction?: string | null; station?: string | null; destination?: string | null; transferStation?: string | null; incomingRoute?: string | null; connectingRoute?: string | null; transferMode?: 'rail-to-rail' | 'rail-to-bus' | 'bus-to-rail' | 'bus-to-bus' | null; timeOfDay?: string | null; dayOfWeek?: string | null; finalConnectionsOnly?: boolean; evidenceQuality?: 'all' | 'observed' | 'predicted' | 'scheduled'; mode?: 'rail' | 'bus' | null }
  | { kind: 'trends'; query: TrendQuery }

const database = new HistoryDatabase(workerData)
database.start(Date.now())
parentPort?.on('message', ({ id, command }: { id?: number; command: HistoryCommand }) => {
  const started = Date.now()
  try {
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
      case 'coverage': result = database.coverageReport(); break
      case 'delay': result = database.delayReport(command); break
      case 'cancellations': result = database.cancellationReport(command); break
      case 'promotions': result = database.promotionReport(command); break
      case 'predictions': result = database.predictionReport(command); break
      case 'reliability': result = database.reliabilityReport(command); break
      case 'trends': result = database.trendReport(command.query); break
      case 'close': {
        try { database.checkpointNow() } catch (error) { console.error(error); void 0 }
        database.close()
        break
      }
    }
    if (id !== undefined) parentPort?.postMessage({ id, result })
    const elapsed = Date.now() - started
    if (elapsed > 1000) console.warn(`Worker command ${command.kind} took ${elapsed}ms`)
  } catch (error) { console.error(error)
    parentPort?.postMessage({ id, failed: true })
  }
})
