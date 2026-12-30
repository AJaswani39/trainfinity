import type {
  CancellationReport, CoverageReport, DelayReport, MetricSupport, PromotionReport, ReliabilityReport,
  RecurringPattern, DataQualityWarning, TrendClassification, TrendDirection, TrendEvidence,
  TrendFamily, TrendMetric, TrendPeriodData, TrendPeriodValue, TrendPromotionEvidence,
  TrendPromotionGroup, TrendPromotionSummary, TrendPromotionTrend, TrendQuery, TrendReport,
  TrendThresholds, TrendUnit, TrendWindow, TrendWindowPreset,
} from '../../shared/history.ts'
import { normalizeServiceDate } from './coverage.ts'
import { atlantaHour } from '../../shared/atlantaTime.ts'
import { busPassagePilotRoute, type BusStopPassage } from './busStopPassage.ts'
import {
  buildCancellationReport, affectedCancellationRecords, cancellationDepartureKey,
  type CancellationInput,
  type PositionInput,
  type ReinstatementInput,
  type ScheduledInput,
} from './cancellations.ts'
import { buildPromotionReport, type PromotionReportInputs } from './promotions.ts'
import {
  buildCascadingStrandEvents,
  buildHistoricalRescues,
  buildTransferConnections,
  summarizeReliability,
} from './reliability.ts'

const DAY_MS = 86_400_000
const MAX_PATTERNS = 200
const MAX_METRICS = 40
const PATTERN_DELAY_THRESHOLD_MINUTES = 5
const DEFAULT_WINDOW: TrendWindowPreset = 7

export const DEFAULT_TREND_THRESHOLDS: TrendThresholds = {
  minSampleSize: 10,
  minServiceDays: 3,
  minCoverage: 0.5,
  minCompleteness: 0.5,
  minAbsoluteChange: 2,
  minRelativeChangePercent: 5,
  minPercentagePointChange: 1,
  maxIncompleteServiceDayRatio: 0.1,
}

export const DATA_PROVENANCE = [
  'GTFS scheduled departures retained in the local history database',
  'Confirmed cancellation alert calls, deduplicated by trip, stop, service date, and scheduled time',
  'MARTA predictions and inferred train arrivals, never treated as confirmed departures',
  'Promotionfinity confirmed Ultimate Promotion records derived from confirmed cancellations',
  'Reliabilityfinity transfer feasibility, cascading strand, rescue, and service-window reduction analysis',
  'Coveragefinity observation coverage, incomplete-day, and freshness classification',
]

export interface DelayPatternObservation {
  departureId: number | null
  serviceDate: string
  line: string
  direction: string
  destination: string
  station: string | null
  delayMinutes: number | null
  scheduledAt: number
  at: number
}

export type TrendDelaySummary = Pick<DelayReport, 'coverage' | 'warnings'> & {
  summary: Pick<DelayReport['summary'], 'observed' | 'predicted'>
}

type TrendReliabilitySummary = ReturnType<typeof summarizeReliability>

export interface TrendRawInputs {
  generatedAt: number
  lastCollectedAt: number
  schemaVersion: number
  query: TrendQuery
  currentWindow: TrendWindow
  previousWindow: TrendWindow
  anchor: TrendReport['anchor']
  scheduled: ScheduledInput[]
  cancellations: CancellationInput[]
  reinstatements: Map<string, ReinstatementInput[]>
  positions: PositionInput[]
  delayObservations: DelayPatternObservation[]
  currentDelay: TrendDelaySummary
  previousDelay: TrendDelaySummary
  coverage: CoverageReport
  simulatedRecords: number
  openFeedGaps: number
}

interface ResolvedWindows {
  currentWindow: TrendWindow
  previousWindow: TrendWindow
  anchor: TrendReport['anchor']
  windowPreset: TrendWindowPreset | null
}

export type ParseTrendResult =
  | { ok: true; query: TrendQuery }
  | { ok: false; message: string }

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const TIME_CATEGORIES = ['morning', 'afternoon', 'evening', 'night'] as const
export type TimeOfDayCategory = typeof TIME_CATEGORIES[number]

const SUPPORTED_METRIC_IDS = new Set<string>([
  'rail-delay-observed-median',
  'rail-delay-observed-p90',
  'rail-delay-predicted-median',
  'rail-delay-observation-coverage',
  'rail-cancellation-count',
  'rail-cancellation-rate',
  'bus-delay-observed-median',
  'bus-delay-predicted-median',
  'bus-cancellation-count',
  'bus-cancellation-rate',
  'bus-skipped-stop-count',
  'bus-pilot-passage-delay',
  'bus-pilot-bracket-width',
  'bus-pilot-passage-count',
  'service-reliability-observed-feasible-rate',
  'transfer-reliability-median-margin',
  'journey-reliability-final-vulnerabilities',
  'journey-reliability-cascading-failures',
  'connection-failures-cancellation-related',
  'connection-failures-delay-related',
  'rescue-effectiveness-identified',
  'rescue-effectiveness-mean-margin',
  'last-train-promotion-count',
  'last-train-promotion-rate',
  'last-bus-promotion-count',
  'last-bus-promotion-rate',
  'historical-data-coverage',
])

export function isValidTrendMetric(metric: string): boolean {
  return SUPPORTED_METRIC_IDS.has(metric)
}

export function resolveTrendThresholds(query: TrendQuery): TrendThresholds {
  return {
    minSampleSize: positiveInteger(query.minSampleSize) ?? DEFAULT_TREND_THRESHOLDS.minSampleSize,
    minServiceDays: DEFAULT_TREND_THRESHOLDS.minServiceDays,
    minCoverage: boundedFraction(query.minCoverage) ?? DEFAULT_TREND_THRESHOLDS.minCoverage,
    minCompleteness: boundedFraction(query.minCompleteness) ?? DEFAULT_TREND_THRESHOLDS.minCompleteness,
    minAbsoluteChange: DEFAULT_TREND_THRESHOLDS.minAbsoluteChange,
    minRelativeChangePercent: boundedNonNegative(query.minRelativeChangePercent, 1000)
      ?? DEFAULT_TREND_THRESHOLDS.minRelativeChangePercent,
    minPercentagePointChange: boundedNonNegative(query.minPercentagePointChange, 1000)
      ?? DEFAULT_TREND_THRESHOLDS.minPercentagePointChange,
    maxIncompleteServiceDayRatio: boundedFraction(query.maxIncompleteServiceDayRatio)
      ?? DEFAULT_TREND_THRESHOLDS.maxIncompleteServiceDayRatio,
  }
}

function positiveInteger(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null
  const rounded = Math.round(value)
  return rounded > 0 ? rounded : null
}

function boundedFraction(value: number | null | undefined): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null
  return value >= 0 && value <= 1 ? value : null
}

function boundedNonNegative(value: number | null | undefined, maximum: number): number | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null
  return value >= 0 && value <= maximum ? value : null
}

function firstString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim()
    return trimmed === '' ? undefined : trimmed
  }
  if (Array.isArray(value) && typeof value[0] === 'string') {
    const trimmed = value[0].trim()
    return trimmed === '' ? undefined : trimmed
  }
  return undefined
}

function numericField(input: Record<string, unknown>, key: string): number | null {
  const text = firstString(input[key])
  if (text === undefined || text === '') return null
  const parsed = Number(text)
  return Number.isFinite(parsed) ? parsed : NaN
}

function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const time = Date.parse(`${value}T00:00:00Z`)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}

