import type {
  PredictionAccuracyGroup,
  PredictionAccuracyStats,
  PredictionHorizon,
  PredictionReport,
  PredictionScope,
  PredictionStabilityGroup,
  PredictionStabilityStats,
  CancellationPredictionStats,
  FinalTripPredictionStats,
  DataQualityWarning,
  MetricSupport,
} from '../../shared/history.ts'
import { normalizeServiceDate } from './coverage.ts'
import { atlantaHour } from '../../shared/atlantaTime.ts'
import type { CancellationInput, ScheduledInput, PositionInput, ReinstatementInput } from './cancellations.ts'

export interface PredictionReportInputs {
  generatedAt: number
  schemaVersion: number
  scope: PredictionScope
  serviceRange: { from: string | null; to: string | null; days: number }
  predictions: PredictionInput[]
  verifiedObservations: VerifiedObservationInput[]
  cancellations: CancellationInput[]
  scheduled: ScheduledInput[]
  positions: PositionInput[]
  reinstatements: Map<string, ReinstatementInput[]>
  simulatedRecords: number
  openFeedGaps: number
  missingServiceDays: number
}

export interface PredictionInput {
  id: number
  at: number
  serviceDate: string
  station: string | null
  line: string
  direction: string
  destination: string
  targetAt: number | null
  previousAt: number | null
  delay: number | null
  previousDelay: number | null
  runId: number | null
  departureId: number | null
  kind: 'Prediction received' | 'Prediction updated' | 'Delay increased' | 'Delay decreased' | 'Prediction expired' | 'Prediction withdrawn'
  certainty: 'observed' | 'inferred'
  source: 'MARTA' | 'Monitor' | 'Simulation'
  trainId: string | null
}

export interface VerifiedObservationInput {
  id: number
  at: number
  serviceDate: string
  station: string | null
  line: string
  direction: string
  destination: string
  targetAt: number
  departureId: number | null
  runId: number | null
}

const HORIZONS: PredictionHorizon[] = [1, 3, 5, 10, 15, 30]
const HORIZON_MS = new Map<PredictionHorizon, number>([
  [1, 60_000],
  [3, 3 * 60_000],
  [5, 5 * 60_000],
  [10, 10 * 60_000],
  [15, 15 * 60_000],
  [30, 30 * 60_000],
])

const STABILITY_SUDDEN_CHANGE_THRESHOLD_MS = 60_000
const STABILITY_COUNTDOWN_RESET_THRESHOLD_MS = 120_000
const STABILITY_FROZEN_THRESHOLD_MS = 5 * 60_000
const STABILITY_DISAPPEAR_GAP_MS = 3 * 60_000
const STABILITY_REAPPEAR_WINDOW_MS = 30 * 60_000
const STABILITY_OSCILLATION_COUNT = 3
const STABILITY_PERSIST_BEYOND_MS = 60_000

function dayOfWeekLabel(serviceDate: string): string {
  const index = new Date(serviceDate + 'T00:00:00Z').getUTCDay()
  return ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][index]
}

function hourLabel(at: number): string {
  return String(atlantaHour(at)).padStart(2, '0') + ':00'
}

