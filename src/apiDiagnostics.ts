export interface ApiDiagnostics {
  requestsPerMinute: number
  failedRequests: number
  averageLatencyMs: number | null
  totalRequests: number
}

const requestTimes: number[] = []
const latencySamples: number[] = []
let failedRequests = 0
let totalRequests = 0

export function recordApiRequest({ latencyMs, failed, aborted = false, at = Date.now() }: {
  latencyMs: number
  failed: boolean
  aborted?: boolean
  at?: number
}) {
  totalRequests++
  requestTimes.push(at)
  if (failed) failedRequests++
  if (!aborted && Number.isFinite(latencyMs)) {
    latencySamples.push(latencyMs)
    if (latencySamples.length > 200) latencySamples.shift()
  }
}

export function getApiDiagnostics(now = Date.now()): ApiDiagnostics {
  while (requestTimes.length && now - requestTimes[0] >= 60_000) requestTimes.shift()
  return {
    requestsPerMinute: requestTimes.length,
    failedRequests,
    averageLatencyMs: latencySamples.length
      ? Math.round((latencySamples.reduce((sum, value) => sum + value, 0) / latencySamples.length) * 10) / 10
      : null,
    totalRequests,
  }
}