function addDays(value: string, days: number): string {
  return new Date(Date.parse(`${value}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1
}

export function normalizeTrendDayOfWeek(value: string | null): string | null {
  if (value === null || value.trim() === '') return null
  const text = value.trim()
  const index = Number(text)
  if (Number.isInteger(index) && index >= 0 && index <= 6) return DAY_NAMES[index]
  const matched = DAY_NAMES.find(day => day.toLowerCase() === text.toLowerCase())
  return matched ?? null
}

export function normalizeTrendTimeOfDay(value: string | null): TimeOfDayCategory | null {
  if (value === null || value.trim() === '') return null
  const matched = TIME_CATEGORIES.find(category => category === value.trim().toLowerCase())
  return matched ?? null
}

export function parseTrendQuery(input: Record<string, unknown>): ParseTrendResult {
  const from = firstString(input.from)
  const to = firstString(input.to)
  const referenceDate = firstString(input.referenceDate)
  const mode = firstString(input.mode) ?? 'rail'
  const windowText = firstString(input.window)

  if (mode !== 'rail' && mode !== 'bus') return { ok: false, message: 'mode must be "rail" or "bus".' }
  if (from !== undefined && !isValidIsoDate(from)) return { ok: false, message: 'from must be a valid YYYY-MM-DD date.' }
  if (to !== undefined && !isValidIsoDate(to)) return { ok: false, message: 'to must be a valid YYYY-MM-DD date.' }
  if (from !== undefined && to !== undefined && to < from) {
    return { ok: false, message: 'The end date must be on or after the start date.' }
  }
  if ((from === undefined) !== (to === undefined)) {
    return { ok: false, message: 'Both from and to are required when a date range is provided.' }
  }
  if (from !== undefined && to !== undefined && daysBetween(from, to) > 90) {
    return { ok: false, message: 'A historical window may not exceed 90 days.' }
  }
  if (referenceDate !== undefined && !isValidIsoDate(referenceDate)) {
    return { ok: false, message: 'referenceDate must be a valid YYYY-MM-DD date.' }
  }
  if (windowText !== undefined) {
    const preset = Number(windowText)
    if (![7, 14, 30, 90].includes(preset)) {
      return { ok: false, message: 'window must be one of 7, 14, 30, or 90.' }
    }
  }

  const line = firstString(input.line)
  if (line !== undefined && line.length > 24) return { ok: false, message: 'line is too long.' }
  const direction = firstString(input.direction)
  if (direction !== undefined && direction.length > 4) return { ok: false, message: 'direction is too long.' }
  const station = firstString(input.station)
  if (station !== undefined && station.length > 120) return { ok: false, message: 'station is too long.' }

  const dayOfWeek = normalizeTrendDayOfWeek(firstString(input.dayOfWeek) ?? null)
  if (firstString(input.dayOfWeek) !== undefined && dayOfWeek === null) {
    return { ok: false, message: 'dayOfWeek must be a day name or a Sunday=0..Saturday=6 index.' }
  }
  const timeOfDay = normalizeTrendTimeOfDay(firstString(input.timeOfDay) ?? null)
  if (firstString(input.timeOfDay) !== undefined && timeOfDay === null) {
    return { ok: false, message: 'timeOfDay must be morning, afternoon, evening, or night.' }
  }
  const metric = firstString(input.metric) ?? null
  if (metric !== null && !isValidTrendMetric(metric)) {
    return { ok: false, message: `Unsupported metric "${metric}".` }
  }

  const minSampleSize = numericField(input, 'minSampleSize')
  if (Number.isNaN(minSampleSize)) return { ok: false, message: 'minSampleSize must be a number.' }
  if (minSampleSize !== null && (!Number.isInteger(minSampleSize) || minSampleSize < 1 || minSampleSize > 100_000)) {
    return { ok: false, message: 'minSampleSize must be a positive integer.' }
  }
  const minCoverage = numericField(input, 'minCoverage')
  if (Number.isNaN(minCoverage)) return { ok: false, message: 'minCoverage must be a number.' }
  if (minCoverage !== null && (minCoverage < 0 || minCoverage > 1)) {
    return { ok: false, message: 'minCoverage must be between 0 and 1.' }
  }
  const minCompleteness = numericField(input, 'minCompleteness')
  if (Number.isNaN(minCompleteness)) return { ok: false, message: 'minCompleteness must be a number.' }
  if (minCompleteness !== null && (minCompleteness < 0 || minCompleteness > 1)) {
    return { ok: false, message: 'minCompleteness must be between 0 and 1.' }
  }
  const minRelativeChangePercent = numericField(input, 'minRelativeChangePercent')
  if (Number.isNaN(minRelativeChangePercent)) return { ok: false, message: 'minRelativeChangePercent must be a number.' }
  if (minRelativeChangePercent !== null && (minRelativeChangePercent < 0 || minRelativeChangePercent > 1000)) {
    return { ok: false, message: 'minRelativeChangePercent must be between 0 and 1000.' }
  }
  const minPercentagePointChange = numericField(input, 'minPercentagePointChange')
  if (Number.isNaN(minPercentagePointChange)) return { ok: false, message: 'minPercentagePointChange must be a number.' }
  if (minPercentagePointChange !== null && (minPercentagePointChange < 0 || minPercentagePointChange > 1000)) {
    return { ok: false, message: 'minPercentagePointChange must be between 0 and 1000.' }
  }
  const maxIncompleteServiceDayRatio = numericField(input, 'maxIncompleteServiceDayRatio')
  if (Number.isNaN(maxIncompleteServiceDayRatio)) return { ok: false, message: 'maxIncompleteServiceDayRatio must be a number.' }
  if (maxIncompleteServiceDayRatio !== null && (maxIncompleteServiceDayRatio < 0 || maxIncompleteServiceDayRatio > 1)) {
    return { ok: false, message: 'maxIncompleteServiceDayRatio must be between 0 and 1.' }
  }

  const query: TrendQuery = {
    window: windowText === undefined ? DEFAULT_WINDOW : Number(windowText) as TrendWindowPreset,
    from: from ?? null,
    to: to ?? null,
    referenceDate: referenceDate ?? null,
    mode,
    line: line?.toUpperCase() ?? null,
    direction: direction?.toUpperCase() ?? null,
    station: station ?? null,
    dayOfWeek,
    timeOfDay: timeOfDay ?? null,
    metric,
    minSampleSize: minSampleSize === null ? null : Math.round(minSampleSize),
    minCoverage,
    minCompleteness,
    minRelativeChangePercent,
    minPercentagePointChange,
    maxIncompleteServiceDayRatio,
  }
  return { ok: true, query }
}

export function resolveTrendWindows(query: TrendQuery, newestServiceDate: string): ResolvedWindows {
  const from = query.from
  const to = query.to
  if (from !== null && from !== undefined && to !== null && to !== undefined) {
    const days = daysBetween(from, to)
    if (days > 90) throw new Error('A historical window may not exceed 90 days.')
    return {
      currentWindow: { from, to, days, label: `Current ${days}-day window` },
      previousWindow: {
        from: addDays(from, -days),
        to: addDays(from, -1),
        days,
        label: `Preceding ${days}-day window`,
      },
      anchor: { source: 'explicit-range', date: to },
      windowPreset: null,
    }
  }

  const preset = (query.window === null || query.window === undefined ? DEFAULT_WINDOW : query.window) as TrendWindowPreset
  if (![7, 14, 30, 90].includes(preset)) throw new Error('window must be one of 7, 14, 30, or 90.')
  const anchorDate = query.referenceDate ?? newestServiceDate
  if (!isValidIsoDate(anchorDate)) throw new Error('referenceDate must be a valid YYYY-MM-DD date.')
  const currentFrom = addDays(anchorDate, -(preset - 1))
  const previousTo = addDays(anchorDate, -preset)
  const previousFrom = addDays(anchorDate, -(preset * 2 - 1))
  return {
    currentWindow: { from: currentFrom, to: anchorDate, days: preset, label: `Last ${preset} days` },
    previousWindow: { from: previousFrom, to: previousTo, days: preset, label: `Preceding ${preset} days` },
    anchor: { source: query.referenceDate !== null ? 'reference-date' : 'newest-retained-service-date', date: anchorDate },
    windowPreset: preset,
  }
}

export function dayOfWeekLabel(serviceDate: string): string {
  const index = new Date(normalizeServiceDate(serviceDate) + 'T00:00:00Z').getUTCDay()
  return DAY_NAMES[index]
}

export function hourCategory(at: number): TimeOfDayCategory {
  const hour = atlantaHour(at)
  if (hour >= 5 && hour < 12) return 'morning'
  if (hour >= 12 && hour < 17) return 'afternoon'
  if (hour >= 17 && hour < 22) return 'evening'
  return 'night'
}

export function timeOfDayLabel(category: TimeOfDayCategory): string {
  return category.charAt(0).toUpperCase() + category.slice(1)
}

export function median(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((left, right) => left - right)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

export function mean(values: number[]): number | null {
  if (values.length === 0) return null
  return values.reduce((sum, value) => sum + value, 0) / values.length
}

function* dateRange(from: string, to: string): Generator<string> {
  let current = Date.parse(`${from}T00:00:00Z`)
  const end = Date.parse(`${to}T00:00:00Z`)
  while (current <= end) {
    yield new Date(current).toISOString().slice(0, 10)
    current += DAY_MS
  }
}

function sliceDates<T>(rows: T[], serviceDateOf: (row: T) => string, window: TrendWindow): T[] {
  return rows.filter(row => {
    const date = normalizeServiceDate(serviceDateOf(row))
    return date >= window.from && date <= window.to
  })
}

interface PeriodDataInput {
  window: TrendWindow
  coverage: CoverageReport
  scheduled: ScheduledInput[]
  cancellations: CancellationInput[]
  promotion: PromotionReport
  delayObservations: DelayPatternObservation[]
  thresholds: TrendThresholds
}

export function buildPeriodData(input: PeriodDataInput): TrendPeriodData {
  const { window, coverage, scheduled, cancellations, promotion, delayObservations, thresholds } = input
  const byDate = new Map(coverage.coverageByDate.map(day => [normalizeServiceDate(day.serviceDate), day]))
  const scheduledDates = new Set(scheduled.map(row => normalizeServiceDate(row.serviceDate)))
  let observationServiceDays = 0
  let scheduledServiceDays = 0
  let missingServiceDays = 0
  let partialServiceDays = 0
  let observationCount = 0
  let predictions = 0

  for (const date of dateRange(window.from, window.to)) {
    const day = byDate.get(date)
    if (day) {
      observationServiceDays += 1
      observationCount += day.events
      predictions += day.predictions
    } else {
      missingServiceDays += 1
    }
    if (scheduledDates.has(date)) scheduledServiceDays += 1
    if (day && !day.complete) partialServiceDays += 1
  }

  const calendarDays = window.days
  const incompleteServiceDays = missingServiceDays + partialServiceDays
  const incompleteServiceDayRatio = calendarDays === 0 ? 0 : incompleteServiceDays / calendarDays
  const comparable = incompleteServiceDayRatio <= thresholds.maxIncompleteServiceDayRatio
    && scheduledServiceDays > 0
    && observationServiceDays > 0
  const comparabilityLimitations: string[] = []
  if (missingServiceDays > 0) {
    comparabilityLimitations.push(`${missingServiceDays} calendar day(s) in the window have no retained observations.`)
  }
  if (partialServiceDays > 0) {
    comparabilityLimitations.push(`${partialServiceDays} service day(s) have incomplete observation coverage.`)
  }
  if (!comparable && incompleteServiceDayRatio > thresholds.maxIncompleteServiceDayRatio) {
    comparabilityLimitations.push('Incomplete days exceed the configured ratio; the periods are not compared as equivalent complete service periods.')
  }
  if (scheduledServiceDays === 0) comparabilityLimitations.push('No scheduled departures are retained for the window.')
  if (observationServiceDays === 0) comparabilityLimitations.push('No observations are retained for the window.')

  return {
    window,
    calendarDays,
    observationServiceDays,
    scheduledServiceDays,
    serviceDaysWithData: observationServiceDays,
    missingServiceDays,
    partialServiceDays,
    incompleteServiceDays,
    incompleteServiceDayRatio,
    comparable,
    comparabilityLimitations,
    observationCount,
    scheduledDepartures: scheduled.length,
    inferredArrivals: delayObservations.length,
    predictions,
    confirmedCancellations: new Set(cancellations.map(cancellationDepartureKey)).size,
    promotions: promotion.summary.totalPromotions,
    coverage: calendarDays === 0 ? 0 : observationServiceDays / calendarDays,
    completeness: calendarDays === 0 ? 0 : scheduledServiceDays / calendarDays,
  }
}

interface ClassificationInput {
  value: number | null
  sampleSize: number
  coverage: number
  completeness: number
  serviceDays?: number
  unavailable: boolean
  unavailableReason: string | null
}

export interface ClassificationResult {
  classification: TrendClassification
  absoluteChange: number | null
  relativeChange: number | null
  percentagePointChange: number | null
  zeroDenominator: boolean
}

export function classifyValues(
  current: ClassificationInput,
  previous: ClassificationInput,
  direction: TrendDirection,
  unit: TrendUnit,
  thresholds: TrendThresholds,
  comparable: boolean,
): ClassificationResult {
  const absoluteChange = current.value !== null && previous.value !== null
    ? current.value - previous.value
    : null
  const relativeChange = absoluteChange === null || previous.value === null || previous.value === 0
    ? null
    : (absoluteChange / Math.abs(previous.value)) * 100
  const percentagePointChange = unit === 'percent' && absoluteChange !== null ? absoluteChange : null
  const zeroDenominator = previous.value === 0

  if (current.unavailable || previous.unavailable || current.value === null || previous.value === null) {
    return { classification: 'insufficient-evidence', absoluteChange, relativeChange, percentagePointChange, zeroDenominator }
  }
  if (!comparable) {
    return { classification: 'not-comparable', absoluteChange, relativeChange, percentagePointChange, zeroDenominator }
  }
  if (current.sampleSize < thresholds.minSampleSize || previous.sampleSize < thresholds.minSampleSize
    || current.coverage < thresholds.minCoverage || previous.coverage < thresholds.minCoverage
    || current.completeness < thresholds.minCompleteness || previous.completeness < thresholds.minCompleteness
    || (current.serviceDays ?? 0) < thresholds.minServiceDays || (previous.serviceDays ?? 0) < thresholds.minServiceDays) {
    return { classification: 'insufficient-evidence', absoluteChange, relativeChange, percentagePointChange, zeroDenominator }
  }

  const threshold = unit === 'percent'
    ? thresholds.minPercentagePointChange
    : thresholds.minAbsoluteChange
  const meaningful = absoluteChange !== null
    && Math.abs(absoluteChange) >= threshold
    && (previous.value === 0 || unit === 'percent' || Math.abs(relativeChange ?? 0) >= thresholds.minRelativeChangePercent)
  if (!meaningful || current.value === previous.value) {
    return { classification: 'stable', absoluteChange, relativeChange, percentagePointChange, zeroDenominator }
  }
  if (direction === 'higher-is-worse') return { classification: current.value! > previous.value! ? 'worsening' : 'improving', absoluteChange, relativeChange, percentagePointChange, zeroDenominator }
  if (direction === 'higher-is-better') return { classification: current.value! > previous.value! ? 'improving' : 'worsening', absoluteChange, relativeChange, percentagePointChange, zeroDenominator }
  return { classification: 'stable', absoluteChange, relativeChange, percentagePointChange, zeroDenominator }
}

interface MetricValueInput extends ClassificationInput {
  observations: number
  label: string
}

interface BuildMetricInput {
  id: string
  label: string
  family: TrendFamily
  mode: 'rail' | 'bus'
  unit: TrendUnit
  direction: TrendDirection
  current: MetricValueInput
  previous: MetricValueInput
  currentData: TrendPeriodData
  previousData: TrendPeriodData
  thresholds: TrendThresholds
  limitations?: string[]
  warnings?: DataQualityWarning[]
}

function valueInput(
  value: number | null,
  sampleSize: number,
  observations: number,
  coverage: number,
  completeness: number,
  unavailable: boolean,
  unavailableReason: string | null,
  label: string,
): MetricValueInput {
  return { value, sampleSize, observations, coverage, completeness, unavailable, unavailableReason, label }
}

function buildMetric(input: BuildMetricInput): TrendMetric {
  const comparable = input.currentData.comparable && input.previousData.comparable
  const result = classifyValues(
    { ...input.current, serviceDays: input.currentData.scheduledServiceDays },
    { ...input.previous, serviceDays: input.previousData.scheduledServiceDays },
    input.direction,
    input.unit,
    input.thresholds,
    comparable,
  )
  const limitations = new Set<string>(input.limitations ?? [])
  for (const limitation of input.currentData.comparabilityLimitations) limitations.add(limitation)
  for (const limitation of input.previousData.comparabilityLimitations) limitations.add(limitation)
  if (result.zeroDenominator) {
    limitations.add('The previous period had a zero denominator; relative change is undefined and the absolute/percentage-point change is reported instead.')
  }
  if (!comparable) limitations.add('The periods are not comparable as equivalent complete service periods.')
  if (input.current.unavailable && input.current.unavailableReason) limitations.add(`Current period: ${input.current.unavailableReason}`)
  if (input.previous.unavailable && input.previous.unavailableReason) limitations.add(`Previous period: ${input.previous.unavailableReason}`)
  limitations.add('No statistical test was performed; the classification is threshold-based and does not establish statistical significance.')

  const current: TrendPeriodValue = {
    value: input.current.value,
    sampleSize: input.current.sampleSize,
    observations: input.current.observations,
    serviceDays: input.currentData.scheduledServiceDays,
    missingServiceDays: input.currentData.missingServiceDays,
    partialServiceDays: input.currentData.partialServiceDays,
    coverage: input.current.coverage,
    completeness: input.current.completeness,
    sufficient: !input.current.unavailable
      && input.current.value !== null
      && input.current.sampleSize >= input.thresholds.minSampleSize
      && input.current.coverage >= input.thresholds.minCoverage
      && input.current.completeness >= input.thresholds.minCompleteness
      && input.currentData.scheduledServiceDays >= input.thresholds.minServiceDays,
    unavailable: input.current.unavailable,
    unavailableReason: input.current.unavailableReason,
    label: input.current.label,
  }
  const previous: TrendPeriodValue = {
    value: input.previous.value,
    sampleSize: input.previous.sampleSize,
    observations: input.previous.observations,
    serviceDays: input.previousData.scheduledServiceDays,
    missingServiceDays: input.previousData.missingServiceDays,
    partialServiceDays: input.previousData.partialServiceDays,
    coverage: input.previous.coverage,
    completeness: input.previous.completeness,
    sufficient: !input.previous.unavailable
      && input.previous.value !== null
      && input.previous.sampleSize >= input.thresholds.minSampleSize
      && input.previous.coverage >= input.thresholds.minCoverage
      && input.previous.completeness >= input.thresholds.minCompleteness
      && input.previousData.scheduledServiceDays >= input.thresholds.minServiceDays,
    unavailable: input.previous.unavailable,
    unavailableReason: input.previous.unavailableReason,
    label: input.previous.label,
  }

  const evidence: TrendEvidence = {
    currentSampleSize: input.current.sampleSize,
    previousSampleSize: input.previous.sampleSize,
    currentObservations: input.current.observations,
    previousObservations: input.previous.observations,
    currentServiceDays: input.currentData.scheduledServiceDays,
    previousServiceDays: input.previousData.scheduledServiceDays,
    currentMissingServiceDays: input.currentData.missingServiceDays,
    previousMissingServiceDays: input.previousData.missingServiceDays,
    currentPartialServiceDays: input.currentData.partialServiceDays,
    previousPartialServiceDays: input.previousData.partialServiceDays,
    observationCoverage: (input.currentData.coverage + input.previousData.coverage) / 2,
    completeness: (input.currentData.completeness + input.previousData.completeness) / 2,
    comparable,
    comparabilityLimitations: [...input.currentData.comparabilityLimitations, ...input.previousData.comparabilityLimitations],
    thresholds: input.thresholds,
    statisticalTest: 'not_performed',
    significance: 'not_assessed',
    zeroDenominator: result.zeroDenominator,
    limitations: [...limitations],
    dataProvenance: DATA_PROVENANCE,
  }

  return {
    id: input.id,
    label: input.label,
    family: input.family,
    mode: input.mode,
    unit: input.unit,
    direction: input.direction,
    current,
    previous,
    absoluteChange: result.absoluteChange,
    relativeChange: result.relativeChange,
    percentagePointChange: result.percentagePointChange,
    classification: result.classification,
    evidence,
    limitations: [...limitations],
    warnings: input.warnings ?? [],
  }
}

function delayStats(report: TrendDelaySummary, evidence: 'observed' | 'predicted') {
  return evidence === 'observed' ? report.summary.observed : report.summary.predicted
}

function delayCoverage(report: TrendDelaySummary, evidence: 'observed' | 'predicted') {
  return evidence === 'observed' ? report.coverage.observedCoverage : report.coverage.predictedCoverage
}

function buildDelayMetric(
  id: string,
  label: string,
  mode: 'rail' | 'bus',
  evidence: 'observed' | 'predicted',
  stat: 'median' | 'p90',
  currentReport: TrendDelaySummary,
  previousReport: TrendDelaySummary,
  currentData: TrendPeriodData,
  previousData: TrendPeriodData,
  thresholds: TrendThresholds,
): TrendMetric {
  const currentStats = delayStats(currentReport, evidence)
  const previousStats = delayStats(previousReport, evidence)
  const currentValue = currentStats[stat] === null ? null : currentStats[stat]! / 60
  const previousValue = previousStats[stat] === null ? null : previousStats[stat]! / 60
  const unavailable = currentStats.sampleSize === 0 || currentStats[stat] === null
  const reason = currentStats.sampleSize === 0
    ? `No ${evidence} delay observations are retained for the window.`
    : `The ${evidence} ${stat} is unavailable for the window.`
  return buildMetric({
    id,
    label,
    family: 'delay',
    mode,
    unit: 'minutes',
    direction: 'higher-is-worse',
    current: valueInput(currentValue, currentStats.sampleSize, currentStats.sampleSize,
      delayCoverage(currentReport, evidence), currentData.completeness, unavailable, unavailable ? reason : null,
      `${evidence} delay ${stat}`),
    previous: valueInput(previousValue, previousStats.sampleSize, previousStats.sampleSize,
      delayCoverage(previousReport, evidence), previousData.completeness, false, null,
      `${evidence} delay ${stat}`),
    currentData,
    previousData,
    thresholds,
  })
}

function buildCancellationCountMetric(
  id: string,
  label: string,
  mode: 'rail' | 'bus',
  currentReport: CancellationReport,
  previousReport: CancellationReport,
  currentData: TrendPeriodData,
  previousData: TrendPeriodData,
  thresholds: TrendThresholds,
): TrendMetric {
  return buildMetric({
    id,
    label,
    family: 'cancellation',
    mode,
    unit: 'count',
    direction: 'higher-is-worse',
    current: valueInput(currentReport.summary.confirmed, currentReport.summary.scheduledDepartures,
      currentReport.summary.confirmed, currentData.coverage, currentData.completeness, false, null, 'Confirmed cancellations'),
    previous: valueInput(previousReport.summary.confirmed, previousReport.summary.scheduledDepartures,
      previousReport.summary.confirmed, previousData.coverage, previousData.completeness, false, null,
      'Confirmed cancellations'),
    currentData,
    previousData,
    thresholds,
  })
}

function buildCancellationRateMetric(
  id: string,
  label: string,
  mode: 'rail' | 'bus',
  currentReport: CancellationReport,
  previousReport: CancellationReport,
  currentData: TrendPeriodData,
  previousData: TrendPeriodData,
  thresholds: TrendThresholds,
): TrendMetric {
  const currentRate = currentReport.summary.rate
  const previousRate = previousReport.summary.rate
  const currentUnsupported = currentRate === null
  const previousUnsupported = previousRate === null
  const currentReason = currentUnsupported
    ? currentReport.summary.rateSupported
      ? 'No scheduled departures are retained for the current window.'
      : 'The cancellation rate is unsupported because scheduled coverage is incomplete or absent.'
    : null
  const previousReason = previousUnsupported
    ? previousReport.summary.rateSupported
      ? 'No scheduled departures are retained for the previous window.'
      : 'The cancellation rate is unsupported because scheduled coverage is incomplete or absent.'
    : null
  return buildMetric({
    id,
    label,
    family: 'cancellation',
    mode,
    unit: 'percent',
    direction: 'higher-is-worse',
    current: valueInput(currentRate === null ? null : currentRate * 100,
      currentReport.summary.scheduledDepartures, currentReport.summary.confirmed,
      currentData.coverage, currentData.completeness, currentUnsupported, currentReason, 'Cancellation rate'),
    previous: valueInput(previousRate === null ? null : previousRate * 100,
      previousReport.summary.scheduledDepartures, previousReport.summary.confirmed,
      previousData.coverage, previousData.completeness, previousUnsupported, previousReason,
      'Cancellation rate'),
    currentData,
    previousData,
    thresholds,
  })
}

function buildReliabilityRateMetric(
  id: string,
  label: string,
  mode: 'rail' | 'bus',
  currentReport: TrendReliabilitySummary,
  previousReport: TrendReliabilitySummary,
  currentData: TrendPeriodData,
  previousData: TrendPeriodData,
  thresholds: TrendThresholds,
): TrendMetric {
  const current = currentReport.historicalReliability
  const previous = previousReport.historicalReliability
  const currentValue = current.observedFeasibleRate === null ? null : current.observedFeasibleRate * 100
  const previousValue = previous.observedFeasibleRate === null ? null : previous.observedFeasibleRate * 100
  const unavailable = current.observedFeasibleRate === null || current.sampleSize === 0
  const reason = current.sampleSize === 0
    ? 'No observed connection feasibility evidence is retained for the window.'
    : 'Observed connection feasibility evidence is insufficient for a rate.'
  return buildMetric({
    id,
    label,
    family: 'reliability',
    mode,
    unit: 'percent',
    direction: 'higher-is-better',
    current: valueInput(currentValue, current.sampleSize, current.sampleSize,
      currentData.coverage, currentData.completeness, unavailable, unavailable ? reason : null,
      'Observed feasible connection rate'),
    previous: valueInput(previousValue, previous.sampleSize, previous.sampleSize,
      previousData.coverage, previousData.completeness, false, null,
      'Observed feasible connection rate'),
    currentData,
    previousData,
    thresholds,
  })
}

function buildTransferMarginMetric(
  id: string,
  label: string,
  mode: 'rail' | 'bus',
  currentReport: TrendReliabilitySummary,
  previousReport: TrendReliabilitySummary,
  currentData: TrendPeriodData,
  previousData: TrendPeriodData,
  thresholds: TrendThresholds,
): TrendMetric {
  const current = currentReport.historicalReliability
  const previous = previousReport.historicalReliability
  const currentValue = current.medianTransferMarginMs === null ? null : current.medianTransferMarginMs / 60_000
  const previousValue = previous.medianTransferMarginMs === null ? null : previous.medianTransferMarginMs / 60_000
  const unavailable = current.medianTransferMarginMs === null || current.sampleSize === 0
  const reason = current.sampleSize === 0
    ? 'No observed transfer connections are retained for the window.'
    : 'Observed transfer margins are unavailable for the window.'
  return buildMetric({
    id,
    label,
    family: 'reliability',
    mode,
    unit: 'minutes',
    direction: 'higher-is-better',
    current: valueInput(currentValue, current.sampleSize, current.sampleSize,
      currentData.coverage, currentData.completeness, unavailable, unavailable ? reason : null,
      'Median observed transfer margin'),
    previous: valueInput(previousValue, previous.sampleSize, previous.sampleSize,
      previousData.coverage, previousData.completeness, false, null,
      'Median observed transfer margin'),
    currentData,
    previousData,
    thresholds,
  })
}

function buildCountMetric(
  id: string,
  label: string,
  family: TrendFamily,
  mode: 'rail' | 'bus',
  currentValue: number,
  currentSample: number,
  currentObservations: number,
  previousValue: number,
  previousSample: number,
  previousObservations: number,
  currentData: TrendPeriodData,
  previousData: TrendPeriodData,
  thresholds: TrendThresholds,
  direction: TrendDirection,
  unavailable = false,
  unavailableReason: string | null = null,
): TrendMetric {
  return buildMetric({
    id,
    label,
    family,
    mode,
    unit: 'count',
    direction,
    current: valueInput(currentValue, currentSample, currentObservations,
      currentData.coverage, currentData.completeness, unavailable, unavailableReason, label),
    previous: valueInput(previousValue, previousSample, previousObservations,
      previousData.coverage, previousData.completeness, false, null, label),
    currentData,
    previousData,
    thresholds,
  })
}

function buildPromotionMetric(
  id: string,
  label: string,
  mode: 'rail' | 'bus',
  currentReport: PromotionReport,
  previousReport: PromotionReport,
  currentData: TrendPeriodData,
  previousData: TrendPeriodData,
  thresholds: TrendThresholds,
  rate: boolean,
): TrendMetric {
  const currentValue = rate
    ? (currentReport.summary.scheduledDepartures > 0
      ? currentReport.summary.totalPromotions / currentReport.summary.scheduledDepartures * 100
      : null)
    : currentReport.summary.totalPromotions
  const previousValue = rate
    ? (previousReport.summary.scheduledDepartures > 0
      ? previousReport.summary.totalPromotions / previousReport.summary.scheduledDepartures * 100
      : null)
    : previousReport.summary.totalPromotions
  const unavailable = rate
    ? currentReport.summary.scheduledDepartures === 0
    : false
  const reason = rate ? 'No scheduled departures are retained for the current window.' : null
  return buildMetric({
    id,
    label,
    family: 'promotion',
    mode,
    unit: rate ? 'percent' : 'count',
    direction: 'higher-is-worse',
    current: valueInput(currentValue, currentReport.summary.scheduledDepartures,
      currentReport.summary.totalPromotions, currentData.coverage, currentData.completeness,
      unavailable, reason, rate ? 'Promotion rate' : 'Promotions'),
    previous: valueInput(previousValue, previousReport.summary.scheduledDepartures,
      previousReport.summary.totalPromotions, previousData.coverage, previousData.completeness,
      false, null, rate ? 'Promotion rate' : 'Promotions'),
    currentData,
    previousData,
    thresholds,
  })
}

function buildCoverageMetric(
  currentData: TrendPeriodData,
  previousData: TrendPeriodData,
  thresholds: TrendThresholds,
  mode: 'rail' | 'bus',
): TrendMetric {
  return buildMetric({
    id: 'historical-data-coverage',
    label: 'Historical data coverage — scheduled service days',
    family: 'coverage',
    mode,
    unit: 'percent',
    direction: 'higher-is-better',
    current: valueInput(currentData.completeness * 100, currentData.observationCount,
      currentData.scheduledDepartures, currentData.coverage, currentData.completeness,
      currentData.scheduledServiceDays === 0, 'No scheduled departures are retained for the current window.',
      'Scheduled service-day coverage'),
    previous: valueInput(previousData.completeness * 100, previousData.observationCount,
      previousData.scheduledDepartures, previousData.coverage, previousData.completeness,
      previousData.scheduledServiceDays === 0, 'No scheduled departures are retained for the previous window.',
      'Scheduled service-day coverage'),
    currentData,
    previousData,
    thresholds,
  })
}

function buildObservationCoverageMetric(
  id: string,
  label: string,
  mode: 'rail' | 'bus',
  currentReport: TrendDelaySummary,
  previousReport: TrendDelaySummary,
  currentData: TrendPeriodData,
  previousData: TrendPeriodData,
  thresholds: TrendThresholds,
): TrendMetric {
  const currentDepartures = currentReport.coverage.departures
  const previousDepartures = previousReport.coverage.departures
  return buildMetric({
    id,
    label,
    family: 'coverage',
    mode,
    unit: 'percent',
    direction: 'neutral',
    current: valueInput(currentDepartures === 0 ? null : currentReport.coverage.observedCoverage * 100,
      currentDepartures, currentReport.coverage.withObserved, currentData.coverage,
      currentData.completeness, currentDepartures === 0,
      currentDepartures === 0 ? 'No scheduled departures are retained for the current window.' : null,
      'Observed-delay coverage'),
    previous: valueInput(previousDepartures === 0 ? null : previousReport.coverage.observedCoverage * 100,
      previousDepartures, previousReport.coverage.withObserved, previousData.coverage,
      previousData.completeness, false, null, 'Observed-delay coverage'),
    currentData,
    previousData,
    thresholds,
  })
}

function buildMetrics(
  query: TrendQuery,
  currentDelay: TrendDelaySummary,
  previousDelay: TrendDelaySummary,
  currentCancellation: CancellationReport,
  previousCancellation: CancellationReport,
  currentPromotion: PromotionReport,
  previousPromotion: PromotionReport,
  currentReliability: TrendReliabilitySummary,
  previousReliability: TrendReliabilitySummary,
  currentData: TrendPeriodData,
  previousData: TrendPeriodData,
  thresholds: TrendThresholds,
): TrendMetric[] {
  const mode = query.mode ?? 'rail'
  const metrics: TrendMetric[] = []

  if (mode === 'rail') {
    metrics.push(buildDelayMetric('rail-delay-observed-median', 'Observed rail delay — median', 'rail',
      'observed', 'median', currentDelay, previousDelay, currentData, previousData, thresholds))
    metrics.push(buildDelayMetric('rail-delay-observed-p90', 'Observed rail delay — p90', 'rail',
      'observed', 'p90', currentDelay, previousDelay, currentData, previousData, thresholds))
    metrics.push(buildDelayMetric('rail-delay-predicted-median', 'Predicted rail delay — median (not verified)', 'rail',
      'predicted', 'median', currentDelay, previousDelay, currentData, previousData, thresholds))
    metrics.push(buildCancellationCountMetric('rail-cancellation-count', 'Confirmed rail cancellations', 'rail',
      currentCancellation, previousCancellation, currentData, previousData, thresholds))
    metrics.push(buildCancellationRateMetric('rail-cancellation-rate', 'Confirmed rail cancellation rate', 'rail',
      currentCancellation, previousCancellation, currentData, previousData, thresholds))
  } else {
    metrics.push(buildDelayMetric('bus-delay-observed-median', 'Observed bus delay — median', 'bus',
      'observed', 'median', currentDelay, previousDelay, currentData, previousData, thresholds))
    metrics.push(buildCancellationCountMetric('bus-cancellation-count', 'Confirmed bus cancellations', 'bus',
      currentCancellation, previousCancellation, currentData, previousData, thresholds))
    metrics.push(buildCancellationRateMetric('bus-cancellation-rate', 'Confirmed bus cancellation rate', 'bus',
      currentCancellation, previousCancellation, currentData, previousData, thresholds))
  }

  metrics.push(buildReliabilityRateMetric('service-reliability-observed-feasible-rate',
    'Service reliability — observed feasible connection rate', mode,
    currentReliability, previousReliability, currentData, previousData, thresholds))
  metrics.push(buildTransferMarginMetric('transfer-reliability-median-margin',
    'Transfer reliability — median observed transfer margin', mode,
    currentReliability, previousReliability, currentData, previousData, thresholds))
  metrics.push(buildCountMetric('journey-reliability-final-vulnerabilities',
    'Journey reliability — final-connection vulnerabilities', 'reliability', mode,
    currentReliability.summary.finalConnectionVulnerabilities,
    currentReliability.summary.totalConnectionsAnalyzed,
    currentReliability.summary.finalConnectionVulnerabilities,
    previousReliability.summary.finalConnectionVulnerabilities,
    previousReliability.summary.totalConnectionsAnalyzed,
    previousReliability.summary.finalConnectionVulnerabilities,
    currentData, previousData, thresholds, 'higher-is-worse'))
  metrics.push(buildCountMetric('journey-reliability-cascading-failures',
    'Journey reliability — cascading journey failures', 'reliability', mode,
    currentReliability.summary.cascadingJourneyFailures,
    currentReliability.summary.totalConnectionsAnalyzed,
    currentReliability.summary.cascadingJourneyFailures,
    previousReliability.summary.cascadingJourneyFailures,
    previousReliability.summary.totalConnectionsAnalyzed,
    previousReliability.summary.cascadingJourneyFailures,
    currentData, previousData, thresholds, 'higher-is-worse'))
  metrics.push(buildCountMetric('connection-failures-cancellation-related',
    'Connection failures — cancellation related', 'reliability', mode,
    currentReliability.summary.cancellationRelatedFailures,
    currentReliability.summary.totalConnectionsAnalyzed,
    currentReliability.summary.cancellationRelatedFailures,
    previousReliability.summary.cancellationRelatedFailures,
    previousReliability.summary.totalConnectionsAnalyzed,
    previousReliability.summary.cancellationRelatedFailures,
    currentData, previousData, thresholds, 'higher-is-worse'))
  metrics.push(buildCountMetric('connection-failures-delay-related',
    'Connection failures — delay related', 'reliability', mode,
    currentReliability.summary.delayRelatedFailures,
    currentReliability.summary.totalConnectionsAnalyzed,
    currentReliability.summary.delayRelatedFailures,
    previousReliability.summary.delayRelatedFailures,
    previousReliability.summary.totalConnectionsAnalyzed,
    previousReliability.summary.delayRelatedFailures,
    currentData, previousData, thresholds, 'higher-is-worse'))

  const rescues = currentReliability.historicalRescues
  const rescueSamples = currentReliability.summary.cascadingJourneyFailures
  metrics.push(buildCountMetric('rescue-effectiveness-identified',
    'Rescuefinity effectiveness — identified historical rescues', 'reliability', mode,
    rescues.length, rescueSamples, rescues.length,
    previousReliability.historicalRescues.length, previousReliability.summary.cascadingJourneyFailures,
    previousReliability.historicalRescues.length,
    currentData, previousData, thresholds, 'neutral'))
  const rescueMargins = rescues.map(rescue => rescue.rescueMarginMs).filter((value): value is number => Number.isFinite(value))
  const rescueValue = median(rescueMargins)
  metrics.push(buildMetric({
    id: 'rescue-effectiveness-mean-margin',
    label: 'Rescuefinity effectiveness — median rescue margin',
    family: 'reliability',
    mode,
    unit: 'minutes',
    direction: 'higher-is-better',
    current: valueInput(rescueValue === null ? null : rescueValue / 60_000, rescues.length, rescues.length,
      currentData.coverage, currentData.completeness, rescueMargins.length === 0,
      rescueMargins.length === 0 ? 'No historical rescue records are retained for the current window.' : null,
      'Median rescue margin'),
    previous: valueInput(null, 0, 0, previousData.coverage, previousData.completeness, true,
      'No historical rescue records are retained for the previous window.', 'Median rescue margin'),
    currentData,
    previousData,
    thresholds,
  }))

  if (mode === 'rail') {
    metrics.push(buildPromotionMetric('last-train-promotion-count', 'Last-train Ultimate Promotions', 'rail',
      currentPromotion, previousPromotion, currentData, previousData, thresholds, false))
    metrics.push(buildPromotionMetric('last-train-promotion-rate', 'Last-train Ultimate Promotion rate', 'rail',
      currentPromotion, previousPromotion, currentData, previousData, thresholds, true))
  } else {
    metrics.push(buildPromotionMetric('last-bus-promotion-count', 'Last-bus Ultimate Promotions', 'bus',
      currentPromotion, previousPromotion, currentData, previousData, thresholds, false))
    metrics.push(buildPromotionMetric('last-bus-promotion-rate', 'Last-bus Ultimate Promotion rate', 'bus',
      currentPromotion, previousPromotion, currentData, previousData, thresholds, true))
  }

  metrics.push(buildCoverageMetric(currentData, previousData, thresholds, mode))
  if (mode === 'rail') {
    metrics.push(buildObservationCoverageMetric('rail-delay-observation-coverage',
      'Rail delay observation coverage', 'rail', currentDelay, previousDelay, currentData, previousData, thresholds))
  } else {
    metrics.push(buildObservationCoverageMetric('bus-delay-observation-coverage',
      'Bus delay observation coverage', 'bus', currentDelay, previousDelay, currentData, previousData, thresholds))
  }

  return metrics.slice(0, MAX_METRICS)
}

interface PatternEntry {
  serviceDate: string
  at: number
}

export function finalizePattern(input: {
  category: RecurringPattern['category']
  dimension: RecurringPattern['dimension']
  key: string
  label: string
  metric: string
  entries: PatternEntry[]
  coverage: number
  limitations?: string[]
}): RecurringPattern {
  const dates = [...new Set(input.entries.map(entry => normalizeServiceDate(entry.serviceDate)))].sort()
  const firstServiceDate = dates[0] ?? null
  const lastServiceDate = dates.at(-1) ?? null
  const occurrences = dates.length
  const observationCount = input.entries.length
  const recurring = occurrences >= 2 && observationCount >= 2
  const severity: RecurringPattern['severity'] = occurrences >= 5 ? 'high' : occurrences >= 3 ? 'moderate' : 'low'
  const limitations = [...(input.limitations ?? [])]
  if (!recurring) {
    limitations.push('Fewer than two service dates or two observations; this is treated as an isolated incident, not a recurring pattern.')
  }
  limitations.push('Historical correlation only; causation is not claimed.')
  return {
    id: `${input.category}:${input.dimension}:${input.key}`,
    category: input.category,
    dimension: input.dimension,
    key: input.key,
    label: input.label,
    metric: input.metric,
    occurrences,
    observationCount,
    firstServiceDate,
    lastServiceDate,
    severity,
    recurring,
    isolated: !recurring,
    causation: 'not_claimed',
    evidence: {
      sampleSize: observationCount,
      observationCoverage: input.coverage,
      limitations,
    },
  }
}

function patternEntriesFromRecords<T extends { serviceDate: string; at: number }>(records: T[]): PatternEntry[] {
  return records.map(record => ({ serviceDate: normalizeServiceDate(record.serviceDate), at: record.at }))
}

function cancellationGroups(records: CancellationReport['records']) {
  const groups: { dimension: RecurringPattern['dimension']; key: string; label: string; metric: string;
    entries: PatternEntry[] }[] = []
  const route = new Map<string, CancellationReport['records']>()
  const station = new Map<string, CancellationReport['records']>()
  const direction = new Map<string, CancellationReport['records']>()
  const day = new Map<string, CancellationReport['records']>()
  const time = new Map<string, CancellationReport['records']>()
  for (const record of affectedCancellationRecords(records)) {
    const routeKey = `${record.line}|${record.direction}|${record.destination}`
    const stationKey = `${record.line}|${record.direction}|${record.station ?? 'UNKNOWN'}`
    const directionKey = `${record.line}|${record.direction}`
    const dayKey = `${record.line}|${record.direction}|${dayOfWeekLabel(record.serviceDate)}`
    const timeKey = `${record.line}|${record.direction}|${hourCategory(record.scheduledDeparture ?? record.at)}`
    for (const [map, key] of [[route, routeKey], [station, stationKey], [direction, directionKey],
      [day, dayKey], [time, timeKey]] as const) {
      const existing = map.get(key)
      if (existing) existing.push(record)
      else map.set(key, [record])
    }
  }
  for (const [key, rows] of route) {
    groups.push({ dimension: 'route', key, label: `Line ${rows[0].line} ${rows[0].direction} to ${rows[0].destination}`,
      metric: 'Confirmed cancellations', entries: patternEntriesFromRecords(rows) })
  }
  for (const [key, rows] of station) {
    groups.push({ dimension: 'station', key, label: `Line ${rows[0].line} ${rows[0].direction} at ${rows[0].station ?? 'unknown station'}`,
      metric: 'Confirmed cancellations', entries: patternEntriesFromRecords(rows) })
  }
  for (const [key, rows] of direction) {
    groups.push({ dimension: 'direction', key, label: `Line ${rows[0].line} ${rows[0].direction}`,
      metric: 'Confirmed cancellations', entries: patternEntriesFromRecords(rows) })
  }
  for (const [key, rows] of day) {
    groups.push({ dimension: 'day_of_week', key, label: `Line ${rows[0].line} ${rows[0].direction} — ${dayOfWeekLabel(rows[0].serviceDate)}`,
      metric: 'Confirmed cancellations', entries: patternEntriesFromRecords(rows) })
  }
  for (const [key, rows] of time) {
    groups.push({ dimension: 'time_of_day', key, label: `Line ${rows[0].line} ${rows[0].direction} — ${timeOfDayLabel(hourCategory(rows[0].at))}`,
      metric: 'Confirmed cancellations', entries: patternEntriesFromRecords(rows) })
  }
  return groups
}

function delayGroups(observations: DelayPatternObservation[]) {
  const significant = observations.filter(observation =>
    observation.delayMinutes !== null && observation.delayMinutes >= PATTERN_DELAY_THRESHOLD_MINUTES)
  const groups: { dimension: RecurringPattern['dimension']; key: string; label: string; metric: string;
    entries: PatternEntry[] }[] = []
  const route = new Map<string, DelayPatternObservation[]>()
  const station = new Map<string, DelayPatternObservation[]>()
  const direction = new Map<string, DelayPatternObservation[]>()
  const day = new Map<string, DelayPatternObservation[]>()
  const time = new Map<string, DelayPatternObservation[]>()
  for (const observation of significant) {
    const routeKey = `${observation.line}|${observation.direction}|${observation.destination}`
    const stationKey = `${observation.line}|${observation.direction}|${observation.station ?? 'UNKNOWN'}`
    const directionKey = `${observation.line}|${observation.direction}`
    const dayKey = `${observation.line}|${observation.direction}|${dayOfWeekLabel(observation.serviceDate)}`
    const timeKey = `${observation.line}|${observation.direction}|${hourCategory(observation.scheduledAt)}`
    for (const [map, key] of [[route, routeKey], [station, stationKey], [direction, directionKey],
      [day, dayKey], [time, timeKey]] as const) {
      const existing = map.get(key)
      if (existing) existing.push(observation)
      else map.set(key, [observation])
    }
  }
  for (const [key, rows] of route) {
    groups.push({ dimension: 'route', key, label: `Line ${rows[0].line} ${rows[0].direction} to ${rows[0].destination}`,
      metric: `Observed delays ≥ ${PATTERN_DELAY_THRESHOLD_MINUTES} min`, entries: rows.map(row => ({ serviceDate: row.serviceDate, at: row.at })) })
  }
  for (const [key, rows] of station) {
    groups.push({ dimension: 'station', key, label: `Line ${rows[0].line} ${rows[0].direction} at ${rows[0].station ?? 'unknown station'}`,
      metric: `Observed delays ≥ ${PATTERN_DELAY_THRESHOLD_MINUTES} min`, entries: rows.map(row => ({ serviceDate: row.serviceDate, at: row.at })) })
  }
  for (const [key, rows] of direction) {
    groups.push({ dimension: 'direction', key, label: `Line ${rows[0].line} ${rows[0].direction}`,
      metric: `Observed delays ≥ ${PATTERN_DELAY_THRESHOLD_MINUTES} min`, entries: rows.map(row => ({ serviceDate: row.serviceDate, at: row.at })) })
  }
  for (const [key, rows] of day) {
    groups.push({ dimension: 'day_of_week', key, label: `Line ${rows[0].line} ${rows[0].direction} — ${dayOfWeekLabel(rows[0].serviceDate)}`,
      metric: `Observed delays ≥ ${PATTERN_DELAY_THRESHOLD_MINUTES} min`, entries: rows.map(row => ({ serviceDate: row.serviceDate, at: row.at })) })
  }
  for (const [key, rows] of time) {
    groups.push({ dimension: 'time_of_day', key, label: `Line ${rows[0].line} ${rows[0].direction} — ${timeOfDayLabel(hourCategory(rows[0].at))}`,
      metric: `Observed delays ≥ ${PATTERN_DELAY_THRESHOLD_MINUTES} min`, entries: rows.map(row => ({ serviceDate: row.serviceDate, at: row.at })) })
  }
  return groups
}

function promotionGroups(records: PromotionReport['records']) {
  const groups: { dimension: RecurringPattern['dimension']; key: string; label: string; metric: string;
    entries: PatternEntry[] }[] = []
  const route = new Map<string, PromotionReport['records']>()
  const station = new Map<string, PromotionReport['records']>()
  const direction = new Map<string, PromotionReport['records']>()
  const day = new Map<string, PromotionReport['records']>()
  const time = new Map<string, PromotionReport['records']>()
  for (const record of records) {
    const routeKey = `${record.line}|${record.direction}|${record.destination}`
    const stationKey = `${record.line}|${record.direction}|${record.station ?? 'UNKNOWN'}`
    const directionKey = `${record.line}|${record.direction}`
    const dayKey = `${record.line}|${record.direction}|${dayOfWeekLabel(record.serviceDate)}`
    const timeKey = `${record.line}|${record.direction}|${hourCategory(record.originalScheduledDeparture)}`
    for (const [map, key] of [[route, routeKey], [station, stationKey], [direction, directionKey],
      [day, dayKey], [time, timeKey]] as const) {
      const existing = map.get(key)
      if (existing) existing.push(record)
      else map.set(key, [record])
    }
  }
  for (const [key, rows] of route) {
    groups.push({ dimension: 'route', key, label: `Line ${rows[0].line} ${rows[0].direction} to ${rows[0].destination}`,
      metric: 'Ultimate Promotions', entries: patternEntriesFromRecords(rows) })
  }
  for (const [key, rows] of station) {
    groups.push({ dimension: 'station', key, label: `Line ${rows[0].line} ${rows[0].direction} at ${rows[0].station ?? 'unknown station'}`,
      metric: 'Ultimate Promotions', entries: patternEntriesFromRecords(rows) })
  }
  for (const [key, rows] of direction) {
    groups.push({ dimension: 'direction', key, label: `Line ${rows[0].line} ${rows[0].direction}`,
      metric: 'Ultimate Promotions', entries: patternEntriesFromRecords(rows) })
  }
  for (const [key, rows] of day) {
    groups.push({ dimension: 'day_of_week', key, label: `Line ${rows[0].line} ${rows[0].direction} — ${dayOfWeekLabel(rows[0].serviceDate)}`,
      metric: 'Ultimate Promotions', entries: patternEntriesFromRecords(rows) })
  }
  for (const [key, rows] of time) {
    groups.push({ dimension: 'time_of_day', key, label: `Line ${rows[0].line} ${rows[0].direction} — ${timeOfDayLabel(hourCategory(rows[0].originalScheduledDeparture))}`,
      metric: 'Ultimate Promotions', entries: patternEntriesFromRecords(rows) })
  }
  return groups
}

function connectionFailureGroups(events: ReliabilityReport['cascadingStrandEvents']) {
  const groups: { dimension: RecurringPattern['dimension']; key: string; label: string; metric: string;
    entries: PatternEntry[] }[] = []
  const transfer = new Map<string, ReliabilityReport['cascadingStrandEvents']>()
  const day = new Map<string, ReliabilityReport['cascadingStrandEvents']>()
  for (const event of events) {
    const transferKey = `${event.incomingRoute}|${event.transferStation}|${event.connectingRoute}`
    const dayKey = `${transferKey}|${dayOfWeekLabel(event.serviceDate)}`
    for (const [map, key] of [[transfer, transferKey], [day, dayKey]] as const) {
      const existing = map.get(key)
      if (existing) existing.push(event)
      else map.set(key, [event])
    }
  }
  for (const [key, rows] of transfer) {
    groups.push({ dimension: 'transfer', key,
      label: `${rows[0].incomingRoute} at ${rows[0].transferStation} → ${rows[0].connectingRoute}`,
      metric: 'Cascading connection failures',
      entries: rows.map(row => ({ serviceDate: row.serviceDate, at: Date.parse(`${row.serviceDate}T00:00:00Z`) })) })
  }
  for (const [key, rows] of day) {
    groups.push({ dimension: 'day_of_week', key,
      label: `${rows[0].incomingRoute} at ${rows[0].transferStation} → ${rows[0].connectingRoute} — ${dayOfWeekLabel(rows[0].serviceDate)}`,
      metric: 'Cascading connection failures',
      entries: rows.map(row => ({ serviceDate: row.serviceDate, at: Date.parse(`${row.serviceDate}T00:00:00Z`) })) })
  }
  return groups
}

function extractPatterns(input: {
  currentCancellation: CancellationReport
  previousCancellation: CancellationReport
  currentPromotion: PromotionReport
  previousPromotion: PromotionReport
  currentReliability: TrendReliabilitySummary
  previousReliability: TrendReliabilitySummary
  delayObservations: DelayPatternObservation[]
  currentData: TrendPeriodData
  previousData: TrendPeriodData
}): RecurringPattern[] {
  const coverage = (input.currentData.coverage + input.previousData.coverage) / 2
  const patterns: RecurringPattern[] = []

  const cancellationRecords = [
    ...input.currentCancellation.records,
    ...input.previousCancellation.records,
  ]
  for (const group of cancellationGroups(cancellationRecords)) {
    patterns.push(finalizePattern({
      category: 'cancellation',
      dimension: group.dimension,
      key: group.key,
      label: group.label,
      metric: group.metric,
      entries: group.entries,
      coverage,
    }))
  }

  const delayEntries = input.delayObservations.filter(observation =>
    observation.delayMinutes !== null && observation.delayMinutes >= PATTERN_DELAY_THRESHOLD_MINUTES)
  for (const group of delayGroups(delayEntries)) {
    patterns.push(finalizePattern({
      category: 'delay',
      dimension: group.dimension,
      key: group.key,
      label: group.label,
      metric: group.metric,
      entries: group.entries,
      coverage,
    }))
  }

  const promotionRecords = [...input.currentPromotion.records, ...input.previousPromotion.records]
  for (const group of promotionGroups(promotionRecords)) {
    patterns.push(finalizePattern({
      category: 'promotion',
      dimension: group.dimension,
      key: group.key,
      label: group.label,
      metric: group.metric,
      entries: group.entries,
      coverage,
    }))
  }

  const failures = [...input.currentReliability.cascadingStrandEvents, ...input.previousReliability.cascadingStrandEvents]
  for (const group of connectionFailureGroups(failures)) {
    patterns.push(finalizePattern({
      category: 'connection_failure',
      dimension: group.dimension,
      key: group.key,
      label: group.label,
      metric: group.metric,
      entries: group.entries,
      coverage,
    }))
  }

  return patterns
    .sort((left, right) => Number(right.recurring) - Number(left.recurring)
      || right.occurrences - left.occurrences
      || right.observationCount - left.observationCount
      || left.label.localeCompare(right.label))
    .slice(0, MAX_PATTERNS)
}

function promotionSummary(report: PromotionReport): TrendPromotionSummary {
  const records = report.records
  const serviceDates = new Set(records.map(record => normalizeServiceDate(record.serviceDate)))
  const lines = new Set(records.map(record => record.line))
  const directions = new Set(records.map(record => record.direction))
  const routes = new Set(records.map(record => `${record.line}|${record.direction}|${record.destination}`))
  const losses = records
    .map(record => Math.max(0, -record.departureDeadlineChangeMs) / 60_000)
    .filter(value => value > 0)
  const scheduledDepartures = report.summary.scheduledDepartures
  return {
    promotionEvents: records.length,
    distinctServiceDates: serviceDates.size,
    routes: routes.size,
    lines: lines.size,
    directions: directions.size,
    observedInRealTime: records.filter(record => record.observedInRealTime).length,
    historicalReconstructions: records.filter(record => record.historicalReconstruction).length,
    scheduledFinalDepartureMin: records.length === 0 ? null : Math.min(...records.map(record => record.originalScheduledDeparture)),
    scheduledFinalDepartureMax: records.length === 0 ? null : Math.max(...records.map(record => record.originalScheduledDeparture)),
    revisedFinalDepartureMin: records.length === 0 ? null : Math.min(...records.map(record => record.revisedFinalDeparture)),
    revisedFinalDepartureMax: records.length === 0 ? null : Math.max(...records.map(record => record.revisedFinalDeparture)),
    serviceWindowLostMinutesTotal: losses.reduce((sum, value) => sum + value, 0),
    medianServiceWindowLostMinutes: median(losses),
    maxServiceWindowLostMinutes: losses.length === 0 ? null : Math.max(...losses),
    scheduledDepartures,
    promotionRate: scheduledDepartures > 0 ? records.length / scheduledDepartures * 100 : null,
  }
}

function promotionGroup(label: string, records: PromotionReport['records']): TrendPromotionGroup {
  const losses = records
    .map(record => Math.max(0, -record.departureDeadlineChangeMs) / 60_000)
    .filter(value => value > 0)
  return {
    label,
    promotions: records.length,
    serviceDates: new Set(records.map(record => normalizeServiceDate(record.serviceDate))).size,
    routeLevel: records.filter(record => record.level === 'route').length,
    stationLevel: records.filter(record => record.level === 'station').length,
    destinationLevel: records.filter(record => record.level === 'destination').length,
    journeyLevel: records.filter(record => record.level === 'journey').length,
    observedInRealTime: records.filter(record => record.observedInRealTime).length,
    historicalReconstructions: records.filter(record => record.historicalReconstruction).length,
    medianServiceWindowLostMinutes: median(losses),
    maxServiceWindowLostMinutes: losses.length === 0 ? null : Math.max(...losses),
  }
}

function groupPromotions(records: PromotionReport['records'], keyOf: (record: PromotionReport['records'][number]) => string,
  labelOf: (record: PromotionReport['records'][number]) => string): TrendPromotionGroup[] {
  const groups = new Map<string, PromotionReport['records']>()
  for (const record of records) {
    const key = keyOf(record)
    const existing = groups.get(key)
    if (existing) existing.push(record)
    else groups.set(key, [record])
  }
  return [...groups.entries()]
    .map(([, rows]) => promotionGroup(labelOf(rows[0]), rows))
    .sort((left, right) => right.promotions - left.promotions || left.label.localeCompare(right.label))
}

function buildPromotionTrend(
  currentReport: PromotionReport,
  previousReport: PromotionReport,
  currentReliability: TrendReliabilitySummary,
  previousReliability: TrendReliabilitySummary,
  currentData: TrendPeriodData,
  previousData: TrendPeriodData,
  mode: 'rail' | 'bus',
  thresholds: TrendThresholds,
  comparable: boolean,
): TrendPromotionTrend {
  const current = promotionSummary(currentReport)
  const previous = promotionSummary(previousReport)
  const rateAvailable = current.promotionRate !== null && previous.promotionRate !== null
  const basis: 'promotion-rate' | 'promotion-count' = rateAvailable ? 'promotion-rate' : 'promotion-count'
  const currentValue = basis === 'promotion-rate' ? current.promotionRate : current.promotionEvents
  const previousValue = basis === 'promotion-rate' ? previous.promotionRate : previous.promotionEvents
  const currentInput: ClassificationInput = {
    value: currentValue,
    sampleSize: current.scheduledDepartures,
    coverage: currentData.coverage,
    completeness: currentData.completeness,
    serviceDays: currentData.scheduledServiceDays,
    unavailable: currentValue === null,
    unavailableReason: currentValue === null ? 'No scheduled departures are retained for the current window.' : null,
  }
  const previousInput: ClassificationInput = {
    value: previousValue,
    sampleSize: previous.scheduledDepartures,
    coverage: previousData.coverage,
    completeness: previousData.completeness,
    serviceDays: previousData.scheduledServiceDays,
    unavailable: previousValue === null,
    unavailableReason: previousValue === null ? 'No scheduled departures are retained for the previous window.' : null,
  }
  const result = classifyValues(currentInput, previousInput, 'higher-is-worse', basis === 'promotion-rate' ? 'percent' : 'count',
    thresholds, comparable)

  const allRecords = [...currentReport.records, ...previousReport.records]
  const byRoute = groupPromotions(allRecords, record => record.line, record => `Line ${record.line}`)
  const byDirection = groupPromotions(allRecords, record => `${record.line}|${record.direction}`,
    record => `Line ${record.line} ${record.direction}`)
  const byDayOfWeek = groupPromotions(allRecords, record => `${record.line}|${record.direction}|${dayOfWeekLabel(record.serviceDate)}`,
    record => `Line ${record.line} ${record.direction} — ${dayOfWeekLabel(record.serviceDate)}`)
  const byTimeOfDay = groupPromotions(allRecords, record => `${record.line}|${record.direction}|${hourCategory(record.originalScheduledDeparture)}`,
    record => `Line ${record.line} ${record.direction} — ${timeOfDayLabel(hourCategory(record.originalScheduledDeparture))}`)

  const rescues = [...currentReliability.historicalRescues, ...previousReliability.historicalRescues]
  const additionalTravel = rescues.map(rescue => rescue.additionalTravelTimeMs).filter(value => Number.isFinite(value))
  const rescueMargins = rescues.map(rescue => rescue.rescueMarginMs).filter(value => Number.isFinite(value))
  const evidence: TrendPromotionEvidence = {
    confirmedCancellationPromotions: allRecords.length,
    observedInRealTime: allRecords.filter(record => record.observedInRealTime).length,
    historicalReconstructions: allRecords.filter(record => record.historicalReconstruction).length,
    inferredPromotions: 0,
    predictedPromotions: 0,
    unknownOutcomes: 0,
    currentSampleSize: current.scheduledDepartures,
    previousSampleSize: previous.scheduledDepartures,
    currentObservations: current.promotionEvents,
    previousObservations: previous.promotionEvents,
    currentServiceDays: currentData.scheduledServiceDays,
    previousServiceDays: previousData.scheduledServiceDays,
    observationCoverage: (currentData.coverage + previousData.coverage) / 2,
    completeness: (currentData.completeness + previousData.completeness) / 2,
    comparable,
    comparabilityLimitations: [...currentData.comparabilityLimitations, ...previousData.comparabilityLimitations],
    limitations: [
      'Only confirmed Ultimate Promotions caused by confirmed cancellations are counted.',
      'Inferred and predicted promotions are not supported by the retained history and are not fabricated.',
      'Unknown service outcomes are not counted as promotions.',
      'Historical reconstructions are distinguished from real-time observations by their evidence flags.',
      'No statistical test was performed; the classification is threshold-based and does not establish statistical significance.',
    ],
    note: 'Confirmed cancellations, observed promotions, historical reconstructions, inferred promotions, predicted promotions, and unknown outcomes are kept distinct. Only confirmed cancellations with observed or reconstructed Ultimate Promotions are included.',
  }

  const warnings = [...currentReport.warnings, ...previousReport.warnings]
  const seen = new Set<string>()
  const uniqueWarnings = warnings.filter(warning => {
    const key = `${warning.code}|${warning.message}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })

  return {
    mode,
    classificationBasis: basis,
    current,
    previous,
    absoluteChange: result.absoluteChange,
    relativeChange: result.relativeChange,
    percentagePointChange: result.percentagePointChange,
    classification: result.classification,
    evidence,
    byRoute,
    byDirection,
    byDayOfWeek,
    byTimeOfDay,
    recoveryOptions: {
      rescueCount: rescues.length,
      medianAdditionalTravelMs: median(additionalTravel),
      meanAdditionalTravelMs: mean(additionalTravel) === null ? null : Math.round(mean(additionalTravel)!),
      medianRescueMarginMs: median(rescueMargins),
      note: 'Recovery options are historical alternative journeys reconstructed by Reliabilityfinity, not guarantees of recovery.',
    },
    limitations: evidence.limitations,
    warnings: uniqueWarnings,
  }
}