function median(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function rmse(values: number[]): number | null {
  if (values.length === 0) return null
  const sumSq = values.reduce((sum, v) => sum + v * v, 0)
  return Math.sqrt(sumSq / values.length)
}

function percentile90(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(Math.max(Math.ceil(0.9 * sorted.length) - 1, 0), sorted.length - 1)
  return sorted[index]
}

function mean(values: number[]): number | null {
  if (values.length === 0) return null
  return values.reduce((a, b) => a + b, 0) / values.length
}

function groupKey(serviceDate: string, station: string | null, line: string, direction: string, targetAt: number): string {
  return serviceDate + '|' + (station ?? '') + '|' + line + '|' + direction + '|' + targetAt
}

function predictionAttributionKey(prediction: PredictionInput): string | null {
  if (!prediction.station || prediction.targetAt === null) return null
  if (prediction.departureId !== null) {
    return 'dep:' + prediction.departureId
  }
  const serviceDate = normalizeServiceDate(prediction.serviceDate)
  return prediction.line + '|' + prediction.direction + '|' + prediction.destination + '|' + serviceDate + '|' + prediction.station + '|' + prediction.targetAt
}

function observationAttributionKey(observation: VerifiedObservationInput): string | null {
  if (!observation.station) return null
  if (observation.departureId !== null) {
    return 'dep:' + observation.departureId
  }
  const serviceDate = normalizeServiceDate(observation.serviceDate)
  return observation.line + '|' + observation.direction + '|' + observation.destination + '|' + serviceDate + '|' + observation.station + '|' + observation.targetAt
}

function buildAccuracyStats(signedErrors: number[]): PredictionAccuracyStats {
  const absoluteErrors = signedErrors.map(Math.abs)
  const sampleSize = signedErrors.length
  if (sampleSize === 0) {
    return { sampleSize: 0, meanAbsoluteErrorSeconds: null, medianAbsoluteErrorSeconds: null, rmseSeconds: null, p90AbsoluteErrorSeconds: null, biasSeconds: null }
  }
  return {
    sampleSize,
    meanAbsoluteErrorSeconds: Math.round(mean(absoluteErrors)! * 100) / 100,
    medianAbsoluteErrorSeconds: Math.round(median(absoluteErrors)! * 100) / 100,
    rmseSeconds: Math.round(rmse(signedErrors)! * 100) / 100,
    p90AbsoluteErrorSeconds: percentile90(absoluteErrors),
    biasSeconds: Math.round(mean(signedErrors)! * 100) / 100,
  }
}

function buildGroup(label: string, records: PredictionInput[], observations: Map<string, VerifiedObservationInput>): PredictionAccuracyGroup {
  const horizonStats: Record<PredictionHorizon, PredictionAccuracyStats> = {} as Record<PredictionHorizon, PredictionAccuracyStats>
  const predictionsByHorizon = new Map<PredictionHorizon, Map<string, PredictionInput>>()

  for (const horizon of HORIZONS) {
    predictionsByHorizon.set(horizon, new Map())
  }

  for (const pred of records) {
    if (pred.targetAt === null) continue
    for (const horizon of HORIZONS) {
      const horizonMs = HORIZON_MS.get(horizon)!
      if (pred.at >= pred.targetAt - horizonMs && pred.at < pred.targetAt) {
        const key = predictionAttributionKey(pred)
        if (key) {
          const existing = predictionsByHorizon.get(horizon)!.get(key)
          if (!existing || pred.at > existing.at) {
            predictionsByHorizon.get(horizon)!.set(key, pred)
          }
        }
      }
    }
  }

  for (const horizon of HORIZONS) {
    const signedErrors: number[] = []
    const preds = predictionsByHorizon.get(horizon)!
    for (const pred of preds.values()) {
      const obsKey = predictionAttributionKey(pred)
      if (obsKey) {
        const observation = observations.get(obsKey)
        if (observation) {
          const signedError = (pred.targetAt! - observation.targetAt) / 1000
          signedErrors.push(signedError)
        }
      }
    }
    horizonStats[horizon] = buildAccuracyStats(signedErrors)
  }

  return { label, horizons: horizonStats }
}

function analyzeStability(predictions: PredictionInput[]): PredictionStabilityStats {
  const sorted = [...predictions].sort((a, b) => a.at - b.at)
  const byAttribution = new Map<string, PredictionInput[]>()

  for (const pred of sorted) {
    const key = predictionAttributionKey(pred)
    if (!key) continue
    const arr = byAttribution.get(key)
    if (arr) arr.push(pred)
    else byAttribution.set(key, [pred])
  }

  let suddenChanges = 0
  let countdownResets = 0
  let frozenPredictions = 0
  let disappearingPredictions = 0
  let reappearingPredictions = 0
  let oscillationEvents = 0
  let persistingBeyondTarget = 0

  for (const [, preds] of byAttribution) {
    if (preds.length < 2) continue

    let oscillationCount = 0
    let lastTargetAt: number | null = null
    let lastAt: number | null = null

    for (let i = 0; i < preds.length; i++) {
      const pred = preds[i]
      const targetAt = pred.targetAt

      if (targetAt !== null && lastTargetAt !== null && pred.at > lastAt!) {
        const targetDelta = targetAt - lastTargetAt
        const timeDelta = pred.at - lastAt!

        if (Math.abs(targetDelta) > STABILITY_SUDDEN_CHANGE_THRESHOLD_MS && Math.abs(targetDelta) > timeDelta * 2) {
          suddenChanges++
        }

        if (targetDelta > STABILITY_COUNTDOWN_RESET_THRESHOLD_MS) {
          countdownResets++
        }

        if (Math.abs(targetDelta) < 1000 && timeDelta > STABILITY_FROZEN_THRESHOLD_MS) {
          frozenPredictions++
        }

        if (targetDelta < 0 && lastTargetAt - targetAt > STABILITY_DISAPPEAR_GAP_MS) {
          disappearingPredictions++
        }

        if (i > 0 && targetDelta > 0 && preds[i - 1].targetAt !== null && targetAt < preds[i - 1].targetAt!) {
          oscillationCount++
        } else if (i > 0 && targetDelta < 0 && preds[i - 1].targetAt !== null && targetAt > preds[i - 1].targetAt!) {
          oscillationCount++
        } else {
          oscillationCount = 0
        }
        if (oscillationCount >= STABILITY_OSCILLATION_COUNT) {
          oscillationEvents++
          oscillationCount = 0
        }
      }

      if (targetAt !== null && pred.at > targetAt + STABILITY_PERSIST_BEYOND_MS) {
        persistingBeyondTarget++
      }

      lastTargetAt = targetAt
      lastAt = pred.at
    }

    const lastPred = preds[preds.length - 1]
    if (lastPred.targetAt !== null) {
      const gap = lastPred.at - lastPred.targetAt
      if (gap > STABILITY_DISAPPEAR_GAP_MS && gap < STABILITY_REAPPEAR_WINDOW_MS) {
        reappearingPredictions++
      }
    }
  }

  return {
    totalPredictions: predictions.length,
    suddenChanges,
    countdownResets,
    frozenPredictions,
    disappearingPredictions,
    reappearingPredictions,
    oscillationEvents,
    persistingBeyondTarget,
  }
}

function analyzeCancellationPredictions(
  predictions: PredictionInput[],
  cancellations: CancellationInput[],
  reinstatements: Map<string, ReinstatementInput[]>
): CancellationPredictionStats {
  const cancellationKeys = new Set<string>()
  for (const c of cancellations) {
    if (c.targetAt !== null && c.station !== null) {
      cancellationKeys.add(groupKey(normalizeServiceDate(c.serviceDate), c.station, c.line, c.direction, c.targetAt))
    }
  }

  let confirmedCancellationsWithPredictions = 0
  let predictionsPersistingAfterCancellation = 0
  let countdownResetsAfterCancellation = 0
  let predictionsReappearingForCancelledTrips = 0
  let reinstatementPredictions = 0
  const persistenceValues: number[] = []

  const predictionsByCancellation = new Map<string, PredictionInput[]>()

  for (const pred of predictions) {
    if (pred.targetAt === null || pred.station === null) continue
    const key = groupKey(normalizeServiceDate(pred.serviceDate), pred.station, pred.line, pred.direction, pred.targetAt)
    if (cancellationKeys.has(key)) {
      const arr = predictionsByCancellation.get(key)
      if (arr) arr.push(pred)
      else predictionsByCancellation.set(key, [pred])
    }
  }

  for (const [key, preds] of predictionsByCancellation) {
    const sorted = [...preds].sort((a, b) => a.at - b.at)

    const cancellation = cancellations.find(c => groupKey(normalizeServiceDate(c.serviceDate), c.station!, c.line, c.direction, c.targetAt!) === key)
    if (!cancellation) continue

    confirmedCancellationsWithPredictions++

    const postCancellationPreds = sorted.filter(p => p.at > cancellation.at)
    if (postCancellationPreds.length > 0) {
      predictionsPersistingAfterCancellation++
      const lastPred = postCancellationPreds[postCancellationPreds.length - 1]
      persistenceValues.push(lastPred.at - cancellation.at)
    }

    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i].at > cancellation.at && sorted[i - 1].at <= cancellation.at) {
        const currTarget = sorted[i].targetAt
        const prevTarget = sorted[i - 1].targetAt
        if (currTarget !== null && prevTarget !== null && currTarget > prevTarget + STABILITY_COUNTDOWN_RESET_THRESHOLD_MS) {
          countdownResetsAfterCancellation++
        }
      }
    }

    const reinstatementKey = cancellation.line + '|' + cancellation.direction + '|' + cancellation.destination + '|' + normalizeServiceDate(cancellation.serviceDate) + '|' + (cancellation.station ?? '')
    const reinstatementEvidence = reinstatements.get(reinstatementKey) ?? []
    const postReinstatementPreds = sorted.filter(p => reinstatementEvidence.some(e => e.at < p.at && e.at > cancellation.at))
    if (postReinstatementPreds.length > 0) {
      predictionsReappearingForCancelledTrips++
    }

    for (const evidence of reinstatementEvidence) {
      const afterReinstatement = sorted.filter(p => p.at > evidence.at)
      if (afterReinstatement.length > 0) {
        reinstatementPredictions++
      }
    }
  }

  return {
    confirmedCancellationsWithPredictions,
    predictionsPersistingAfterCancellation,
    countdownResetsAfterCancellation,
    predictionsReappearingForCancelledTrips,
    reinstatementPredictions,
    meanPersistenceMs: mean(persistenceValues),
    medianPersistenceMs: median(persistenceValues),
  }
}

