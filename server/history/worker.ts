import { parentPort, workerData } from 'node:worker_threads'
import { HistoryDatabase } from './database.ts'
import type { HistoryFilter } from './database.ts'
import type { RailData } from '../../shared/rail.ts'

export type HistoryCommand =
  | { kind: 'success'; at: number; data: RailData }
  | { kind: 'failure'; at: number }
  | { kind: 'history'; filter: HistoryFilter; limit: number; ascending?: boolean }
  | { kind: 'path'; trainId: string; runId?: number; before?: number }
  | { kind: 'stats' }

const database = new HistoryDatabase(workerData)
database.start(Date.now())
parentPort?.on('message', ({ id, command }: { id?: number; command: HistoryCommand }) => {
  try {
    let result: unknown
    switch (command.kind) {
      case 'success': database.success(command.at, command.data); break
      case 'failure': database.failure(command.at); break
      case 'history': result = database.history(command.filter, command.limit, command.ascending); break
      case 'path': result = database.trainPath(command.trainId, command.runId, command.before); break
      case 'stats': result = database.stats(); break
    }
    if (id !== undefined) parentPort?.postMessage({ id, result })
  } catch {
    parentPort?.postMessage({ id, failed: true })
  }
})