function mergeWarnings(...reports: (DataQualityWarning[] | undefined)[]): DataQualityWarning[] {
  const seen = new Set<string>()
  const warnings: DataQualityWarning[] = []
  for (const report of reports) {
    for (const warning of report ?? []) {
      const key = `${warning.code}|${warning.message}`
      if (seen.has(key)) continue
      seen.add(key)
      warnings.push(warning)
    }
  }
  return warnings.slice(0, 50)
}

export interface ArchivedBusTrip {
  serviceDate: string
  route: string
  canceledAt: number | null
  scheduledCalls: { stopId: string; departure: number | null }[]
  predictions: { stopId: string; at: number; delaySeconds: number }[]
  skipped: { stopId: string | null; at: number }[]
  passages: BusStopPassage[]
}

export function buildArchivedBusTrend(
  query: TrendQuery, windows: ReturnType<typeof resolveTrendWindows>, trips: ArchivedBusTrip[], generatedAt: number,
): TrendReport {
  const { currentWindow, previousWindow, anchor } = windows
  const thresholds = resolveTrendThresholds(query)
  const scoped = trips.filter(trip => !query.direction &&
    (!query.line || trip.route.toUpperCase() === query.line) &&
    (!query.dayOfWeek || dayOfWeekLabel(trip.serviceDate) === query.dayOfWeek))
  const matchesStopAndTime = (stopId: string | null, at: number) =>
    (!query.station || stopId?.toUpperCase() === query.station) &&
    (!query.timeOfDay || hourCategory(at) === query.timeOfDay)

  function summarize(window: TrendWindow) {
    const days = new Set<string>()
    const scheduledDays = new Set<string>()
    const delays: number[] = []
    const passageDelays: number[] = []
    const passageWidths: number[] = []
    let scheduledDepartures = 0
    let confirmedCancellations = 0
    let skippedStops = 0
    let observationCount = 0
    for (const trip of scoped) {
      if (trip.serviceDate < window.from || trip.serviceDate > window.to) continue
      const scheduled = trip.scheduledCalls.filter(call => call.departure !== null && matchesStopAndTime(call.stopId, call.departure))
      const predictions = trip.predictions.filter(call => matchesStopAndTime(call.stopId, call.at))
      const skipped = trip.skipped.filter(call => matchesStopAndTime(call.stopId, call.at))
      const passages = trip.passages.filter(passage => matchesStopAndTime(passage.stopId, passage.scheduledAt))
      const timeOfTrip = trip.scheduledCalls.find(call => call.departure !== null)?.departure ?? trip.canceledAt
      const canceled = trip.canceledAt !== null && (query.station
        ? scheduled.length > 0
        : !query.timeOfDay || (timeOfTrip !== null && hourCategory(timeOfTrip) === query.timeOfDay))
      if ((query.station || query.timeOfDay) && !scheduled.length && !predictions.length && !skipped.length && !passages.length && !canceled) continue
      days.add(trip.serviceDate)
      if (scheduled.length) scheduledDays.add(trip.serviceDate)
      observationCount++
      scheduledDepartures += scheduled.length
      if (canceled) confirmedCancellations++
      skippedStops += skipped.length
      for (const prediction of predictions) delays.push(prediction.delaySeconds / 60)
      for (const passage of passages) {
        passageDelays.push(((passage.earliestAt + passage.latestAt) / 2 - passage.scheduledAt) / 60_000)
        passageWidths.push((passage.latestAt - passage.earliestAt) / 60_000)
      }
    }
    const data: TrendPeriodData = {
      window, calendarDays: window.days, observationServiceDays: days.size, scheduledServiceDays: scheduledDays.size,
      serviceDaysWithData: days.size, missingServiceDays: window.days - days.size, partialServiceDays: days.size,
      incompleteServiceDays: window.days, incompleteServiceDayRatio: 1, comparable: false,
      comparabilityLimitations: ['The bus archive covers sampled GTFS trips. Complete service-day coverage has not been verified.'],
      observationCount, scheduledDepartures, inferredArrivals: 0, predictions: delays.length,
      confirmedCancellations, promotions: 0, coverage: days.size / window.days, completeness: scheduledDays.size / window.days,
    }
    return { data, medianDelay: median(delays), skippedStops, passageCount: passageDelays.length,
      medianPassageDelay: median(passageDelays), medianBracketWidth: median(passageWidths) }
  }

  const current = summarize(currentWindow)
  const previous = summarize(previousWindow)
  const pilot = query.line === busPassagePilotRoute
  const metrics: TrendMetric[] = []
  const values = [
    { id: 'bus-delay-predicted-median', label: 'Median predicted bus departure delay', family: 'delay', unit: 'minutes',
      value: (period: typeof current) => period.medianDelay, samples: (period: typeof current) => period.data.predictions },
    { id: 'bus-cancellation-count', label: 'Bus trips reported canceled by GTFS', family: 'cancellation', unit: 'count',
      value: (period: typeof current) => period.data.confirmedCancellations, samples: (period: typeof current) => period.data.observationCount },
    { id: 'bus-skipped-stop-count', label: 'Bus stops reported skipped by GTFS', family: 'cancellation', unit: 'count',
      value: (period: typeof current) => period.skippedStops, samples: (period: typeof current) => period.data.observationCount },
    ...(pilot ? [
      { id: 'bus-pilot-passage-delay', label: 'Route 84 median inferred stop-passage delay', family: 'delay', unit: 'minutes',
        value: (period: typeof current) => period.medianPassageDelay, samples: (period: typeof current) => period.passageCount },
      { id: 'bus-pilot-bracket-width', label: 'Route 84 median GPS time bracket width', family: 'delay', unit: 'minutes',
        value: (period: typeof current) => period.medianBracketWidth, samples: (period: typeof current) => period.passageCount },
      { id: 'bus-pilot-passage-count', label: 'Route 84 stop passages bracketed by GPS', family: 'coverage', unit: 'count',
        value: (period: typeof current) => period.passageCount, samples: (period: typeof current) => period.data.scheduledDepartures },
    ] as const : []),
  ] as const
  for (const metric of values) {
    const periodValue = (period: typeof current) => {
      const samples = metric.samples(period)
      return valueInput(samples ? metric.value(period) : null, samples, samples, period.data.coverage,
        period.data.completeness, !samples, !samples ? 'No matching bus evidence in the archive for this window.' : null, metric.label)
    }
    metrics.push(buildMetric({
      id: metric.id, label: metric.label, family: metric.family, mode: 'bus', unit: metric.unit,
      direction: metric.id === 'bus-pilot-passage-count' ? 'neutral' : 'higher-is-worse',
      current: periodValue(current), previous: periodValue(previous),
      currentData: current.data, previousData: previous.data, thresholds,
    }))
  }

  const emptyWindow = (window: TrendWindow) => buildWindowReports({
    generatedAt, schemaVersion: 1, window, mode: 'bus', line: null, direction: null, station: null,
    dayOfWeek: null, timeOfDay: null, scheduled: [], cancellations: [], reinstatements: new Map(),
    positions: [], simulatedRecords: 0, openFeedGaps: 0, missingServiceDays: window.days,
  })
  const emptyCurrent = emptyWindow(currentWindow)
  const emptyPrevious = emptyWindow(previousWindow)
  const promotions = buildPromotionTrend(emptyCurrent.promotion, emptyPrevious.promotion, emptyCurrent.reliability,
    emptyPrevious.reliability, current.data, previous.data, 'bus', thresholds, false)
  return {
    generatedAt,
    lastCollectedAt: Math.max(0, ...trips.flatMap(trip => [trip.canceledAt ?? 0,
      ...trip.predictions.map(prediction => prediction.at), ...trip.skipped.map(stop => stop.at),
      ...trip.passages.map(passage => passage.latestAt)])),
    schemaVersion: 1, anchor, currentWindow, previousWindow,
    windowPreset: windows.windowPreset,
    scope: { mode: 'bus', line: query.line ?? null, direction: query.direction ?? null, station: query.station ?? null,
      dayOfWeek: query.dayOfWeek ?? null, timeOfDay: query.timeOfDay ?? null, metric: query.metric ?? null },
    thresholds, currentCoverage: current.data, previousCoverage: previous.data,
    metrics: query.metric ? metrics.filter(metric => metric.id === query.metric) : metrics,
    patterns: [], promotions,
    dataProvenance: ['Archived MARTA GTFS bus trip updates', 'Published bus stop times matched by trip, service date, and stop sequence',
      ...(pilot ? ['Route 84 GPS samples bracketing stop passages in the scheduled direction'] : [])],
    warnings: [{
      code: 'bus-sampled-coverage', severity: 'info',
      message: 'Bus counts cover archived GTFS reports. Predicted delays are estimates; the archive does not verify arrivals or cover every scheduled trip.',
    }, ...(pilot ? [{
      code: 'bus-passage-pilot', severity: 'info' as const,
      message: 'Route 84 pilot delay uses the midpoint of each GPS time bracket against the scheduled arrival. The bracket width shows timing uncertainty. A passage does not verify a stop or door opening, and results have not been independently timed.',
    }] : []), ...(query.direction ? [{
      code: 'bus-direction-unsupported', severity: 'warning' as const,
      message: 'Compass-direction filtering is unavailable for archived bus trips.',
    }] : [])],
    resultLimits: { maxPatterns: MAX_PATTERNS, truncatedPatterns: false, maxMetrics: MAX_METRICS },
    metricSupport: [
      { metric: 'Predicted bus departure delays', supported: current.data.predictions > 0, basis: 'Latest usable prediction per matched trip-stop.', limitation: 'Predictions are estimates.' },
      { metric: 'Bus cancellations and skipped stops', supported: current.data.observationCount > 0, basis: 'Explicit GTFS trip and stop statuses.', limitation: 'Counts cover sampled evidence; a network-wide rate is unavailable.' },
      { metric: 'Observed bus delays and connection reliability', supported: false, basis: 'No validated arrival evidence is available.', limitation: 'Bus GPS positions do not establish an observed arrival.' },
    ],
  }
}