function analyzeFinalTripPredictions(
  predictions: PredictionInput[],
  scheduled: ScheduledInput[],
  cancellations: CancellationInput[]
): FinalTripPredictionStats {
  // Group all scheduled trips by line/direction/destination/station/serviceDate
  const tripsByGroup = new Map<string, ScheduledInput[]>()
  for (const s of scheduled) {
    if (!s.station) continue
    const key = s.line + '|' + s.direction + '|' + s.destination + '|' + s.serviceDate + '|' + s.station
    const arr = tripsByGroup.get(key)
    if (arr) arr.push(s)
    else tripsByGroup.set(key, [s])
  }

  // Build cancellation lookup using consistent key format: serviceDate|station|line|direction|targetAt
  const cancelledKeys = new Set<string>()
  for (const c of cancellations) {
    if (c.targetAt !== null && c.station !== null) {
      cancelledKeys.add(groupKey(normalizeServiceDate(c.serviceDate), c.station, c.line, c.direction, c.targetAt))
    }
  }

  let originalFinalDepartures = 0
  let promotedUltimateDepartures = 0
  let finalViableJourneyPredictions = 0
  const instabilityNearDeathGates = 0
  let predictionsPersistingForCancelledUltimateTrips = 0
  const predictionChangesAffectingFinalConnections = 0

  // For each group, find the final trip (latest targetAt) and check if it was cancelled
  for (const [, trips] of tripsByGroup) {
    const sortedTrips = [...trips].sort((a, b) => b.targetAt - a.targetAt)
    const finalTrip = sortedTrips[0]
    originalFinalDepartures++

    // Use consistent key format for cancellation lookup
    const finalTripKey = groupKey(normalizeServiceDate(finalTrip.serviceDate), finalTrip.station!, finalTrip.line, finalTrip.direction, finalTrip.targetAt)
    const isFinalTripCancelled = cancelledKeys.has(finalTripKey)

    // Check predictions for the final trip
    const finalTripPreds = predictions.filter(p =>
      p.line === finalTrip.line &&
      p.direction === finalTrip.direction &&
      p.destination === finalTrip.destination &&
      p.serviceDate === finalTrip.serviceDate &&
      p.station === finalTrip.station &&
      p.targetAt === finalTrip.targetAt
    )
    if (finalTripPreds.length > 0) {
      finalViableJourneyPredictions++
    }

    if (isFinalTripCancelled) {
      // Find the next non-cancelled trip (promoted ultimate)
      for (let i = 1; i < sortedTrips.length; i++) {
        const candidate = sortedTrips[i]
        const candidateKey = groupKey(normalizeServiceDate(candidate.serviceDate), candidate.station!, candidate.line, candidate.direction, candidate.targetAt)
        if (!cancelledKeys.has(candidateKey)) {
          promotedUltimateDepartures++
          // Check predictions for the promoted trip
          const promotedPreds = predictions.filter(p =>
            p.line === candidate.line &&
            p.direction === candidate.direction &&
            p.destination === candidate.destination &&
            p.serviceDate === candidate.serviceDate &&
            p.station === candidate.station &&
            p.targetAt === candidate.targetAt
          )
          if (promotedPreds.length > 0) {
            finalViableJourneyPredictions++
          }
          break
        }
      }

      // Check for predictions persisting after cancellation
      const finalTripCancellation = cancellations.find(c => groupKey(normalizeServiceDate(c.serviceDate), c.station!, c.line, c.direction, c.targetAt!) === finalTripKey)
      if (finalTripCancellation) {
        const postCancellationPreds = finalTripPreds.filter(p => p.at > finalTripCancellation.at)
        if (postCancellationPreds.length > 0) {
          predictionsPersistingForCancelledUltimateTrips++
        }
      }
    }
  }

  return {
    originalFinalDepartures,
    promotedUltimateDepartures,
    finalViableJourneyPredictions,
    instabilityNearDeathGates,
    predictionsPersistingForCancelledUltimateTrips,
    predictionChangesAffectingFinalConnections,
  }
}

