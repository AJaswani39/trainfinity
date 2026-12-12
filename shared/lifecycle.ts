import type { AlertSource, RailAlert } from './alerts.ts'

export const lifecycleStatuses = ['active', 'upcoming', 'expired', 'withdrawn'] as const
export type LifecycleStatus = (typeof lifecycleStatuses)[number]
export type LifecycleEventKind = 'Observed' | 'Modified' | 'Extended' | 'Expired' | 'Withdrawn' | 'Duplicate linked' | 'Renewal linked' | 'Reappeared'

export interface LifecycleEvent {
  id: number
  alertRecordId: number
  at: number
  kind: LifecycleEventKind
  relatedRecordId: number | null
  alert: RailAlert
}

export interface LifecycleNotice {
  id: number
  alert: RailAlert
  status: LifecycleStatus
  firstSeen: number
  lastSeen: number
}

export interface LifecycleIncident {
  id: number
  firstSeen: number
  lastSeen: number
  status: LifecycleStatus
  lines: string[]
  modifications: number
  extensions: number
  renewals: number
  duplicates: number
  notices: LifecycleNotice[]
  noticeCount: number
}

export interface LifecycleFilter {
  line?: string
  status?: LifecycleStatus
  minimumDuration?: number
  offset?: number
}

export interface LifecyclePage {
  incidents: LifecycleIncident[]
  next: number | null
  gaps: { source: AlertSource; start: number; end: number | null }[]
}