export function buildTrendReport(input: TrendRawInputs): TrendReport {
  const { query, currentWindow, previousWindow, anchor, scheduled, cancellations, reinstatements, positions,
    delayObservations, currentDelay, previousDelay, coverage, simulatedRecords, openFeedGaps } = input
  const thresholds = resolveTrendThresholds(query)
  const mode = query.mode ?? 'rail'

  const currentScheduled = sliceDates(scheduled, row => row.serviceDate, currentWindow)
    .filter(row => matchesTrendQuery(row, query))
  const previousScheduled = sliceDates(scheduled, row => row.serviceDate, previousWindow)
    .filter(row => matchesTrendQuery(row, query))
  const currentCancellations = sliceDates(cancellations, row => row.serviceDate, currentWindow)
    .filter(row => matchesTrendQuery(row, query))
  const previousCancellations = sliceDates(cancellations, row => row.serviceDate, previousWindow)
    .filter(row => matchesTrendQuery(row, query))
  const currentDelayObservations = sliceDates(delayObservations, row => row.serviceDate, currentWindow)
    .filter(row => matchesTrendQuery(row, query, row.scheduledAt))
  const previousDelayObservations = sliceDates(delayObservations, row => row.serviceDate, previousWindow)
    .filter(row => matchesTrendQuery(row, query, row.scheduledAt))
  const currentReinstatements = filterReinstatements(reinstatements, currentWindow, query)
  const previousReinstatements = filterReinstatements(reinstatements, previousWindow, query)
  const currentPositions = filterPositions(positions, currentScheduled)
  const previousPositions = filterPositions(positions, previousScheduled)

  const missingCurrent = countMissingServiceDays(currentScheduled, currentWindow)
  const missingPrevious = countMissingServiceDays(previousScheduled, previousWindow)

  const current = buildWindowReports({
    generatedAt: input.generatedAt,
    schemaVersion: input.schemaVersion,
    window: currentWindow,
    mode,
    line: query.line ?? null,
    direction: query.direction ?? null,
    station: query.station ?? null,
    dayOfWeek: query.dayOfWeek ?? null,
    timeOfDay: query.timeOfDay ?? null,
    scheduled: currentScheduled,
    cancellations: currentCancellations,
    reinstatements: currentReinstatements,
    positions: currentPositions,
    simulatedRecords,
    openFeedGaps,
    missingServiceDays: missingCurrent,
  })
  const previous = buildWindowReports({
    generatedAt: input.generatedAt,
    schemaVersion: input.schemaVersion,
    window: previousWindow,
    mode,
    line: query.line ?? null,
    direction: query.direction ?? null,
    station: query.station ?? null,
    dayOfWeek: query.dayOfWeek ?? null,
    timeOfDay: query.timeOfDay ?? null,
    scheduled: previousScheduled,
    cancellations: previousCancellations,
    reinstatements: previousReinstatements,
    positions: previousPositions,
    simulatedRecords,
    openFeedGaps,
    missingServiceDays: missingPrevious,
  })

  const currentData = buildPeriodData({
    window: currentWindow,
    coverage,
    scheduled: currentScheduled,
    cancellations: currentCancellations,
    promotion: current.promotion,
    delayObservations: currentDelayObservations,
    thresholds,
  })
  const previousData = buildPeriodData({
    window: previousWindow,
    coverage,
    scheduled: previousScheduled,
    cancellations: previousCancellations,
    promotion: previous.promotion,
    delayObservations: previousDelayObservations,
    thresholds,
  })

  const metrics = buildMetrics(query, currentDelay, previousDelay, current.cancellation, previous.cancellation,
    current.promotion, previous.promotion, current.reliability, previous.reliability,
    currentData, previousData, thresholds)
  const allPatterns = extractPatterns({
    currentCancellation: current.cancellation,
    previousCancellation: previous.cancellation,
    currentPromotion: current.promotion,
    previousPromotion: previous.promotion,
    currentReliability: current.reliability,
    previousReliability: previous.reliability,
    delayObservations: dedupeDelayObservations(delayObservations),
    currentData,
    previousData,
  })
  const patterns = allPatterns.slice(0, MAX_PATTERNS)
  const metricsForReport = query.metric ? metrics.filter(metric => metric.id === query.metric) : metrics

  const promotions = buildPromotionTrend(current.promotion, previous.promotion, current.reliability, previous.reliability,
    currentData, previousData, mode, thresholds,
    currentData.comparable && previousData.comparable)

  const warnings = mergeWarnings(
    current.cancellation.warnings,
    previous.cancellation.warnings,
    current.promotion.warnings,
    previous.promotion.warnings,
    current.reliability.warnings,
    previous.reliability.warnings,
    currentDelay.warnings,
    previousDelay.warnings,
    coverage.warnings,
  )
  if (simulatedRecords > 0) {
    warnings.push({ code: 'simulated-records', severity: 'error',
      message: `${simulatedRecords} simulated record(s) were found in the analysis range and are excluded from analytics.` })
  }
  if (openFeedGaps > 0) {
    warnings.push({ code: 'ongoing-backend-gap', severity: 'warning',
      message: `${openFeedGaps} monitoring/backend gap(s) remain open; recent coverage may be incomplete.` })
  }

  const metricSupport: MetricSupport[] = [
    { metric: 'Confirmed cancellations', supported: true, basis: 'Alert-confirmed cancellations deduplicated by trip, stop, service date, and scheduled time.', limitation: null },
    { metric: 'Observed delays', supported: true, basis: 'Inferred train arrivals matched to scheduled departures; not confirmed arrival times.', limitation: 'MARTA provides no confirmed arrival or departure times.' },
    { metric: 'Predicted delays', supported: true, basis: 'Latest prediction per departure, clearly labelled as predicted.', limitation: 'Predictions are not verified observations.' },
    { metric: 'Observed connection feasibility', supported: current.reliability.historicalReliability.sampleSize > 0, basis: 'Reliabilityfinity observed transfer margins and feasibility.', limitation: 'Insufficient observed evidence when the sample is zero.' },
    { metric: 'Ultimate Promotions', supported: true, basis: 'Promotionfinity confirmed Ultimate Promotions from confirmed cancellations.', limitation: 'Inferred and predicted promotions are unsupported.' },
    { metric: 'Bus service history', supported: false, basis: 'Bus schedule and position history has not been collected.', limitation: 'Bus-related metrics are reported as unavailable rather than zero-reliable.' },
  ]

  return {
    generatedAt: input.generatedAt,
    lastCollectedAt: input.lastCollectedAt,
    schemaVersion: input.schemaVersion,
    windowPreset: query.from !== null && query.to !== null
      ? null
      : (query.window === null || query.window === undefined ? DEFAULT_WINDOW : query.window) as TrendWindowPreset,
    anchor,
    currentWindow,
    previousWindow,
    scope: {
      mode,
      line: query.line ?? null,
      direction: query.direction ?? null,
      station: query.station ?? null,
      dayOfWeek: query.dayOfWeek ?? null,
      timeOfDay: query.timeOfDay ?? null,
      metric: query.metric ?? null,
    },
    thresholds,
    currentCoverage: currentData,
    previousCoverage: previousData,
    metrics: metricsForReport,
    patterns,
    promotions,
    dataProvenance: DATA_PROVENANCE,
    warnings,
    resultLimits: { maxPatterns: MAX_PATTERNS, truncatedPatterns: allPatterns.length > MAX_PATTERNS, maxMetrics: MAX_METRICS },
    metricSupport,
  }
}

