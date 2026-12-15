import type { RailAlert } from './alerts.ts'

export type HistoryKind = 'Scheduled' | 'Prediction received' | 'Prediction updated' | 'Delay increased'
  | 'Delay decreased' | 'Prediction expired' | 'Prediction withdrawn' | 'Train last observed'
  | 'Arrival inferred' | 'Arrival confirmed' | 'Alert observed' | 'Alert modified' | 'Alert withdrawn'
  | 'Confirmed cancellation' | 'Prediction-alert conflict'

export interface HistoryEvent {
  id: number
  departureId: number | null
  runId: number | null
  kind: HistoryKind
  certainty: 'observed' | 'inferred'
  source: 'MARTA' | 'GTFS' | 'Monitor'
  at: number
  targetAt: number | null
  previousAt: number | null
  delay: number | null
  previousDelay: number | null
  station: string | null
  trainId: string | null
  serviceDate: string
  line: string
  direction: string
  destination: string
  firstSeen: number
  lastSeen: number
  alert?: RailAlert
}

export interface HistoryPage {
  events: HistoryEvent[]
  next: number | null
}

export interface StorageTable {
  name: string
  records: number
  oldest: number | null
  newest: number | null
}

export interface StorageEventKind {
  kind: string
  certainty: 'observed' | 'inferred'
  source: string
  records: number
}

export interface StorageReport {
  generatedAt: number
  schemaVersion: number
  databaseBytes: number
  walBytes: number
  shmBytes: number
  totalBytes: number
  pageSize: number
  pageCount: number
  freelistPages: number
  freeBytes: number
  occupiedBytes: number
  budgetBytes: number
  budgetUtilization: number | null
  retentionDays: number
  tables: StorageTable[]
  eventsByKind: StorageEventKind[]
  cancellations: number
  promotionsRecorded: number
  simulatedRecords: number
  duplicates: { positions: number; busPositions: number; alertEvents: number }
  integrity: { status: string | null; checkedAt: number | null; foreignKeyViolations: number | null }
  cleanup: { lastAt: number | null; lastDeleted: number; running: boolean }
  growth: { bytesPerDay: number | null; rowsPerDay: number | null; basedOnDays: number | null; source: 'snapshots' | 'retained-span' | 'insufficient' }
}

export interface HistoryGap {
  start: number
  end: number | null
  reason: string
}

export interface HistoryStats {
  bytes: number
  departures: number
  events: number
  positions: number
  busPositions: number
  runs: number
  retentionDays: number
  since: number | null
  gaps: HistoryGap[]
}

export interface TrainRun {
  id: number
  trainId: string
  serviceDate: string
  line: string
  direction: string
  destination: string
  firstSeen: number
  lastSeen: number
}

export interface TrainPath {
  run: TrainRun
  points: { at: number; latitude: number; longitude: number }[]
  next: number | null
}
