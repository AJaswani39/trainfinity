# Intelligence Dashboard

Current through Phase 9.3.2 (2026-12-29). Implementation and measurements: [Phase 9.3.1](PHASE_9_3_1.md), [Phase 9.3.2](PHASE_9_3_2.md).

## Open the dashboard

Choose **Intelligence** in the horizontal main navigation. This row sits directly below the map on the main screen and above the content on other pages. The map appears only on the main screen. The Intelligence landing page is a lightweight directory with no analytics requests. Reports are grouped into:

- **Service performance:** Delays, Prediction accuracy, Connection reliability.
- **Disruptions:** Live alerts, Cancellation history, Final service changes.
- **Trends:** Historical comparisons and recurring patterns.
- **Data & history:** Coverage and data quality, Service archive, Alert lifecycle, Storage.

Only the selected report mounts. Desktop navigation uses a sidebar and the full workspace width; mobile uses a grouped report selector. Each report has a bookmarkable hash URL, such as `/#/intelligence/performance/delays?mode=rail&line=RED`. Hash routing works on static web hosts and inside the Android WebView without server route changes. Browser Back/Forward restores the selected report and shared scope. Legacy section anchors map to their corresponding report pages.

`src/history/IntelligenceDashboard.tsx` lazy-loads the existing report components behind a per-page Suspense/ErrorBoundary. Shared filters are encoded in URLs and retained while returning to the map. Report-specific controls persist for the workspace session. Station boards retain their own station history view.

## Filters and evidence

Shared mode, route/line, station/stop, direction and inclusive service dates apply only where supported. Use Rail or Bus; combined historical aggregation is unavailable and report/export endpoints reject unsupported mode values. Reliability accepts an exact Atlanta hour; Trends accepts morning/afternoon/evening/night, requires both explicit date bounds and limits its window to 90 days. Incompatible Trends requests are suspended with an explanation.

Coverage remains network-wide. Archive shares rail line/station but keeps its single service date, destination and pagination. Lifecycle shares rail line and keeps status/duration/page controls. These two archives leave shared rail scope unset in Bus mode. Service alerts also retains an explicitly labeled live rail panel and whole-retention rail cancellation summary; those are independent of the scoped historical cancellation analysis.

Scheduled intent, predictions, observed feed evidence, inferred events and explicit confirmations stay distinct. Bus reliability's legacy fields describe modeled connections, prediction margins and service-day coverage, not observed boarding outcomes. See [reliability field semantics](PHASE_9_3_2.md#reliability-fields-and-future-journey-specific-use).

## Requests, exports and compatibility

`useHistoryReport` canonicalizes request keys, shares identical in-flight polls, polls at most once per minute while active, backs off on failures, and coalesces scope changes inside 150 ms. Uncached initial loads begin immediately. A bounded in-memory cache retains recent backend-and-scope-specific results for up to five minutes, capped by any server cache deadline. Returning within the fresh minute displays the existing result and defers the next request until refresh is due; already-revalidating server results are rechecked immediately. Old-scope rows/exports are hidden during a change; failed same-scope refreshes retain data with a stale warning; when the backend is globally unavailable, each section shows a per-section staleness banner while preserving the last successful result. Archive pagination uses cancellation and generation guards. Inactive pages unmount their report and detach subscriptions; inactive lifecycle age labels stop ticking. Statistics and Storage use the same hook, and collapsing Storage suspends that subscription.

JSON/CSV report exports use the same validated backend handler and worker command as the on-screen report. Event exports remain chronological and preserve their separate event-history filters. The writer owns raw history ingestion. Separate read-only report, overview and diagnostics workers handle analytical reads; bus trends do not queue behind coverage. Report formulas and retention policies are preserved.

## Validation and remaining limits

Phase 9.3.2 passed 349 source regression tests, 15 Chromium flow/timer checks, focused intelligence tests, lint, TypeScript, web/PWA and mobile asset builds. Benchmarkfinity completed 14 areas/10 stress scenarios with zero failed leak checks. Browser payloads were retained-report replay; retained SQL was measured separately through read-only workers on isolated snapshots.

Cold retained queries remain expensive, some beyond existing deadline budgets. No production HTTP latency, physical-device performance, screen-reader conformance, calibrated confidence or journey-ranking improvement is claimed. Historical reliability still is not automatically supplied to journey evaluation. See the phase report for reproducible commands, measurements and conditional Phase 9.3.3 readiness.


## Persistent coverage aggregates

History schema 9 tracks daily event counts and revisions transactionally. Inserts, deletions, and corrections to aggregation fields invalidate affected service days, including late evidence for older days. The migration backfills these counters and uses the existing pre-upgrade database backup mechanism.

Coverage event aggregates are stored in `<HISTORY_DB_PATH>.coverage.sqlite` (by default `.trainfinity/history.sqlite.coverage.sqlite`). Source identity, aggregate format, and daily revisions are checked before reuse. Report workers keep read-only access to raw history; the aggregate file contains disposable derived data. Missing or invalid aggregate rows are rebuilt, and an unavailable cache falls back to raw calculations.

The first build scans retained events. Later calculations, including after worker or server restarts, reuse unchanged days and rebuild affected days. Pruned days are removed from the aggregate store. Other coverage checks still run, so this does not make the entire report a constant-time lookup.

`npm run test:history` includes persistence, restart, correction, reinstatement, pruning, rollback, migration and cache-failure coverage in `server/history/coverageStore.test.ts`.


## Navigation validation

`npm run test:intelligence` checks scope projections, route round-trips and client-cache boundaries. `npm run test:intelligence:browser` checks the real report components with retained-report replay: landing-page request isolation, one selected report, shared scope and browser Back/reload, separate alerts/cancellations and archive/storage views, inactive polling cleanup, late-response guards, and desktop/tablet/mobile overflow. Screenshots and results are written to `output/playwright/intelligence-navigation/`. These browser checks do not measure live SQL latency.