function dedupeDelayObservations(rows: DelayPatternObservation[]): DelayPatternObservation[] {
  const byDeparture = new Map<string, DelayPatternObservation>()
  for (const row of rows) {
    const key = row.departureId !== null
      ? `dep:${row.departureId}`
      : `${row.serviceDate}|${row.line}|${row.direction}|${row.destination}|${row.station ?? ''}|${row.scheduledAt}`
    const existing = byDeparture.get(key)
    if (!existing || row.at >= existing.at) byDeparture.set(key, row)
  }
  return [...byDeparture.values()]
}

function matchesTrendQuery(
  row: { line: string; direction: string; station: string | null; serviceDate: string; at?: number; targetAt?: number | null },
  query: TrendQuery,
  timeAt?: number | null,
): boolean {
  if (query.line !== null && row.line !== query.line) return false
  if (query.direction !== null && row.direction !== query.direction) return false
  if (query.station !== null && row.station !== query.station) return false
  if (query.dayOfWeek !== null && dayOfWeekLabel(row.serviceDate) !== query.dayOfWeek) return false
  const timeForHour = timeAt ?? row.targetAt ?? (row.at as number | undefined)
  if (query.timeOfDay !== null && (timeForHour === undefined || hourCategory(timeForHour) !== query.timeOfDay)) return false
  return true
}

