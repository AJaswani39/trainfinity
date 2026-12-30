interface CachedSample {
  data: unknown
  at: number
  freshUntil: number
  expiresAt: number
}

/** In-memory results are isolated by full backend URL and scope, and never persist to disk. */
export class ReportResultCache {
  private samples = new Map<string, CachedSample>()
  private limit: number
  private maxAge: number
  constructor(limit = 16, maxAge = 300_000) { this.limit = limit; this.maxAge = maxAge }

  read<T>(key: string, now = Date.now()): (Omit<CachedSample, 'data'> & { data: T }) | undefined {
    const sample = this.samples.get(key)
    if (!sample) return undefined
    if (sample.expiresAt <= now) { this.samples.delete(key); return undefined }
    this.samples.delete(key)
    this.samples.set(key, sample)
    return sample as Omit<CachedSample, 'data'> & { data: T }
  }

  write(key: string, data: unknown, now = Date.now()) {
    let expiresAt = now + this.maxAge
    let freshUntil = now + 60_000
    if (data && typeof data === 'object' && 'cache' in data && data.cache && typeof data.cache === 'object') {
      freshUntil = now // Recheck a server result that was already being revalidated.
      if ('staleUntil' in data.cache && typeof data.cache.staleUntil === 'number' && Number.isFinite(data.cache.staleUntil)) {
        expiresAt = Math.min(expiresAt, data.cache.staleUntil)
      }
    }
    this.samples.delete(key)
    this.samples.set(key, { data, at: now, freshUntil: Math.min(freshUntil, expiresAt), expiresAt })
    while (this.samples.size > this.limit) this.samples.delete(this.samples.keys().next().value!)
  }
}

export const reportResultCache = new ReportResultCache()
