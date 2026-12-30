import { cancellationDepartureKey } from './cancellations.ts'
import type { PromotionRecord, PromotionGroup, PromotionSequence, DeathGateReversalRecord, CascadingFailureRecord, PromotionReport, PromotionScope, DataQualityWarning, MetricSupport } from '../../shared/history.ts'
import { normalizeServiceDate } from './coverage.ts'
import { atlantaHour } from '../../shared/atlantaTime.ts'
import type { CancellationInput, ScheduledInput, PositionInput, ReinstatementInput } from './cancellations.ts'

export interface PromotionReportInputs {
  generatedAt: number
  schemaVersion: number
  scope: PromotionScope
  serviceRange: { from: string | null; to: string | null; days: number }
  cancellations: CancellationInput[]
  scheduled: ScheduledInput[]
  positions: PositionInput[]
  reinstatements: Map<string, ReinstatementInput[]>
  simulatedRecords: number
  openFeedGaps: number
  missingServiceDays: number
}

interface FinalTripInfo {
  serviceDate: string
  line: string
  direction: string
  destination: string
  station: string | null
  originalFinalDeparture: number
  revisedFinalDeparture: number
  cancellationCount: number
  shortTurn: boolean
  alertIds: number[]
  alertData: string[]
}

function dayOfWeekLabel(serviceDate: string): string {
  const index = new Date(serviceDate + 'T00:00:00Z').getUTCDay()
  return ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][index]
}

function hourLabel(at: number): string {
  return String(atlantaHour(at)).padStart(2, '0') + ':00'
}

function buildGroup(label: string, records: PromotionRecord[]): PromotionGroup {
  const routeLevel = records.filter(r => r.level === 'route').length
  const stationLevel = records.filter(r => r.level === 'station').length
  const destinationLevel = records.filter(r => r.level === 'destination').length
  const journeyLevel = records.filter(r => r.level === 'journey').length
  const chained = records.filter(r => r.cancellationCount > 1).length
  const retroactiveDeathGates = records.filter(r => r.retroactiveDeathGate).length
  const cascadingTransferFailures = records.filter(r => r.cascadingTransferFailure).length
  const deathGateReversals = records.filter(r => r.deathGateReversal).length

  const reductions = records
    .map(r => -r.departureDeadlineChangeMs)
    .filter(ms => ms > 0)
    .sort((a, b) => a - b)

  const medianServiceWindowReductionMs = reductions.length
    ? reductions.length % 2 === 1
      ? reductions[Math.floor(reductions.length / 2)]
      : (reductions[reductions.length / 2 - 1] + reductions[reductions.length / 2]) / 2
    : null

  const maxServiceWindowReductionMs = reductions.length ? reductions[reductions.length - 1] : null

  return {
    label,
    promotions: records.length,
    routeLevel,
    stationLevel,
    destinationLevel,
    journeyLevel,
    chained,
    retroactiveDeathGates,
    cascadingTransferFailures,
    deathGateReversals,
    medianServiceWindowReductionMs,
    maxServiceWindowReductionMs,
  }
}

function groupByLabel(records: PromotionRecord[], labelOf: (record: PromotionRecord) => string): PromotionGroup[] {
  const map = new Map<string, PromotionRecord[]>()
  for (const record of records) {
    const group = map.get(labelOf(record))
    if (group) group.push(record)
    else map.set(labelOf(record), [record])
  }
  return [...map.entries()].map(([label, group]) => buildGroup(label, group))
    .sort((left, right) => left.label.localeCompare(right.label))
}

