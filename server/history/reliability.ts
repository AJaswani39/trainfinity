import { cancellationDepartureKey } from './cancellations.ts'
import type {
  TransferConnection,
  TransferMarginStats,
  HistoricalReliability,
  CascadingStrandEvent,
  HistoricalRescue,
  ServiceWindowReduction,
  ReliabilityScope,
  ReliabilityReport,
  TransferStationGroup,
  TransferRouteGroup,
  TransferModeGroup,
  TransferHourGroup,
  TransferDayGroup,
  MarginDistributionBucket,
  DataQualityWarning,
  MetricSupport,
  TransferMode,
  RiskClassification,
} from '../../shared/history.ts'
import { normalizeServiceDate } from './coverage.ts'
import { atlantaHour } from '../../shared/atlantaTime.ts'
import type { ScheduledInput } from './cancellations.ts'
import { buildPromotionReport, type PromotionReportInputs } from './promotions.ts'

export interface ReliabilityReportInputs {
  generatedAt: number
  schemaVersion: number
  scope: ReliabilityScope
  serviceRange: { from: string | null; to: string | null; days: number }
  connections: TransferConnection[]
  cascadingEvents: CascadingStrandEvent[]
  rescues: HistoricalRescue[]
  serviceWindowReductions: ServiceWindowReduction[]
  simulatedRecords: number
  openFeedGaps: number
  missingServiceDays: number
}

const MARGIN_BUCKETS: { bucket: string; lo: number; hi: number }[] = [
  { bucket: '< -10 min', lo: -Infinity, hi: -10 * 60_000 },
  { bucket: '-10 to -5 min', lo: -10 * 60_000, hi: -5 * 60_000 },
  { bucket: '-5 to 0 min', lo: -5 * 60_000, hi: 0 },
  { bucket: '0 to 2 min', lo: 0, hi: 2 * 60_000 },
  { bucket: '2 to 5 min', lo: 2 * 60_000, hi: 5 * 60_000 },
  { bucket: '5 to 10 min', lo: 5 * 60_000, hi: 10 * 60_000 },
  { bucket: '10 to 20 min', lo: 10 * 60_000, hi: 20 * 60_000 },
  { bucket: '20 to 30 min', lo: 20 * 60_000, hi: 30 * 60_000 },
  { bucket: '> 30 min', lo: 30 * 60_000, hi: Infinity },
]

const RISK_THRESHOLDS = {
  comfortableMs: 10 * 60_000,
  narrowMs: 5 * 60_000,
  criticalMs: 2 * 60_000,
}

function dayOfWeekLabel(serviceDate: string): string {
  const index = new Date(serviceDate + 'T00:00:00Z').getUTCDay()
  return ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][index]
}

function hourLabel(at: number): string {
  return String(atlantaHour(at)).padStart(2, '0') + ':00'
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(Math.max(Math.ceil(p * sorted.length) - 1, 0), sorted.length - 1)
  return sorted[index]
}

export function marginStats(values: number[]): TransferMarginStats {
  const sorted = [...values].sort((a, b) => a - b)
  const count = sorted.length
  if (count === 0) return { sampleSize: 0, medianMs: null, p10Ms: null, p25Ms: null, minMs: null, maxMs: null, negativeCount: 0, negativePercent: null }
  const mid = Math.floor(count / 2)
  const medianMs = count % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
  const negativeCount = sorted.filter(v => v < 0).length
  return {
    sampleSize: count,
    medianMs: Math.round(medianMs),
    p10Ms: percentile(sorted, 0.1),
    p25Ms: percentile(sorted, 0.25),
    minMs: sorted[0],
    maxMs: sorted[count - 1],
    negativeCount,
    negativePercent: count > 0 ? Math.round((negativeCount / count) * 10000) / 100 : null,
  }
}

export function classifyRisk(marginMs: number | null): RiskClassification {
  if (marginMs === null) return 'unknown'
  if (marginMs < 0) return 'infeasible'
  if (marginMs < RISK_THRESHOLDS.criticalMs) return 'critical'
  if (marginMs < RISK_THRESHOLDS.narrowMs) return 'narrow'
  if (marginMs < RISK_THRESHOLDS.comfortableMs) return 'narrow'
  return 'comfortable'
}

export function transferModeOf(incomingMode: 'rail' | 'bus', connectingMode: 'rail' | 'bus'): TransferMode {
  return `${incomingMode}-to-${connectingMode}` as TransferMode
}