export function buildPredictionReport(inputs: PredictionReportInputs): PredictionReport {
  const {
    generatedAt,
    schemaVersion,
    scope,
    serviceRange,
    predictions,
    verifiedObservations,
    cancellations,
    scheduled,
    reinstatements,
    simulatedRecords,
    openFeedGaps,
    missingServiceDays,
  } = inputs

  const observationsByKey = new Map<string, VerifiedObservationInput>()
  for (const obs of verifiedObservations) {
    const key = observationAttributionKey(obs)
    if (key) {
      const existing = observationsByKey.get(key)
      if (!existing || obs.at > existing.at) {
        observationsByKey.set(key, obs)
      }
    }
  }

  const filteredPredictions = predictions.filter(p => p.source !== 'Simulation')
  const filteredObservations = verifiedObservations

  const accuracyByRoute = buildGroupBy(filteredPredictions, observationsByKey, p => p.line)
  const accuracyByStation = buildGroupBy(filteredPredictions, observationsByKey, p => p.station ?? '—')
  const accuracyByDirection = buildGroupBy(filteredPredictions, observationsByKey, p => p.direction)
  const accuracyByHour = buildGroupBy(
    filteredPredictions.map(p => ({ ...p, label: hourLabel(p.at) })),
    observationsByKey,
    p => (p as PredictionInput & { label: string }).label
  )
  const accuracyByDayOfWeek = buildGroupBy(
    filteredPredictions.map(p => ({ ...p, label: dayOfWeekLabel(p.serviceDate) })),
    observationsByKey,
    p => (p as PredictionInput & { label: string }).label
  ).sort((a, b) => dayOrder.indexOf(a.label) - dayOrder.indexOf(b.label))

  const stabilityByRoute = buildStabilityGroups(filteredPredictions, p => p.line)
  const stabilityByStation = buildStabilityGroups(filteredPredictions, p => p.station ?? '—')

  const cancellationPredictions = analyzeCancellationPredictions(filteredPredictions, cancellations, reinstatements)

  const finalTripPredictions = analyzeFinalTripPredictions(filteredPredictions, scheduled, cancellations)

  const daysWithPredictions = new Set(filteredPredictions.map(p => normalizeServiceDate(p.serviceDate))).size
  const daysWithVerifiedObservations = new Set(filteredObservations.map(o => normalizeServiceDate(o.serviceDate))).size
  const totalServiceDays = serviceRange.days > 0 ? serviceRange.days : new Set(scheduled.map(s => s.serviceDate)).size

  const warnings: DataQualityWarning[] = []
  if (simulatedRecords > 0) {
    warnings.push({ code: 'simulated-records', severity: 'error', message: 'Simulated records were found in the history database and must not be used for analytics.' })
  }
  if (filteredPredictions.length === 0) {
    warnings.push({ code: 'no-prediction-data', severity: 'info', message: 'No predictions match the selected date range and filters.' })
  }
  if (verifiedObservations.length === 0) {
    warnings.push({ code: 'no-verified-observations', severity: 'warning', message: 'No verified observations (Arrival inferred) are available; prediction accuracy cannot be calculated.' })
  }
  if (openFeedGaps > 0) {
    warnings.push({ code: 'ongoing-backend-gap', severity: 'warning', message: `${openFeedGaps} monitoring/backend gap(s) are ongoing; recent prediction coverage may be incomplete.` })
  }
  if (missingServiceDays > 0) {
    warnings.push({ code: 'service-days-missing', severity: 'warning', message: `${missingServiceDays} service day(s) in the requested range lack scheduled departures; prediction analysis may be incomplete.` })
  }

  const metricSupport: MetricSupport[] = [
    {
      metric: 'Prediction accuracy at forecast horizons (1/3/5/10/15/30 min)',
      supported: verifiedObservations.length > 0,
      basis: verifiedObservations.length > 0 ? `${verifiedObservations.length} verified observations available for accuracy calculation.` : '',
      limitation: verifiedObservations.length > 0 ? null : 'No verified observations; accuracy metrics unavailable.',
    },
    {
      metric: 'Prediction stability (sudden changes, resets, frozen, disappearing, reappearing, oscillations, persistence)',
      supported: filteredPredictions.length > 0,
      basis: filteredPredictions.length > 0 ? `${filteredPredictions.length} predictions available for stability analysis.` : '',
      limitation: filteredPredictions.length > 0 ? null : 'No predictions to analyze for stability.',
    },
    {
      metric: 'Cancellation-related prediction anomalies',
      supported: cancellations.length > 0,
      basis: cancellations.length > 0 ? `${cancellations.length} confirmed cancellations available for correlation.` : '',
      limitation: cancellations.length > 0 ? null : 'No confirmed cancellations recorded; cancellation prediction analysis unavailable.',
    },
    {
      metric: 'Final-trip prediction analysis',
      supported: finalTripPredictions.originalFinalDepartures > 0,
      basis: finalTripPredictions.originalFinalDepartures > 0 ? `${finalTripPredictions.originalFinalDepartures} final trips identified.` : '',
      limitation: finalTripPredictions.originalFinalDepartures > 0 ? null : 'No final trips in selected range.',
    },
  ]

  return {
    generatedAt,
    schemaVersion,
    scope,
    serviceRange,
    summary: {
      totalPredictionsAnalyzed: filteredPredictions.length,
      totalTripStopEvents: new Set(filteredPredictions.map(p => predictionAttributionKey(p)).filter(Boolean)).size,
      accuracyAvailable: verifiedObservations.length > 0,
      stabilityAvailable: filteredPredictions.length > 0,
      cancellationIntegrationAvailable: cancellations.length > 0,
      finalTripIntegrationAvailable: finalTripPredictions.originalFinalDepartures > 0,
    },
    accuracyByHorizon: buildAccuracyByHorizon(filteredPredictions, observationsByKey),
    accuracyByRoute,
    accuracyByStation,
    accuracyByDirection,
    accuracyByHour,
    accuracyByDayOfWeek,
    stabilityByRoute,
    stabilityByStation,
    cancellationPredictions,
    finalTripPredictions,
    observationCoverage: {
      totalServiceDays,
      daysWithPredictions,
      daysWithVerifiedObservations,
      predictionSampleSize: filteredPredictions.length,
      verifiedObservationSampleSize: verifiedObservations.length,
      completeness: totalServiceDays > 0 ? daysWithVerifiedObservations / totalServiceDays : 0,
    },
    warnings,
    metricSupport,
  }
}

