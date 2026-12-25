# Phase 9 Readiness — Multi-Agency Expansion Assessment

## Scope

Analysis and documentation only. No Phase 9 implementation. No additional
transit agencies integrated. No GTFS ingestion engines added.

## MARTA-Specific Dependency Inventory

### A. Already agency-independent
- Intelligence analytics algorithms (coverage, delay, cancellation, promotion, prediction, reliability, trend) operate on normalized transit data (ScheduledInput, CancellationInput, etc.).
- GTFS service-date attribution (3:00 AM Atlanta cutoff) — rule is configurable per agency.
- Transfer margin calculation (3 min required + 2 min boarding buffer) — configurable.
- Risk classification thresholds (comfortable/narrow/critical/infeasible) — configurable.
- Evidence quality classification (insufficient/sparse/sufficient) — generic.
- Median/percentile aggregation utilities.

### B. Easily configurable
- Rail line codes (GOLD, RED, BLUE, GREEN) — filter parameters, not hardcoded in core logic.
- Direction conventions (N/S/E/W) — filter values.
- Station names — normalized via stationKey; agency-specific mapping.
- Date range / window presets (7/14/30/90 days) — generic.
- Environment variables (MARTA_API_KEY, ports, retention, storage budget).

### C. Requires a provider adapter
- MARTA rail feed parsing (`server/marta.ts`, `server/alerts/sources.ts`).
- MARTA bus GTFS-Realtime protobuf feeds (`server/busFeeds.ts`).
- MARTA alert website scraping (Keenchhfinity).
- Bus route catalog loading (`scripts/build_bus_cache.py`).
- Rail cache generation (`scripts/build_rail_cache.py`).

### D. Requires architectural refactoring
- Single-agency database schema (events, departures, positions, runs, gaps all agency-implicit).
- Agency-specific identifiers (train IDs, run IDs, departure IDs) not namespaced.
- Frontend labels and branding ("MARTA", "Atlanta", "Five Points").
- Timezone handling hardcoded to America/New_York in multiple places.
- Service-day boundary (3 AM cutoff) hardcoded; multi-timezone needs per-agency config.
- Cancellation semantics tied to MARTA alert format (RailAlert.calls).
- Prediction format tied to MARTA's NEXT_ARR/DELAY fields.
- Historical storage not agency-isolated (single SQLite file).
- Agency selection UI and multi-backend routing.

### E. Requires further investigation
- GTFS Static ingestion generality (current caches are MARTA-specific).
- GTFS Realtime ingestion generality (protobuf endpoints differ by agency).
- Agency capability profiles (which feeds each agency supports).
- Multi-timezone service-day computation across agencies.
- Identifier namespacing strategy for multi-agency history.

## Agency-Independent Components

- All `server/history/*.ts` analytics builders (coverage, delay, cancellation, promotion, prediction, reliability, trend) operate on normalized inputs and are agency-independent given normalized data.
- `shared/history.ts` type definitions are generic.
- Frontend dashboards are data-driven from API responses.
- `watchfinity.ts` Ultimate Promotion and Death Gate logic is agency-independent given schedule/cancellation inputs.

## Provider Abstraction Recommendations

1. Define a `TransitProvider` interface: `fetchRailPositions()`, `fetchBusPositions()`, `fetchAlerts()`, `fetchSchedule()`.
2. Implement `MartaProvider` as the first adapter, preserving current behavior.
3. Add `agencyId` to all historical records for isolation.
4. Namespace identifiers: `{agencyId}:{localId}`.
5. Per-agency SQLite databases or agency-partitioned tables.
6. Per-agency timezone and service-day cutoff configuration.
7. Generic GTFS Static/Realtime ingestion behind provider interface.

## GTFS Integration Considerations

- Current rail/bus caches are MARTA-specific (built via Python scripts from MARTA GTFS archive).
- Generic GTFS ingestion would parse any agency's `stops.txt`, `stop_times.txt`, `trips.txt`, `calendar.txt`, `calendar_dates.txt`, `shapes.txt`.
- GTFS-Realtime: vehicle positions, trip updates, alerts protobuf — endpoint URLs and auth vary by agency.
- Service calendar exceptions (calendar_dates) must be honored per agency.

## Historical Storage Considerations

- Single `.trainfinity/history.sqlite` file; needs agency partitioning.
- Retention policies (30 days default) apply per agency.
- Storage budget (128 MiB) per agency or shared with quotas.
- Migrations must handle agency column addition (schema version bump).

## Migration Risks

- Adding `agency_id` to events/departures/positions/runs/gaps requires schema migration with backup (existing pattern: `.pre-v<N>.sqlite`).
- Existing historical data attributed to MARTA implicitly; migration must default agency_id = 'marta'.
- Identifier namespacing changes break existing foreign-key relationships.
- Frontend label changes risk UI regressions.

## Recommended Implementation Order

1. Define `TransitProvider` interface + `MartaProvider` adapter (no behavior change).
2. Add `agency_id` column to all tables (default 'marta'); update queries.
3. Namespace identifiers in collection layer.
4. Per-agency configuration (timezone, service-day cutoff, feed URLs).
5. Generic GTFS Static ingestion.
6. Generic GTFS Realtime ingestion.
7. Agency selection UI.
8. Multi-agency dashboard filtering.

## Outstanding Architectural Questions

1. Shared vs. isolated historical databases per agency?
2. How to handle agencies with different feed cadences?
3. Should intelligence analytics run per-agency or cross-agency?
4. Agency-specific vs. shared alert/cancellation semantics?
5. How to version GTFS caches across agencies?

## Phase 9 Implementation: NOT STARTED
EOF
echo "written"