function median(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function findFinalTrips(scheduled: ScheduledInput[]): Map<string, FinalTripInfo> {
  const byGroup = new Map<string, ScheduledInput[]>()

  for (const row of scheduled) {
    if (row.station === null) continue
    const key = row.line + '|' + row.direction + '|' + row.destination + '|' + row.serviceDate + '|' + (row.station ?? '')
    const group = byGroup.get(key)
    if (group) group.push(row)
    else byGroup.set(key, [row])
  }

  const finalTrips = new Map<string, FinalTripInfo>()

  for (const [key, group] of byGroup) {
    group.sort((left, right) => left.targetAt - right.targetAt || left.id - right.id)
    const last = group[group.length - 1]
    const parts = key.split('|')
    finalTrips.set(key, {
      serviceDate: parts[3],
      line: parts[0],
      direction: parts[1],
      destination: parts[2],
      station: parts[4] || null,
      originalFinalDeparture: last.targetAt,
      revisedFinalDeparture: last.targetAt,
      cancellationCount: 0,
      shortTurn: false,
      alertIds: [],
      alertData: [],
    })
  }

  return finalTrips
}

function applyCancellations(
  finalTrips: Map<string, FinalTripInfo>,
  cancellations: CancellationInput[],
  positions: PositionInput[],
  scheduled: ScheduledInput[]
): void {
  const runMaxPosition = new Map<number, number>()
  for (const row of positions) {
    const current = runMaxPosition.get(row.runId)
    if (current === undefined || current < row.at) runMaxPosition.set(row.runId, row.at)
  }

  const scheduledByRun = new Map<number, number[]>()
  for (const row of scheduled) {
    if (row.runId === null) continue
    const arr = scheduledByRun.get(row.runId)
    if (arr) arr.push(row.targetAt)
    else scheduledByRun.set(row.runId, [row.targetAt])
  }
  for (const arr of scheduledByRun.values()) arr.sort((a, b) => a - b)

  const countedDepartures = new Set<string>()
  for (const cancellation of cancellations) {
    const serviceDate = normalizeServiceDate(cancellation.serviceDate)
    const key = cancellation.line + '|' + cancellation.direction + '|' + cancellation.destination + '|' + serviceDate + '|' + (cancellation.station ?? '')
    const finalTrip = finalTrips.get(key)
    if (!finalTrip) continue

    const scheduledDeparture = cancellation.targetAt
    if (scheduledDeparture === null) continue
    if (scheduledDeparture > finalTrip.originalFinalDeparture) continue

    const departureKey = cancellationDepartureKey(cancellation)
    if (!countedDepartures.has(departureKey)) {
      finalTrip.cancellationCount++
      countedDepartures.add(departureKey)
    }
    finalTrip.alertIds.push(cancellation.id)
    if (cancellation.alertData) finalTrip.alertData.push(cancellation.alertData)

    const isFinalTrip = finalTrip.originalFinalDeparture === scheduledDeparture
    if (isFinalTrip) {
      let newFinal = scheduledDeparture
      for (const row of scheduled) {
        if (row.line !== cancellation.line || row.direction !== cancellation.direction ||
            row.destination !== cancellation.destination || row.serviceDate !== serviceDate ||
            row.station !== cancellation.station) continue
        if (row.targetAt < scheduledDeparture) {
          newFinal = Math.max(newFinal, row.targetAt)
        }
      }
      if (cancellation.runId !== null) {
        const maxPos = runMaxPosition.get(cancellation.runId)
        if (maxPos !== undefined && maxPos > scheduledDeparture) {
          finalTrip.shortTurn = true
        } else {
          const laterScheduled = scheduledByRun.get(cancellation.runId)?.some(t => t > scheduledDeparture)
          if (laterScheduled) finalTrip.shortTurn = true
        }
      }
      const earlierTrip = scheduled
        .filter(r => r.line === cancellation.line && r.direction === cancellation.direction &&
                     r.destination === cancellation.destination && r.serviceDate === serviceDate &&
                     r.station === cancellation.station && r.targetAt < scheduledDeparture)
        .sort((a, b) => b.targetAt - a.targetAt)[0]
      if (earlierTrip) {
        finalTrip.revisedFinalDeparture = earlierTrip.targetAt
      }
    }
  }
}

function checkRetroactiveDeathGate(
  finalTrip: FinalTripInfo,
  reinstatements: Map<string, ReinstatementInput[]>
): { retroactive: boolean; reversal: DeathGateReversalRecord | null } {
  if (finalTrip.cancellationCount === 0) return { retroactive: false, reversal: null }

  const key = finalTrip.line + '|' + finalTrip.direction + '|' + finalTrip.destination + '|' + finalTrip.serviceDate + '|' + (finalTrip.station ?? '')
  const evidence = reinstatements.get(key) ?? []

  const postCancellationEvidence = evidence.filter(e => e.at > (finalTrip.alertIds[0] ?? 0))
  if (postCancellationEvidence.length === 0) return { retroactive: false, reversal: null }

  const latestEvidence = postCancellationEvidence[postCancellationEvidence.length - 1]
  if (latestEvidence.at <= finalTrip.originalFinalDeparture) return { retroactive: false, reversal: null }

  const reversal: DeathGateReversalRecord = {
    promotionId: finalTrip.alertIds[0],
    at: finalTrip.alertIds[0],
    reversedAt: latestEvidence.at,
    serviceDate: finalTrip.serviceDate,
    line: finalTrip.line,
    direction: finalTrip.direction,
    destination: finalTrip.destination,
    station: finalTrip.station,
    originalDeadline: finalTrip.originalFinalDeparture,
    promotedDeadline: finalTrip.revisedFinalDeparture,
    restoredDeadline: finalTrip.originalFinalDeparture,
    evidence: postCancellationEvidence.map(e => ({ kind: e.kind, at: e.at, id: e.id })),
  }

  return { retroactive: true, reversal }
}

function detectCascadingFailures(
  finalTrips: Map<string, FinalTripInfo>,
  scheduled: ScheduledInput[]
): CascadingFailureRecord[] {
  const failures: CascadingFailureRecord[] = []

  for (const finalTrip of finalTrips.values()) {
    if (finalTrip.cancellationCount === 0) continue
    if (finalTrip.station === null) continue

    const connectingTrips = scheduled.filter(s =>
      s.line !== finalTrip.line &&
      s.station === finalTrip.station &&
      s.serviceDate === finalTrip.serviceDate &&
      s.targetAt > finalTrip.revisedFinalDeparture
    )

    for (const conn of connectingTrips) {
      const connKey = conn.line + '|' + conn.direction + '|' + conn.destination + '|' + conn.serviceDate + '|' + (conn.station ?? '')
      const connFinal = finalTrips.get(connKey)
      if (connFinal && connFinal.cancellationCount > 0) {
        failures.push({
          promotionId: finalTrip.alertIds[0],
          at: finalTrip.alertIds[0],
          serviceDate: finalTrip.serviceDate,
          originLine: finalTrip.line,
          originDirection: finalTrip.direction,
          originStation: finalTrip.station!,
          destinationLine: conn.line,
          destinationDirection: conn.direction,
          destinationStation: conn.station!,
          failedConnection: finalTrip.station!,
          mode: finalTrip.line === conn.line ? 'rail-to-rail' :
            (finalTrip.line.startsWith('bus') || conn.line.startsWith('bus') ? 'rail-to-bus' : 'rail-to-rail'),
        })
      }
    }
  }

  return failures
}

function determinePromotionLevel(finalTrip: FinalTripInfo, allFinalTrips: Map<string, FinalTripInfo>): PromotionRecord['level'] {
  const sameRoute = [...allFinalTrips.values()].filter(t =>
    t.line === finalTrip.line &&
    t.direction === finalTrip.direction &&
    t.serviceDate === finalTrip.serviceDate
  )

  const sameDestination = sameRoute.filter(t => t.destination === finalTrip.destination)
  const sameStation = sameDestination.filter(t => t.station === finalTrip.station)

  if (sameStation.length === 1) return 'station'
  if (sameDestination.length === sameRoute.length) return 'destination'
  if (sameRoute.length === 1) return 'route'
  return 'journey'
}

function dedupePromotions(records: PromotionRecord[]): PromotionRecord[] {
  const seen = new Map<string, PromotionRecord>()
  for (const record of records) {
    const key = [
      record.line, record.direction, record.destination, record.serviceDate,
      record.station ?? '', record.originalScheduledDeparture, record.revisedFinalDeparture
    ].join('|')
    const existing = seen.get(key)
    if (!existing || record.at < existing.at) {
      seen.set(key, record)
    } else {
      existing.duplicates++
    }
  }
  return [...seen.values()]
}

function buildSequences(records: PromotionRecord[]): PromotionSequence[] {
  const byGroup = new Map<string, PromotionRecord[]>()

  for (const record of records) {
    if (record.cancellationCount === 0) continue
    const key = record.line + '|' + record.direction + '|' + (record.station ?? '') + '|' + (record.destination ?? '')
    const group = byGroup.get(key)
    if (group) group.push(record)
    else byGroup.set(key, [record])
  }

  const sequences: PromotionSequence[] = []

  for (const [key, group] of byGroup) {
    group.sort((a, b) => a.at - b.at)
    const parts = key.split('|')
    let runStart = 0
    while (runStart < group.length) {
      if (group[runStart].cancellationCount === 0) { runStart++; continue }
      let runEnd = runStart
      while (runEnd + 1 < group.length && group[runEnd + 1].cancellationCount > 0) {
        runEnd++
      }
      if (runEnd > runStart) {
        const run = group.slice(runStart, runEnd + 1)
        const reductions = run.map(r => -r.departureDeadlineChangeMs).filter(ms => ms > 0)
        sequences.push({
          line: parts[0],
          direction: parts[1],
          station: parts[2] || null,
          destination: parts[3] || null,
          from: run[0].at,
          to: run[run.length - 1].at,
          promotions: run.length,
          records: run.map(r => r.id),
          chained: run.some(r => r.cancellationCount > 1),
          maxReductionMs: reductions.length ? Math.max(...reductions) : 0,
        })
      }
      runStart = runEnd + 1
    }
  }

  return sequences.sort((a, b) => a.from - b.from)
}

export function buildPromotionReport(inputs: PromotionReportInputs): PromotionReport {
  const { generatedAt, schemaVersion, scope, serviceRange, cancellations, scheduled, positions, reinstatements, simulatedRecords, openFeedGaps, missingServiceDays } = inputs

  const finalTrips = findFinalTrips(scheduled)
  applyCancellations(finalTrips, cancellations, positions, scheduled)

  const retroactiveResults = new Map<string, { retroactive: boolean; reversal: DeathGateReversalRecord | null }>()
  for (const finalTrip of finalTrips.values()) {
    const key = finalTrip.line + '|' + finalTrip.direction + '|' + finalTrip.destination + '|' + finalTrip.serviceDate + '|' + (finalTrip.station ?? '')
    retroactiveResults.set(key, checkRetroactiveDeathGate(finalTrip, reinstatements))
  }

  const cascadingFailures = detectCascadingFailures(finalTrips, scheduled)

  const records: PromotionRecord[] = []
  let recordId = 1

  for (const finalTrip of finalTrips.values()) {
    if (finalTrip.cancellationCount === 0) continue

    const key = finalTrip.line + '|' + finalTrip.direction + '|' + finalTrip.destination + '|' + finalTrip.serviceDate + '|' + (finalTrip.station ?? '')
    const { retroactive, reversal } = retroactiveResults.get(key) ?? { retroactive: false, reversal: null }
    const level = determinePromotionLevel(finalTrip, finalTrips)
    const isCascading = cascadingFailures.some(f => f.promotionId === finalTrip.alertIds[0])

    const historicalReconstruction = finalTrip.alertIds.length > 0 && finalTrip.alertIds[0] < Date.now() - 24 * 60 * 60 * 1000

    let reason = 'No confirmed schedule change'
    if (finalTrip.shortTurn) reason = 'Short-turn before the affected destination'
    else if (finalTrip.cancellationCount === 1) reason = '1 confirmed cancellation'
    else if (finalTrip.cancellationCount > 1) reason = `${finalTrip.cancellationCount} confirmed consecutive cancellations`

    const record: PromotionRecord = {
      id: recordId++,
      at: finalTrip.alertIds[0] ?? Date.now(),
      alertId: finalTrip.alertIds[0]?.toString() ?? null,
      alertUrl: finalTrip.alertData[0] ? JSON.parse(finalTrip.alertData[0]).url ?? null : null,
      alertTitle: finalTrip.alertData[0] ? JSON.parse(finalTrip.alertData[0]).title ?? null : null,
      serviceDate: finalTrip.serviceDate,
      line: finalTrip.line,
      direction: finalTrip.direction,
      destination: finalTrip.destination,
      station: finalTrip.station,
      level,
      originalScheduledDeparture: finalTrip.originalFinalDeparture,
      revisedFinalDeparture: finalTrip.revisedFinalDeparture,
      departureDeadlineChangeMs: finalTrip.revisedFinalDeparture - finalTrip.originalFinalDeparture,
      cancellationCount: finalTrip.cancellationCount,
      shortTurn: finalTrip.shortTurn,
      retroactiveDeathGate: retroactive,
      cascadingTransferFailure: isCascading,
      deathGateReversal: !!reversal,
      reversedAt: reversal?.reversedAt ?? null,
      duplicates: 0,
      evidenceUrl: finalTrip.alertData[0] ? JSON.parse(finalTrip.alertData[0]).url ?? null : null,
      historicalReconstruction,
      observedInRealTime: !historicalReconstruction,
      promotionReason: reason,
    }
    records.push(record)
  }

  const dedupedRecords = dedupePromotions(records)
  const sequences = buildSequences(dedupedRecords)

  const totalPromotions = dedupedRecords.length
  const routeLevel = dedupedRecords.filter(r => r.level === 'route').length
  const stationLevel = dedupedRecords.filter(r => r.level === 'station').length
  const destinationLevel = dedupedRecords.filter(r => r.level === 'destination').length
  const journeyLevel = dedupedRecords.filter(r => r.level === 'journey').length
  const chainedPromotions = dedupedRecords.filter(r => r.cancellationCount > 1).length
  const retroactiveDeathGates = dedupedRecords.filter(r => r.retroactiveDeathGate).length
  const cascadingTransferFailures = dedupedRecords.filter(r => r.cascadingTransferFailure).length
  const deathGateReversals = dedupedRecords.filter(r => r.deathGateReversal).length
  const historicalReconstructions = dedupedRecords.filter(r => r.historicalReconstruction).length
  const observedInRealTime = dedupedRecords.filter(r => r.observedInRealTime).length

  const allReductions = dedupedRecords
    .map(r => -r.departureDeadlineChangeMs)
    .filter(ms => ms > 0)

  const averageServiceWindowReductionMs = allReductions.length
    ? allReductions.reduce((a, b) => a + b, 0) / allReductions.length
    : null

  const medianServiceWindowReductionMs = median(allReductions)
  const maxServiceWindowReductionMs = allReductions.length ? Math.max(...allReductions) : null

  const scheduledDepartures = scheduled.length
  const daysWithPromotions = new Set(dedupedRecords.map(r => r.serviceDate)).size
  const totalServiceDays = serviceRange.days > 0 ? serviceRange.days : new Set(scheduled.map(s => s.serviceDate)).size
  const positionedRuns = new Set(positions.map(position => position.runId))
  const evidencedDepartures = scheduled.filter(row => row.predictedTargetAt != null || row.observedTargetAt != null
    || row.runId !== null && positionedRuns.has(row.runId))
  const daysWithObservations = new Set([...cancellations, ...evidencedDepartures]
    .map(row => normalizeServiceDate(row.serviceDate))).size
  const sampleSize = cancellations.length + evidencedDepartures.length
  const completeness = totalServiceDays > 0 ? daysWithObservations / totalServiceDays : 0

  const warnings: DataQualityWarning[] = []
  if (scope.mode === 'bus') {
    if (scheduledDepartures === 0) {
      warnings.push({ code: 'no-bus-promotion-data', severity: 'info',
        message: 'No bus scheduled departures match the selected date range and filters; bus promotion analysis not available.' })
    } else if (totalPromotions === 0) {
      warnings.push({ code: 'no-confirmed-bus-promotions', severity: 'info',
        message: 'No confirmed bus Ultimate Promotions are recorded; absence of observations is not treated as a promotion.' })
    }
  } else if (simulatedRecords > 0) {
    warnings.push({ code: 'simulated-records', severity: 'error',
      message: 'Simulated records were found in the history database and must not be used for analytics.' })
  }
  if (simulatedRecords > 0 && scope.mode !== 'bus') {
    warnings.push({ code: 'simulated-records', severity: 'error',
      message: 'Simulated records were found in the history database and must not be used for analytics.' })
  }
  if (scheduledDepartures === 0 && scope.mode !== 'bus') {
    warnings.push({ code: 'no-promotion-data', severity: 'info',
      message: 'No scheduled departures match the selected date range and filters.' })
  } else if (totalPromotions === 0 && scope.mode !== 'bus') {
    warnings.push({ code: 'no-confirmed-promotions', severity: 'info',
      message: 'No confirmed Ultimate Promotions are recorded; absence of observations is not treated as a promotion.' })
  }
  if (openFeedGaps > 0) {
    warnings.push({ code: 'ongoing-backend-gap', severity: 'warning',
      message: `${openFeedGaps} monitoring/backend gap(s) are ongoing; recent promotion coverage may be incomplete.` })
  }
  if (missingServiceDays > 0) {
    warnings.push({ code: 'service-days-missing', severity: 'warning',
      message: `${missingServiceDays} service day(s) in the requested range lack scheduled departures; promotion analysis may be incomplete.` })
  }

  const metricSupport: MetricSupport[] = [
    {
      metric: 'Confirmed Ultimate Promotion counts',
      supported: totalPromotions > 0,
      basis: totalPromotions > 0 ? `${totalPromotions} explicitly confirmed promotion(s) retained, deduplicated across repeated and renewed alerts.` : '',
      limitation: totalPromotions > 0 ? null : 'No confirmed promotions to report.',
    },
    {
      metric: 'Service window reduction statistics',
      supported: allReductions.length > 0,
      basis: allReductions.length > 0 ? `Average reduction: ${Math.round((averageServiceWindowReductionMs ?? 0) / 60000)} min, median: ${Math.round((medianServiceWindowReductionMs ?? 0) / 60000)} min, max: ${Math.round((maxServiceWindowReductionMs ?? 0) / 60000)} min.` : '',
      limitation: allReductions.length > 0 ? null : 'No promotions with service window reduction to analyze.',
    },
    {
      metric: 'Promotion breakdowns by route, station, destination, journey, hour, day of week',
      supported: totalPromotions > 0,
      basis: 'Promotion records carry route, station, destination, scheduled time and service date.',
      limitation: totalPromotions > 0 ? null : 'No confirmed promotions to break down.',
    },
    {
      metric: 'Chained promotion sequences',
      supported: sequences.length > 0,
      basis: sequences.length > 0 ? `${sequences.length} chained promotion sequence(s) identified.` : '',
      limitation: sequences.length > 0 ? null : 'No chained promotion sequences detected.',
    },
    {
      metric: 'Retroactive Death Gates and Death Gate reversals',
      supported: retroactiveDeathGates > 0 || deathGateReversals > 0,
      basis: retroactiveDeathGates > 0 ? `${retroactiveDeathGates} retroactive Death Gate(s) detected.` : (deathGateReversals > 0 ? `${deathGateReversals} Death Gate reversal(s) confirmed.` : ''),
      limitation: (retroactiveDeathGates > 0 || deathGateReversals > 0) ? null : 'No retroactive Death Gates or reversals detected.',
    },
    {
      metric: 'Cascading transfer failures',
      supported: cascadingTransferFailures > 0,
      basis: cascadingTransferFailures > 0 ? `${cascadingTransferFailures} cascading transfer failure(s) identified.` : '',
      limitation: cascadingTransferFailures > 0 ? null : 'No cascading transfer failures detected.',
    },
  ]

  return {
    generatedAt,
    lastCollectedAt: 0,
    schemaVersion,
    scope,
    serviceRange,
    summary: {
      totalPromotions,
      routeLevel,
      stationLevel,
      destinationLevel,
      journeyLevel,
      chainedPromotions,
      retroactiveDeathGates,
      cascadingTransferFailures,
      deathGateReversals,
      historicalReconstructions,
      observedInRealTime,
      averageServiceWindowReductionMs,
      medianServiceWindowReductionMs,
      maxServiceWindowReductionMs,
      scheduledDepartures,
    },
    byRoute: groupByLabel(dedupedRecords, r => r.line).sort((a, b) => a.label.localeCompare(b.label)),
    byStation: groupByLabel(dedupedRecords, r => r.station ?? '—').sort((a, b) => a.label.localeCompare(b.label)),
    byDirection: groupByLabel(dedupedRecords, r => r.direction).sort((a, b) => a.label.localeCompare(b.label)),
    byDestination: groupByLabel(dedupedRecords, r => r.destination).sort((a, b) => a.label.localeCompare(b.label)),
    byHour: groupByLabel(
      dedupedRecords.map(r => ({ ...r, label: hourLabel(r.originalScheduledDeparture) })),
      r => (r as PromotionRecord & { label: string }).label
    ).sort((a, b) => a.label.localeCompare(b.label)),
    byDayOfWeek: groupByLabel(
      dedupedRecords.map(r => ({ ...r, label: dayOfWeekLabel(r.serviceDate) })),
      r => (r as PromotionRecord & { label: string }).label
    ).sort((a, b) => dayOrder.indexOf(a.label) - dayOrder.indexOf(b.label)),
    chainedSequences: sequences,
    retroactiveDeathGates: dedupedRecords.filter(r => r.retroactiveDeathGate),
    cascadingTransferFailures: cascadingFailures,
    deathGateReversals: [...retroactiveResults.values()].filter(v => v.reversal).map(v => v.reversal!) as DeathGateReversalRecord[],
    records: dedupedRecords,
    warnings,
    metricSupport,
    observationCoverage: {
      totalServiceDays,
      daysWithPromotions,
      daysWithObservations,
      sampleSize,
      completeness: Math.round(completeness * 10000) / 10000,
    },
  }
}

const dayOrder = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