function filterReinstatements(
  map: Map<string, ReinstatementInput[]>,
  window: TrendWindow,
  query: TrendQuery,
): Map<string, ReinstatementInput[]> {
  const filtered = new Map<string, ReinstatementInput[]>()
  for (const [key, entries] of map) {
    const parts = key.split('|')
    const line = parts[0] ?? ''
    const direction = parts[1] ?? ''
    const serviceDate = normalizeServiceDate(parts[3] ?? '')
    const station = parts[4] ? parts[4] : null
    if (serviceDate < window.from || serviceDate > window.to) continue
    if (query.line !== null && line !== query.line) continue
    if (query.direction !== null && direction !== query.direction) continue
    if (query.station !== null && station !== query.station) continue
    filtered.set(key, entries)
  }
  return filtered
}

function filterPositions(positions: PositionInput[], scheduled: ScheduledInput[]): PositionInput[] {
  const runIds = new Set(scheduled.map(row => row.runId).filter((value): value is number => value !== null))
  return positions.filter(row => row.runId !== null && runIds.has(row.runId))
}

function countMissingServiceDays(scheduled: ScheduledInput[], window: TrendWindow): number {
  const present = new Set(scheduled.map(row => normalizeServiceDate(row.serviceDate)))
  let missing = 0
  for (const date of dateRange(window.from, window.to)) {
    if (!present.has(date)) missing += 1
  }
  return missing
}