export function buildTransferConnections(
  scheduled: ScheduledInput[],
  promotionsInputs: PromotionReportInputs,
  promotionRecords = buildPromotionReport(promotionsInputs).records,
): TransferConnection[] {
  const connections: TransferConnection[] = []
  const scheduledByRun = new Map<number, ScheduledInput[]>()
  for (const s of scheduled) {
    if (s.runId === null) continue
    const arr = scheduledByRun.get(s.runId)
    if (arr) arr.push(s)
    else scheduledByRun.set(s.runId, [s])
  }
  for (const arr of scheduledByRun.values()) {
    arr.sort((a, b) => a.targetAt - b.targetAt)
  }

  const finalTrips = new Map<string, { serviceDate: string; line: string; direction: string; destination: string; station: string | null; originalFinalDeparture: number; revisedFinalDeparture: number; cancellationCount: number; shortTurn: boolean; alertIds: number[] }>()
  for (const s of scheduled) {
    if (s.station === null) continue
    const key = s.line + '|' + s.direction + '|' + s.destination + '|' + s.serviceDate + '|' + (s.station ?? '')
    const existing = finalTrips.get(key)
    if (!existing || s.targetAt > existing.originalFinalDeparture) {
      finalTrips.set(key, {
        serviceDate: s.serviceDate,
        line: s.line,
        direction: s.direction,
        destination: s.destination,
        station: s.station,
        originalFinalDeparture: s.targetAt,
        revisedFinalDeparture: s.targetAt,
        cancellationCount: 0,
        shortTurn: false,
        alertIds: [],
      })
    }
  }

  const countedDepartures = new Set<string>()
  for (const c of promotionsInputs.cancellations) {
    const serviceDate = normalizeServiceDate(c.serviceDate)
    const key = c.line + '|' + c.direction + '|' + c.destination + '|' + serviceDate + '|' + (c.station ?? '')
    const finalTrip = finalTrips.get(key)
    if (!finalTrip) continue
    const scheduledDeparture = c.targetAt
    if (scheduledDeparture === null) continue
    if (scheduledDeparture > finalTrip.originalFinalDeparture) continue
    const departureKey = cancellationDepartureKey(c)
    if (!countedDepartures.has(departureKey)) {
      finalTrip.cancellationCount++
      countedDepartures.add(departureKey)
    }
    finalTrip.alertIds.push(c.id)
    if (finalTrip.originalFinalDeparture === scheduledDeparture) {
      let newFinal = -Infinity
      for (const row of scheduled) {
        if (row.line !== c.line || row.direction !== c.direction || row.destination !== c.destination || row.serviceDate !== serviceDate || row.station !== c.station) continue
        if (row.targetAt < scheduledDeparture && row.targetAt > newFinal) newFinal = row.targetAt
      }
      if (newFinal !== -Infinity) finalTrip.revisedFinalDeparture = newFinal
    }
  }

  // Map promotion records by the same key used for finalTrips (line|direction|destination|serviceDate|station)
  const promotionByTripKey = new Map<string, typeof promotionRecords[0]>()
  for (const r of promotionRecords) {
    const key = r.line + '|' + r.direction + '|' + r.destination + '|' + r.serviceDate + '|' + (r.station ?? '')
    promotionByTripKey.set(key, r)
  }
  const serviceWindowReductions = new Map<number, number>()
  for (const r of promotionRecords) {
    if (r.departureDeadlineChangeMs < 0) serviceWindowReductions.set(r.id, -r.departureDeadlineChangeMs)
  }

  const transferStations = new Set<string>()
  for (const s of scheduled) {
    if (s.station) transferStations.add(s.station)
  }

  let connectionId = 1
  for (const station of transferStations) {
    const stationScheduled = scheduled.filter(s => s.station === station)
    if (stationScheduled.length < 2) continue

    // Group by service date, then sort all trips at this station by time
    const byServiceDate = new Map<string, ScheduledInput[]>()
    for (const s of stationScheduled) {
      const arr = byServiceDate.get(s.serviceDate)
      if (arr) arr.push(s)
      else byServiceDate.set(s.serviceDate, [s])
    }

    for (const [, trips] of byServiceDate) {
      trips.sort((a, b) => a.targetAt - b.targetAt)
      // Pair each incoming trip with later connecting trips on different lines
      for (let i = 0; i < trips.length - 1; i++) {
        const incoming = trips[i]
        for (let j = i + 1; j < trips.length; j++) {
          const connecting = trips[j]
          // Skip same line/direction/destination (not a transfer)
          if (incoming.line === connecting.line && incoming.direction === connecting.direction && incoming.destination === connecting.destination) continue
          if (connecting.targetAt <= incoming.targetAt) continue

          const incomingMode = incoming.line.startsWith('bus') ? 'bus' : 'rail'
          const connectingMode = connecting.line.startsWith('bus') ? 'bus' : 'rail'
          const mode = transferModeOf(incomingMode, connectingMode)

          const requiredTransferTimeMs = 3 * 60_000
          const boardingBufferMs = 2 * 60_000

          const scheduledMarginMs = connecting.targetAt - incoming.targetAt - requiredTransferTimeMs - boardingBufferMs

          const incomingPredicted = incoming.predictedTargetAt ?? null
          const connectingPredicted = connecting.predictedTargetAt ?? null
          const incomingObserved = incoming.observedTargetAt ?? null
          const connectingObserved = connecting.observedTargetAt ?? null

          const predictedMarginMs = (incomingPredicted !== null && connectingPredicted !== null)
            ? connectingPredicted - incomingPredicted - requiredTransferTimeMs - boardingBufferMs
            : null
          const observedMarginMs = (incomingObserved !== null && connectingObserved !== null)
            ? connectingObserved - incomingObserved - requiredTransferTimeMs - boardingBufferMs
            : null

          const scheduledFeasible = scheduledMarginMs >= 0
          const predictedFeasible = predictedMarginMs !== null ? predictedMarginMs >= 0 : null
          const observedFeasible = observedMarginMs !== null ? observedMarginMs >= 0 : null

          const finalTripKey = incoming.line + '|' + incoming.direction + '|' + incoming.destination + '|' + incoming.serviceDate + '|' + incoming.station
          const finalTripInfo = finalTrips.get(finalTripKey)
          const promotionRecord = finalTripInfo ? promotionByTripKey.get(finalTripKey) : null
          const isFinalConnection = finalTripInfo?.originalFinalDeparture === incoming.targetAt
          const ultimatePromotion = finalTripInfo !== undefined && finalTripInfo.revisedFinalDeparture !== finalTripInfo.originalFinalDeparture
          const chainedPromotion = (promotionRecord?.cancellationCount ?? 0) > 1
          const retroactiveDeathGate = promotionRecord?.retroactiveDeathGate ?? false
          const cascadingFailure = promotionRecord?.cascadingTransferFailure ?? false
          const deathGateReversal = promotionRecord?.deathGateReversal ?? false
          const confirmedReinstatement = promotionRecord?.deathGateReversal ?? false
          const serviceWindowReductionMs = (promotionRecord?.departureDeadlineChangeMs ?? 0) < 0
            ? -(promotionRecord?.departureDeadlineChangeMs ?? 0)
            : null

          connections.push({
            id: connectionId++,
            serviceDate: incoming.serviceDate,
            transferStation: station,
            incomingRoute: incoming.line,
            incomingMode,
            incomingDirection: incoming.direction,
            incomingDestination: incoming.destination,
            incomingTripId: null,
            incomingScheduledArrival: incoming.targetAt,
            incomingPredictedArrival: incomingPredicted,
            incomingObservedArrival: incomingObserved,
            connectingRoute: connecting.line,
            connectingMode,
            connectingDirection: connecting.direction,
            connectingDestination: connecting.destination,
            connectingTripId: null,
            connectingScheduledDeparture: connecting.targetAt,
            connectingPredictedDeparture: connectingPredicted,
            connectingObservedDeparture: connectingObserved,
            requiredTransferTimeMs,
            boardingBufferMs,
            scheduledMarginMs,
            predictedMarginMs,
            observedMarginMs,
            scheduledFeasible,
            predictedFeasible,
            observedFeasible,
            finalConnection: isFinalConnection ?? false,
            ultimatePromotion,
            chainedPromotion,
            retroactiveDeathGate,
            cascadingFailure,
            deathGateReversal,
            confirmedReinstatement,
            serviceWindowReductionMs,
            transferMode: mode,
          })
        }
      }
    }
  }

  return connections
}