function buildGroupBy(
  predictions: PredictionInput[],
  observations: Map<string, VerifiedObservationInput>,
  labelOf: (prediction: PredictionInput) => string
): PredictionAccuracyGroup[] {
  const byLabel = new Map<string, PredictionInput[]>()
  for (const pred of predictions) {
    const label = labelOf(pred)
    const arr = byLabel.get(label)
    if (arr) arr.push(pred)
    else byLabel.set(label, [pred])
  }

  return [...byLabel.entries()].map(([label, preds]) => buildGroup(label, preds, observations))
    .sort((a, b) => a.label.localeCompare(b.label))
}

function buildAccuracyByHorizon(
  predictions: PredictionInput[],
  observations: Map<string, VerifiedObservationInput>
): PredictionAccuracyGroup[] {
  const horizonStats: Record<PredictionHorizon, PredictionAccuracyStats> = {} as Record<PredictionHorizon, PredictionAccuracyStats>
  const predictionsByHorizon = new Map<PredictionHorizon, Map<string, PredictionInput>>()

  for (const horizon of HORIZONS) {
    predictionsByHorizon.set(horizon, new Map())
  }

  for (const pred of predictions) {
    if (pred.targetAt === null) continue
    for (const horizon of HORIZONS) {
      const horizonMs = HORIZON_MS.get(horizon)!
      if (pred.at >= pred.targetAt - horizonMs && pred.at < pred.targetAt) {
        const key = predictionAttributionKey(pred)
        if (key) {
          const existing = predictionsByHorizon.get(horizon)!.get(key)
          if (!existing || pred.at > existing.at) {
            predictionsByHorizon.get(horizon)!.set(key, pred)
          }
        }
      }
    }
  }

  for (const horizon of HORIZONS) {
    const signedErrors: number[] = []
    const preds = predictionsByHorizon.get(horizon)!
    for (const pred of preds.values()) {
      const obsKey = predictionAttributionKey(pred)
      if (obsKey) {
        const observation = observations.get(obsKey)
        if (observation) {
          const signedError = (pred.targetAt! - observation.targetAt) / 1000
          signedErrors.push(signedError)
        }
      }
    }
    horizonStats[horizon] = buildAccuracyStats(signedErrors)
  }

  return [{ label: 'All', horizons: horizonStats }]
}

function buildStabilityGroups(predictions: PredictionInput[], labelOf: (prediction: PredictionInput) => string): PredictionStabilityGroup[] {
  const byLabel = new Map<string, PredictionInput[]>()
  for (const pred of predictions) {
    const label = labelOf(pred)
    const arr = byLabel.get(label)
    if (arr) arr.push(pred)
    else byLabel.set(label, [pred])
  }

  return [...byLabel.entries()].map(([label, preds]) => ({
    label,
    stats: analyzeStability(preds),
  })).sort((a, b) => a.label.localeCompare(b.label))
}

const dayOrder = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']