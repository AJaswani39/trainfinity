/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unused-vars */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  parseTrendQuery, resolveTrendWindows, classifyValues, resolveTrendThresholds,
  buildPeriodData, buildTrendReport, finalizePattern, DEFAULT_TREND_THRESHOLDS,
  dayOfWeekLabel, hourCategory, timeOfDayLabel, median, mean,
  isValidTrendMetric, normalizeTrendDayOfWeek, normalizeTrendTimeOfDay,
} from './trends.ts'
import type { TrendQuery, TrendWindow } from '../../shared/history.ts'
import type { ScheduledInput, CancellationInput } from './cancellations.ts'
import { HistoryDatabase } from './database.ts'

const BASE = Date.parse('2026-12-14T05:00:00Z')
const CUR = { from: '2026-12-07', to: '2026-12-13', days: 7, label: 'Last 7 days' } as TrendWindow
const PREV = { from: '2026-11-30', to: '2026-12-06', days: 7, label: 'Preceding 7 days' } as TrendWindow
const ONE_DAY_CUR = { from: '2026-12-13', to: '2026-12-13', days: 1, label: 'Last 1 day' } as TrendWindow
const ONE_DAY_PREV = { from: '2026-12-12', to: '2026-12-12', days: 1, label: 'Preceding 1 day' } as TrendWindow

function daysOf(w: TrendWindow): string[] {
  const out: string[] = []
  let d = Date.parse(`${w.from}T00:00:00Z`)
  const end = Date.parse(`${w.to}T00:00:00Z`)
  while (d <= end) { out.push(new Date(d).toISOString().slice(0, 10)); d += 86_400_000 }
  return out
}

function alertJson(id: number, serviceDate: string, station: string, scheduledDeparture: number, line = 'GOLD', direction = 'N', destination = 'DORAVILLE'): string {
  return JSON.stringify({
    id: `alert-${id}`, source: 'GTFS trip updates', sourceId: `alert-${id}`, title: 'Cancellation', text: 'Cancelled.',
    url: 'https://example.test/cancel', publishedAt: null, listingExpiresAt: null,
    periods: [{ start: 0, end: Number.MAX_SAFE_INTEGER }], category: 'cancellation', severity: 'severe',
    lines: [line], stations: [station], tripIds: [], segments: [],
    calls: [{ tripId: `TRIP-${id}`, serviceDate, station, line, direction, destination, kind: 'cancellation', scheduledArrival: null, scheduledDeparture }],
  })
}

