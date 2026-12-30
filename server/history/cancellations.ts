import { alertContentSignature } from './lifecycle.ts'
import type { CancellationGroup, CancellationRecord, CancellationReport, CancellationScope, DataQualityWarning, MetricSupport, ReinstatementRecord, CancellationSequence } from '../../shared/history.ts'
import type { RailAlert } from '../../shared/alerts.ts'
import { atlantaHour } from '../../shared/atlantaTime.ts'
import { normalizeServiceDate } from './coverage.ts'

export interface CancellationInput {
  id: number
  at: number
  serviceDate: string
  station: string | null
  line: string
  direction: string
  destination: string
  targetAt: number | null
  runId: number | null
  departureId: number | null
  alertData: string | null
}

interface ParsedCancellation extends CancellationInput {
  alert: RailAlert | null
  call: { tripId: string; serviceDate: string; station: string; line: string; direction: string; destination: string; kind: string; scheduledArrival: number | null; scheduledDeparture: number } | null
}

export interface ScheduledInput {
  id: number
  targetAt: number
  serviceDate: string
  station: string | null
  line: string
  direction: string
  destination: string
  runId: number | null
  predictedTargetAt?: number | null
  observedTargetAt?: number | null
}

export interface PositionInput {
  runId: number
  at: number
}

export interface ReinstatementInput {
  id: number
  at: number
  kind: string
}

interface CancellationReportInputs {
  generatedAt: number
  schemaVersion: number
  scope: CancellationScope
  serviceRange: { from: string | null; to: string | null; days: number }
  cancellations: CancellationInput[]
  scheduled: ScheduledInput[]
  positions: PositionInput[]
  reinstatements: Map<string, ReinstatementInput[]>
  simulatedRecords: number
  openFeedGaps: number
  missingServiceDays: number
}

function parseAlert(alertData: string | null): RailAlert | null {
  if (!alertData) return null
  try { return JSON.parse(alertData) as RailAlert } catch (error) { console.error(error); return null }
}

function findCall(alert: RailAlert | null, station: string | null, scheduledDeparture: number | null) {
  if (!alert || !station || scheduledDeparture === null) return null
  const exact = alert.calls.find(call => call.kind === 'cancellation' && call.station === station && call.scheduledDeparture === scheduledDeparture)
  if (exact) return exact
  return alert.calls.find(call => call.kind === 'cancellation') ?? null
}

export function isFullTripCancellation(alert: RailAlert | null, call: ParsedCancellation['call']): boolean {
  if (!call || !alert) return false
  if (call.tripId && alert.tripIds.includes(call.tripId)) return true
  return alert.selectors?.some(selector => selector.tripId === call.tripId && selector.serviceDate === call.serviceDate) ?? false
}

export function parseCancellationRows(rows: CancellationInput[]): ParsedCancellation[] {
  return rows.map(row => {
    const alert = parseAlert(row.alertData)
    const call = findCall(alert, row.station, row.targetAt)
    return { ...row, serviceDate: normalizeServiceDate(row.serviceDate), alert, call }
  })
}

export function cancellationDepartureKey(row: Pick<CancellationInput, 'id' | 'serviceDate' | 'station' | 'line' | 'direction' | 'destination' | 'targetAt'>): string {
  // Missing timing does not prove that two notices refer to the same departure.
  return row.targetAt === null ? JSON.stringify(['unmatched', row.id]) : JSON.stringify([
    normalizeServiceDate(row.serviceDate), row.line, row.direction, row.station, row.destination, row.targetAt,
  ])
}

function parsedDepartureKey(row: ParsedCancellation) {
  return cancellationDepartureKey({ ...row, targetAt: row.call?.scheduledDeparture ?? row.targetAt })
}

export function dedupeKey(cancellation: ParsedCancellation): string {
  const alert = cancellation.alert as (RailAlert & { historyNoticeVersion?: number }) | null
  if (!alert) return JSON.stringify(['unidentified-record', cancellation.id])
  const identity = alert.historyNoticeVersion == null ? alertContentSignature(alert)
    : JSON.stringify([alert.source, alert.id, alert.historyNoticeVersion])
  return JSON.stringify([parsedDepartureKey(cancellation), identity, cancellation.call?.tripId ?? null])
}

export function dedupeCancellations(rows: ParsedCancellation[], reinstatements: Map<string, ReinstatementInput[]> = new Map()): { records: ParsedCancellation[]; duplicates: number }[] {
  const groups: ParsedCancellation[][] = []
  const latest = new Map<string, ParsedCancellation[]>()
  for (const row of [...rows].sort((left, right) => left.at - right.at || left.id - right.id)) {
    const key = dedupeKey(row)
    const previous = latest.get(key)
    const target = row.call?.scheduledDeparture ?? row.targetAt
    const evidence = target !== null && row.station !== null
      ? reinstatements.get(groupKey(row.serviceDate, row.station, row.line, row.direction, target)) ?? [] : []
    const crossedReinstatement = previous && evidence.some(item => item.at > previous.at(-1)!.at && item.at <= row.at)
    if (previous && !crossedReinstatement) previous.push(row)
    else {
      const group = [row]
      latest.set(key, group)
      groups.push(group)
    }
  }
  return groups.map(records => ({ records, duplicates: records.length - 1 }))
}

