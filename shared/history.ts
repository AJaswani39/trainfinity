import type { RailAlert } from './alerts.ts'

export type HistoryKind = 'Scheduled' | 'Prediction received' | 'Prediction updated' | 'Delay increased'
  | 'Delay decreased' | 'Prediction expired' | 'Prediction withdrawn' | 'Train last observed'
  | 'Arrival inferred' | 'Arrival confirmed' | 'Alert observed' | 'Alert modified' | 'Alert withdrawn'
  | 'Confirmed cancellation' | 'Prediction-alert conflict'

export type HistoryEvent = {
  id: number
  departureId: number | null
  runId: number | null
  kind: HistoryKind
  certainty: 'observed' | 'inferred'
  source: 'MARTA' | 'GTFS' | 'Monitor' | 'Client'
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

export interface StorageReport extends CachedHistoryReport {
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

export interface HistoryStats extends CachedHistoryReport {
  generatedAt: number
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

/* Phase 8.1 — Historical Data Integrity and Coverage */

export interface CoverageTotals {
  events: number
  departures: number
  positions: number
  busPositions: number
  runs: number
  alerts: number
}

export interface LineCoverage {
  line: string
  events: number
  runs: number
  positions: number
  departures: number
  firstObserved: number | null
  lastObserved: number | null
}

export interface RouteCoverage {
  routeId: string | null
  positions: number
  vehicles: number
  firstObserved: number | null
  lastObserved: number | null
}

export interface DayCoverage {
  serviceDate: string
  events: number
  firstObserved: number | null
  lastObserved: number | null
  predictions: number
  confirmedCancellations: number
  overlappingGaps: number
  complete: boolean
  reason: string | null
}

export interface HourCoverage {
  hour: number
  events: number
}

export interface GapClassification {
  id: number
  start: number
  end: number | null
  reason: string
  scope: 'feed' | 'positions'
  backendDowntime: boolean
  serviceDowntime: boolean
  minutes: number | null
}

export interface EventClassification {
  scheduled: number
  predicted: number
  observed: number
  inferred: number
  alerts: number
  byKind: { kind: string; certainty: string; source: string; records: number }[]
}

export interface CancellationSummary {
  confirmed: number
  records: { id: number; at: number; station: string | null; line: string; direction: string; destination: string; serviceDate: string }[]
}

export interface PredictionSummary {
  received: number
  updated: number
  expired: number
  withdrawn: number
  delayIncreased: number
  delayDecreased: number
  activeDepartures: number
  expiredDepartures: number
  withdrawnDepartures: number
}

export interface DuplicateSummary {
  positions: number
  busPositions: number
  alertEvents: number
}

export interface Inconsistency {
  table: string
  description: string
  count: number
}

export interface IncompleteDay {
  serviceDate: string
  reason: string
}

export interface ServiceDayAttribution {
  calendarStart: string | null
  calendarEnd: string | null
  withinCalendar: number
  outsideCalendar: number
  cutoffRule: string
}

export interface Freshness {
  generatedAt: number
  newestEvent: number | null
  newestDeparture: number | null
  monitorLastSuccess: number | null
  monitorLastAttempt: number | null
  monitorHealthy: number | null
  lastAlertSample: Record<string, number | null>
}

export interface SampleSize {
  label: string
  min: number
  median: number
  max: number
  count: number
}

export interface MetricSupport {
  metric: string
  supported: boolean
  basis: string
  limitation: string | null
}

export interface DataQualityWarning {
  code: string
  message: string
  severity: 'info' | 'warning' | 'error'
}

/* Phase 8.2 — Delayfinity */

export interface DelayStats {
  sampleSize: number
  median: number | null
  p90: number | null
  min: number | null
  max: number | null
  early: number
}

export interface DelayGroup {
  label: string
  observed: DelayStats
  predicted: DelayStats
}

export interface DelayDistributionBucket {
  bucket: string
  observed: number
  predicted: number
}

export interface DelayCoverage {
  departures: number
  withObserved: number
  withPredicted: number
  observedCoverage: number
  predictedCoverage: number
}

export interface DelayScope {
  mode: 'rail' | 'bus'
  line: string | null
  direction: string | null
  station: string | null
  from: string | null
  to: string | null
}

export interface DelayReport extends CachedHistoryReport {
  generatedAt: number
  lastCollectedAt: number
  serviceRange: { from: string | null; to: string | null; days: number }
  scope: DelayScope
  summary: {
    observed: DelayStats
    predicted: DelayStats
    finalTripObserved: DelayStats
    finalTripPredicted: DelayStats
  }
  byLine: DelayGroup[]
  byDirection: DelayGroup[]
  byStation: DelayGroup[]
  byHour: DelayGroup[]
  byDayOfWeek: DelayGroup[]
  delayDistribution: DelayDistributionBucket[]
  coverage: DelayCoverage
  warnings: DataQualityWarning[]
}

export interface CoverageReport extends CachedHistoryReport {
  generatedAt: number
  lastCollectedAt: number
  schemaVersion: number
  observationPeriod: {
    first: number | null
    last: number | null
    firstDate: string | null
    lastDate: string | null
    days: number
  }
  totals: CoverageTotals
  rail: { lines: LineCoverage[]; totalLines: number; totalRuns: number; totalPositions: number; totalDepartures: number }
  bus: { routes: RouteCoverage[]; totalRoutes: number; totalPositions: number; totalVehicles: number }
  coverageByDate: DayCoverage[]
  coverageByHour: HourCoverage[]
  classification: EventClassification
  gaps: GapClassification[]
  backendDowntime: { incidents: number; totalMinutes: number | null }
  serviceDowntime: { determinable: false; note: string }
  cancellations: CancellationSummary
  predictions: PredictionSummary
  duplicates: DuplicateSummary
  inconsistencies: Inconsistency[]
  incompleteDays: IncompleteDay[]
  serviceDayAttribution: ServiceDayAttribution
  freshness: Freshness
  sampleSizes: SampleSize[]
  supportedMetrics: MetricSupport[]
  warnings: DataQualityWarning[]
}

/* Phase 8.3 — Cancellationfinity */

export type CancellationType = 'full-trip' | 'partial-trip'

export interface CancellationRecord {
  id: number
  at: number
  alertId: string | null
  alertUrl: string | null
  alertTitle: string | null
  alertText: string | null
  tripId: string | null
  serviceDate: string
  station: string | null
  stationId?: string | null
  line: string
  direction: string
  directionBasis?: 'matched-timetable' | 'unavailable'
  directionUnavailableReason?: string | null
  destination: string
  scheduledArrival: number | null
  scheduledDeparture: number | null
  type: CancellationType
  shortTurn: boolean
  finalTrip: boolean
  tripSpecific: boolean
  duplicates: number
  noticeSource?: string | null
  lastObservedAt?: number
  observations?: { id: number; at: number }[]
  reinstated: boolean
  reinstatedAt: number | null
  evidenceUrl: string | null
}

export interface CancellationGroup {
  label: string
  cancellations: number
  notices?: number
  fullTrip: number
  partialTrip: number
  finalTrip: number
}

export interface CancellationSequence {
  line: string
  direction: string
  station: string | null
  stationId?: string | null
  destination?: string
  from: number
  to: number
  trips: number
  records: number[]
}

export interface ReinstatementRecord {
  cancellationId: number
  at: number
  reinstatedAt: number
  serviceDate: string
  station: string | null
  line: string
  direction: string
  destination: string
  evidence: { kind: string; at: number; id: number }[]
}

export interface CancellationScope {
  mode: 'rail' | 'bus'
  line: string | null
  direction: string | null
  station: string | null
  from: string | null
  to: string | null
}

export interface CancellationReport extends CachedHistoryReport {
  generatedAt: number
  lastCollectedAt: number
  schemaVersion: number
  scope: CancellationScope
  serviceRange: { from: string | null; to: string | null; days: number }
  summary: {
    confirmed: number
    noticeCount?: number
    fullTrip: number
    partialTrip: number
    shortTurn: number
    finalTrip: number
    consecutive: number
    sequences: number
    reinstatements: number
    rate: number | null
    rateSupported: boolean
    scheduledDepartures: number
  }
  byRoute: CancellationGroup[]
  byStation: CancellationGroup[]
  byDirection: CancellationGroup[]
  byHour: CancellationGroup[]
  byDayOfWeek: CancellationGroup[]
  finalTrips: CancellationRecord[]
  consecutiveSequences: CancellationSequence[]
  reinstatements: ReinstatementRecord[]
  records: CancellationRecord[]
  warnings: DataQualityWarning[]
  metricSupport: MetricSupport[]
}

/* Phase 8.4 — Promotionfinity */

export type PromotionLevel = 'route' | 'station' | 'destination' | 'journey'

export interface PromotionRecord {
  id: number
  at: number
  alertId: string | null
  alertUrl: string | null
  alertTitle: string | null
  serviceDate: string
  line: string
  direction: string
  destination: string
  station: string | null
  level: PromotionLevel
  originalScheduledDeparture: number
  revisedFinalDeparture: number
  departureDeadlineChangeMs: number
  cancellationCount: number
  shortTurn: boolean
  retroactiveDeathGate: boolean
  cascadingTransferFailure: boolean
  deathGateReversal: boolean
  reversedAt: number | null
  duplicates: number
  evidenceUrl: string | null
  historicalReconstruction: boolean
  observedInRealTime: boolean
  promotionReason: string
}

export interface PromotionGroup {
  label: string
  promotions: number
  routeLevel: number
  stationLevel: number
  destinationLevel: number
  journeyLevel: number
  chained: number
  retroactiveDeathGates: number
  cascadingTransferFailures: number
  deathGateReversals: number
  medianServiceWindowReductionMs: number | null
  maxServiceWindowReductionMs: number | null
}

export interface PromotionSequence {
  line: string
  direction: string
  station: string | null
  destination: string | null
  from: number
  to: number
  promotions: number
  records: number[]
  chained: boolean
  maxReductionMs: number
}

export interface DeathGateReversalRecord {
  promotionId: number
  at: number
  reversedAt: number
  serviceDate: string
  line: string
  direction: string
  destination: string
  station: string | null
  originalDeadline: number
  promotedDeadline: number
  restoredDeadline: number
  evidence: { kind: string; at: number; id: number }[]
}

export interface CascadingFailureRecord {
  promotionId: number
  at: number
  serviceDate: string
  originLine: string
  originDirection: string
  originStation: string
  destinationLine: string
  destinationDirection: string
  destinationStation: string
  failedConnection: string
  mode: 'rail-to-bus' | 'bus-to-rail' | 'rail-to-rail' | 'bus-to-bus'
}

export interface PromotionScope {
  mode: 'rail' | 'bus'
  line: string | null
  direction: string | null
  station: string | null
  destination: string | null
  from: string | null
  to: string | null
}

export interface PromotionReport extends CachedHistoryReport {
  generatedAt: number
  lastCollectedAt: number
  schemaVersion: number
  scope: PromotionScope
  serviceRange: { from: string | null; to: string | null; days: number }
  summary: {
    totalPromotions: number
    routeLevel: number
    stationLevel: number
    destinationLevel: number
    journeyLevel: number
    chainedPromotions: number
    retroactiveDeathGates: number
    cascadingTransferFailures: number
    deathGateReversals: number
    historicalReconstructions: number
    observedInRealTime: number
    averageServiceWindowReductionMs: number | null
    medianServiceWindowReductionMs: number | null
    maxServiceWindowReductionMs: number | null
    scheduledDepartures: number
  }
  byRoute: PromotionGroup[]
  byStation: PromotionGroup[]
  byDirection: PromotionGroup[]
  byDestination: PromotionGroup[]
  byHour: PromotionGroup[]
  byDayOfWeek: PromotionGroup[]
  chainedSequences: PromotionSequence[]
  retroactiveDeathGates: PromotionRecord[]
  cascadingTransferFailures: CascadingFailureRecord[]
  deathGateReversals: DeathGateReversalRecord[]
  records: PromotionRecord[]
  warnings: DataQualityWarning[]
  metricSupport: MetricSupport[]
  observationCoverage: {
    totalServiceDays: number
    daysWithPromotions: number
    /** Days with archived feed evidence; optional for compatibility with older cached reports. */
    daysWithObservations?: number
    sampleSize: number
    completeness: number
  }
}

/* Phase 8.5 — Predictionfinity */

export type PredictionHorizon = 1 | 3 | 5 | 10 | 15 | 30

export interface PredictionAccuracyStats {
  sampleSize: number
  meanAbsoluteErrorSeconds: number | null
  medianAbsoluteErrorSeconds: number | null
  rmseSeconds: number | null
  p90AbsoluteErrorSeconds: number | null
  biasSeconds: number | null
}

export interface PredictionAccuracyGroup {
  label: string
  horizons: Record<PredictionHorizon, PredictionAccuracyStats>
}

export interface PredictionStabilityStats {
  totalPredictions: number
  suddenChanges: number
  countdownResets: number
  frozenPredictions: number
  disappearingPredictions: number
  reappearingPredictions: number
  oscillationEvents: number
  persistingBeyondTarget: number
}

export interface PredictionStabilityGroup {
  label: string
  stats: PredictionStabilityStats
}

export interface CancellationPredictionStats {
  confirmedCancellationsWithPredictions: number
  predictionsPersistingAfterCancellation: number
  countdownResetsAfterCancellation: number
  predictionsReappearingForCancelledTrips: number
  reinstatementPredictions: number
  meanPersistenceMs: number | null
  medianPersistenceMs: number | null
}

export interface FinalTripPredictionStats {
  originalFinalDepartures: number
  promotedUltimateDepartures: number
  finalViableJourneyPredictions: number
  instabilityNearDeathGates: number
  predictionsPersistingForCancelledUltimateTrips: number
  predictionChangesAffectingFinalConnections: number
}

export interface PredictionScope {
  mode: 'rail' | 'bus'
  line: string | null
  direction: string | null
  station: string | null
  from: string | null
  to: string | null
  finalTripsOnly: boolean
}

export interface PredictionReport extends CachedHistoryReport {
  generatedAt: number
  lastCollectedAt: number
  schemaVersion: number
  scope: PredictionScope
  serviceRange: { from: string | null; to: string | null; days: number }
  summary: {
    totalPredictionsAnalyzed: number
    totalTripStopEvents: number
    accuracyAvailable: boolean
    stabilityAvailable: boolean
    cancellationIntegrationAvailable: boolean
    finalTripIntegrationAvailable: boolean
  }
  accuracyByHorizon: PredictionAccuracyGroup[]
  accuracyByRoute: PredictionAccuracyGroup[]
  accuracyByStation: PredictionAccuracyGroup[]
  accuracyByDirection: PredictionAccuracyGroup[]
  accuracyByHour: PredictionAccuracyGroup[]
  accuracyByDayOfWeek: PredictionAccuracyGroup[]
  stabilityByRoute: PredictionStabilityGroup[]
  stabilityByStation: PredictionStabilityGroup[]
  cancellationPredictions: CancellationPredictionStats
  finalTripPredictions: FinalTripPredictionStats
  observationCoverage: {
    totalServiceDays: number
    daysWithPredictions: number
    daysWithVerifiedObservations: number
    predictionSampleSize: number
    verifiedObservationSampleSize: number
    completeness: number
  }
  warnings: DataQualityWarning[]
  metricSupport: MetricSupport[]
}

/* Phase 8.6 — Reliabilityfinity */

export type TransferMode = 'rail-to-rail' | 'rail-to-bus' | 'bus-to-rail' | 'bus-to-bus'

export type FeasibilityBasis = 'scheduled' | 'predicted' | 'observed'

export type RiskClassification = 'comfortable' | 'narrow' | 'critical' | 'infeasible' | 'unknown'

export interface TransferConnection {
  id: number
  serviceDate: string
  transferStation: string
  incomingRoute: string
  incomingMode: 'rail' | 'bus'
  incomingDirection: string
  incomingDestination: string
  incomingTripId: string | null
  incomingScheduledArrival: number
  incomingPredictedArrival: number | null
  incomingObservedArrival: number | null
  connectingRoute: string
  connectingMode: 'rail' | 'bus'
  connectingDirection: string
  connectingDestination: string
  connectingTripId: string | null
  connectingScheduledDeparture: number
  connectingPredictedDeparture: number | null
  connectingObservedDeparture: number | null
  requiredTransferTimeMs: number
  boardingBufferMs: number
  scheduledMarginMs: number
  predictedMarginMs: number | null
  observedMarginMs: number | null
  scheduledFeasible: boolean
  predictedFeasible: boolean | null
  observedFeasible: boolean | null
  finalConnection: boolean
  ultimatePromotion: boolean
  chainedPromotion: boolean
  retroactiveDeathGate: boolean
  cascadingFailure: boolean
  deathGateReversal: boolean
  confirmedReinstatement: boolean
  serviceWindowReductionMs: number | null
  transferMode: TransferMode
}

export interface TransferMarginStats {
  sampleSize: number
  medianMs: number | null
  p10Ms: number | null
  p25Ms: number | null
  minMs: number | null
  maxMs: number | null
  negativeCount: number
  negativePercent: number | null
}

export interface HistoricalReliability {
  // Interpret with ReliabilityReport.scope.mode. The legacy bus report uses modeled
  // connection counts, predicted margins and service-day coverage in these fields;
  // it does not supply observed feasibility outcomes. Rail uses observed connections.
  observedFeasibleCount: number
  observedInfeasibleCount: number
  observedFeasibleRate: number | null
  observedInfeasibleRate: number | null
  medianTransferMarginMs: number | null
  p10TransferMarginMs: number | null
  cancellationFailureCount: number
  delayFailureCount: number
  finalConnectionVulnerabilityCount: number
  sampleSize: number
  observationCoverage: number
  evidenceQuality: 'sufficient' | 'sparse' | 'insufficient'
}

export interface CascadingStrandEvent {
  id: number
  serviceDate: string
  originStation: string
  destinationStation: string
  incomingRoute: string
  incomingMode: 'rail' | 'bus'
  connectingRoute: string
  connectingMode: 'rail' | 'bus'
  transferStation: string
  incomingDelayMs: number | null
  incomingCancelled: boolean
  connectingCancelled: boolean
  noLaterFeasibleConnection: boolean
  noAlternativeJourney: boolean
  scheduledVulnerability: boolean
  predictedFailure: boolean
  observedInfeasibility: boolean
  confirmedCancellation: boolean
  cascadingFailure: boolean
  unknownOutcome: boolean
}

export interface HistoricalRescue {
  id: number
  serviceDate: string
  originalJourneySignature: string
  alternativeJourneySignature: string
  alternativeTransferStation: string | null
  alternativeRoute: string | null
  additionalTravelTimeMs: number
  additionalWalkMs: number
  remainingDepartureOpportunities: number
  rescueMarginMs: number
  reconstructedFromHistory: boolean
  identifiedInRealTime: boolean
}

export interface ServiceWindowReduction {
  serviceDate: string
  route: string
  direction: string
  station: string | null
  destination: string
  originalFinalDeparture: number
  promotedFinalDeparture: number
  reductionMs: number
  promotionCount: number
  chained: boolean
  retroactiveDeathGate: boolean
  deathGateReversal: boolean
}

export interface ReliabilityScope {
  mode: 'rail' | 'bus'
  line: string | null
  direction: string | null
  station: string | null
  destination: string | null
  from: string | null
  to: string | null
  transferStation: string | null
  incomingRoute: string | null
  connectingRoute: string | null
  transferMode: TransferMode | null
  timeOfDay: string | null
  dayOfWeek: string | null
  finalConnectionsOnly: boolean
  evidenceQuality: 'all' | 'observed' | 'predicted' | 'scheduled'
}

export interface ReliabilityReport extends CachedHistoryReport {
  generatedAt: number
  lastCollectedAt: number
  schemaVersion: number
  scope: ReliabilityScope
  serviceRange: { from: string | null; to: string | null; days: number }
  summary: {
    totalConnectionsAnalyzed: number
    scheduledFeasible: number
    predictedFeasible: number
    observedFeasible: number
    observedInfeasible: number
    medianScheduledMarginMs: number | null
    medianPredictedMarginMs: number | null
    medianObservedMarginMs: number | null
    p10ScheduledMarginMs: number | null
    p10PredictedMarginMs: number | null
    p10ObservedMarginMs: number | null
    negativeScheduledMargins: number
    negativePredictedMargins: number
    negativeObservedMargins: number
    cancellationRelatedFailures: number
    delayRelatedFailures: number
    finalConnectionVulnerabilities: number
    cascadingJourneyFailures: number
    historicalRescues: number
    serviceWindowReductions: number
    observationCoverage: number
  }
  connectionsByTransferStation: TransferStationGroup[]
  connectionsByIncomingRoute: TransferRouteGroup[]
  connectionsByConnectingRoute: TransferRouteGroup[]
  connectionsByTransferMode: TransferModeGroup[]
  connectionsByHour: TransferHourGroup[]
  connectionsByDayOfWeek: TransferDayGroup[]
  historicalReliability: HistoricalReliability
  cascadingStrandEvents: CascadingStrandEvent[]
  historicalRescues: HistoricalRescue[]
  serviceWindowReductions: ServiceWindowReduction[]
  riskClassificationCounts: Record<RiskClassification, number>
  transferMarginDistribution: MarginDistributionBucket[]
  warnings: DataQualityWarning[]
  metricSupport: MetricSupport[]
  observationCoverage: {
    totalServiceDays: number
    daysWithConnections: number
    sampleSize: number
    completeness: number
  }
}

export interface TransferStationGroup {
  label: string
  connections: number
  scheduledFeasible: number
  predictedFeasible: number
  observedFeasible: number
  observedInfeasible: number
  medianScheduledMarginMs: number | null
  medianObservedMarginMs: number | null
  p10ObservedMarginMs: number | null
  cancellations: number
  delays: number
  finalConnectionVulnerabilities: number
  cascadingFailures: number
}

export interface TransferRouteGroup {
  label: string
  connections: number
  scheduledFeasible: number
  predictedFeasible: number
  observedFeasible: number
  observedInfeasible: number
  medianScheduledMarginMs: number | null
  medianObservedMarginMs: number | null
  p10ObservedMarginMs: number | null
  cancellations: number
  delays: number
  finalConnectionVulnerabilities: number
  cascadingFailures: number
}

export interface TransferModeGroup {
  label: string
  mode: TransferMode
  connections: number
  scheduledFeasible: number
  predictedFeasible: number
  observedFeasible: number
  observedInfeasible: number
  medianScheduledMarginMs: number | null
  medianObservedMarginMs: number | null
  p10ObservedMarginMs: number | null
  cancellations: number
  delays: number
  finalConnectionVulnerabilities: number
  cascadingFailures: number
}

export interface TransferHourGroup {
  label: string
  connections: number
  scheduledFeasible: number
  predictedFeasible: number
  observedFeasible: number
  observedInfeasible: number
  medianScheduledMarginMs: number | null
  medianObservedMarginMs: number | null
  p10ObservedMarginMs: number | null
  cancellations: number
  delays: number
}

export interface TransferDayGroup {
  label: string
  connections: number
  scheduledFeasible: number
  predictedFeasible: number
  observedFeasible: number
  observedInfeasible: number
  medianScheduledMarginMs: number | null
  medianObservedMarginMs: number | null
  p10ObservedMarginMs: number | null
  cancellations: number
  delays: number
}

export interface MarginDistributionBucket {
  bucket: string
  scheduled: number
  predicted: number
  observed: number
}

/* Phase 8.8 — Trendfinity */

export type TrendWindowPreset = 7 | 14 | 30 | 90

export type TrendClassification = 'improving' | 'worsening' | 'stable'
  | 'insufficient-evidence' | 'not-comparable'

export type TrendDirection = 'higher-is-worse' | 'higher-is-better' | 'neutral'

export type TrendUnit = 'count' | 'percent' | 'minutes' | 'seconds' | 'milliseconds' | 'ratio'

export type TrendFamily = 'delay' | 'cancellation' | 'reliability' | 'promotion' | 'coverage'

export interface TrendThresholds {
  minSampleSize: number
  minServiceDays: number
  minCoverage: number
  minCompleteness: number
  minAbsoluteChange: number
  minRelativeChangePercent: number
  minPercentagePointChange: number
  maxIncompleteServiceDayRatio: number
}

export interface TrendWindow {
  from: string
  to: string
  days: number
  label: string
}

export interface TrendPeriodData {
  window: TrendWindow
  calendarDays: number
  observationServiceDays: number
  scheduledServiceDays: number
  serviceDaysWithData: number
  missingServiceDays: number
  partialServiceDays: number
  incompleteServiceDays: number
  incompleteServiceDayRatio: number
  comparable: boolean
  comparabilityLimitations: string[]
  observationCount: number
  scheduledDepartures: number
  inferredArrivals: number
  predictions: number
  confirmedCancellations: number
  promotions: number
  coverage: number
  completeness: number
}

export interface TrendPeriodValue {
  value: number | null
  sampleSize: number
  observations: number
  serviceDays: number
  missingServiceDays: number
  partialServiceDays: number
  coverage: number
  completeness: number
  sufficient: boolean
  unavailable: boolean
  unavailableReason: string | null
  label: string
}

export interface TrendEvidence {
  currentSampleSize: number
  previousSampleSize: number
  currentObservations: number
  previousObservations: number
  currentServiceDays: number
  previousServiceDays: number
  currentMissingServiceDays: number
  previousMissingServiceDays: number
  currentPartialServiceDays: number
  previousPartialServiceDays: number
  observationCoverage: number
  completeness: number
  comparable: boolean
  comparabilityLimitations: string[]
  thresholds: TrendThresholds
  statisticalTest: 'not_performed'
  significance: 'not_assessed'
  zeroDenominator: boolean
  limitations: string[]
  dataProvenance: string[]
}

export interface TrendMetric {
  id: string
  label: string
  family: TrendFamily
  mode: 'rail' | 'bus'
  unit: TrendUnit
  direction: TrendDirection
  current: TrendPeriodValue
  previous: TrendPeriodValue
  absoluteChange: number | null
  relativeChange: number | null
  percentagePointChange: number | null
  classification: TrendClassification
  evidence: TrendEvidence
  limitations: string[]
  warnings: DataQualityWarning[]
}

export interface RecurringPattern {
  id: string
  category: 'delay' | 'cancellation' | 'connection_failure' | 'promotion' | 'reliability'
  dimension: 'mode' | 'route' | 'rail_line' | 'direction' | 'station'
    | 'day_of_week' | 'time_of_day' | 'transfer' | 'journey'
  key: string
  label: string
  metric: string
  occurrences: number
  observationCount: number
  firstServiceDate: string | null
  lastServiceDate: string | null
  severity: 'low' | 'moderate' | 'high'
  recurring: boolean
  isolated: boolean
  causation: 'not_claimed'
  evidence: {
    sampleSize: number
    observationCoverage: number
    limitations: string[]
  }
}

export interface TrendPromotionGroup {
  label: string
  promotions: number
  serviceDates: number
  routeLevel: number
  stationLevel: number
  destinationLevel: number
  journeyLevel: number
  observedInRealTime: number
  historicalReconstructions: number
  medianServiceWindowLostMinutes: number | null
  maxServiceWindowLostMinutes: number | null
}

export interface TrendPromotionSummary {
  promotionEvents: number
  distinctServiceDates: number
  routes: number
  lines: number
  directions: number
  observedInRealTime: number
  historicalReconstructions: number
  scheduledFinalDepartureMin: number | null
  scheduledFinalDepartureMax: number | null
  revisedFinalDepartureMin: number | null
  revisedFinalDepartureMax: number | null
  serviceWindowLostMinutesTotal: number
  medianServiceWindowLostMinutes: number | null
  maxServiceWindowLostMinutes: number | null
  scheduledDepartures: number
  promotionRate: number | null
}

export interface TrendPromotionEvidence {
  confirmedCancellationPromotions: number
  observedInRealTime: number
  historicalReconstructions: number
  inferredPromotions: number
  predictedPromotions: number
  unknownOutcomes: number
  currentSampleSize: number
  previousSampleSize: number
  currentObservations: number
  previousObservations: number
  currentServiceDays: number
  previousServiceDays: number
  observationCoverage: number
  completeness: number
  comparable: boolean
  comparabilityLimitations: string[]
  limitations: string[]
  note: string
}

export interface TrendPromotionTrend {
  mode: 'rail' | 'bus'
  classificationBasis: 'promotion-rate' | 'promotion-count'
  current: TrendPromotionSummary
  previous: TrendPromotionSummary
  absoluteChange: number | null
  relativeChange: number | null
  percentagePointChange: number | null
  classification: TrendClassification
  evidence: TrendPromotionEvidence
  byRoute: TrendPromotionGroup[]
  byDirection: TrendPromotionGroup[]
  byDayOfWeek: TrendPromotionGroup[]
  byTimeOfDay: TrendPromotionGroup[]
  recoveryOptions: {
    rescueCount: number
    medianAdditionalTravelMs: number | null
    meanAdditionalTravelMs: number | null
    medianRescueMarginMs: number | null
    note: string
  }
  limitations: string[]
  warnings: DataQualityWarning[]
}

export interface TrendQuery {
  window?: TrendWindowPreset | string | null
  from?: string | null
  to?: string | null
  referenceDate?: string | null
  mode?: 'rail' | 'bus' | null
  line?: string | null
  direction?: string | null
  station?: string | null
  dayOfWeek?: string | null
  timeOfDay?: string | null
  metric?: string | null
  minSampleSize?: number | null
  minCoverage?: number | null
  minCompleteness?: number | null
  minRelativeChangePercent?: number | null
  minPercentagePointChange?: number | null
  maxIncompleteServiceDayRatio?: number | null
}

export interface TrendReport extends CachedHistoryReport {
  generatedAt: number
  lastCollectedAt: number
  schemaVersion: number
  windowPreset: TrendWindowPreset | null
  anchor: { source: 'reference-date' | 'newest-retained-service-date' | 'explicit-range'; date: string | null }
  currentWindow: TrendWindow
  previousWindow: TrendWindow
  scope: {
    mode: 'rail' | 'bus'
    line: string | null
    direction: string | null
    station: string | null
    dayOfWeek: string | null
    timeOfDay: string | null
    metric: string | null
  }
  thresholds: TrendThresholds
  currentCoverage: TrendPeriodData
  previousCoverage: TrendPeriodData
  metrics: TrendMetric[]
  patterns: RecurringPattern[]
  promotions: TrendPromotionTrend
  dataProvenance: string[]
  warnings: DataQualityWarning[]
  resultLimits: { maxPatterns: number; truncatedPatterns: boolean; maxMetrics: number }
  metricSupport: MetricSupport[]
}

export interface TrendPatternsResponse extends CachedHistoryReport {
  generatedAt: number
  schemaVersion: number
  scope: TrendReport['scope']
  currentWindow: TrendWindow
  previousWindow: TrendWindow
  patterns: RecurringPattern[]
  warnings: DataQualityWarning[]
  resultLimits: { maxPatterns: number; truncatedPatterns: boolean }
}

export interface TrendPromotionsResponse extends CachedHistoryReport {
  generatedAt: number
  schemaVersion: number
  scope: TrendReport['scope']
  currentWindow: TrendWindow
  previousWindow: TrendWindow
  promotions: TrendPromotionTrend
  warnings: DataQualityWarning[]
}

/** Distinct rail departure opportunities with confirmed cancellation evidence; notices remain archived. */
export interface RailCancellationSummary extends CachedHistoryReport {
  generatedAt: number
  byRoute: { label: string; cancellations: number }[]
}

/** Freshness of a previously computed history report returned during revalidation. */
export interface HistoryReportCache {
  status: 'refreshing' | 'refresh-failed'
  cachedAt: number
  staleUntil: number
}

interface CachedHistoryReport {
  cache?: HistoryReportCache
}
