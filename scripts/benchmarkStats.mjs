// Benchmarkfinity statistics helpers. Pure functions, no application imports,
// so the deterministic test suite can verify the math exactly.

export function median(samples) {
  if (!samples.length) return null
  const sorted = [...samples].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

export function percentile(samples, ratio) {
  if (!samples.length) return null
  const sorted = [...samples].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.ceil(ratio * sorted.length) - 1)
  return sorted[Math.max(0, index)]
}

export function summarize(samplesMs) {
  const samples = samplesMs.filter(value => Number.isFinite(value))
  if (!samples.length) return { n: 0, minMs: null, medianMs: null, p95Ms: null, maxMs: null, meanMs: null }
  const total = samples.reduce((sum, value) => sum + value, 0)
  return {
    n: samples.length,
    minMs: round(samples.reduce((best, value) => Math.min(best, value), Infinity)),
    medianMs: round(median(samples)),
    p95Ms: round(percentile(samples, 0.95)),
    maxMs: round(samples.reduce((best, value) => Math.max(best, value), -Infinity)),
    meanMs: round(total / samples.length),
  }
}

export function round(value, digits = 3) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

/** Time a synchronous workload. Returns { stats, result } where result is the last return value. */
export function measureSync(work, iterations, warmup = 2) {
  for (let index = 0; index < warmup; index++) work()
  const samples = []
  let result
  for (let index = 0; index < iterations; index++) {
    const start = performance.now()
    result = work()
    samples.push(performance.now() - start)
  }
  return { stats: summarize(samples), result }
}

export async function measureAsync(work, iterations, warmup = 1) {
  for (let index = 0; index < warmup; index++) await work()
  const samples = []
  let result
  for (let index = 0; index < iterations; index++) {
    const start = performance.now()
    result = await work()
    samples.push(performance.now() - start)
  }
  return { stats: summarize(samples), result }
}

/**
 * A retained-state leak check: after a workload that should release everything,
 * the retained count must return to the baseline. Returns a verdict object the
 * runner reports verbatim; nothing is hidden when it fails.
 */
export function retainedCheck(label, baseline, after) {
  return {
    label,
    baseline,
    after,
    leaked: after > baseline,
    delta: after - baseline,
  }
}

/**
 * Heap-slope check over repeated samples taken after forced GC. Only a verdict
 * input: the runner reports the measured slope and flags growth above the
 * caller-supplied per-sample budget instead of asserting in the benchmark.
 */
export function heapSlope(samplesBytes) {
  if (samplesBytes.length < 2) return null
  const first = samplesBytes[0]
  const last = samplesBytes.at(-1)
  return {
    samples: samplesBytes.length,
    firstBytes: first,
    lastBytes: last,
    growthBytes: last - first,
    growthPerSampleBytes: round((last - first) / (samplesBytes.length - 1), 1),
  }
}

export function formatMs(stats) {
  if (!stats || stats.medianMs === null) return 'no samples'
  return `median ${stats.medianMs} ms · p95 ${stats.p95Ms} ms · worst ${stats.maxMs} ms · n=${stats.n}`
}