function recordDepartureKey(record: CancellationRecord) {
  return cancellationDepartureKey({ ...record, targetAt: record.scheduledDeparture })
}

export function affectedCancellationRecords(records: CancellationRecord[]) {
  const unique = new Map<string, CancellationRecord>()
  for (const record of [...records].sort((a, b) => a.at - b.at || a.id - b.id)) unique.set(recordDepartureKey(record), record)
  return [...unique.values()]
}

function dayOfWeekLabel(serviceDate: string): string {
  const index = new Date(serviceDate + 'T00:00:00Z').getUTCDay()
  return ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][index]
}

function hourLabel(at: number): string {
  return String(atlantaHour(at)).padStart(2, '0') + ':00'
}

function buildGroup(label: string, notices: CancellationRecord[]): CancellationGroup {
  const records = affectedCancellationRecords(notices)
  return {
    label,
    cancellations: records.length,
    notices: notices.length,
    fullTrip: records.filter(record => record.type === 'full-trip').length,
    partialTrip: records.filter(record => record.type === 'partial-trip').length,
    finalTrip: records.filter(record => record.finalTrip).length,
  }
}

export function groupKey(serviceDate: string, station: string | null, line: string, direction: string, targetAt: number): string {
  return serviceDate + '|' + (station ?? '') + '|' + line + '|' + direction + '|' + targetAt
}