export function buildCascadingStrandEvents(
  connections: TransferConnection[],
  scheduled: ScheduledInput[],
  promotionsInputs: PromotionReportInputs,
): CascadingStrandEvent[] {
  const events: CascadingStrandEvent[] = []
  let eventId = 1

  const finalTrips = new Map<string, { originalFinalDeparture: number; revisedFinalDeparture: number; cancellationCount: number }>()
  for (const s of scheduled) {
    if (s.station === null) continue
    const key = s.line + '|' + s.direction + '|' + s.destination + '|' + s.serviceDate + '|' + (s.station ?? '')
    const existing = finalTrips.get(key)
    if (!existing || s.targetAt > existing.originalFinalDeparture) {
      finalTrips.set(key, { originalFinalDeparture: s.targetAt, revisedFinalDeparture: s.targetAt, cancellationCount: 0 })
    }
  }

  const countedDepartures = new Set<string>()
  for (const c of promotionsInputs.cancellations) {
    const serviceDate = normalizeServiceDate(c.serviceDate)
    const key = c.line + '|' + c.direction + '|' + c.destination + '|' + serviceDate + '|' + (c.station ?? '')
    const finalTrip = finalTrips.get(key)
    if (!finalTrip) continue
    const scheduledDeparture = c.targetAt
    if (scheduledDeparture === null) continue
    if (scheduledDeparture > finalTrip.originalFinalDeparture) continue
    const departureKey = cancellationDepartureKey(c)
    if (!countedDepartures.has(departureKey)) {
      finalTrip.cancellationCount++
      countedDepartures.add(departureKey)
    }
    if (finalTrip.originalFinalDeparture === scheduledDeparture) {
      let newFinal = -Infinity
      for (const row of scheduled) {
        if (row.line !== c.line || row.direction !== c.direction || row.destination !== c.destination || row.serviceDate !== serviceDate || row.station !== c.station) continue
        if (row.targetAt < scheduledDeparture && row.targetAt > newFinal) newFinal = row.targetAt
      }
      if (newFinal !== -Infinity) finalTrip.revisedFinalDeparture = newFinal
    }
  }

  for (const conn of connections) {
    if (!conn.finalConnection) continue
    if (!conn.cascadingFailure) continue

    const incomingFinalKey = conn.incomingRoute + '|' + conn.incomingDirection + '|' + conn.incomingDestination + '|' + conn.serviceDate + '|' + conn.transferStation
    const incomingFinal = finalTrips.get(incomingFinalKey)
    const connectingFinalKey = conn.connectingRoute + '|' + conn.connectingDirection + '|' + conn.connectingDestination + '|' + conn.serviceDate + '|' + conn.transferStation
    const connectingFinal = finalTrips.get(connectingFinalKey)

    if (!incomingFinal || !connectingFinal) continue

    const incomingCancelled = incomingFinal.cancellationCount > 0
    const connectingCancelled = connectingFinal.cancellationCount > 0
    const incomingDelayMs = incomingCancelled ? incomingFinal.originalFinalDeparture - incomingFinal.revisedFinalDeparture : null

    const noLaterFeasibleConnection = conn.predictedFeasible === false && conn.scheduledFeasible === false
    const noAlternativeJourney = true

    events.push({
      id: eventId++,
      serviceDate: conn.serviceDate,
      originStation: conn.transferStation,
      destinationStation: conn.connectingDestination,
      incomingRoute: conn.incomingRoute,
      incomingMode: conn.incomingMode,
      connectingRoute: conn.connectingRoute,
      connectingMode: conn.connectingMode,
      transferStation: conn.transferStation,
      incomingDelayMs,
      incomingCancelled,
      connectingCancelled,
      noLaterFeasibleConnection,
      noAlternativeJourney,
      scheduledVulnerability: !conn.scheduledFeasible,
      predictedFailure: conn.predictedFeasible === false,
      observedInfeasibility: conn.observedFeasible === false,
      confirmedCancellation: incomingCancelled || connectingCancelled,
      cascadingFailure: true,
      unknownOutcome: !incomingCancelled && !connectingCancelled && conn.observedFeasible === null,
    })
  }

  return events
}

