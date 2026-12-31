import { existsSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import type { HistoryStartupProgress } from './startup.ts'

const migrations = [
  `CREATE TABLE train_runs (
    id INTEGER PRIMARY KEY, train_id TEXT NOT NULL, service_date TEXT NOT NULL,
    line TEXT NOT NULL, direction TEXT NOT NULL, destination TEXT NOT NULL,
    first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
    active INTEGER NOT NULL DEFAULT 1, misses INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE UNIQUE INDEX train_active ON train_runs(train_id) WHERE active = 1;
  CREATE INDEX train_lookup ON train_runs(train_id, last_seen DESC);
  CREATE INDEX train_retention ON train_runs(last_seen);

  CREATE TABLE positions (
    id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES train_runs(id) ON DELETE CASCADE,
    at INTEGER NOT NULL, latitude REAL NOT NULL, longitude REAL NOT NULL,
    UNIQUE(run_id, at, latitude, longitude)
  ) STRICT;
  CREATE INDEX position_retention ON positions(at);
  CREATE INDEX position_run ON positions(run_id, id DESC);

  CREATE TABLE departures (
    id INTEGER PRIMARY KEY, source_key TEXT NOT NULL, schedule_key TEXT UNIQUE, service_date TEXT NOT NULL,
    station TEXT NOT NULL, line TEXT NOT NULL, direction TEXT NOT NULL, destination TEXT NOT NULL,
    train_id TEXT, run_id INTEGER REFERENCES train_runs(id) ON DELETE SET NULL,
    first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL, source_at INTEGER NOT NULL,
    target_at INTEGER NOT NULL, delay INTEGER, state TEXT NOT NULL,
    misses INTEGER NOT NULL DEFAULT 0, inferred INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX departure_lookup ON departures(source_key, service_date, id DESC);
  CREATE INDEX departure_active ON departures(state) WHERE state = 'active';
  CREATE INDEX departure_retention ON departures(last_seen);

  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    departure_id INTEGER REFERENCES departures(id) ON DELETE CASCADE,
    run_id INTEGER REFERENCES train_runs(id) ON DELETE SET NULL,
    kind TEXT NOT NULL, certainty TEXT NOT NULL, source TEXT NOT NULL, at INTEGER NOT NULL,
    target_at INTEGER, previous_at INTEGER, delay INTEGER, previous_delay INTEGER,
    station TEXT, train_id TEXT, service_date TEXT NOT NULL,
    line TEXT NOT NULL, direction TEXT NOT NULL, destination TEXT NOT NULL
  ) STRICT;
  CREATE INDEX events_date ON events(service_date, id DESC);
  CREATE INDEX events_station ON events(station, service_date, id DESC);
  CREATE INDEX events_line ON events(line, service_date, id DESC);
  CREATE INDEX events_departure ON events(departure_id, id);
  CREATE INDEX events_retention ON events(at);
  CREATE UNIQUE INDEX events_train_end ON events(run_id, kind) WHERE departure_id IS NULL AND run_id IS NOT NULL;

  CREATE TABLE monitor_state (
    id INTEGER PRIMARY KEY CHECK(id = 1), last_attempt INTEGER NOT NULL, last_success INTEGER, healthy INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE gaps (
    id INTEGER PRIMARY KEY, start INTEGER NOT NULL, end INTEGER, reason TEXT NOT NULL, scope TEXT NOT NULL
  ) STRICT;
  CREATE UNIQUE INDEX open_gap ON gaps(scope) WHERE end IS NULL;
  CREATE INDEX gaps_start ON gaps(start);`,
  `ALTER TABLE monitor_state ADD COLUMN owner_pid INTEGER;
    ALTER TABLE monitor_state ADD COLUMN lease_until INTEGER;`,
  'CREATE INDEX events_run ON events(run_id);',
  `CREATE TABLE service_alerts (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, document TEXT NOT NULL, first_seen INTEGER NOT NULL,
    last_seen INTEGER NOT NULL, active INTEGER NOT NULL DEFAULT 1, misses INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX service_alerts_source ON service_alerts(source, active);
  CREATE INDEX service_alerts_retention ON service_alerts(last_seen);
  CREATE TABLE alert_monitors (source TEXT PRIMARY KEY, last_sample INTEGER NOT NULL) STRICT;
  ALTER TABLE events ADD COLUMN alert_data TEXT;
  ALTER TABLE events ADD COLUMN alert_key TEXT;
  CREATE UNIQUE INDEX event_alert_key ON events(alert_key) WHERE alert_key IS NOT NULL;`,
  `CREATE TABLE lifecycle_notices (
    id INTEGER PRIMARY KEY AUTOINCREMENT, incident_id INTEGER NOT NULL, source TEXT NOT NULL, alert_id TEXT NOT NULL,
    document TEXT NOT NULL, signature TEXT NOT NULL, match_key TEXT, first_seen INTEGER NOT NULL,
    last_seen INTEGER NOT NULL, status TEXT NOT NULL, misses INTEGER NOT NULL DEFAULT 0, closed_at INTEGER
  ) STRICT;
  CREATE INDEX lifecycle_identity ON lifecycle_notices(source, alert_id, id DESC);
  CREATE INDEX lifecycle_match ON lifecycle_notices(match_key, last_seen);
  CREATE INDEX lifecycle_source ON lifecycle_notices(source, status);
  CREATE INDEX lifecycle_incident ON lifecycle_notices(incident_id, last_seen DESC);
  CREATE INDEX lifecycle_notice_retention ON lifecycle_notices(last_seen);
  CREATE TABLE lifecycle_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT, incident_id INTEGER NOT NULL, notice_id INTEGER NOT NULL,
    at INTEGER NOT NULL, kind TEXT NOT NULL, related_id INTEGER, document TEXT NOT NULL
  ) STRICT;
  CREATE INDEX lifecycle_timeline ON lifecycle_events(incident_id, id DESC);
  CREATE INDEX lifecycle_event_retention ON lifecycle_events(at);
  CREATE TABLE lifecycle_gaps (
    id INTEGER PRIMARY KEY, source TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER
  ) STRICT;
  CREATE UNIQUE INDEX lifecycle_open_gap ON lifecycle_gaps(source) WHERE end IS NULL;
  CREATE INDEX lifecycle_gap_retention ON lifecycle_gaps(end);`,
  `CREATE TABLE bus_positions (
    id INTEGER PRIMARY KEY, vehicle_id TEXT NOT NULL, observed_at INTEGER NOT NULL, route_id TEXT, trip_id TEXT,
    service_date TEXT, latitude REAL NOT NULL, longitude REAL NOT NULL,
    UNIQUE(vehicle_id, observed_at)
  ) STRICT;
  CREATE INDEX bus_position_retention ON bus_positions(observed_at,id);`,
  `CREATE TABLE storage_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
    CREATE TABLE storage_snapshots (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, total_bytes INTEGER NOT NULL,
      database_bytes INTEGER NOT NULL, wal_bytes INTEGER NOT NULL, records INTEGER NOT NULL) STRICT;
    CREATE INDEX storage_snapshots_at ON storage_snapshots(at);
    CREATE INDEX events_alert_data ON events(id) WHERE alert_data IS NOT NULL;`,
  `CREATE INDEX events_scheduled_date_target ON events(service_date, target_at) WHERE kind = 'Scheduled';`,
  `CREATE TABLE coverage_day_state (
    service_date TEXT PRIMARY KEY, revision INTEGER NOT NULL, records INTEGER NOT NULL, last_id INTEGER NOT NULL
  ) STRICT;
  INSERT INTO coverage_day_state(service_date,revision,records,last_id)
    SELECT service_date,1,count(*),max(id) FROM events GROUP BY service_date;
  INSERT INTO storage_meta(key,value) VALUES('coverage_source_id',lower(hex(randomblob(16))));
  CREATE TRIGGER coverage_event_insert AFTER INSERT ON events BEGIN
    INSERT INTO coverage_day_state(service_date,revision,records,last_id) VALUES(NEW.service_date,1,1,NEW.id)
      ON CONFLICT(service_date) DO UPDATE SET revision=revision+1, records=records+1, last_id=max(last_id,NEW.id);
  END;
  CREATE TRIGGER coverage_event_delete AFTER DELETE ON events BEGIN
    UPDATE coverage_day_state SET revision=revision+1, records=records-1,
      last_id=CASE WHEN last_id=OLD.id THEN COALESCE((SELECT max(id) FROM events WHERE service_date=OLD.service_date),0) ELSE last_id END
      WHERE service_date=OLD.service_date;
  END;
  CREATE TRIGGER coverage_event_update AFTER UPDATE OF id,service_date,line,kind,certainty,source,at ON events
    WHEN OLD.id IS NOT NEW.id OR OLD.service_date IS NOT NEW.service_date OR OLD.line IS NOT NEW.line
      OR OLD.kind IS NOT NEW.kind OR OLD.certainty IS NOT NEW.certainty OR OLD.source IS NOT NEW.source OR OLD.at IS NOT NEW.at BEGIN
    UPDATE coverage_day_state SET revision=revision+1, records=records-1,
      last_id=CASE WHEN last_id=OLD.id THEN COALESCE((SELECT max(id) FROM events WHERE service_date=OLD.service_date),0) ELSE last_id END
      WHERE service_date=OLD.service_date;
    INSERT INTO coverage_day_state(service_date,revision,records,last_id) VALUES(NEW.service_date,1,1,NEW.id)
      ON CONFLICT(service_date) DO UPDATE SET revision=revision+1, records=records+1, last_id=max(last_id,NEW.id);
  END;`,
  `CREATE INDEX events_cancellation_at ON events(at,id) WHERE kind = 'Confirmed cancellation';`,
  // Keep Storage's grouped counts on an ordered covering index instead of sorting full event rows.
  `CREATE INDEX events_kind_certainty_source ON events(kind,certainty,source);`,
]

export const historySchemaVersion = migrations.length

export function migrate(db: DatabaseSync, backupPath?: string, progress?: (event: HistoryStartupProgress) => void) {
  const version = Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version)
  if (version > 0 && version < migrations.length && backupPath && backupPath !== ':memory:') {
    const destination = `${backupPath}.pre-v${migrations.length}.sqlite`
    if (!existsSync(destination)) {
      const started = Date.now()
      progress?.({ phase: 'backup', state: 'started', version, targetVersion: migrations.length })
      db.prepare(`VACUUM INTO '${destination.replaceAll("'", "''")}'`).run()
      progress?.({ phase: 'backup', state: 'completed', elapsedMs: Date.now() - started })
    }
  }
  db.exec('BEGIN IMMEDIATE')
  try {
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version)
    if (version > migrations.length) throw new Error('History database uses a newer schema')
    for (let index = version; index < migrations.length; index++) {
      const started = Date.now()
      progress?.({ phase: 'migration', state: 'started', version: index, targetVersion: index + 1 })
      db.exec(migrations[index])
      db.exec('PRAGMA user_version = ' + (index + 1))
      progress?.({ phase: 'migration', state: 'completed', targetVersion: index + 1, elapsedMs: Date.now() - started })
    }
    const started = Date.now()
    progress?.({ phase: 'commit', state: 'started' })
    db.exec('COMMIT')
    progress?.({ phase: 'commit', state: 'completed', elapsedMs: Date.now() - started })
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
