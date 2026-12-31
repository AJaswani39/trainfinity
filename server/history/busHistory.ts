import { historyTiming } from './timing.ts'
import { DatabaseSync } from 'node:sqlite'
import { dayMs } from '../../shared/atlantaTime.ts'
import type { BusHistoryUpdate, BusVehicle } from '../../shared/bus.ts'

const budgetBytes = 32 * 1024 * 1024

export class BusHistory {
  private readonly db: DatabaseSync
  private readonly pageSize: number
  private readonly retentionDays: number
  private nextPrune = 0

  constructor(path: string, retentionDays: number) {
    this.retentionDays = retentionDays
    this.db = new DatabaseSync(path)
    try {
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=2000;')
      this.pageSize = Number(this.db.prepare('PRAGMA page_size').get()?.page_size)
      this.db.exec(`
        PRAGMA max_page_count=${Math.floor(budgetBytes / this.pageSize)};
        CREATE TABLE IF NOT EXISTS positions (
          id INTEGER PRIMARY KEY, vehicle_id TEXT NOT NULL, observed_at INTEGER NOT NULL,
          service_date TEXT, route_id TEXT, trip_id TEXT, latitude REAL NOT NULL, longitude REAL NOT NULL,
          UNIQUE(vehicle_id, observed_at)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS positions_observed ON positions(observed_at);
        CREATE TABLE IF NOT EXISTS trip_updates (
          id INTEGER PRIMARY KEY, trip_id TEXT NOT NULL, service_date TEXT NOT NULL, observed_at INTEGER NOT NULL,
          route_id TEXT, evidence TEXT NOT NULL, UNIQUE(trip_id, service_date, observed_at)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS trip_updates_observed ON trip_updates(observed_at);
        CREATE TABLE IF NOT EXISTS trip_schedules (
          trip_id TEXT NOT NULL, service_date TEXT NOT NULL, observed_at INTEGER NOT NULL,
          calls TEXT NOT NULL, PRIMARY KEY(trip_id, service_date)
        ) STRICT;
      `)
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  record(at: number, vehicles: BusVehicle[], updates: BusHistoryUpdate[]) {
    const timing = historyTiming('bus-sample')
    let outcome = 'failed'
    this.db.exec('BEGIN IMMEDIATE')
    timing.mark('begin')
    try {
      if (at >= this.nextPrune) {
        const cutoff = at - this.retentionDays * dayMs
        this.db.prepare('DELETE FROM positions WHERE observed_at < ?').run(cutoff)
        this.db.prepare('DELETE FROM trip_updates WHERE observed_at < ?').run(cutoff)
        this.db.prepare('DELETE FROM trip_schedules WHERE observed_at < ?').run(cutoff)
      }
      timing.mark('retentionCleanup')
      const pageCount = Number(this.db.prepare('PRAGMA page_count').get()?.page_count)
      const freePages = Number(this.db.prepare('PRAGMA freelist_count').get()?.freelist_count)
      if ((pageCount - freePages) * this.pageSize > budgetBytes * 0.8) {
        this.db.exec(`
          DELETE FROM positions WHERE id IN (SELECT id FROM positions ORDER BY observed_at LIMIT 4096);
          DELETE FROM trip_updates WHERE id IN (SELECT id FROM trip_updates ORDER BY observed_at LIMIT 4096);
          DELETE FROM trip_schedules AS schedule WHERE NOT EXISTS (
            SELECT 1 FROM trip_updates AS sample WHERE sample.trip_id = schedule.trip_id AND sample.service_date = schedule.service_date
          );
        `)
      }
      timing.mark('budgetCleanup')
      const putPosition = this.db.prepare(`
        INSERT OR IGNORE INTO positions(vehicle_id, observed_at, service_date, route_id, trip_id, latitude, longitude)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      for (const vehicle of vehicles) {
        putPosition.run(vehicle.id, vehicle.observedAt, vehicle.serviceDate, vehicle.routeId, vehicle.tripId,
          vehicle.latitude, vehicle.longitude)
      }
      timing.mark('positions')
      const latestUpdate = this.db.prepare(`
        SELECT observed_at, route_id, evidence FROM trip_updates WHERE trip_id=? AND service_date=?
        ORDER BY observed_at DESC LIMIT 1
      `)
      const putUpdate = this.db.prepare(`
        INSERT OR IGNORE INTO trip_updates(trip_id, service_date, observed_at, route_id, evidence)
        VALUES (?, ?, ?, ?, ?)
      `)
      const putSchedule = this.db.prepare(`
        INSERT INTO trip_schedules(trip_id, service_date, observed_at, calls) VALUES (?, ?, ?, ?)
        ON CONFLICT(trip_id, service_date) DO UPDATE SET observed_at=excluded.observed_at, calls=excluded.calls
        WHERE excluded.observed_at > trip_schedules.observed_at AND excluded.calls <> trip_schedules.calls
      `)
      for (const update of updates) {
        if (update.scheduledCalls.length) {
          putSchedule.run(update.tripId, update.serviceDate, update.observedAt, JSON.stringify(update.scheduledCalls))
        }
        const evidence = JSON.stringify({ canceled: update.canceled, calls: update.calls })
        const previous = latestUpdate.get(update.tripId, update.serviceDate)
        if (previous && (Number(previous.observed_at) >= update.observedAt ||
          previous.route_id === update.routeId && previous.evidence === evidence)) continue
        putUpdate.run(update.tripId, update.serviceDate, update.observedAt, update.routeId, evidence)
      }
      timing.mark('updatesAndSchedules')
      this.db.exec('COMMIT')
      timing.mark('commit')
      outcome = 'stored'
      if (at >= this.nextPrune) this.nextPrune = at + 3_600_000
    } catch (error) {
      // SQLite can roll back automatically when the database reaches its page limit.
      try { this.db.exec('ROLLBACK') } catch { /* No transaction remains. */ }
      throw error
    } finally {
      timing.mark('finishOrRollback')
      timing.finish({ vehicles: vehicles.length, updates: updates.length, outcome })
    }
  }

  close() {
    this.db.close()
  }
}