export function buildHistoricalRescues(
  connections: TransferConnection[],
  scheduled: ScheduledInput[],
): HistoricalRescue[] {
  const rescues: HistoricalRescue[] = []
  const byStationDate = new Map<string, ScheduledInput[]>()
  for (const trip of scheduled) {
    const key = JSON.stringify([trip.station, trip.serviceDate])
    const trips = byStationDate.get(key) ?? []
    trips.push(trip)
    byStationDate.set(key, trips)
  }
  const alternativesByDeparture = new Map<string, { first: ScheduledInput | undefined; count: number }>()
  let rescueId = 1

  for (const conn of connections) {
    if (!conn.observedFeasible && conn.observedFeasible !== null) {
      const key = JSON.stringify([conn.transferStation, conn.serviceDate, conn.connectingScheduledDeparture, conn.connectingRoute])
      let alternatives = alternativesByDeparture.get(key)
      if (!alternatives) {
        const trips = byStationDate.get(JSON.stringify([conn.transferStation, conn.serviceDate])) ?? []
        const matching = trips.filter(s => s.targetAt > conn.connectingScheduledDeparture && s.line !== conn.connectingRoute)
        alternatives = { first: matching[0], count: matching.length }
        alternativesByDeparture.set(key, alternatives)
      }
      if (alternatives.first) {
        const alt = alternatives.first
        rescues.push({
          id: rescueId++,
          serviceDate: conn.serviceDate,
          originalJourneySignature: `${conn.incomingRoute}-${conn.connectingRoute}@${conn.transferStation}`,
          alternativeJourneySignature: `${conn.incomingRoute}-${alt.line}@${conn.transferStation}`,
          alternativeTransferStation: conn.transferStation,
          alternativeRoute: alt.line,
          additionalTravelTimeMs: alt.targetAt - conn.connectingScheduledDeparture,
          additionalWalkMs: 0,
          remainingDepartureOpportunities: alternatives.count,
          rescueMarginMs: alt.targetAt - conn.incomingScheduledArrival - 5 * 60_000,
          reconstructedFromHistory: true,
          identifiedInRealTime: false,
        })
      } else {
        rescues.push({
          id: rescueId++,
          serviceDate: conn.serviceDate,
          originalJourneySignature: `${conn.incomingRoute}-${conn.connectingRoute}@${conn.transferStation}`,
          alternativeJourneySignature: 'none',
          alternativeTransferStation: null,
          alternativeRoute: null,
          additionalTravelTimeMs: 0,
          additionalWalkMs: 0,
          remainingDepartureOpportunities: 0,
          rescueMarginMs: 0,
          reconstructedFromHistory: true,
          identifiedInRealTime: false,
        })
      }
    }
  }

  return rescues
}

export function buildServiceWindowReductions(
  promotionsInputs: PromotionReportInputs,
): ServiceWindowReduction[] {
  const reductions: ServiceWindowReduction[] = []
  const records = buildPromotionReport(promotionsInputs).records

  for (const r of records) {
    if (r.departureDeadlineChangeMs < 0) {
      reductions.push({
        serviceDate: r.serviceDate,
        route: r.line,
        direction: r.direction,
        station: r.station,
        destination: r.destination,
        originalFinalDeparture: r.originalScheduledDeparture,
        promotedFinalDeparture: r.revisedFinalDeparture,
        reductionMs: -r.departureDeadlineChangeMs,
        promotionCount: r.cancellationCount,
        chained: r.cancellationCount > 1,
        retroactiveDeathGate: r.retroactiveDeathGate,
        deathGateReversal: r.deathGateReversal,
      })
    }
  }

  return reductions
}

function filterConnections(connections: TransferConnection[], scope: ReliabilityScope): TransferConnection[] {
  return connections.filter(conn => {
    if (scope.mode && scope.mode !== 'rail' && scope.mode !== 'bus') return true
    if (scope.line && conn.incomingRoute !== scope.line && conn.connectingRoute !== scope.line) return false
    if (scope.direction && conn.incomingDirection !== scope.direction && conn.connectingDirection !== scope.direction) return false
    if (scope.station && conn.transferStation !== scope.station) return false
    if (scope.destination && conn.incomingDestination !== scope.destination && conn.connectingDestination !== scope.destination) return false
    if (scope.from && conn.serviceDate < scope.from) return false
    if (scope.to && conn.serviceDate > scope.to) return false
    if (scope.transferStation && conn.transferStation !== scope.transferStation) return false
    if (scope.incomingRoute && conn.incomingRoute !== scope.incomingRoute) return false
    if (scope.connectingRoute && conn.connectingRoute !== scope.connectingRoute) return false
    if (scope.transferMode && transferModeOf(conn.incomingMode, conn.connectingMode) !== scope.transferMode) return false
    if (scope.timeOfDay) {
      const hour = atlantaHour(conn.incomingScheduledArrival)
      const scopeHour = parseInt(scope.timeOfDay, 10)
      if (hour !== scopeHour) return false
    }
    if (scope.dayOfWeek) {
      const day = dayOfWeekLabel(conn.serviceDate)
      if (day !== scope.dayOfWeek) return false
    }
    if (scope.finalConnectionsOnly && !conn.finalConnection) return false
    if (scope.evidenceQuality === 'observed' && conn.observedFeasible === null) return false
    if (scope.evidenceQuality === 'predicted' && conn.predictedFeasible === null) return false
    if (scope.evidenceQuality === 'scheduled' && conn.scheduledFeasible === null) return false
    return true
  })
}

