# Phase 9 Readiness — Multi-Agency Expansion Assessment

## Status (2026-12-29)

This is a historical **multi-agency proposal**, not the current Phase 9 implementation tracker. Return planning and dashboard Phases 9.3.1/9.3.2 are implemented; see [ROADMAP.md](ROADMAP.md) and [PHASE_9_3_2.md](PHASE_9_3_2.md). Multi-agency expansion itself remains unimplemented. The recommendations below are proposals, not approved schema changes or current guarantees.

## Scope

The multi-agency assessment was documentation only. No multi-agency implementation. No additional
transit agencies integrated. No GTFS ingestion engines added.

## MARTA-Specific Dependency Inventory

### A. Already agency-independent
- Intelligence analytics algorithms (coverage, delay, cancellation, promotion, prediction, reliability, trend) operate on normalized transit data (ScheduledInput, CancellationInput, etc.).
- GTFS service-date arithmetic is reusable; the current 03:00 Atlanta history cutoff is hardcoded and still needs per-agency configuration.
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
- Historical storage is not agency-isolated: rail/events use `history.sqlite`, and bus positions/trip updates use `history.sqlite.bus.sqlite`.
- Agency selection UI and multi-backend routing.

### E. Requires further investigation
- GTFS Static ingestion generality (current caches are MARTA-specific).
- GTFS Realtime ingestion generality (protobuf endpoints differ by agency).
- Agency capability profiles (which feeds each agency supports).
- Multi-timezone service-day computation across agencies.
- Identifier namespacing strategy for multi-agency history.

## Agency-Independent Components

- Pure analytics builders accept normalized inputs, but the history package as a whole is not agency-independent: database integration, timetable access and Atlanta time handling remain MARTA-specific.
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

- Rail/event history uses `.trainfinity/history.sqlite`; the dedicated bus archive uses the `.bus.sqlite` suffix. Neither is agency-partitioned.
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

## Multi-agency implementation: NOT STARTED
