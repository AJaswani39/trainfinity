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


export interface CoverageDaySignature {
  serviceDate: string
  records: number
  lastId: number
  revision: number
}

export interface CoverageBucketStore {
  read(days: CoverageDaySignature[]): Map<string, CoverageEventBucket[]>
  write(days: { day: CoverageDaySignature; buckets: CoverageEventBucket[] }[], retainedDates: string[]): void
}

/** Reuse only buckets whose source revision still matches the current read snapshot. */
export class CoverageEventCache {
  private days = new Map<string, CoverageDaySignature & { buckets: CoverageEventBucket[] }>()

  load(signatures: CoverageDaySignature[], read: (dates?: string[]) => CoverageEventBucket[], store?: CoverageBucketStore): CoverageEventBucket[] {
    const retained = new Set(signatures.map(day => day.serviceDate))
    for (const date of this.days.keys()) if (!retained.has(date)) this.days.delete(date)
    const matches = (day: CoverageDaySignature) => {
      const cached = this.days.get(day.serviceDate)
      return cached && cached.records === day.records && cached.lastId === day.lastId && cached.revision === day.revision
    }
    const missing = signatures.filter(day => !matches(day))
    const persisted = missing.length ? store?.read(missing) : undefined
    for (const day of missing) {
      const buckets = persisted?.get(day.serviceDate)
      if (buckets) this.days.set(day.serviceDate, { ...day, buckets })
    }
    const changed = signatures.filter(day => !matches(day))
    const updates: { day: CoverageDaySignature; buckets: CoverageEventBucket[] }[] = []
    if (changed.length > 0) {
      const full = this.days.size === 0 || changed.length > signatures.length / 2
      const buckets = read(full ? undefined : changed.map(day => day.serviceDate))
      const byDate = new Map<string, CoverageEventBucket[]>()
      for (const bucket of buckets) {
        const group = byDate.get(bucket.serviceDate)
        if (group) group.push(bucket)
        else byDate.set(bucket.serviceDate, [bucket])
      }
      for (const day of full ? signatures : changed) {
        const buckets = byDate.get(day.serviceDate) ?? []
        this.days.set(day.serviceDate, { ...day, buckets })
        updates.push({ day, buckets })
      }
    }
    store?.write(updates, [...retained])
    const result = signatures.flatMap(day => this.days.get(day.serviceDate)?.buckets ?? [])
    // Long-retention installations can reload older summaries from disk without scanning raw events.
    while (this.days.size > 128) this.days.delete(this.days.keys().next().value!)
    return result
  }
}