function groupByTransferStation(connections: TransferConnection[]): TransferStationGroup[] {
  const map = new Map<string, TransferConnection[]>()
  for (const conn of connections) {
    const arr = map.get(conn.transferStation)
    if (arr) arr.push(conn)
    else map.set(conn.transferStation, [conn])
  }
  return [...map.entries()].map(([label, conns]) => ({
    label,
    connections: conns.length,
    scheduledFeasible: conns.filter(c => c.scheduledFeasible).length,
    predictedFeasible: conns.filter(c => c.predictedFeasible === true).length,
    observedFeasible: conns.filter(c => c.observedFeasible === true).length,
    observedInfeasible: conns.filter(c => c.observedFeasible === false).length,
    medianScheduledMarginMs: median(conns.map(c => c.scheduledMarginMs)),
    medianObservedMarginMs: median(conns.map(c => c.observedMarginMs).filter((v): v is number => v !== null)),
    p10ObservedMarginMs: percentile(conns.map(c => c.observedMarginMs).filter((v): v is number => v !== null).sort((a, b) => a - b), 0.1),
    cancellations: conns.filter(c => c.retroactiveDeathGate || c.cascadingFailure).length,
    delays: conns.filter(c => c.predictedMarginMs !== null && c.predictedMarginMs < c.scheduledMarginMs).length,
    finalConnectionVulnerabilities: conns.filter(c => c.finalConnection && (c.retroactiveDeathGate || c.cascadingFailure)).length,
    cascadingFailures: conns.filter(c => c.cascadingFailure).length,
  })).sort((a, b) => a.label.localeCompare(b.label))
}

function groupByIncomingRoute(connections: TransferConnection[]): TransferRouteGroup[] {
  const map = new Map<string, TransferConnection[]>()
  for (const conn of connections) {
    const arr = map.get(conn.incomingRoute)
    if (arr) arr.push(conn)
    else map.set(conn.incomingRoute, [conn])
  }
  return [...map.entries()].map(([label, conns]) => ({
    label,
    connections: conns.length,
    scheduledFeasible: conns.filter(c => c.scheduledFeasible).length,
    predictedFeasible: conns.filter(c => c.predictedFeasible === true).length,
    observedFeasible: conns.filter(c => c.observedFeasible === true).length,
    observedInfeasible: conns.filter(c => c.observedFeasible === false).length,
    medianScheduledMarginMs: median(conns.map(c => c.scheduledMarginMs)),
    medianObservedMarginMs: median(conns.map(c => c.observedMarginMs).filter((v): v is number => v !== null)),
    p10ObservedMarginMs: percentile(conns.map(c => c.observedMarginMs).filter((v): v is number => v !== null).sort((a, b) => a - b), 0.1),
    cancellations: conns.filter(c => c.retroactiveDeathGate || c.cascadingFailure).length,
    delays: conns.filter(c => c.predictedMarginMs !== null && c.predictedMarginMs < c.scheduledMarginMs).length,
    finalConnectionVulnerabilities: conns.filter(c => c.finalConnection && (c.retroactiveDeathGate || c.cascadingFailure)).length,
    cascadingFailures: conns.filter(c => c.cascadingFailure).length,
  })).sort((a, b) => a.label.localeCompare(b.label))
}

function groupByConnectingRoute(connections: TransferConnection[]): TransferRouteGroup[] {
  const map = new Map<string, TransferConnection[]>()
  for (const conn of connections) {
    const arr = map.get(conn.connectingRoute)
    if (arr) arr.push(conn)
    else map.set(conn.connectingRoute, [conn])
  }
  return [...map.entries()].map(([label, conns]) => ({
    label,
    connections: conns.length,
    scheduledFeasible: conns.filter(c => c.scheduledFeasible).length,
    predictedFeasible: conns.filter(c => c.predictedFeasible === true).length,
    observedFeasible: conns.filter(c => c.observedFeasible === true).length,
    observedInfeasible: conns.filter(c => c.observedFeasible === false).length,
    medianScheduledMarginMs: median(conns.map(c => c.scheduledMarginMs)),
    medianObservedMarginMs: median(conns.map(c => c.observedMarginMs).filter((v): v is number => v !== null)),
    p10ObservedMarginMs: percentile(conns.map(c => c.observedMarginMs).filter((v): v is number => v !== null).sort((a, b) => a - b), 0.1),
    cancellations: conns.filter(c => c.retroactiveDeathGate || c.cascadingFailure).length,
    delays: conns.filter(c => c.predictedMarginMs !== null && c.predictedMarginMs < c.scheduledMarginMs).length,
    finalConnectionVulnerabilities: conns.filter(c => c.finalConnection && (c.retroactiveDeathGate || c.cascadingFailure)).length,
    cascadingFailures: conns.filter(c => c.cascadingFailure).length,
  })).sort((a, b) => a.label.localeCompare(b.label))
}

