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

Rail cancellation history preserves separate source notices, meaningful modifications and reappearances, with their timestamps and evidence. Ingestion keys use the existing alert lifecycle version rather than only the canceled departure. Unchanged repeated observations of one identifiable notice are grouped, with retained observation timestamps available in the evidence table. Producer-timestamp changes on otherwise unchanged GTFS trip-update notices do not create new notice versions. Historical rows without an identifiable notice are kept individually. Identical legacy observations separated by reinstatement evidence are separate episodes.

**Cancellation notices / versions** counts those preserved records. **Affected scheduled departures**, route counts and cancellation rates count distinct departure opportunities independently, using service date, station, line, direction, destination and scheduled time. Multiple notices do not multiply the denominator or create a chained promotion. Final-trip evidence tables retain all notice versions even when their summary counts one affected departure. Coverage/archive event totals count archived evidence rows and can therefore differ from affected-departure totals.

An unchanged existing notice can adopt the new ingestion identity without changing its archived document, timestamp or ID. No raw events are deleted. Notices suppressed before this change cannot be reconstructed from missing raw events; any separately retained alert-lifecycle history remains available in Alert lifecycle.

Bus final-trip status uses the full published timetable for each service date, grouped by route, terminal-bound direction, destination and boarding stop. Historical trip IDs, routes and boarding times must match that timetable. A later published trip remains scheduled even when it was never collected in the realtime feed. Final-trip cancellation counts count trips; final-service changes count affected boarding opportunities that actually move earlier. A tied final departure can therefore be canceled without changing the last boarding time. Prediction and connection reports use the same published-final classification; final connections are checked at the transfer stop.

Bus cancellation, delay, prediction and connection reports resolve direction/destination from the existing local timetable. The match validates trip ID, route, active service date and the full saved stop sequence and times. Direction labels use **Toward [scheduled terminal]**; destination uses the published headsign when available. These labels describe scheduled service, not compass bearings or verified vehicle movement. No extra API calls are required, and raw archived schedules are unchanged.

Unmatched trips retain **Unknown**, with an explanation in warnings and cancellation evidence. They are not pooled into cross-trip directional sequences. Known cancellation sequences are separated by route, service date, terminal-bound direction, destination and raw stop ID. Stop names are displayed when available; `stationId` retains the original ID. Direction-scoped delay, cancellation and prediction requests accept these terminal labels; connection direction/destination scopes refer to the connecting bus. The UI continues to hide the rail compass selector in Bus mode.

Final service changes shows **Feed evidence availability** separately from **Days with final-service changes**. Evidence availability counts service dates containing scoped archived input evidence, not dates containing derived changes. Bus samples count archived trip updates; rail samples count cancellation inputs and retained departures with prediction, observed-time or position evidence. Published schedules alone do not establish feed evidence. A day with evidence does not establish full-day collection or verified operation. Older cached report payloads without an evidence-day count display availability as unavailable until refreshed.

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

## Query and aggregation work

History schema 10 adds a small partial index containing only confirmed cancellation events, ordered by observation time and ID. The all-history rail cancellation summary can read this index instead of walking every event in time order. Existing raw events and cancellation deduplication are unchanged. The migration uses the existing pre-upgrade backup mechanism.

Bus report reads fetch each trip/service-date schedule once in the same SQLite read transaction as its updates, then share the parsed schedule across those updates. Corrections are re-read on the next report; this is not a process-wide cache. Bus delay breakdowns bucket samples once per grouping instead of filtering all samples again for each station or route.

An isolated local snapshot comparison on 2026-12-30 measured bus delay at 2,061 ms before and 393 ms after, and the rail cancellation summary at 1,159 ms before and 1 ms after. Report outputs matched after excluding generation timestamps and the expected schema-version change. This snapshot contained no rail cancellation rows; nonempty counts, Simulation exclusion, index selection, existing-database migration and backup are covered separately by regression tests. These are single sequential profiling passes, not production latency or p95 measurements. Bus promotions, rail reliability and trend-day warming did not show a measured improvement in this comparison.


## Navigation validation

`npm run test:intelligence` checks scope projections, route round-trips and client-cache boundaries. `npm run test:intelligence:browser` checks the real report components with retained-report replay: landing-page request isolation, one selected report, shared scope and browser Back/reload, separate alerts/cancellations and archive/storage views, inactive polling cleanup, late-response guards, and desktop/tablet/mobile overflow. Screenshots and results are written to `output/playwright/intelligence-navigation/`. These browser checks do not measure live SQL latency.