let schedCounter = 0
function schedRow(serviceDate: string, offsetMinutes = 0, overrides: Partial<ScheduledInput> = {}): ScheduledInput {
  schedCounter += 1
  const targetAt = Date.parse(`${serviceDate}T17:00:00Z`) + offsetMinutes * 60_000
  return { id: schedCounter, targetAt, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', runId: null, ...overrides }
}

let cancelCounter = 0
function cancelRow(serviceDate: string, targetAt: number, overrides: Partial<CancellationInput> = {}): CancellationInput {
  cancelCounter += 1
  const id = cancelCounter
  return { id, at: targetAt + 60_000, serviceDate, station: 'ARTS CENTER', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', targetAt, runId: null, departureId: null, alertData: alertJson(id, serviceDate, 'ARTS CENTER', targetAt), ...overrides }
}

function defaultScheduled(days = daysOf(CUR).concat(daysOf(PREV))): ScheduledInput[] {
  const out: ScheduledInput[] = []
  for (const day of days) for (let o = 0; o < 3; o++) out.push(schedRow(day, o * 30))
  return out
}

function coverageFor(days: string[], partial: Set<string> = new Set()): any {
  const template = new (HistoryDatabase as any)({ path: ':memory:', retentionDays: 30, gapAfter: 90_000 })
  template.start(BASE)
  template.success(BASE + 1, { trains: [], arrivals: [] })
  const c = structuredClone(template.coverageReport())
  template.close()
  c.coverageByDate = days.map(serviceDate => ({
    serviceDate, events: 500, firstObserved: 0, lastObserved: 0, predictions: 200,
    confirmedCancellations: 0, overlappingGaps: 0,
    complete: !partial.has(serviceDate), reason: partial.has(serviceDate) ? 'partial' : null,
  }))
  c.incompleteDays = []
  c.generatedAt = 0
  return c
}

function delayStats(sampleSize: number, medianMs: number | null, p90Ms: number | null) {
  return { sampleSize, median: medianMs, p90: p90Ms, min: medianMs === null ? null : 0, max: medianMs === null ? null : (p90Ms ?? medianMs), early: 0 }
}
function delayReport(curMed: number | null, curP90: number | null, curN: number, _prevMed: number | null, _prevP90: number | null, _prevN: number) {
  return {
    generatedAt: 0, serviceRange: { from: null, to: null, days: 0 },
    scope: { mode: 'rail' as const, line: null, direction: null, station: null, from: null, to: null },
    summary: {
      observed: delayStats(curN, curMed, curP90), predicted: delayStats(curN, curMed, curP90),
      finalTripObserved: delayStats(0, null, null), finalTripPredicted: delayStats(0, null, null),
    },
    byLine: [], byDirection: [], byStation: [], byHour: [], byDayOfWeek: [],
    delayDistribution: [],
    coverage: { departures: 1000, withObserved: curN, withPredicted: curN, observedCoverage: curN / 1000, predictedCoverage: curN / 1000 },
    warnings: [],
  }
}

function defaultDelayObs(): any[] {
  const out: any[] = []
  for (const w of [CUR, PREV]) for (const day of daysOf(w)) {
    out.push({ departureId: null, serviceDate: day, line: 'GOLD', direction: 'N', destination: 'DORAVILLE', station: 'ARTS CENTER', delayMinutes: 6, scheduledAt: Date.parse(`${day}T17:00:00Z`), at: Date.parse(`${day}T17:00:00Z`) + 6 * 60_000 })
  }
  return out
}

function makeReport(opts: { scheduled?: ScheduledInput[]; cancellations?: CancellationInput[]; delayObservations?: any[];
  coverage?: any; query?: Partial<TrendQuery>; currentWindow?: TrendWindow; previousWindow?: TrendWindow;
  currentDelay?: any; previousDelay?: any; simulatedRecords?: number; openFeedGaps?: number } = {}) {
  const cw = opts.currentWindow ?? CUR
  const pw = opts.previousWindow ?? PREV
  const query: TrendQuery = { mode: 'rail', window: null, from: null, to: null, referenceDate: null,
    line: null, direction: null, station: null, dayOfWeek: null, timeOfDay: null, metric: null,
    minSampleSize: 1, minCoverage: 0, minCompleteness: 0, minRelativeChangePercent: 5,
    minPercentagePointChange: 1, maxIncompleteServiceDayRatio: 0.1, ...(opts.query ?? {}) }
  const days = daysOf(cw).concat(daysOf(pw))
  return buildTrendReport({
    generatedAt: 1000, lastCollectedAt: 1000, schemaVersion: 7, query,
    currentWindow: cw, previousWindow: pw,
    anchor: { source: 'reference-date', date: cw.to },
    scheduled: opts.scheduled ?? defaultScheduled(days),
    cancellations: opts.cancellations ?? [],
    reinstatements: new Map(), positions: [],
    delayObservations: opts.delayObservations ?? defaultDelayObs(),
    currentDelay: opts.currentDelay ?? delayReport(10 * 60, 15 * 60, 20, 5 * 60, 10 * 60, 20),
    previousDelay: opts.previousDelay ?? delayReport(5 * 60, 10 * 60, 20, 5 * 60, 10 * 60, 20),
    coverage: opts.coverage ?? coverageFor(days),
    simulatedRecords: opts.simulatedRecords ?? 0,
    openFeedGaps: opts.openFeedGaps ?? 0,
  })
}

// ---------- parseTrendQuery ----------
test('parseTrendQuery defaults', () => {
  const r = parseTrendQuery({})
  assert.equal(r.ok, true)
  if (r.ok) {
    assert.equal(r.query.mode, 'rail')
    assert.equal(r.query.window, 7)
    assert.equal(r.query.from, null)
    assert.equal(r.query.to, null)
    assert.equal(r.query.metric, null)
  }
})

test('parseTrendQuery explicit range', () => {
  const r = parseTrendQuery({ from: '2026-12-01', to: '2026-12-03' })
  assert.equal(r.ok, true)
  if (r.ok) { assert.equal(r.query.from, '2026-12-01'); assert.equal(r.query.to, '2026-12-03') }
})

test('parseTrendQuery rejects from without to', () => {
  const r = parseTrendQuery({ from: '2026-12-01' })
  assert.equal(r.ok, false)
})

test('parseTrendQuery rejects to < from', () => {
  const r = parseTrendQuery({ from: '2026-12-05', to: '2026-12-01' })
  assert.equal(r.ok, false)
})

test('parseTrendQuery rejects range > 90 days', () => {
  const r = parseTrendQuery({ from: '2026-01-01', to: '2026-06-01' })
  assert.equal(r.ok, false)
})

test('parseTrendQuery rejects invalid date', () => {
  assert.equal(parseTrendQuery({ from: '2026-02-30', to: '2026-03-01' }).ok, false)
  assert.equal(parseTrendQuery({ from: '2026-12-01', to: 'nope' }).ok, false)
})

test('parseTrendQuery window preset', () => {
  const r = parseTrendQuery({ window: '30' })
  assert.equal(r.ok, true)
  if (r.ok) assert.equal(r.query.window, 30)
  assert.equal(parseTrendQuery({ window: '5' }).ok, false)
})

test('parseTrendQuery invalid mode', () => {
  assert.equal(parseTrendQuery({ mode: 'subway' }).ok, false)
})

test('parseTrendQuery invalid metric', () => {
  assert.equal(parseTrendQuery({ metric: 'nope' }).ok, false)
  assert.equal(parseTrendQuery({ metric: 'rail-cancellation-rate' }).ok, true)
})

test('parseTrendQuery invalid dayOfWeek/timeOfDay', () => {
  assert.equal(parseTrendQuery({ dayOfWeek: 'Funday' }).ok, false)
  assert.equal(parseTrendQuery({ timeOfDay: 'dusk' }).ok, false)
  const r = parseTrendQuery({ dayOfWeek: 'Monday', timeOfDay: 'Evening' })
  assert.equal(r.ok, true)
  if (r.ok) { assert.equal(r.query.dayOfWeek, 'Monday'); assert.equal(r.query.timeOfDay, 'evening') }
})

test('parseTrendQuery numeric threshold validation', () => {
  assert.equal(parseTrendQuery({ minSampleSize: 'abc' }).ok, false)
  assert.equal(parseTrendQuery({ minSampleSize: '-5' }).ok, false)
  assert.equal(parseTrendQuery({ minCoverage: '2' }).ok, false)
  assert.equal(parseTrendQuery({ minRelativeChangePercent: '2000' }).ok, false)
  const r = parseTrendQuery({ minSampleSize: '10', minCoverage: '0.5', minPercentagePointChange: '2' })
  assert.equal(r.ok, true)
  if (r.ok) { assert.equal(r.query.minSampleSize, 10); assert.equal(r.query.minCoverage, 0.5); assert.equal(r.query.minPercentagePointChange, 2) }
})

test('parseTrendQuery normalizes dayOfWeek index and uppercase filters', () => {
  const r = parseTrendQuery({ dayOfWeek: '0', line: 'gold', direction: 'n', station: 'Arts Center' })
  assert.equal(r.ok, true)
  if (r.ok) { assert.equal(r.query.dayOfWeek, 'Sunday'); assert.equal(r.query.line, 'GOLD'); assert.equal(r.query.direction, 'N'); assert.equal(r.query.station, 'Arts Center') }
})

// ---------- resolveTrendWindows ----------
test('resolveTrendWindows explicit range', () => {
  const q: TrendQuery = { mode: 'rail', window: 7, from: '2026-12-01', to: '2026-12-03', referenceDate: null,
    line: null, direction: null, station: null, dayOfWeek: null, timeOfDay: null, metric: null,
    minSampleSize: null, minCoverage: null, minCompleteness: null, minRelativeChangePercent: null,
    minPercentagePointChange: null, maxIncompleteServiceDayRatio: null }
  const r = resolveTrendWindows(q, '2026-12-31')
  assert.equal(r.currentWindow.from, '2026-12-01')
  assert.equal(r.currentWindow.to, '2026-12-03')
  assert.equal(r.currentWindow.days, 3)
  assert.equal(r.previousWindow.from, '2026-11-28')
  assert.equal(r.previousWindow.to, '2026-11-30')
  assert.equal(r.anchor.source, 'explicit-range')
  assert.equal(r.windowPreset, null)
})

test('resolveTrendWindows preset uses newest service date', () => {
  const q: TrendQuery = { mode: 'rail', window: 7, from: null, to: null, referenceDate: null,
    line: null, direction: null, station: null, dayOfWeek: null, timeOfDay: null, metric: null,
    minSampleSize: null, minCoverage: null, minCompleteness: null, minRelativeChangePercent: null,
    minPercentagePointChange: null, maxIncompleteServiceDayRatio: null }
  const r = resolveTrendWindows(q, '2026-12-13')
  assert.equal(r.currentWindow.from, '2026-12-07')
  assert.equal(r.currentWindow.to, '2026-12-13')
  assert.equal(r.previousWindow.from, '2026-11-30')
  assert.equal(r.previousWindow.to, '2026-12-06')
  assert.equal(r.anchor.source, 'newest-retained-service-date')
  assert.equal(r.windowPreset, 7)
})

test('resolveTrendWindows referenceDate override', () => {
  const q: TrendQuery = { mode: 'rail', window: 14, from: null, to: null, referenceDate: '2026-12-10',
    line: null, direction: null, station: null, dayOfWeek: null, timeOfDay: null, metric: null,
    minSampleSize: null, minCoverage: null, minCompleteness: null, minRelativeChangePercent: null,
    minPercentagePointChange: null, maxIncompleteServiceDayRatio: null }
  const r = resolveTrendWindows(q, '2026-12-31')
  assert.equal(r.currentWindow.to, '2026-12-10')
  assert.equal(r.anchor.source, 'reference-date')
})

test('resolveTrendWindows one-day explicit range', () => {
  const q: TrendQuery = { mode: 'rail', window: 7, from: '2026-12-13', to: '2026-12-13', referenceDate: null,
    line: null, direction: null, station: null, dayOfWeek: null, timeOfDay: null, metric: null,
    minSampleSize: null, minCoverage: null, minCompleteness: null, minRelativeChangePercent: null,
    minPercentagePointChange: null, maxIncompleteServiceDayRatio: null }
  const r = resolveTrendWindows(q, '2026-12-31')
  assert.equal(r.currentWindow.days, 1)
  assert.equal(r.previousWindow.from, '2026-12-12')
  assert.equal(r.previousWindow.to, '2026-12-12')
})

// ---------- classifyValues ----------
const thr = resolveTrendThresholds({ mode: 'rail', window: 7, from: null, to: null, referenceDate: null,
  line: null, direction: null, station: null, dayOfWeek: null, timeOfDay: null, metric: null,
  minSampleSize: 10, minCoverage: 0.5, minCompleteness: 0.5, minRelativeChangePercent: 5,
  minPercentagePointChange: 1, maxIncompleteServiceDayRatio: 0.1 })

function ci(value: number | null, sampleSize = 20, coverage = 1, completeness = 1, serviceDays = 7, unavailable = false, reason: string | null = null) {
  return { value, sampleSize, coverage, completeness, serviceDays, unavailable, unavailableReason: reason }
}

test('classifyValues worsening higher-is-worse', () => {
  const r = classifyValues(ci(10), ci(5), 'higher-is-worse', 'minutes', thr, true)
  assert.equal(r.classification, 'worsening')
  assert.equal(r.absoluteChange, 5)
  assert.equal(r.relativeChange, 100)
  assert.equal(r.percentagePointChange, null)
  assert.equal(r.zeroDenominator, false)
})

test('classifyValues improving higher-is-better', () => {
  const r = classifyValues(ci(1), ci(0), 'higher-is-better', 'percent', thr, true)
  assert.equal(r.classification, 'improving')
  assert.equal(r.absoluteChange, 1)
  assert.equal(r.percentagePointChange, 1)
  assert.equal(r.zeroDenominator, true)
})

test('classifyValues stable small absolute', () => {
  const r = classifyValues(ci(5.5), ci(5), 'higher-is-worse', 'minutes', thr, true)
  assert.equal(r.classification, 'stable')
})

test('classifyValues stable relative below threshold', () => {
  const t = { ...thr, minAbsoluteChange: 1, minRelativeChangePercent: 10 }
  const r = classifyValues(ci(101), ci(100), 'higher-is-worse', 'count', t, true)
  assert.equal(r.classification, 'stable')
})

test('classifyValues insufficient sampleSize', () => {
  const r = classifyValues(ci(10, 5), ci(5, 20), 'higher-is-worse', 'minutes', thr, true)
  assert.equal(r.classification, 'insufficient-evidence')
})

test('classifyValues insufficient coverage', () => {
  const r = classifyValues(ci(10, 20, 0.3), ci(5, 20, 1), 'higher-is-worse', 'minutes', thr, true)
  assert.equal(r.classification, 'insufficient-evidence')
})

test('classifyValues insufficient completeness', () => {
  const r = classifyValues(ci(10, 20, 1, 0.3), ci(5, 20, 1, 1), 'higher-is-worse', 'minutes', thr, true)
  assert.equal(r.classification, 'insufficient-evidence')
})

test('classifyValues insufficient serviceDays', () => {
  const r = classifyValues(ci(10, 20, 1, 1, 2), ci(5, 20, 1, 1, 7), 'higher-is-worse', 'minutes', thr, true)
  assert.equal(r.classification, 'insufficient-evidence')
})

test('classifyValues not-comparable', () => {
  const r = classifyValues(ci(10), ci(5), 'higher-is-worse', 'minutes', thr, false)
  assert.equal(r.classification, 'not-comparable')
})

test('classifyValues null value', () => {
  const r = classifyValues(ci(null), ci(5), 'higher-is-worse', 'minutes', thr, true)
  assert.equal(r.classification, 'insufficient-evidence')
  assert.equal(r.absoluteChange, null)
})

test('classifyValues zero denominator count', () => {
  const r = classifyValues(ci(5), ci(0), 'higher-is-worse', 'count', thr, true)
  assert.equal(r.relativeChange, null)
  assert.equal(r.zeroDenominator, true)
  assert.equal(r.classification, 'worsening')
})

test('classifyValues percent unit pp change', () => {
  const r = classifyValues(ci(20, 20, 1, 1, 7), ci(10, 20, 1, 1, 7), 'higher-is-worse', 'percent', thr, true)
  assert.equal(r.percentagePointChange, 10)
  assert.equal(r.relativeChange, 100)
})

test('classifyValues neutral direction stable', () => {
  const r = classifyValues(ci(10), ci(5), 'neutral', 'minutes', thr, true)
  assert.equal(r.classification, 'stable')
})

test('classifyValues equal values stable', () => {
  const r = classifyValues(ci(5), ci(5), 'higher-is-worse', 'minutes', thr, true)
  assert.equal(r.classification, 'stable')
})

// ---------- resolveTrendThresholds ----------
test('resolveTrendThresholds defaults', () => {
  const t = resolveTrendThresholds({ mode: 'rail', window: 7, from: null, to: null, referenceDate: null,
    line: null, direction: null, station: null, dayOfWeek: null, timeOfDay: null, metric: null,
    minSampleSize: null, minCoverage: null, minCompleteness: null, minRelativeChangePercent: null,
    minPercentagePointChange: null, maxIncompleteServiceDayRatio: null })
  assert.deepEqual(t, DEFAULT_TREND_THRESHOLDS)
})

test('resolveTrendThresholds overrides', () => {
  const t = resolveTrendThresholds({ mode: 'rail', window: 7, from: null, to: null, referenceDate: null,
    line: null, direction: null, station: null, dayOfWeek: null, timeOfDay: null, metric: null,
    minSampleSize: 50, minCoverage: 0.8, minCompleteness: 0.7, minRelativeChangePercent: 10,
    minPercentagePointChange: 2, maxIncompleteServiceDayRatio: 0.2 })
  assert.equal(t.minSampleSize, 50)
  assert.equal(t.minCoverage, 0.8)
  assert.equal(t.minCompleteness, 0.7)
  assert.equal(t.minRelativeChangePercent, 10)
  assert.equal(t.minPercentagePointChange, 2)
  assert.equal(t.maxIncompleteServiceDayRatio, 0.2)
})

test('resolveTrendThresholds clamps invalid to defaults', () => {
  const t = resolveTrendThresholds({ mode: 'rail', window: 7, from: null, to: null, referenceDate: null,
    line: null, direction: null, station: null, dayOfWeek: null, timeOfDay: null, metric: null,
    minSampleSize: 0, minCoverage: 1.5, minRelativeChangePercent: -1, maxIncompleteServiceDayRatio: 5 })
  assert.equal(t.minSampleSize, DEFAULT_TREND_THRESHOLDS.minSampleSize)
  assert.equal(t.minCoverage, DEFAULT_TREND_THRESHOLDS.minCoverage)
  assert.equal(t.minRelativeChangePercent, DEFAULT_TREND_THRESHOLDS.minRelativeChangePercent)
  assert.equal(t.maxIncompleteServiceDayRatio, DEFAULT_TREND_THRESHOLDS.maxIncompleteServiceDayRatio)
})

// ---------- buildPeriodData ----------
test('buildPeriodData complete period', () => {
  const days = ['2026-12-12', '2026-12-13']
  const w: TrendWindow = { from: '2026-12-12', to: '2026-12-13', days: 2, label: 'x' }
  const cov = coverageFor(days)
  const sched = [schedRow('2026-12-12', 0), schedRow('2026-12-13', 0)]
  const pd = buildPeriodData({ window: w, coverage: cov, scheduled: sched, cancellations: [], promotion: { summary: { totalPromotions: 0 } } as any, delayObservations: [], thresholds: thr })
  assert.equal(pd.calendarDays, 2)
  assert.equal(pd.observationServiceDays, 2)
  assert.equal(pd.scheduledServiceDays, 2)
  assert.equal(pd.missingServiceDays, 0)
  assert.equal(pd.partialServiceDays, 0)
  assert.equal(pd.comparable, true)
  assert.equal(pd.coverage, 1)
  assert.equal(pd.completeness, 1)
  assert.equal(pd.scheduledDepartures, 2)
})

test('buildPeriodData missing days exceed ratio', () => {
  const w: TrendWindow = { from: '2026-12-12', to: '2026-12-13', days: 2, label: 'x' }
  const cov = coverageFor(['2026-12-12'])
  const sched = [schedRow('2026-12-12', 0), schedRow('2026-12-13', 0)]
  const pd = buildPeriodData({ window: w, coverage: cov, scheduled: sched, cancellations: [], promotion: { summary: { totalPromotions: 1 } } as any, delayObservations: [], thresholds: thr })
  assert.equal(pd.missingServiceDays, 1)
  assert.equal(pd.comparable, false)
  assert.ok(pd.comparabilityLimitations.some(l => l.includes('no retained observations')))
  assert.equal(pd.promotions, 1)
})

test('buildPeriodData partial day', () => {
  const w: TrendWindow = { from: '2026-12-12', to: '2026-12-12', days: 1, label: 'x' }
  const cov = coverageFor(['2026-12-12'], new Set(['2026-12-12']))
  const sched = [schedRow('2026-12-12', 0)]
  const pd = buildPeriodData({ window: w, coverage: cov, scheduled: sched, cancellations: [], promotion: { summary: { totalPromotions: 0 } } as any, delayObservations: [], thresholds: { ...thr, maxIncompleteServiceDayRatio: 0 } })
  assert.equal(pd.partialServiceDays, 1)
  assert.equal(pd.comparable, false)
})

test('buildPeriodData no scheduled', () => {
  const w: TrendWindow = { from: '2026-12-12', to: '2026-12-12', days: 1, label: 'x' }
  const cov = coverageFor(['2026-12-12'])
  const pd = buildPeriodData({ window: w, coverage: cov, scheduled: [], cancellations: [], promotion: { summary: { totalPromotions: 0 } } as any, delayObservations: [], thresholds: thr })
  assert.equal(pd.scheduledServiceDays, 0)
  assert.equal(pd.comparable, false)
  assert.ok(pd.comparabilityLimitations.some(l => l.includes('No scheduled departures')))
})

// ---------- finalizePattern ----------
test('finalizePattern isolated single date', () => {
  const p = finalizePattern({ category: 'cancellation', dimension: 'route', key: 'k', label: 'L', metric: 'm', entries: [{ serviceDate: '2026-12-12', at: 1 }, { serviceDate: '2026-12-12', at: 2 }], coverage: 1 })
  assert.equal(p.occurrences, 1)
  assert.equal(p.observationCount, 2)
  assert.equal(p.recurring, false)
  assert.equal(p.isolated, true)
  assert.equal(p.causation, 'not_claimed')
  assert.ok(p.evidence.limitations.some(l => l.includes('isolated incident')))
})

test('finalizePattern recurring two dates', () => {
  const p = finalizePattern({ category: 'delay', dimension: 'station', key: 'k', label: 'L', metric: 'm', entries: [{ serviceDate: '2026-12-12', at: 1 }, { serviceDate: '2026-12-13', at: 2 }], coverage: 0.5 })
  assert.equal(p.occurrences, 2)
  assert.equal(p.recurring, true)
  assert.equal(p.isolated, false)
  assert.equal(p.severity, 'low')
})

test('finalizePattern severity high', () => {
  const entries = ['2026-12-08','2026-12-09','2026-12-10','2026-12-11','2026-12-12'].map(d => ({ serviceDate: d, at: 1 }))
  const p = finalizePattern({ category: 'promotion', dimension: 'route', key: 'k', label: 'L', metric: 'm', entries, coverage: 1 })
  assert.equal(p.occurrences, 5)
  assert.equal(p.severity, 'high')
})

// ---------- buildTrendReport ----------
test('buildTrendReport empty rail report', () => {
  const r = makeReport({ scheduled: [], delayObservations: [], currentDelay: delayReport(null, null, 0, null, null, 0), previousDelay: delayReport(null, null, 0, null, null, 0), coverage: coverageFor(daysOf(CUR).concat(daysOf(PREV))) })
  assert.equal(r.schemaVersion, 7)
  assert.equal(r.generatedAt, 1000)
  assert.equal(r.scope.mode, 'rail')
  assert.equal(r.windowPreset, 7)
  assert.equal(r.dataProvenance.length, 6)
  assert.equal(r.resultLimits.maxPatterns, 200)
  assert.equal(r.resultLimits.maxMetrics, 40)
  assert.ok(r.metrics.length <= 40)
  assert.ok(r.metrics.length >= 10)
  assert.ok(Array.isArray(r.patterns))
  assert.ok(r.promotions)
})

test('buildTrendReport bus mode metrics', () => {
  const r = makeReport({ query: { mode: 'bus' }, currentDelay: delayReport(600, 900, 5, 600, 900, 5), previousDelay: delayReport(600, 900, 5, 600, 900, 5) })
  assert.equal(r.scope.mode, 'bus')
  const ids = r.metrics.map(m => m.id)
  assert.ok(ids.includes('bus-delay-observed-median'))
  assert.ok(ids.includes('bus-cancellation-count'))
  assert.ok(ids.includes('bus-cancellation-rate'))
  assert.ok(ids.includes('last-bus-promotion-count'))
  assert.ok(!ids.includes('rail-delay-observed-median'))
  assert.ok(!ids.some(id => id.startsWith('rail-')))
})

test('buildTrendReport one-day windows insufficient evidence', () => {
  const r = makeReport({ currentWindow: ONE_DAY_CUR, previousWindow: ONE_DAY_PREV, coverage: coverageFor(['2026-12-13','2026-12-12']) })
  for (const m of r.metrics) {
    assert.equal(m.classification, 'insufficient-evidence', m.id)
  }
})

test('buildTrendReport cancellation count zero denominator', () => {
  const cancellations = [
    cancelRow('2026-12-08', Date.parse('2026-12-08T17:00:00Z')),
    cancelRow('2026-12-09', Date.parse('2026-12-09T17:00:00Z')),
    cancelRow('2026-12-10', Date.parse('2026-12-10T17:00:00Z')),
  ]
  const r = makeReport({ cancellations })
  const m = r.metrics.find(x => x.id === 'rail-cancellation-count')!
  assert.equal(m.current.value, 3)
  assert.equal(m.previous.value, 0)
  assert.equal(m.evidence.zeroDenominator, true)
  assert.equal(m.relativeChange, null)
  assert.equal(m.classification, 'worsening')
})

test('buildTrendReport cancellation rate zero denominator pp', () => {
  const sched = defaultScheduled()
  const curCancels = [0,1,2].map(i => cancelRow('2026-12-08', Date.parse('2026-12-08T17:00:00Z') + i * 60_000))
  const r = makeReport({ scheduled: sched, cancellations: curCancels, coverage: coverageFor(daysOf(CUR).concat(daysOf(PREV))) })
  const m = r.metrics.find(x => x.id === 'rail-cancellation-rate')!
  assert.ok(m.current.value !== null && m.current.value > 0)
  assert.equal(m.previous.value, 0)
  assert.equal(m.evidence.zeroDenominator, true)
  assert.equal(m.relativeChange, null)
  assert.ok(m.percentagePointChange !== null && m.percentagePointChange > 0)
  assert.equal(m.classification, 'worsening')
})

test('buildTrendReport percentage-point change reported', () => {
  const sched = defaultScheduled()
  const curCancels = Array.from({ length: 5 }, (_, i) => cancelRow('2026-12-08', Date.parse('2026-12-08T17:00:00Z') + i * 60_000))
  const prevCancels = Array.from({ length: 2 }, (_, i) => cancelRow('2026-12-01', Date.parse('2026-12-01T17:00:00Z') + i * 60_000))
  const r = makeReport({ scheduled: sched, cancellations: [...curCancels, ...prevCancels], coverage: coverageFor(daysOf(CUR).concat(daysOf(PREV))) })
  const m = r.metrics.find(x => x.id === 'rail-cancellation-rate')!
  assert.ok(m.percentagePointChange !== null)
  assert.equal(m.percentagePointChange, m.absoluteChange)
})

test('buildTrendReport relative change only for counts', () => {
  const r = makeReport({})
  const m = r.metrics.find(x => x.id === 'rail-delay-observed-median')!
  assert.equal(m.percentagePointChange, null)
  assert.ok(m.relativeChange !== null)
})

test('buildTrendReport metric filter', () => {
  const r = makeReport({ query: { metric: 'rail-cancellation-count' } })
  assert.equal(r.metrics.length, 1)
  assert.equal(r.metrics[0].id, 'rail-cancellation-count')
  assert.equal(r.scope.metric, 'rail-cancellation-count')
})

test('buildTrendReport filters by line', () => {
  const extra = Array.from({ length: 5 }, (_, i) => schedRow('2026-12-08', i, { line: 'BLUE' }))
  const r = makeReport({ scheduled: defaultScheduled().concat(extra), query: { line: 'GOLD' } })
  const cur = r.currentCoverage.scheduledDepartures
  assert.equal(cur, 21)
})

test('buildTrendReport delay worsening classification', () => {
  const r = makeReport({})
  const m = r.metrics.find(x => x.id === 'rail-delay-observed-median')!
  assert.equal(m.classification, 'worsening')
  assert.equal(m.absoluteChange, 5)
  assert.equal(m.relativeChange, 100)
})

test('buildTrendReport coverage period data', () => {
  const r = makeReport({})
  assert.ok(r.currentCoverage.scheduledDepartures > 0)
  assert.equal(r.currentCoverage.coverage, 1)
  assert.equal(r.currentCoverage.completeness, 1)
  assert.equal(r.currentCoverage.predictions, 200 * 7)
})

test('buildTrendReport simulated/open gaps warnings', () => {
  const r = makeReport({ simulatedRecords: 3, openFeedGaps: 2 })
  assert.ok(r.warnings.some(w => w.code === 'simulated-records'))
  assert.ok(r.warnings.some(w => w.code === 'ongoing-backend-gap'))
})

test('buildTrendReport patterns recurring vs isolated', () => {
  const cancels = [
    cancelRow('2026-12-08', Date.parse('2026-12-08T17:00:00Z')),
    cancelRow('2026-12-09', Date.parse('2026-12-09T17:00:00Z')),
    cancelRow('2026-12-10', Date.parse('2026-12-10T17:00:00Z')),
  ]
  const r = makeReport({ cancellations: cancels })
  const recurring = r.patterns.filter(p => p.recurring)
  assert.ok(recurring.length >= 1)
  assert.ok(r.patterns.some(p => p.occurrences >= 3))
  const singleDateCancels = [
    cancelRow('2026-12-08', Date.parse('2026-12-08T17:00:00Z')),
    cancelRow('2026-12-08', Date.parse('2026-12-08T17:30:00Z')),
  ]
  const r2 = makeReport({ cancellations: singleDateCancels })
  assert.ok(r2.patterns.some(p => p.isolated))
})

test('buildTrendReport delay dedupe does not inflate patterns', () => {
  const baseObs = defaultDelayObs()
  const dup = { departureId: null, serviceDate: '2026-12-07', line: 'GOLD', direction: 'N', destination: 'DORAVILLE', station: 'ARTS CENTER', delayMinutes: 9, scheduledAt: Date.parse('2026-12-07T17:00:00Z'), at: Date.parse('2026-12-07T17:09:00Z') }
  const r = makeReport({ delayObservations: [...baseObs, dup] })
  const delayPatterns = r.patterns.filter(p => p.category === 'delay')
  assert.ok(delayPatterns.length > 0)
  for (const p of delayPatterns) assert.ok(p.observationCount <= baseObs.length)
})

test('buildTrendReport promotion evidence classes', () => {
  const curDays = daysOf(CUR)
  const prevDays = daysOf(PREV)
  const sched: ScheduledInput[] = []
  for (const d of [...curDays, ...prevDays]) for (let o = 0; o < 3; o++) sched.push(schedRow(d, o * 60))
  const cancels: CancellationInput[] = []
  for (const d of curDays.slice(0, 4)) cancels.push(cancelRow(d, Date.parse(`${d}T17:00:00Z`) + 120 * 60_000))
  cancels.push(cancelRow(prevDays[0], Date.parse(`${prevDays[0]}T17:00:00Z`) + 120 * 60_000))
  const r = makeReport({ scheduled: sched, cancellations: cancels, currentWindow: CUR, previousWindow: PREV, coverage: coverageFor(curDays.concat(prevDays)) })
  assert.equal(r.promotions.current.promotionEvents, 4)
  assert.equal(r.promotions.previous.promotionEvents, 1)
  assert.equal(r.promotions.classificationBasis, 'promotion-rate')
  assert.equal(r.promotions.evidence.inferredPromotions, 0)
  assert.equal(r.promotions.evidence.predictedPromotions, 0)
  assert.equal(r.promotions.evidence.unknownOutcomes, 0)
  assert.ok(r.promotions.evidence.confirmedCancellationPromotions >= 5)
  assert.ok(r.promotions.evidence.limitations.some(l => l.includes('Inferred and predicted promotions')))
  assert.ok(r.patterns.some(p => p.category === 'promotion' && p.recurring))
})

test('buildTrendReport truncation caps patterns', () => {
  const curDays = daysOf(CUR)
  const prevDays = daysOf(PREV)
  const lines = ['GOLD','BLUE','RED','GREEN','ORANGE','PURPLE','YELLOW','PINK','BROWN','GRAY']
  const sched: ScheduledInput[] = []
  const cancels: CancellationInput[] = []
  let id = 0
  for (let i = 0; i < 60; i++) {
    const line = lines[i % lines.length]
    const station = `STATION-${i}`
    const day = curDays[i % curDays.length]
    const targetAt = Date.parse(`${day}T17:00:00Z`) + (i % 5) * 60_000
    sched.push({ id: ++id, targetAt, serviceDate: day, station, line, direction: 'N', destination: 'DORAVILLE', runId: null })
    cancels.push(cancelRow(day, targetAt, { station, line, alertData: alertJson(id, day, station, targetAt, line) }))
  }
  const r = makeReport({ scheduled: sched, cancellations: cancels, coverage: coverageFor(curDays.concat(prevDays)) })
  assert.ok(r.patterns.length <= 200)
  assert.equal(r.resultLimits.maxPatterns, 200)
})

test('buildTrendReport one-day explicit windows policy', () => {
  const r = makeReport({ currentWindow: ONE_DAY_CUR, previousWindow: ONE_DAY_PREV, coverage: coverageFor(['2026-12-13','2026-12-12']) })
  assert.equal(r.currentWindow.days, 1)
  assert.equal(r.previousWindow.days, 1)
  for (const m of r.metrics) assert.equal(m.classification, 'insufficient-evidence', m.id)
})

test('buildTrendReport bus delay unavailable on empty delay', () => {
  const r = makeReport({ query: { mode: 'bus' }, currentDelay: delayReport(null, null, 0, null, null, 0), previousDelay: delayReport(null, null, 0, null, null, 0) })
  const m = r.metrics.find(x => x.id === 'bus-delay-observed-median')!
  assert.equal(m.current.unavailable, true)
  assert.ok(m.current.unavailableReason)
})

// ---------- helpers ----------
test('isValidTrendMetric', () => {
  assert.equal(isValidTrendMetric('rail-cancellation-rate'), true)
  assert.equal(isValidTrendMetric('nope'), false)
})

test('normalizeTrendDayOfWeek and timeOfDay', () => {
  assert.equal(normalizeTrendDayOfWeek('Monday'), 'Monday')
  assert.equal(normalizeTrendDayOfWeek('monday'), 'Monday')
  assert.equal(normalizeTrendDayOfWeek('0'), 'Sunday')
  assert.equal(normalizeTrendDayOfWeek('foo'), null)
  assert.equal(normalizeTrendTimeOfDay('Evening'), 'evening')
  assert.equal(normalizeTrendTimeOfDay('foo'), null)
})

test('dayOfWeekLabel known date', () => {
  assert.equal(dayOfWeekLabel('2026-12-07'), 'Monday')
})

test('timeOfDayLabel capitalization', () => {
  assert.equal(timeOfDayLabel('morning'), 'Morning')
})

test('hourCategory returns valid category', () => {
  assert.ok(['morning','afternoon','evening','night'].includes(hourCategory(Date.now())))
})

test('median and mean', () => {
  assert.equal(median([]), null)
  assert.equal(median([5]), 5)
  assert.equal(median([1,2,3,4]), 2.5)
  assert.equal(mean([]), null)
  assert.equal(mean([2,4]), 3)
})

// ---------- database integration ----------
test('HistoryDatabase.trendReport empty db', () => {
  const db = new HistoryDatabase({ path: ':memory:', retentionDays: 30, gapAfter: 90_000 })
  db.start(BASE)
  db.success(BASE + 1, { trains: [], arrivals: [] })
  const r = db.trendReport({ mode: 'rail', window: 7, from: null, to: null, referenceDate: null,
    line: null, direction: null, station: null, dayOfWeek: null, timeOfDay: null, metric: null,
    minSampleSize: null, minCoverage: null, minCompleteness: null, minRelativeChangePercent: null,
    minPercentagePointChange: null, maxIncompleteServiceDayRatio: null })
  assert.equal(r.scope.mode, 'rail')
  assert.equal(r.windowPreset, 7)
  assert.ok(r.currentWindow.from)
  assert.ok(r.previousWindow.to)
  assert.ok(r.metrics.length >= 10)
  assert.equal(r.dataProvenance.length, 6)
  assert.ok(Array.isArray(r.patterns))
  assert.ok(r.promotions)
  db.close()
})

test('HistoryDatabase.trendReport explicit 1-day', () => {
  const db = new HistoryDatabase({ path: ':memory:', retentionDays: 30, gapAfter: 90_000 })
  db.start(BASE)
  db.success(BASE + 1, { trains: [], arrivals: [] })
  const r = db.trendReport({ mode: 'rail', window: 7, from: '2026-12-13', to: '2026-12-13', referenceDate: null,
    line: null, direction: null, station: null, dayOfWeek: null, timeOfDay: null, metric: null,
    minSampleSize: null, minCoverage: null, minCompleteness: null, minRelativeChangePercent: null,
    minPercentagePointChange: null, maxIncompleteServiceDayRatio: null })
  assert.equal(r.currentWindow.from, '2026-12-13')
  assert.equal(r.currentWindow.to, '2026-12-13')
  assert.equal(r.windowPreset, null)
  assert.equal(r.anchor.source, 'explicit-range')
  db.close()
})