interface WindowReportInputs {
  generatedAt: number
  schemaVersion: number
  window: TrendWindow
  mode: 'rail' | 'bus'
  line: string | null
  direction: string | null
  station: string | null
  dayOfWeek: string | null
  timeOfDay: string | null
  scheduled: ScheduledInput[]
  cancellations: CancellationInput[]
  reinstatements: Map<string, ReinstatementInput[]>
  positions: PositionInput[]
  simulatedRecords: number
  openFeedGaps: number
  missingServiceDays: number
}

function buildWindowReports(input: WindowReportInputs) {
  const { window, mode, line, direction, station, dayOfWeek, timeOfDay } = input
  const serviceRange = { from: window.from, to: window.to, days: window.days }
  const cancellationScope = { mode, line, direction, station, from: window.from, to: window.to }
  const promotionScope = { mode, line, direction, station, destination: null, from: window.from, to: window.to }
  const reliabilityScope = {
    mode, line, direction, station, destination: null, from: window.from, to: window.to,
    transferStation: null, incomingRoute: null, connectingRoute: null, transferMode: null,
    timeOfDay, dayOfWeek, finalConnectionsOnly: false, evidenceQuality: 'all' as const,
  }
  const promotionsInputs: PromotionReportInputs = {
    generatedAt: input.generatedAt,
    schemaVersion: input.schemaVersion,
    scope: promotionScope,
    serviceRange,
    cancellations: input.cancellations,
    scheduled: input.scheduled,
    positions: input.positions,
    reinstatements: input.reinstatements,
    simulatedRecords: input.simulatedRecords,
    openFeedGaps: input.openFeedGaps,
    missingServiceDays: input.missingServiceDays,
  }
  const cancellation = buildCancellationReport({
    generatedAt: input.generatedAt,
    schemaVersion: input.schemaVersion,
    scope: cancellationScope,
    serviceRange,
    cancellations: input.cancellations,
    scheduled: input.scheduled,
    positions: input.positions,
    reinstatements: input.reinstatements,
    simulatedRecords: input.simulatedRecords,
    openFeedGaps: input.openFeedGaps,
    missingServiceDays: input.missingServiceDays,
  })
  const promotion = buildPromotionReport(promotionsInputs)
  const connections = buildTransferConnections(input.scheduled, promotionsInputs, promotion.records)
  const cascadingEvents = buildCascadingStrandEvents(connections, input.scheduled, promotionsInputs)
  const rescues = buildHistoricalRescues(connections, input.scheduled)
  const reliability = summarizeReliability({
    scope: reliabilityScope,
    connections,
    cascadingEvents,
    rescues,
    simulatedRecords: input.simulatedRecords,
    openFeedGaps: input.openFeedGaps,
    missingServiceDays: input.missingServiceDays,
  })
  return { cancellation, promotion, reliability }
}