function groupByTransferMode(connections: TransferConnection[]): TransferModeGroup[] {
  const map = new Map<TransferMode, TransferConnection[]>()
  for (const conn of connections) {
    const mode = transferModeOf(conn.incomingMode, conn.connectingMode)
    const arr = map.get(mode)
    if (arr) arr.push(conn)
    else map.set(mode, [conn])
  }
  return [...map.entries()].map(([mode, conns]) => ({
    label: mode,
    mode,
    connections: conns.length,
    scheduledFeasible: conns.filter(c => c.scheduledFeasible).length,
    predictedFeasible: conns.filter(c => c.predictedFeasible === true).length,
    observedFeasible: conns.filter(c => c.observedFeasible === true).length,
    observedInfeasible: conns.filter(c => c.observedFeasible === false).length,
    medianScheduledMarginMs: median(conns.map(c => c.scheduledMarginMs)),
    medianObservedMarginMs: median(conns.map(c => c.observedMarginMs).filter((v): v is number => v !== null)),
    p10ObservedMarginMs: percentile(conns.map(c => c.observedMarginMs).filter((v): v is number => v !== null).sort((a, b) => a - b), 0.1),
    cancellations: conns.filter(c => c.retroactiveDeathGate || c.cascadingFailure).length,
    delays: conns.filter(c => c.predictedMarginMs !== null && c.predictedMarginMs < c.scheduledMarginMs).length,
    finalConnectionVulnerabilities: conns.filter(c => c.finalConnection && (c.retroactiveDeathGate || c.cascadingFailure)).length,
    cascadingFailures: conns.filter(c => c.cascadingFailure).length,
  })).sort((a, b) => a.label.localeCompare(b.label))
}

function groupByHour(connections: TransferConnection[]): TransferHourGroup[] {
  const map = new Map<string, TransferConnection[]>()
  const labelsByArrival = new Map<number, string>()
  for (const conn of connections) {
    const arrival = conn.incomingScheduledArrival
    let label = labelsByArrival.get(arrival)
    if (label === undefined) {
      label = hourLabel(arrival)
      labelsByArrival.set(arrival, label)
    }
    const arr = map.get(label)
    if (arr) arr.push(conn)
    else map.set(label, [conn])
  }
  return [...map.entries()].map(([label, conns]) => ({
    label,
    connections: conns.length,
    scheduledFeasible: conns.filter(c => c.scheduledFeasible).length,
    predictedFeasible: conns.filter(c => c.predictedFeasible === true).length,
    observedFeasible: conns.filter(c => c.observedFeasible === true).length,
    observedInfeasible: conns.filter(c => c.observedFeasible === false).length,
    medianScheduledMarginMs: median(conns.map(c => c.scheduledMarginMs)),
    medianObservedMarginMs: median(conns.map(c => c.observedMarginMs).filter((v): v is number => v !== null)),
    p10ObservedMarginMs: percentile(conns.map(c => c.observedMarginMs).filter((v): v is number => v !== null).sort((a, b) => a - b), 0.1),
    cancellations: conns.filter(c => c.retroactiveDeathGate || c.cascadingFailure).length,
    delays: conns.filter(c => c.predictedMarginMs !== null && c.predictedMarginMs < c.scheduledMarginMs).length,
  })).sort((a, b) => a.label.localeCompare(b.label))
}

function groupByDayOfWeek(connections: TransferConnection[]): TransferDayGroup[] {
  const map = new Map<string, TransferConnection[]>()
  const labelsByDate = new Map<string, string>()
  for (const conn of connections) {
    const date = conn.serviceDate
    let label = labelsByDate.get(date)
    if (label === undefined) {
      label = dayOfWeekLabel(date)
      labelsByDate.set(date, label)
    }
    const arr = map.get(label)
    if (arr) arr.push(conn)
    else map.set(label, [conn])
  }
  const dayOrder = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
  return [...map.entries()].map(([label, conns]) => ({
    label,
    connections: conns.length,
    scheduledFeasible: conns.filter(c => c.scheduledFeasible).length,
    predictedFeasible: conns.filter(c => c.predictedFeasible === true).length,
    observedFeasible: conns.filter(c => c.observedFeasible === true).length,
    observedInfeasible: conns.filter(c => c.observedFeasible === false).length,
    medianScheduledMarginMs: median(conns.map(c => c.scheduledMarginMs)),
    medianObservedMarginMs: median(conns.map(c => c.observedMarginMs).filter((v): v is number => v !== null)),
    p10ObservedMarginMs: percentile(conns.map(c => c.observedMarginMs).filter((v): v is number => v !== null).sort((a, b) => a - b), 0.1),
    cancellations: conns.filter(c => c.retroactiveDeathGate || c.cascadingFailure).length,
    delays: conns.filter(c => c.predictedMarginMs !== null && c.predictedMarginMs < c.scheduledMarginMs).length,
  })).sort((a, b) => dayOrder.indexOf(a.label) - dayOrder.indexOf(b.label))
}

function buildMarginDistribution(connections: TransferConnection[]): MarginDistributionBucket[] {
  return MARGIN_BUCKETS.map(bucket => ({
    bucket: bucket.bucket,
    scheduled: connections.filter(c => c.scheduledMarginMs >= bucket.lo && c.scheduledMarginMs < bucket.hi).length,
    predicted: connections.filter(c => c.predictedMarginMs !== null && c.predictedMarginMs! >= bucket.lo && c.predictedMarginMs! < bucket.hi).length,
    observed: connections.filter(c => c.observedMarginMs !== null && c.observedMarginMs! >= bucket.lo && c.observedMarginMs! < bucket.hi).length,
  }))
}

