// Deterministic, independently testable statistical functions for historical reliability.
// All functions are pure and operate on arrays of finite numbers (delays in ms).

export interface DescriptiveStats {
  count: number
  mean: number | null
  median: number | null
  min: number | null
  max: number | null
  sampleStdDev: number | null
  variance: number | null
  p25: number | null
  p75: number | null
  p90: number | null
  p95: number | null
  iqr: number | null
}

function finiteValues(values: readonly number[]): number[] {
  return values.filter((v) => typeof v === 'number' && Number.isFinite(v))
}

// Percentile via linear interpolation (numpy "linear" / Excel PERCENTILE.INC).
export function percentile(sortedAsc: readonly number[], p: number): number | null {
  if (sortedAsc.length === 0) return null
  if (p < 0 || p > 1) return null
  if (sortedAsc.length === 1) return sortedAsc[0]
  const rank = p * (sortedAsc.length - 1)
  const lo = Math.floor(rank)
  const hi = Math.ceil(rank)
  if (lo === hi) return sortedAsc[lo]
  const frac = rank - lo
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * frac
}

export function descriptiveStats(values: readonly number[]): DescriptiveStats {
  const v = finiteValues(values).slice().sort((a, b) => a - b)
  const n = v.length
  if (n === 0) {
    return { count: 0, mean: null, median: null, min: null, max: null, sampleStdDev: null, variance: null, p25: null, p75: null, p90: null, p95: null, iqr: null }
  }
  const mean = v.reduce((a, b) => a + b, 0) / n
  const median = percentile(v, 0.5)
  const p25 = percentile(v, 0.25)
  const p75 = percentile(v, 0.75)
  const p90 = percentile(v, 0.9)
  const p95 = percentile(v, 0.95)
  let variance: number | null = null
  let sampleStdDev: number | null = null
  if (n >= 2) {
    const sq = v.reduce((acc, x) => acc + (x - mean) ** 2, 0)
    variance = sq / (n - 1)
    sampleStdDev = Math.sqrt(variance)
  }
  const iqr = p25 !== null && p75 !== null ? p75 - p25 : null
  return {
    count: n,
    mean,
    median,
    min: v[0],
    max: v[n - 1],
    sampleStdDev,
    variance,
    p25,
    p75,
    p90,
    p95,
    iqr,
  }
}

export function meanDelay(values: readonly number[]): number | null {
  const v = finiteValues(values)
  if (v.length === 0) return null
  return v.reduce((a, b) => a + b, 0) / v.length
}

export function standardError(values: readonly number[]): number | null {
  const v = finiteValues(values)
  if (v.length < 2) return null
  const d = descriptiveStats(v)
  if (d.sampleStdDev === null) return null
  return d.sampleStdDev / Math.sqrt(v.length)
}

// Wilson score interval for binomial proportion.
export function wilsonInterval(successes: number, n: number, z = 1.959963984540054): { lower: number; upper: number } | null {
  if (n <= 0) return null
  if (successes < 0 || successes > n) return null
  const phat = successes / n
  const denom = 1 + (z * z) / n
  const center = phat + (z * z) / (2 * n)
  const half = z * Math.sqrt((phat * (1 - phat) + (z * z) / (4 * n)) / n)
  return { lower: (center - half) / denom, upper: (center + half) / denom }
}

// t-based-ish mean CI using normal approximation (z) for large n; documented limitation.
export function meanConfidenceInterval(values: readonly number[], z = 1.959963984540054): { lower: number; upper: number } | null {
  const v = finiteValues(values)
  if (v.length < 2) return null
  const d = descriptiveStats(v)
  if (d.mean === null || d.sampleStdDev === null) return null
  const se = d.sampleStdDev / Math.sqrt(v.length)
  return { lower: d.mean - z * se, upper: d.mean + z * se }
}

export function onTimeRate(delays: readonly number[], thresholdMs: number): number | null {
  const v = finiteValues(delays)
  if (v.length === 0) return null
  const onTime = v.filter((d) => Math.abs(d) <= thresholdMs).length
  return onTime / v.length
}

export function earlyRate(delays: readonly number[], thresholdMs: number): number | null {
  const v = finiteValues(delays)
  if (v.length === 0) return null
  return v.filter((d) => d < -thresholdMs).length / v.length
}

export function lateRate(delays: readonly number[], thresholdMs: number): number | null {
  const v = finiteValues(delays)
  if (v.length === 0) return null
  return v.filter((d) => d > thresholdMs).length / v.length
}

export function delayDistribution(delays: readonly number[], bucketMs: number): { bucket: string; count: number }[] {
  const v = finiteValues(delays)
  if (v.length === 0) return []
  const maxAbs = Math.max(...v.map((d) => Math.abs(d)))
  const width = bucketMs > 0 ? bucketMs : 60_000
  const nBuckets = Math.max(1, Math.ceil((maxAbs * 2) / width) + 1)
  const buckets: { bucket: string; count: number }[] = []
  const start = -Math.ceil(maxAbs / width) * width
  for (let i = 0; i < nBuckets; i++) {
    const lo = start + i * width
    const hi = lo + width
    const label = `${Math.round(lo / 60000)} to ${Math.round(hi / 60000)} min`
    buckets.push({ bucket: label, count: v.filter((d) => d >= lo && (i === nBuckets - 1 ? d <= hi : d < hi)).length })
  }
  return buckets
}

export function effectiveSampleSize(uniqueEvents: number, distinctDays: number): number | null {
  if (uniqueEvents <= 0 || distinctDays <= 0) return null
  // Conservative: min of unique events and distinct-day-scaled count.
  return Math.min(uniqueEvents, uniqueEvents * (distinctDays / Math.max(distinctDays, 1)))
}

export type SufficiencyLevel = 'none' | 'insufficient' | 'limited' | 'sufficient'

export interface SufficiencyInput {
  uniqueEvents: number
  distinctDays: number
  coveragePct: number | null
  minUniqueEvents: number
  minDistinctDays: number
  minCoveragePct: number
}

export function evidenceSufficiency(input: SufficiencyInput): SufficiencyLevel {
  if (input.uniqueEvents <= 0) return 'none'
  if (input.uniqueEvents < input.minUniqueEvents) return 'insufficient'
  if (input.distinctDays < input.minDistinctDays) return 'insufficient'
  if (input.coveragePct !== null && input.coveragePct < input.minCoveragePct) return 'limited'
  if (input.uniqueEvents >= input.minUniqueEvents * 2 && input.distinctDays >= input.minDistinctDays * 2) return 'sufficient'
  return 'limited'
}
