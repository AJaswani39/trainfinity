import { DatabaseSync } from 'node:sqlite'
import type { CoverageBucketStore, CoverageDaySignature, CoverageEventBucket } from './coverageRollup.ts'

const cacheVersion = 1

function validBuckets(value: unknown, day: CoverageDaySignature): value is CoverageEventBucket[] {
  if (!Array.isArray(value)) return false
  let records = 0
  for (const bucket of value) {
    if (!bucket || typeof bucket !== 'object' || bucket.serviceDate !== day.serviceDate
      || !['line', 'kind', 'certainty', 'source'].every(key => typeof bucket[key] === 'string')
      || !Number.isSafeInteger(bucket.hour) || bucket.hour % 3_600_000 !== 0
      || !Number.isSafeInteger(bucket.records) || bucket.records <= 0
      || !Number.isSafeInteger(bucket.firstObserved) || !Number.isSafeInteger(bucket.lastObserved)
      || bucket.firstObserved > bucket.lastObserved) return false
    records += bucket.records
  }
  return records === day.records
}

/** Disposable derived data; the source history connection remains read-only. */
export class PersistentCoverageStore implements CoverageBucketStore {
  private db: DatabaseSync
  private sourceId: string

  constructor(path: string, sourceId: string) {
    this.sourceId = sourceId
    this.db = new DatabaseSync(path)
    try {
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=2000')
      const version = Number(this.db.prepare('PRAGMA user_version').get()?.user_version)
      if (version !== 0 && version !== cacheVersion) throw new Error('Unsupported coverage cache version')
      this.db.exec('BEGIN IMMEDIATE')
      if (version === 0) {
        this.db.exec(`CREATE TABLE coverage_source (id INTEGER PRIMARY KEY CHECK(id=1), source_id TEXT NOT NULL) STRICT;
          CREATE TABLE coverage_days (service_date TEXT PRIMARY KEY, revision INTEGER NOT NULL,
            records INTEGER NOT NULL, last_id INTEGER NOT NULL, buckets TEXT NOT NULL) STRICT;
          PRAGMA user_version=1`)
      }
      const previous = this.db.prepare('SELECT source_id FROM coverage_source WHERE id=1').get()
      if (previous?.source_id !== sourceId) {
        this.db.exec('DELETE FROM coverage_days')
        this.db.prepare('INSERT INTO coverage_source(id,source_id) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET source_id=excluded.source_id').run(sourceId)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK')
      this.db.close()
      throw error
    }
  }

  private checkSource() {
    if (this.db.prepare('SELECT source_id FROM coverage_source WHERE id=1').get()?.source_id !== this.sourceId) {
      throw new Error('Coverage cache source changed')
    }
  }

  read(days: CoverageDaySignature[]) {
    this.checkSource()
    const expected = new Map(days.map(day => [day.serviceDate, day]))
    const result = new Map<string, CoverageEventBucket[]>()
    const rows = this.db.prepare(`SELECT service_date,revision,records,last_id,buckets FROM coverage_days
      WHERE service_date IN (SELECT value FROM json_each(?))
        AND EXISTS (SELECT 1 FROM coverage_source WHERE id=1 AND source_id=?)`).all(JSON.stringify([...expected.keys()]), this.sourceId)
    for (const row of rows) {
      const day = expected.get(String(row.service_date))
      if (!day || row.revision !== day.revision || row.records !== day.records || row.last_id !== day.lastId) continue
      try {
        const buckets: unknown = JSON.parse(String(row.buckets))
        if (validBuckets(buckets, day)) result.set(day.serviceDate, buckets)
      } catch { /* A malformed derived row is rebuilt from raw history. */ }
    }
    return result
  }

  write(days: { day: CoverageDaySignature; buckets: CoverageEventBucket[] }[], retainedDates: string[]) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.checkSource()
      const put = this.db.prepare(`INSERT INTO coverage_days(service_date,revision,records,last_id,buckets)
        VALUES(?,?,?,?,?) ON CONFLICT(service_date) DO UPDATE SET revision=excluded.revision,
        records=excluded.records,last_id=excluded.last_id,buckets=excluded.buckets`)
      for (const { day, buckets } of days) put.run(day.serviceDate, day.revision, day.records, day.lastId, JSON.stringify(buckets))
      this.db.prepare('DELETE FROM coverage_days WHERE service_date NOT IN (SELECT value FROM json_each(?))').run(JSON.stringify(retainedDates))
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  close() { this.db.close() }
}