function computeHistoricalReliability(connections: TransferConnection[]): HistoricalReliability {
  const observedConnections = connections.filter(c => c.observedFeasible !== null)
  const observedFeasible = observedConnections.filter(c => c.observedFeasible === true).length
  const observedInfeasible = observedConnections.filter(c => c.observedFeasible === false).length
  const observedTotal = observedFeasible + observedInfeasible

  const observedMargins = observedConnections.map(c => c.observedMarginMs!).filter((v): v is number => v !== null)
  const medianTransferMarginMs = median(observedMargins)
  const p10TransferMarginMs = percentile([...observedMargins].sort((a, b) => a - b), 0.1)

  const cancellationFailureCount = connections.filter(c => c.cascadingFailure || c.retroactiveDeathGate).length
  const delayFailureCount = connections.filter(c => c.predictedMarginMs !== null && c.predictedMarginMs < c.scheduledMarginMs && c.predictedMarginMs < 0).length
  const finalConnectionVulnerabilityCount = connections.filter(c => c.finalConnection && (c.cascadingFailure || c.retroactiveDeathGate)).length

  let evidenceQuality: 'sufficient' | 'sparse' | 'insufficient' = 'insufficient'
  if (observedTotal >= 30) evidenceQuality = 'sufficient'
  else if (observedTotal >= 10) evidenceQuality = 'sparse'

  return {
    observedFeasibleCount: observedFeasible,
    observedInfeasibleCount: observedInfeasible,
    observedFeasibleRate: observedTotal > 0 ? observedFeasible / observedTotal : null,
    observedInfeasibleRate: observedTotal > 0 ? observedInfeasible / observedTotal : null,
    medianTransferMarginMs,
    p10TransferMarginMs,
    cancellationFailureCount,
    delayFailureCount,
    finalConnectionVulnerabilityCount,
    sampleSize: observedTotal,
    observationCoverage: connections.length > 0 ? observedTotal / connections.length : 0,
    evidenceQuality,
  }
}

function computeRiskClassificationCounts(connections: TransferConnection[]): Record<RiskClassification, number> {
  const counts: Record<RiskClassification, number> = { comfortable: 0, narrow: 0, critical: 0, infeasible: 0, unknown: 0 }
  for (const conn of connections) {
    const classification = classifyRisk(conn.observedMarginMs ?? conn.predictedMarginMs ?? conn.scheduledMarginMs)
    counts[classification]++
  }
  return counts
}

type ReliabilitySummaryInputs = Pick<ReliabilityReportInputs,
  'scope' | 'connections' | 'cascadingEvents' | 'rescues' | 'simulatedRecords' | 'openFeedGaps' | 'missingServiceDays'>

export function summarizeReliability(inputs: ReliabilitySummaryInputs, filteredConnections = filterConnections(inputs.connections, inputs.scope)) {
  const { cascadingEvents, rescues, simulatedRecords, openFeedGaps, missingServiceDays } = inputs
  const historicalReliability = computeHistoricalReliability(filteredConnections)

  const warnings: DataQualityWarning[] = []
  if (simulatedRecords > 0) {
    warnings.push({ code: 'simulated-records', severity: 'error', message: 'Simulated records were found in the history database and must not be used for analytics.' })
  }
  if (filteredConnections.length === 0) {
    warnings.push({ code: 'no-connection-data', severity: 'info', message: 'No transfer connections match the selected date range and filters.' })
  } else {
    if (historicalReliability.evidenceQuality === 'insufficient') {
      warnings.push({ code: 'insufficient-observed-evidence', severity: 'warning', message: 'Observed transfer evidence is insufficient for reliable historical feasibility rates; reported rates may not be representative.' })
    } else if (historicalReliability.evidenceQuality === 'sparse') {
      warnings.push({ code: 'sparse-observed-evidence', severity: 'info', message: 'Observed transfer evidence is sparse; historical feasibility rates should be interpreted with caution.' })
    }
  }
  // These warnings apply regardless of whether connections were found
  if (openFeedGaps > 0) {
    warnings.push({ code: 'ongoing-backend-gap', severity: 'warning', message: `${openFeedGaps} monitoring/backend gap(s) are ongoing; recent connection coverage may be incomplete.` })
  }
  if (missingServiceDays > 0) {
    warnings.push({ code: 'service-days-missing', severity: 'warning', message: `${missingServiceDays} service day(s) in the requested range lack scheduled departures; connection analysis may be incomplete.` })
  }

  const cancellationRelatedFailures = cascadingEvents.filter(event => event.confirmedCancellation).length
  return {
    historicalReliability,
    cascadingStrandEvents: cascadingEvents,
    historicalRescues: rescues,
    warnings,
    summary: {
      totalConnectionsAnalyzed: filteredConnections.length,
      cancellationRelatedFailures,
      finalConnectionVulnerabilities: cancellationRelatedFailures,
      delayRelatedFailures: cascadingEvents.filter(event => event.incomingDelayMs !== null && event.incomingDelayMs > 0).length,
      cascadingJourneyFailures: cascadingEvents.filter(event => event.noAlternativeJourney).length,
    },
  }
}