export function buildCancellationReport(inputs: CancellationReportInputs): CancellationReport {
  const { generatedAt, schemaVersion, scope, serviceRange, cancellations, scheduled,
    positions, reinstatements, simulatedRecords, openFeedGaps, missingServiceDays } = inputs

  const parsed = parseCancellationRows(cancellations)
  const deduped = dedupeCancellations(parsed, reinstatements)

  const scheduledByRun = new Map<number, number>()
  for (const row of scheduled) {
    if (row.runId === null) continue
    const current = scheduledByRun.get(row.runId)
    if (current === undefined || current < row.targetAt) scheduledByRun.set(row.runId, row.targetAt)
  }
  const scheduledByDayStation = new Map<string, number>()
  for (const row of scheduled) {
    if (row.station === null) continue
    const key = row.line + '|' + row.direction + '|' + row.station + '|' + row.serviceDate
    const current = scheduledByDayStation.get(key)
    if (current === undefined || current < row.targetAt) scheduledByDayStation.set(key, row.targetAt)
  }
  const runMaxPosition = new Map<number, number>()
  for (const row of positions) {
    const current = runMaxPosition.get(row.runId)
    if (current === undefined || current < row.at) runMaxPosition.set(row.runId, row.at)
  }
  const cancelledRecordByKey = new Map<string, number>()

  const records: CancellationRecord[] = []
  for (const group of deduped) {
    const record = group.records[0]
    const alert = record.alert
    const call = record.call
    const scheduledDeparture = call ? call.scheduledDeparture : record.targetAt
    const scheduledArrival = call ? call.scheduledArrival : null
    const type: CancellationRecord['type'] = isFullTripCancellation(alert, call) ? 'full-trip' : 'partial-trip'
    let shortTurn = false
    if (type === 'partial-trip' && record.runId !== null) {
      const maxPosition = runMaxPosition.get(record.runId ?? 0)
      if (maxPosition !== undefined && maxPosition > (scheduledDeparture ?? 0)) shortTurn = true
      else {
        const later = scheduled.some(row => row.runId === record.runId && row.targetAt !== null && row.targetAt > (scheduledDeparture ?? 0))
        if (later) shortTurn = true
      }
    }
    const finalTrip = scheduledDeparture !== null && record.station !== null
      && scheduledByDayStation.get(record.line + '|' + record.direction + '|' + record.station + '|' + record.serviceDate) === scheduledDeparture
    const cancellationRecord: CancellationRecord = {
      id: record.id, at: record.at,
      alertId: alert?.id ?? null, alertUrl: alert?.url ?? null, alertTitle: alert?.title ?? null,
      alertText: alert?.text ?? null,
      tripId: call?.tripId ?? null,
      serviceDate: record.serviceDate, station: record.station, line: record.line,
      direction: record.direction, destination: record.destination,
      scheduledArrival, scheduledDeparture,
      type,
      shortTurn,
      finalTrip,
      tripSpecific: !!call,
      duplicates: group.duplicates,
      noticeSource: alert?.source ?? null,
      lastObservedAt: group.records.at(-1)!.at,
      observations: group.records.map(row => ({ id: row.id, at: row.at })),
      reinstated: false,
      reinstatedAt: null,
      evidenceUrl: alert?.url ?? null,
    }
    records.push(cancellationRecord)
    if (scheduledDeparture !== null && record.station !== null) {
      cancelledRecordByKey.set(groupKey(record.serviceDate, record.station, record.line, record.direction, scheduledDeparture), cancellationRecord.id)
    }
  }

  const departures = affectedCancellationRecords(records)
  const confirmed = departures.length
  const fullTrip = departures.filter(record => record.type === 'full-trip').length
  const partialTrip = confirmed - fullTrip
  const shortTurnCount = departures.filter(record => record.shortTurn).length
  const finalTripCount = departures.filter(record => record.finalTrip).length
    const scheduledDepartures = scheduled.length
    const rateSupported = scheduledDepartures > 0 && missingServiceDays === 0
    const rate = rateSupported ? confirmed / scheduledDepartures : null

  for (const record of records) {
    const evidence = record.scheduledDeparture !== null && record.station !== null
      ? (reinstatements.get(groupKey(record.serviceDate, record.station, record.line, record.direction, record.scheduledDeparture)) ?? [])
          .filter(item => item.at > record.at)
      : []
    if (evidence.length > 0) {
      record.reinstated = true
      record.reinstatedAt = evidence[0].at
    }
  }

  const sequences = consecutiveSequences(scheduled, cancelledRecordByKey)
  const consecutive = sequences.reduce((sum, sequence) => sum + sequence.trips, 0)

  const warnings: DataQualityWarning[] = []
  if (simulatedRecords > 0) {
    warnings.push({ code: 'simulated-records', severity: 'error',
      message: 'Simulated records were found in the history database and must not be used for analytics.' })
  }
  if (scheduledDepartures === 0) {
    warnings.push({ code: 'no-cancellation-data', severity: 'info',
      message: 'No scheduled departures match the selected date range and filters.' })
  } else if (confirmed === 0) {
    warnings.push({ code: 'no-confirmed-cancellations', severity: 'info',
      message: 'No explicitly confirmed cancellations are recorded; absence of observations is not treated as cancellation.' })
  }
  if (rate === null && scheduledDepartures > 0) {
    warnings.push({ code: 'cancellation-rate-unsupported', severity: 'warning',
      message: missingServiceDays > 0
        ? `${missingServiceDays} service day(s) in the requested range lack scheduled departures; cancellation rate is unsupported.`
        : 'Cancellation rate is unsupported for the selected scope.' })
  }
  if (openFeedGaps > 0) {
    warnings.push({ code: 'ongoing-backend-gap', severity: 'warning',
      message: `${openFeedGaps} monitoring/backend gap(s) are ongoing; recent cancellation coverage may be incomplete.` })
  }

  const byRoute = groupByLabel(records, record => record.line).sort((left, right) => left.label.localeCompare(right.label))
  const byStation = groupByLabel(records, record => record.station ?? '—').sort((left, right) => left.label.localeCompare(right.label))
  const byDirection = groupByLabel(records, record => record.direction).sort((left, right) => left.label.localeCompare(right.label))
  const byHour = records.map(record => ({ ...record, label: hourLabel(record.scheduledDeparture ?? record.at) }))
    .reduce((map, record) => { map.set(record.label, [...(map.get(record.label) ?? []), record]); return map }, new Map<string, CancellationRecord[]>())
  const byHourGroups = [...byHour.entries()].map(([label, group]) => buildGroup(label, group))
    .sort((left, right) => left.label.localeCompare(right.label))
  const byDayMap = records.reduce((map, record) => { map.set(record.serviceDate, [...(map.get(record.serviceDate) ?? []), record]); return map }, new Map<string, CancellationRecord[]>())
  const byDayOfWeek = [...byDayMap.entries()].map(([serviceDate, group]) => buildGroup(dayOfWeekLabel(serviceDate), group))
    .sort((left, right) => dayOrder.indexOf(left.label) - dayOrder.indexOf(right.label))

  const recordsByDeparture = new Map<string, CancellationRecord[]>()
  for (const record of records) {
    const key = recordDepartureKey(record)
    const group = recordsByDeparture.get(key) ?? []
    group.push(record)
    recordsByDeparture.set(key, group)
  }
  const reinstatementRecords: ReinstatementRecord[] = records
    .filter(record => record.reinstated)
    .map(record => {
      const nextCancellation = recordsByDeparture.get(recordDepartureKey(record))!
        .filter(other => other.at > record.reinstatedAt!).reduce((next, other) => Math.min(next, other.at), Infinity)
      const evidence = (reinstatements.get(groupKey(record.serviceDate, record.station ?? '', record.line, record.direction, record.scheduledDeparture!)) ?? []).filter(item => item.at > record.at && item.at < nextCancellation)
      return {
        cancellationId: record.id, at: record.at, reinstatedAt: record.reinstatedAt!,
        serviceDate: record.serviceDate, station: record.station, line: record.line,
        direction: record.direction, destination: record.destination,
        evidence: evidence.map(item => ({ kind: item.kind, at: item.at, id: item.id })),
      }
    })

  const metricSupport: MetricSupport[] = [
    {
      metric: 'Confirmed cancellation counts',
      supported: true,
      basis: `${confirmed.toLocaleString()} affected departure(s) across ${records.length.toLocaleString()} preserved cancellation notice version(s). Only unchanged repeated observations are grouped.`,
      limitation: null,
    },
    {
      metric: 'Cancellation rate',
      supported: rateSupported,
      basis: rateSupported ? `${(rate! * 100).toFixed(2)}% of ${scheduledDepartures.toLocaleString()} scheduled departure(s) were confirmed cancelled.` : '',
      limitation: scheduledDepartures === 0 ? 'No scheduled departures in the selected range; a cancellation rate cannot be calculated.'
        : missingServiceDays > 0 ? 'Missing service days in the requested range; cancellation rate requires complete historical coverage.'
        : null,
    },
    {
      metric: 'Cancellation breakdowns by route, time of day and day of week',
      supported: confirmed > 0,
      basis: 'Cancellation records carry route, station, scheduled time and service date.',
      limitation: confirmed > 0 ? null : 'No confirmed cancellations to break down.',
    },
  ]

  return {
    generatedAt, lastCollectedAt: 0, schemaVersion, scope, serviceRange,
    summary: { confirmed, noticeCount: records.length, fullTrip, partialTrip, shortTurn: shortTurnCount, finalTrip: finalTripCount,
      consecutive, sequences: sequences.length, reinstatements: new Set(records.filter(record => record.reinstated).map(record => JSON.stringify([recordDepartureKey(record), record.reinstatedAt]))).size, rate, rateSupported, scheduledDepartures },
    byRoute, byStation, byDirection, byHour: byHourGroups, byDayOfWeek,
    finalTrips: records.filter(record => record.finalTrip),
    consecutiveSequences: sequences,
    reinstatements: reinstatementRecords,
    records,
    warnings,
    metricSupport,
  }
}

