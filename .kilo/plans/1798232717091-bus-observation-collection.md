# Plan: Collect bus position observations for intelligence dashboards

## Status update (2026-12-29)

Bus collection/reporting is implemented. This proposal is retained as historical planning, not outstanding work. Positions and matched trip updates/schedules use `server/history/busHistory.ts` and the dedicated `.bus.sqlite` archive; `busReports.ts` / `busTrend.ts` provide analytics. Reported positions/predictions do not establish confirmed arrivals or passenger outcomes. See [current evidence and limitations](../../PHASE_9_3_2.md).

## Goal
Enable bus position observations to be collected and retained so coverage/reliability/prediction-style bus reports are populated, mirroring the existing rail observation pipeline.

## Scope
Backend collection/storage + history reads. Frontend intelligence dashboards consume existing endpoints; no UI changes required beyond showing populated data.

## Approach
1. Add a bus observation collector that periodically fetches bus positions (via existing bus snapshot endpoint/feed), tags each with routeId, serviceDate (3am Atlanta cutoff), observedAt.
2. Persist to SQLite history DB alongside rail observations, with dedup (unchanged positions) and budget-aware trimming (HISTORY_STORAGE_BUDGET_MB, bus-first trim).
3. Add history reader methods for bus observations; update coverage/delay/cancellation/promotion/prediction/trend modules to read bus observations instead of returning empty.
4. Keep missing observations as unknown; never fabricate.

## Key files
- server/history/database.ts (storage schema + read methods)
- server bus feed/polling modules (collection trigger)
- server/history/coverage.ts, delay, cancellations, promotions, predictions, trends

## Risks
- Storage budget; ensure bus writes pause when rail data fills budget.
- Service-date attribution for after-midnight buses.
- Dedup to avoid duplicate observations.

## Validation
- Add tests mirroring rail observation tests for bus collection.
- Run server history tests.