export function buildReliabilityReport(inputs: ReliabilityReportInputs): ReliabilityReport {
  const { generatedAt, schemaVersion, scope, serviceRange, connections, cascadingEvents, rescues, serviceWindowReductions } = inputs

  const filteredConnections = filterConnections(connections, scope)

  const connectionsByTransferStation = groupByTransferStation(filteredConnections)
  const connectionsByIncomingRoute = groupByIncomingRoute(filteredConnections)
  const connectionsByConnectingRoute = groupByConnectingRoute(filteredConnections)
  const connectionsByTransferMode = groupByTransferMode(filteredConnections)
  const connectionsByHour = groupByHour(filteredConnections)
  const connectionsByDayOfWeek = groupByDayOfWeek(filteredConnections)

  const { historicalReliability, warnings, summary } = summarizeReliability(inputs, filteredConnections)
  const riskClassificationCounts = computeRiskClassificationCounts(filteredConnections)
  const transferMarginDistribution = buildMarginDistribution(filteredConnections)

  const scheduledMargins = filteredConnections.map(c => c.scheduledMarginMs)
  const predictedMargins = filteredConnections.map(c => c.predictedMarginMs).filter((v): v is number => v !== null)
  const observedMargins = filteredConnections.map(c => c.observedMarginMs).filter((v): v is number => v !== null)

  const metricSupport: MetricSupport[] = [
    {
      metric: 'Scheduled transfer feasibility',
      supported: filteredConnections.length > 0,
      basis: filteredConnections.length > 0 ? `${filteredConnections.length} transfer connections reconstructed from retained schedule.` : '',
      limitation: filteredConnections.length > 0 ? null : 'No scheduled connections to analyze.',
    },
    {
      metric: 'Predicted transfer feasibility',
      supported: filteredConnections.some(c => c.predictedFeasible !== null),
      basis: filteredConnections.some(c => c.predictedFeasible !== null) ? `${filteredConnections.filter(c => c.predictedFeasible !== null).length} connections with prediction data.` : '',
      limitation: filteredConnections.some(c => c.predictedFeasible !== null) ? null : 'No predicted connections to analyze.',
    },
    {
      metric: 'Observed transfer feasibility',
      supported: historicalReliability.sampleSize > 0,
      basis: historicalReliability.sampleSize > 0 ? `${historicalReliability.sampleSize} connections with verified observations.` : '',
      limitation: historicalReliability.sampleSize > 0 ? null : 'No verified observations; observed feasibility unavailable.',
    },
    {
      metric: 'Transfer margin statistics (median, P10)',
      supported: historicalReliability.sampleSize > 0,
      basis: historicalReliability.sampleSize > 0 ? `Median: ${historicalReliability.medianTransferMarginMs !== null ? Math.round(historicalReliability.medianTransferMarginMs / 60000) + ' min' : '—'}, P10: ${historicalReliability.p10TransferMarginMs !== null ? Math.round(historicalReliability.p10TransferMarginMs / 60000) + ' min' : '—'}.` : '',
      limitation: historicalReliability.sampleSize > 0 ? null : 'Insufficient observed margins.',
    },
    {
      metric: 'Cancellation-related connection failures',
      supported: cascadingEvents.length > 0,
      basis: cascadingEvents.length > 0 ? `${cascadingEvents.filter(c => c.confirmedCancellation).length} cancellation-related events.` : '',
      limitation: cascadingEvents.length > 0 ? null : 'No confirmed cancellations recorded.',
    },
    {
      metric: 'Cascading journey failures (Strandfinity)',
      supported: cascadingEvents.length > 0,
      basis: cascadingEvents.length > 0 ? `${cascadingEvents.filter(c => c.noAlternativeJourney).length} potential journey failures identified.` : '',
      limitation: cascadingEvents.length > 0 ? null : 'No cascading events detected.',
    },
    {
      metric: 'Historical rescue opportunities',
      supported: rescues.length > 0,
      basis: rescues.length > 0 ? `${rescues.filter(r => r.alternativeRoute).length} rescues with alternatives.` : '',
      limitation: rescues.length > 0 ? null : 'No rescue scenarios reconstructed.',
    },
    {
      metric: 'Service window reductions',
      supported: serviceWindowReductions.length > 0,
      basis: serviceWindowReductions.length > 0 ? `${serviceWindowReductions.length} reductions from Ultimate Promotions.` : '',
      limitation: serviceWindowReductions.length > 0 ? null : 'No Ultimate Promotions recorded.',
    },
  ]

  const totalServiceDays = serviceRange.days > 0 ? serviceRange.days : new Set(connections.map(c => c.serviceDate)).size
  const daysWithConnections = new Set(filteredConnections.map(c => c.serviceDate)).size

  return {
    generatedAt,
    lastCollectedAt: 0,
    schemaVersion,
    scope,
    serviceRange,
    summary: {
      ...summary,
      scheduledFeasible: filteredConnections.filter(c => c.scheduledFeasible).length,
      predictedFeasible: filteredConnections.filter(c => c.predictedFeasible === true).length,
      observedFeasible: filteredConnections.filter(c => c.observedFeasible === true).length,
      observedInfeasible: filteredConnections.filter(c => c.observedFeasible === false).length,
      medianScheduledMarginMs: median(scheduledMargins),
      medianPredictedMarginMs: median(predictedMargins),
      medianObservedMarginMs: median(observedMargins),
      p10ScheduledMarginMs: percentile([...scheduledMargins].sort((a, b) => a - b), 0.1),
      p10PredictedMarginMs: percentile([...predictedMargins].sort((a, b) => a - b), 0.1),
      p10ObservedMarginMs: percentile([...observedMargins].sort((a, b) => a - b), 0.1),
      negativeScheduledMargins: scheduledMargins.filter(m => m < 0).length,
      negativePredictedMargins: predictedMargins.filter(m => m < 0).length,
      negativeObservedMargins: observedMargins.filter(m => m < 0).length,
      historicalRescues: rescues.filter(r => r.alternativeRoute !== null).length,
      serviceWindowReductions: serviceWindowReductions.length,
      observationCoverage: connections.length > 0 ? filteredConnections.length / connections.length : 0,
    },
    connectionsByTransferStation,
    connectionsByIncomingRoute,
    connectionsByConnectingRoute,
    connectionsByTransferMode,
    connectionsByHour,
    connectionsByDayOfWeek,
    historicalReliability,
    cascadingStrandEvents: cascadingEvents,
    historicalRescues: rescues,
    serviceWindowReductions,
    riskClassificationCounts,
    transferMarginDistribution,
    warnings,
    metricSupport,
    observationCoverage: {
      totalServiceDays,
      daysWithConnections,
      sampleSize: filteredConnections.length,
      completeness: totalServiceDays > 0 ? daysWithConnections / totalServiceDays : 0,
    },
  }
}
