export interface CoverageEventBucket {
  serviceDate: string
  line: string
  kind: string
  certainty: string
  source: string
  hour: number
  records: number
  firstObserved: number
  lastObserved: number
}

const predictionKinds = new Set(['Prediction received', 'Prediction updated', 'Prediction expired',
  'Prediction withdrawn', 'Delay increased', 'Delay decreased'])

/** Fold small SQL buckets, never materialize the underlying event history in JavaScript. */
export function rollupCoverageEvents(buckets: CoverageEventBucket[]) {
  let events = 0
  let first: number | null = null
  let last: number | null = null
  const days = new Map<string, { serviceDate: string; events: number; firstObserved: number; lastObserved: number; predictions: number; cancellations: number }>()
  const hours = new Map<number, number>()
  const lines = new Map<string, number>()
  const kinds = new Map<string, { kind: string; certainty: string; source: string; records: number }>()
  for (const bucket of buckets) {
    events += bucket.records
    first = first === null ? bucket.firstObserved : Math.min(first, bucket.firstObserved)
    last = last === null ? bucket.lastObserved : Math.max(last, bucket.lastObserved)
    const day = days.get(bucket.serviceDate) ?? { serviceDate: bucket.serviceDate, events: 0,
      firstObserved: bucket.firstObserved, lastObserved: bucket.lastObserved, predictions: 0, cancellations: 0 }
    day.events += bucket.records
    day.firstObserved = Math.min(day.firstObserved, bucket.firstObserved)
    day.lastObserved = Math.max(day.lastObserved, bucket.lastObserved)
    if (predictionKinds.has(bucket.kind)) day.predictions += bucket.records
    if (bucket.kind === 'Confirmed cancellation') day.cancellations += bucket.records
    days.set(bucket.serviceDate, day)
    hours.set(bucket.hour, (hours.get(bucket.hour) ?? 0) + bucket.records)
    lines.set(bucket.line, (lines.get(bucket.line) ?? 0) + bucket.records)
    const key = JSON.stringify([bucket.kind, bucket.certainty, bucket.source])
    const kind = kinds.get(key) ?? { kind: bucket.kind, certainty: bucket.certainty, source: bucket.source, records: 0 }
    kind.records += bucket.records
    kinds.set(key, kind)
  }
  return { events, period: { first, last }, eventDays: [...days.values()],
    eventHourBuckets: [...hours].map(([at, events]) => ({ at, events })),
    eventsByLine: lines, byKind: [...kinds.values()] }
}
