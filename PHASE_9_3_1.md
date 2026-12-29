# Phase 9.3.1 - Unified Transit Intelligence

Recorded at the implementation validation checkpoint. Subsequent documentation sync, commits and pushes are tracked in Git history; the no-deployment/no-commit statements below describe that checkpoint. Current entry point: [dashboard guide](INTELLIGENCE_DASHBOARD.md).

## Audit and architecture

The existing `src/history/IntelligenceDashboard.tsx` was already the correct integration point: seven lazy report sections, local expansion persistence, section error boundaries, and activity-aware polling. No replacement dashboard was needed.

Before consolidation, the six parameterized report dashboards each owned independent copies of mode, line, direction, station and date state. Archive/storage and alert lifecycle were separate More panels in `src/App.tsx`. Reports already shared metrics, tables, warnings, filters and export buttons, but repeated their loading/error/generated-time presentation. `useHistoryReport` already used Pollfinity single-flight subscriptions, a 60-second minimum interval and exponential failure backoff. Its request identity depended on object insertion order.

Backend audit: `server/history/routes.ts` validates report-specific parameters and calls HistoryService. `server/history/service.ts` routes ingestion to the writer, report reads to a dashboard worker, and expensive Coverage/Trends to the overview worker. It already coalesces identical commands and bounds dashboard work. These boundaries, query implementations, schema and SQLite compatibility are unchanged.

A verified export defect was corrected: `/api/history/export/report` previously used the event-history filter parser, dropping mode, date range and report-specific parameters; Trends also requires a nested parsed query. Exports now execute the same registered report handler as the screen, including validation and error status, then serialize its result as CSV or JSON. No loopback HTTP request or additional worker is introduced. Existing flattened CSV format and formula protection remain.

## Changes and eliminated duplication

- Added one dashboard filter provider, with supported shared parameters projected into each report. Specialized destination, evidence quality, final-trip, transfer and trend-window controls remain local. Common filter fields render only in the top-level form inside the unified dashboard. Standalone reports retain their controls.
- Bus route and stop inputs now work through the shared filter UI. Changing mode clears incompatible route, station and direction selections.
- Moved Archive (events, departure details, train paths, exports, monitoring gaps and storage diagnostics) and Lifecycle into lazy expandable dashboard sections. Removed their duplicate top-level More panels. Simulation still blocks Archive; simulated events are not written.
- Archive shares rail line/station; Lifecycle shares rail line. Their endpoint-specific filters and pagination remain available. Shared-scope changes reset archive/lifecycle pagination and old results; archive pagination ignores responses from an obsolete query.
- Added section navigation that opens the destination section, preserved independent error boundaries and expansion persistence, and validated stored expansion data.
- All nine sections share one Suspense loading boundary implementation. Six reports share ReportStatus for loading, generated time and failed-refresh warnings. Trends retains its richer loading/empty/insufficient-data state machine and comparison-window/anchor details. ExportButton remains the single shared export control.
- Canonicalized report query parameter order before Pollfinity subscription. Closed sections unmount their subscriptions; the dashboard activity provider suspends subscriptions when the containing dashboard or More tab is inactive. Existing visibility/connectivity pause behavior remains.
- Added an evidence legend; existing report-level evidence labels and warnings remain authoritative. Observed feed/position evidence, inferred events, scheduled intent, explicit confirmations and predictions are not merged.

## Filter compatibility

| Section | Shared scope | Additional semantics retained |
| --- | --- | --- |
| Coverage | None | Network-wide coverage and quality |
| Delay / cancellations / promotions / predictions | Mode, route/line, direction, station/stop, dates | Existing report-specific controls and latest-service-day default |
| Reliability | Common scope and exact Atlanta hour | Transfer filters, evidence quality, final connections, weekday |
| Trends | Common scope and time category | Window, weekday, anchor and previous-window comparison |
| Archive | Rail line/station | Single service date, destination, event pagination and exports |
| Lifecycle | Rail line | Status, minimum duration, incident pagination and timeline |

Time categories (morning/afternoon/evening/night) and Reliability's integer hour are intentionally distinct controls. Neither endpoint can accurately substitute one for the other. Blank shared dates retain each report's original default: latest service day where supported, bounded window for Trends. Coverage never pretends to honor scoped filters. In bus mode Archive/Lifecycle remain unscoped, explicitly labeled, since those endpoints lack mode support.

## Journey evaluation integration

`src/journeys/journeyPlanner.ts` evaluates timetable paths and current matched evidence. `src/journeys/returnJourney.ts` already accepts `ReturnJourneyInputs.historicalReliability: HistoricalReliability | null`, exposes sample size/evidence quality and reports missing historical coverage. `src/journeys/useReturnJourney.ts` currently supplies null. This phase preserves those decisions.

A future history lookup can use the existing reliability report service, outside the synchronous evaluator and outside the ingestion worker, keyed by the actual itinerary's transfer station, incoming/connecting routes, mode, service date and Atlanta hour. The adapter must verify cohort matching, evidence quality, sample size, observation coverage and report freshness before filling the existing input. Network-wide averages must not be labeled journey-specific reliability. Bus prediction and inferred passage evidence must remain separate from observed rail connections. Validation against held-out outcomes is required before introducing confidence scores or changing viability/ranking. No new score, forecast, automatic historical lookup or journey decision change was introduced here.

## Validation and performance

- History/backend run: 242 tests passed, zero failures (`server/history/*.test.ts` plus `server/regression.test.ts`).
- Broader regression run: 137 tests passed, zero failures (`server/*.test.ts`, `src/journeys/*.test.ts`, `scripts/*.test.mjs`, serial execution). These totals overlap on the regression file; do not sum them as unique tests.
- New HTTP regression covers screen/export worker-command equality for all seven report kinds in both formats and rejects invalid date filters before worker dispatch.
- New polling regression checks equivalent filter ordering shares one network request and unsubscribe leaves zero active polls. Previously those parameter orderings had two distinct request identities; now one. This is a fixture request-count comparison, not a live latency measurement.
- Full Benchmarkfinity run: 14 areas, 10 stress scenarios, zero failed leak checks. Deterministic fixtures/fake DOM; no live MARTA calls or production database access. Expected injected network errors are part of the benchmark scenarios. Detailed local output: `.trainfinity/phase931-bench.json`.
- Focused `npm run test:intelligence`: 2 tests passed, zero failures.
- `npm run lint`, TypeScript project checks (`tsc -b`, including server sources), and production Vite/PWA build passed. `git diff --check` passed.

The default section remains Coverage. No claim is made that consolidation reduced its SQL runtime: that implementation is unchanged. Lazy sections and activity-aware polling existed before this phase and are preserved, rather than counted as new performance gains. Total emitted bundle comparison uses the pre-existing dist captured by Benchmarkfinity, not a freshly rebuilt baseline checkout; it is a size reference only. Total emitted JavaScript: 820,776 -> 823,694 bytes; gzip JavaScript + CSS: 254,889 -> 256,833 bytes. This adds a small amount of shared dashboard infrastructure; no bundle-size reduction is claimed.

## Remaining limits

Browser interaction, screen-reader navigation, physical-device rendering and live retained-database report latency were not exercised in this run. Specialized Trends, Archive and Lifecycle status UIs remain because they express distinct report semantics. Shared filters are session-local; section expansion retains existing local-storage persistence. Section-specific unsaved drafts may reset when another section changes shared scope; collapsing a section unmounts it as before. A scope change does not cancel an already-dispatched SQLite job; existing backend deadlines, coalescing and worker isolation still govern that work. All open sections may poll once per minute; there is no speculative prefetch. No deployment was performed.
