import type { TrendClassification, TrendMetric, TrendReport } from '../../shared/history.ts'

export type TrendLoadState<T> =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'empty'; message: string }
  | { status: 'ready'; data: T }

export function resolveTrendState<T>(input: {
  loading: boolean
  error: string | null
  data: T | null
  emptyMessage: string
}): TrendLoadState<T> {
  if (input.loading) return { status: 'loading' }
  if (input.error) return { status: 'error', message: input.error }
  if (input.data === null) return { status: 'empty', message: input.emptyMessage }
  return { status: 'ready', data: input.data }
}

export function classificationLabel(classification: TrendClassification): string {
  switch (classification) {
    case 'improving': return 'Improving'
    case 'worsening': return 'Worsening'
    case 'stable': return 'Stable'
    case 'insufficient-evidence': return 'Insufficient evidence'
    case 'not-comparable': return 'Not comparable'
    default: {
      const _exhaustiveCheck: never = classification
      void _exhaustiveCheck
      return `Unknown trend classification: ${classification}`
    }
  }
}

export function classificationHint(classification: TrendClassification): string {
  switch (classification) {
    case 'improving': return 'The configured thresholds indicate an improvement.'
    case 'worsening': return 'The configured thresholds indicate a deterioration.'
    case 'stable': return 'The change is below the configured significance threshold.'
    case 'insufficient-evidence': return 'More observations or complete coverage are required.'
    case 'not-comparable': return 'The periods are not equivalent complete service periods.'
    default: {
      const _exhaustiveCheck: never = classification
      void _exhaustiveCheck
      return `Unknown trend classification: ${classification}`
    }
  }
}

export function formatTrendValue(metric: TrendMetric, value: number | null): string {
  if (value === null) return '—'
  if (metric.unit === 'percent') return `${value.toFixed(1)}%`
  if (metric.unit === 'count') return Math.round(value).toLocaleString()
  if (metric.unit === 'minutes') return `${value.toFixed(1)} min`
  if (metric.unit === 'seconds') return `${value.toFixed(1)} sec`
  if (metric.unit === 'milliseconds') return `${Math.round(value).toLocaleString()} ms`
  return value.toFixed(3)
}

export function formatChange(metric: TrendMetric): string {
  if (metric.absoluteChange === null) return '—'
  const absolute = `${metric.absoluteChange > 0 ? '+' : ''}${metric.unit === 'count'
    ? Math.round(metric.absoluteChange).toLocaleString()
    : metric.absoluteChange.toFixed(metric.unit === 'percent' ? 1 : 1)}`
  if (metric.unit === 'percent') {
    const points = metric.percentagePointChange === null ? '—' : `${metric.percentagePointChange > 0 ? '+' : ''}${metric.percentagePointChange.toFixed(1)} pp`
    return `${absolute} (${points})`
  }
  const relative = metric.relativeChange === null
    ? 'relative change undefined (zero previous)'
    : `${metric.relativeChange > 0 ? '+' : ''}${metric.relativeChange.toFixed(1)}%`
  return `${absolute} (${relative})`
}

export function insufficientReasons(metric: TrendMetric): string[] {
  const reasons = [...metric.evidence.comparabilityLimitations]
  if (metric.current.unavailable && metric.current.unavailableReason) reasons.push(`Current period: ${metric.current.unavailableReason}`)
  if (metric.previous.unavailable && metric.previous.unavailableReason) reasons.push(`Previous period: ${metric.previous.unavailableReason}`)
  if (metric.current.value === null || metric.previous.value === null) reasons.push('One or both period values are unavailable.')
  if (metric.classification === 'insufficient-evidence') {
    reasons.push('The configured minimum sample size, coverage, completeness, or service-day requirement was not met.')
  }
  if (metric.classification === 'not-comparable') reasons.push('The periods are not equivalent complete service periods.')
  return [...new Set(reasons)]
}

export function promotionEvidenceSummary(report: TrendReport): string {
  const evidence = report.promotions.evidence
  return `${evidence.confirmedCancellationPromotions} confirmed cancellation promotions; `
    + `${evidence.observedInRealTime} observed in real time; `
    + `${evidence.historicalReconstructions} historical reconstructions; `
    + `${evidence.inferredPromotions} inferred; ${evidence.predictedPromotions} predicted; `
    + `${evidence.unknownOutcomes} unknown outcomes.`
}