function groupByLabel(records: CancellationRecord[], labelOf: (record: CancellationRecord) => string): CancellationGroup[] {
  const map = new Map<string, CancellationRecord[]>()
  for (const record of records) {
    const group = map.get(labelOf(record))
    if (group) group.push(record)
    else map.set(labelOf(record), [record])
  }
  return [...map.entries()].map(([label, group]) => buildGroup(label, group))
}

function consecutiveSequences(scheduled: ScheduledInput[], cancelledRecordByKey: Map<string, number>): CancellationSequence[] {
  const byGroup = new Map<string, ScheduledInput[]>()
  for (const row of scheduled) {
    if (row.station === null) continue
    const key = row.line + '|' + row.direction + '|' + row.station
    const group = byGroup.get(key)
    if (group) group.push(row)
    else byGroup.set(key, [row])
  }
  const sequences: CancellationSequence[] = []
  for (const group of byGroup.values()) {
    group.sort((left, right) => left.targetAt - right.targetAt || left.id - right.id)
    let runStart = 0
    while (runStart < group.length) {
      const key = groupKey(group[runStart].serviceDate, group[runStart].station, group[runStart].line, group[runStart].direction, group[runStart].targetAt)
      if (!cancelledRecordByKey.has(key)) { runStart++; continue }
      let runEnd = runStart
      while (runEnd + 1 < group.length) {
        const nextKey = groupKey(group[runEnd + 1].serviceDate, group[runEnd + 1].station ?? '', group[runEnd + 1].line, group[runEnd + 1].direction, group[runEnd + 1].targetAt)
        if (!cancelledRecordByKey.has(nextKey)) break
        runEnd++
      }
      if (runEnd - runStart >= 1) {
        const run = group.slice(runStart, runEnd + 1)
        sequences.push({
          line: group[0].line, direction: group[0].direction, station: group[0].station,
          from: run[0].targetAt, to: run[run.length - 1].targetAt,
          trips: run.length, records: run.map(row => cancelledRecordByKey.get(groupKey(row.serviceDate, row.station ?? '', row.line, row.direction, row.targetAt))!).filter(id => id !== undefined),
        })
      }
      runStart = runEnd + 1
    }
  }
  return sequences.sort((left, right) => left.from - right.from)
}

const dayOrder = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
