# Phase 9.3.2 - Intelligence Hardening

Recorded at the implementation validation checkpoint. Subsequent documentation sync, commits and pushes are tracked in Git history; the no-deployment/no-commit statements below describe that checkpoint. Current entry point: [dashboard guide](INTELLIGENCE_DASHBOARD.md).

## Scope and audit baseline

This extends the existing nine-section Intelligence Dashboard. No new product dashboard, database schema, worker boundary, forecasting model, confidence score, or journey ranking was introduced. The starting Phase 9.3.1 working tree was already uncommitted; it was preserved as a local source snapshot before these edits. Comparisons use that snapshot, not Git HEAD (which predates Phase 9.3.1).

The audit traced `IntelligenceDashboard`, `UnifiedFilterProvider`, `useReportFilters`, `HistoryFilters`, `useHistoryReport`, all nine report sections, `AlertsPanel`, Pollfinity, report/export routes, service/worker routing and the return-journey reliability input. Existing writer/dashboard/overview isolation and database query implementations are preserved.

## Defects corrected

1. **Unchanged Apply replaced shared state.** Semantic filter equality, stable provider callbacks/value, and a no-op form guard avoid unnecessary shared updates. Station options are sorted once rather than on every filter render. Empty section filter forms and duplicate direction/time controls are removed inside the unified dashboard; standalone controls remain.
2. **Mode changes preserved incompatible specialized scope.** Destination, transfer station, incoming/connecting routes and transfer mode now clear on mode changes. Evidence quality and final-trip choices remain. Bus reliability gets route/stop inputs instead of rail-only options. Unsupported bus direction/destination controls are hidden; backend semantics remain intact.
3. **Old-scope data could be exposed while the subscription changed.** The shared hook now keys data/errors by canonical URL and hides old rows and export controls immediately on scope changes. Subscription callbacks are generation-scoped. Same-scope refresh failures preserve the previous successful result with an explicit stale warning; pausing/resuming does not unnecessarily erase that result.
4. **Archive pagination could accept an obsolete page after an A -> B -> A filter sequence.** Pagination requests now have a generation and an AbortController, and cancel on scope, activity or unmount changes. Lifecycle responses are guarded after unsubscribe and pagination resets on shared-line changes.
5. **Hidden Service Alerts kept a live subscription, and Lifecycle age labels kept rendering.** The existing alert hook accepts an activity flag; its dashboard subscription detaches while inactive. Only the age-label ticker children unmount while inactive, preserving incident expansion and timeline state. Network activity and timer-driven hidden renders were separately checked.
6. **Nested toggle events and navigation caused avoidable state writes.** Section toggle handlers ignore nested events and unchanged values. Navigation opens the target and moves keyboard focus to its summary. Descriptive links, a collapse-all control, and per-section return-to-filters links improve access without replacing the panel layout.
7. **The default shared date form accepted ranges unsupported by Trends.** Open-ended and >90-day ranges continue to apply to reports that support them; Trends explains its incompatibility and suspends that report request. Invalid calendar dates/reversed bounds are validated consistently on the client and in the shared report/export route wrapper. Five duplicated range-validation blocks were removed.
8. **Dense report content could expand the desktop sidebar beyond the viewport.** Scoped grid sizing and shrinkable card minima keep dense sections within the available width, retaining horizontal scrolling inside table wrappers. Mobile inputs/links/summaries have usable touch targets. The map refresh control no longer covers the expanded sheet's close button.
9. **Bus reliability was mislabeled as observed evidence.** Bus `historicalReliability` fields contain modeled connection counts, predicted margins and service-day coverage. The UI now labels those bases correctly, including the existing sample-quality classification. Raw report values/classifications and response/schema shapes are unchanged. A type comment documents the mode-dependent contract.
10. **Archive diagnostics duplicated polling/state handling.** Statistics and Storage now use the existing shared history hook's one-minute cadence instead of separate 30-second loops. Storage collapse disables its subscription. All diagnostics, exports, monitoring gaps and pagination remain accessible. The retained measurements below justify avoiding repeated expensive diagnostics; their SQL was not rewritten.
11. **Bus reliability Evidence Quality filter was disabled in Bus mode.** Although the reliability report contract accepts `evidenceQuality` for both modes, every Evidence Quality option was disabled when Bus was selected, so no evidence basis could be reached in Bus mode. All four options are now enabled and project to the report; Transfer Mode remains correctly restricted to bus-to-bus in Bus mode. Regression check: browser check "bus evidence quality remains selectable and reaches the reliability report" opens the reliability section in Bus mode, changes Evidence Quality, and asserts the request reaches the reliability report with the selected evidence value.
12. **No per-section staleness banner during global backend disconnect.** Each section showed only a generic loading/waiting state with no indication that the last successful report was being shown while stale. `useHistoryReport` now returns a `stale` flag when a same-scope report has data but the backend is unavailable, and `ReportStatus` renders a per-section `role="status"` banner ("…data may be stale — backend unavailable, showing the last successful report."). All seven report sections (Coverage, Delay, Service changes, Prediction, Cancellation, Reliability, Statistics/Storage) pass `stale` to `ReportStatus`. Raw data is preserved during recoverable refresh failures.

Report scope changes are coalesced for 150 ms before dispatch; initial loads and same-scope resumes remain immediate. This prevents intermediate jobs only when scope changes occur inside that interval, at a cost of up to 150 ms for a stable scope change. It does not cancel already-dispatched SQLite work.

## Filter compatibility and usability

| Section | Shared filters honored | Local/unsupported behavior |
| --- | --- | --- |
| Coverage | None | Network-wide; explicitly independent of shared scope |
| Prediction accuracy | Mode, route/line, station/stop, supported direction, inclusive service dates | Final trips only |
| Connection reliability | Common scope plus exact Atlanta hour | Transfer, weekday, evidence and final-connection controls; bus-to-bus evidence only in Bus mode |
| Delays | Common scope | Observed and predicted series stay separate |
| Service alerts | Common scope for cancellation analysis | Live rail alerts and the whole-retention rail cancellation summary retain their network-wide scope, explicitly labeled |
| Final service changes | Common supported scope | Destination control and existing confirmation rules retained |
| Trends | Common supported scope, time category | Preset window, weekday, anchor/previous-window semantics; both explicit dates required, at most 90 days |
| Archive | Shared rail line/station | Single service date, destination, events/record pagination, train paths, CSV/JSON, stats/storage; bus mode leaves shared rail scope unset |
| Alert lifecycle | Shared rail line | Status, minimum duration, incident pages and revision timelines; bus mode leaves rail scope unset |

Combined Rail + Bus aggregation is **not supported by the existing report contracts**. The selector exposes a disabled, explained option, and report/export endpoints reject `mode=combined` with 400 rather than silently mapping it to Rail. No arithmetic blending of incompatible evidence was added.

Calendar labels are sent unchanged and inclusive; the existing Atlanta service-day calculation and 03:00 cutoff are preserved, including DST tests. Blank dates use the latest retained service day per report, not necessarily today's date or the same date in both modes. In this snapshot Rail reliability selected 2026-12-29 and Bus selected 2026-12-30; explicit dates remain available to align scopes. Trends retains its own bounded window.

Browser checks use normal select, typing, click and keyboard input against the real component and the full application. They include desktop 1440x1000, mobile 390x844 and narrow mobile 320x740, all nine sections open, navigation focus, keyboard Enter/Space, mobile sheet close hit-testing, field bounds, scrolling, section-specific controls, incompatible mode clearing, delayed old report responses, failed refreshes, empty Archive pages and A -> B -> A pagination. Delays, errors, empty pages and response markers are explicitly staged replay fixtures, not claimed transit evidence. An additional virtual-clock check covers diagnostic polling and very rapid scope changes. Screen-reader/device conformance is not claimed.

## Browser performance measurements

Chrome 159.0.8154.113, Windows, 1440x1000. A development-only harness mounts the real dashboard with its existing Redux store and styles, wrapped in React Profiler. The same retained report payloads are replayed in both versions; the live map is excluded to isolate dashboard cost. Modules are warmed, and each case uses a fresh context. Readiness waits for each requested report's actual rendered content. These are **single development traces**, including normal Lifecycle timing updates, not statistical performance guarantees or production-bundle/device timings. Heap is CDP post-GC JavaScript heap, not total browser/process RAM.

| Open sections | Initial API requests, before -> after | React commits | Cumulative React render ms | JS heap MiB | Long tasks >50 ms | Maximum long task ms |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 2 -> 2 | 7 -> 5 | 129.4 -> 110.4 | 10.24 -> 9.98 | 1 -> 1 | 108 -> 92 |
| 3 | 4 -> 4 | 15 -> 11 | 683.5 -> 492.7 | 24.09 -> 18.21 | 4 -> 3 | 236 -> 236 |
| 9 | 14 -> 14 | 39 -> 33 | 2431.3 -> 798.1 | 33.35 -> 25.14 | 12 -> 5 | 352 -> 217 |

Initial request counts intentionally remain unchanged. With all sections open, both versions request the seven reports, the distinct whole-retention rail cancellation summary, Archive events/stats/storage, Lifecycle, live alerts and health. The two cancellation requests are semantically different and must not be merged by dropping the retention-wide insight.

In the nine-section trace, inactive Pollfinity subscriptions fell from 1 (live alerts) to 0; commits during the 2.2-second inactive window fell from 2 to 0. Unchanged Apply produced zero commits after hardening in all three cases. Remaining active-view long tasks show that dense development rendering still has costs.

Replayed history response medians were 13.3/11.5/11.2 ms before and 17.7/12.9/12.8 ms after for one/three/nine sections. These measure local browser replay transport/scheduling, **not report backend latency**; no backend latency improvement is inferred from them.

The final normal-paced three-Apply test recorded **24 started history requests before and 24 after**. An earlier exploratory 21 -> 15 result counted completed resource entries, excluding aborted requests; it is not used as evidence of backend workload savings. The 150 ms coalescer only helps changes inside its window. A separate **virtual-clock proxy** with real keyboard/select input and three scope changes spaced 10 virtual ms apart measured 3 delay-report dispatches before and 1 after. This validates the bounded coalescing case; it does not establish fewer SQL jobs for normal-paced interaction.

In a separate 62-second virtual-clock diagnostic test (including initial load), Statistics requests were 3 -> 2 and Storage requests 3 -> 2. This represents two recurring dispatches versus one after initial load, consistent with the 30 -> 60 second cadence. After collapsing Storage, a further 61-second virtual window recorded 1 -> 0 Storage requests. Artifacts: `diagnostic-polling.json`, `rapid-scopes-virtual.json` and `timer-regression.json`. These are actual browser timer/request observations under a controlled virtual clock, not elapsed real-time throughput measurements.

Artifacts: `.trainfinity/phase932/profiles-final.json`, `browser-regression.json`, `after-*-filters.png`, `after-*-dense.png`, `after-*-navigation.png`. `scripts/intelligence-profile.mjs` records the profiling method; `scripts/intelligence-browser.mjs` generates the development-only test mount and runs interaction checks. Neither test mount is imported by the product or production build.

## Retained historical database measurements

Python SQLite backup opened the source databases with `mode=ro` and created transactionally consistent isolated snapshots. All report commands then ran through the existing worker bootstrap with `readOnly: true`; no ingestion service or collector was started for the snapshots. Bus report readers also open read-only. The source collector/database were not modified. Main snapshot: 821,571,584 bytes, schema 8, 2,185,135 events, 165,334 departures and 171,644 positions. Bus snapshot: 29,626,368 bytes.

The audit harness separates overview/report/archive readers to preserve the architectural distinction, and executes the measurements sequentially to separate execution costs. It omits production service caches, queue admission and watchdog termination. Each result below includes cold worker/request wall time where applicable; worker console timings are in the retained log. Existing background workstation activity and cold filesystem/cache state can affect these single measurements.

| Read-only command | Wall ms | JSON bytes |
| --- | --- | --- |
| coverage | 101,380 | 64,556 |
| rail/delay | 161 | 10,858 |
| rail/cancellations | 8,036 | 1,356 |
| rail/promotions | 51,721 | 2,117 |
| rail/predictions | 53,516 | 59,721 |
| rail/reliability | 10,143 | 19,768 |
| rail/trends | 45,803 | 79,069 |
| bus/delay | 71 | 1,616 |
| bus/cancellations | 22 | 4,372 |
| bus/promotions | 1,994 | 87,293 |
| bus/predictions | 26 | 4,120 |
| bus/reliability | 32 | 17,061 |
| bus/trends | 1,599 | 15,871 |
| history | 24 | 11,762 |
| stats | 2,083 | 7,767 |
| storage | 10,993 | 2,870 |
| alert-lifecycle | 24 | 17,458 |

These queries were not changed; a second SQL before/after speedup is **not claimed or fabricated**. Coverage's worker execution alone was 100,308 ms. Cold Coverage and some rail reports exceed existing production deadline/watchdog budgets (30-second dashboard deadline, 45-second worker execution limit; Trends has separate budgets). This establishes a cold-snapshot performance risk, not proof that the currently running live endpoint fails. Production HTTP queueing, representative warm-cache latency, ingestion throughput and physical-device memory were not measured.

One-minute diagnostics reduce client dispatch frequency compared with the previous 30-second loops; Storage can now be suspended independently. Nevertheless initial all-section loading still includes eight dashboard commands (including the retention-wide summary), which can reach the existing global queue limit. Scope changes spaced beyond the coalescing interval can still queue distinct expensive jobs. The existing backend isolation, cache, coalescing and queue budgets remain the safeguards; no speculative worker redesign was introduced.

## Reliability fields and future journey-specific use

The report/export contract is `ReliabilityReport` in `shared/history.ts`. Always retain `scope.mode` alongside `historicalReliability`; the bare object is not semantically portable across modes.

| Available fields | Meaning and future suitability |
| --- | --- |
| `scope`, `serviceRange`, `generatedAt`, `lastCollectedAt`, `schemaVersion` | Required cohort, date, freshness and contract context. Match the actual itinerary before using any aggregate. |
| `summary.totalConnectionsAnalyzed`, scheduled/predicted/observed feasible counts | Separate model coverage from observations. A large modeled total is not a large observed sample. |
| `observedFeasibleCount`, `observedInfeasibleCount`, corresponding rates | Rail counts/rates among connections with observed feasibility; null rates mean unavailable. Bus currently supplies zero counts and null rates. Geometric/timing feasibility still does not prove a passenger boarded. |
| `medianTransferMarginMs`, `p10TransferMarginMs` | Rail: observed margins. Legacy Bus: prediction-based margins. Mode-specific interpretation is mandatory. No probability calibration is supplied. |
| `sampleSize`, `observationCoverage`, `evidenceQuality` | Rail: observed connection count and observed fraction of modeled connections. Bus: modeled connection count and fraction of service days with connections. `sufficient`/`sparse`/`insufficient` are existing count thresholds (30/10), not validated confidence. |
| `cancellationFailureCount`, `delayFailureCount`, `finalConnectionVulnerabilityCount` | Existing historical/model-derived diagnostics. Delay failures may be prediction-based. They are not unconditional outcome labels or probabilities. |
| `summary` margin percentiles and negative-margin counts | Scheduled, predicted and observed variants remain distinct. Useful descriptive evidence after cohort matching; unavailable observed data must stay unavailable. |
| `connectionsByTransferStation`, incoming/connecting route, transfer mode, hour, weekday | Useful descriptive cohorts, but independent marginals cannot reconstruct a joint itinerary cohort. Prefer an explicitly filtered report. |
| `observationCoverage` report object | Service days, modeled sample count and completeness; differs from `historicalReliability.sampleSize`. Do not interchange denominators. |
| `warnings`, `metricSupport`, risk/distribution groups | Required limitations and provenance. Existing risk categories use observed, predicted or scheduled margins in that order; they are not new confidence scores. |
| Cascading events, historical rescues, service-window reductions | Reconstructed diagnostics with their existing evidence flags. Not forecasts or validated journey-ranking inputs. |

The retained Rail report had **32,002 modeled connections and 0 observed samples** (null feasibility rates, insufficient observed evidence). The Bus report had **42 modeled connections**, `sampleSize=42`, service-day coverage 1 and legacy `evidenceQuality=sufficient`, but **0 observed outcomes and null observed rates**. The UI now makes that distinction explicit. Passing either modeled total as observed journey evidence would be incorrect.

`ReturnJourneyInputs.historicalReliability` already exists, but `useReturnJourney` still supplies null. Future Phase 9.3.3 work needs a mode-aware cohort adapter outside the synchronous evaluator, matching transfer station/routes, service dates, exact hour/weekday, evidence basis, coverage and freshness. For observed reliability, reject/suppress absent observed outcomes; do not pass the legacy Bus object directly to the current bare input. Rail-to-bus/bus-to-rail aggregate support is not established by the transfer-mode enum alone. Hold-out outcome validation would be needed before any confidence or ranking change. No such adapter, score or journey decision change was added here.

## Validation, reproducibility and readiness

Source regression run: 349 tests passed, zero failures across history, backend, journeys and script suites. Focused intelligence tests and browser checks have separate logs. Lint, TypeScript (both app/server projects), web/PWA and mobile production builds, and Benchmarkfinity results are listed in the completion results below.

To reproduce local browser checks: run `npm install --prefix .trainfinity/browser-tools --no-audit --no-fund playwright`, start Vite, prepare `.trainfinity/phase932/retained.json` with `node --import tsx scripts/intelligence-retained.mjs <isolated-snapshot> <output-json>`, then run `npm run test:intelligence:browser`. The driver uses installed Chrome by default; `INTELLIGENCE_QA_B| 1 | 2 -> 2 | 7 -> 5 | 129.4 -> 110.4 | 10.24 -> 9.98 | 1 -> 1 | 108 -> 92 |
| 3 | 4 -> 4 | 15 -> 11 | 683.5 -> 492.7 | 24.09 -> 18.21 | 4 -> 3 | 236 -> 236 |
| 9 | 14 -> 14 | 39 -> 33 | 2431.3 -> 798.1 | 33.35 -> 25.14 | 12 -> 5 | 352 -> 217 |ER` and `INTELLIGENCE_QA_ORIGIN` can override browser executable/server origin. Without a preserved starting snapshot, the browser driver runs current-state checks and explicitly marks baseline comparisons unavailable; `--current-only` forces that mode. When `baseline.html` is present, timer comparisons also run against the preserved starting source copy. The comparison profiler always requires the preserved starting `src`/`shared` copy and baseline test mount. Local snapshots/artifacts are ignored by Git; scripts and this report are reviewable source files.

**Phase 9.3.3 readiness is conditional.** Dashboard/filter/lifecycle hardening is ready for the next scoped engineering phase after these checks. Per-section staleness banners are now rendered during global backend disconnect. Historical data is not ready to be treated as validated journey confidence or to affect ranking: retained observed samples are absent in the measured cohort, Bus field semantics require a mode-aware adapter, combined/mixed-mode report support is incomplete, and cold report latency can exceed existing budgets. Physical-device testing and a screen-reader pass remain outstanding; production warm-load/queue behavior was not measured. No deployment, commit or push was performed.


### Completion results

- Combined source regression: **349 passed, 0 failed**, serial execution of `server/history/*.test.ts`, `server/*.test.ts`, `src/journeys/*.test.ts`, `scripts/*.test.mjs`.
- Focused `npm run test:intelligence`: **6 passed, 0 failed** (HTTP export parity/validation, Pollfinity coalescing/cleanup, filter projection/clearing, valid dates, Atlanta and DST boundaries).
- Consolidated browser regression: **15 checks passed**, no page errors. Flow and virtual-clock checks use actual installed Chrome; the run is recorded in `browser-regression.log` / `.json`. Source payloads are retained-report replay with labeled synthetic failure/delay/empty scenarios.
- `npm run lint`: passed with no errors or warnings; generated `.trainfinity` snapshots/tools are explicitly excluded from lint.
- `npm run build`: passed, including app/server TypeScript project checks and web/PWA production output.
- `npm run mobile:build`: passed; this is a web asset build for the existing mobile target, not an APK or physical-device test.
- Full Benchmarkfinity: **14 areas, 10 stress scenarios, 0 failed leak checks**. Deterministic fixtures/fake DOM, not retained-database or device timings. Expected injected network failures appear in its log. Results: `.trainfinity/phase932/benchmark.json`.
- `git diff --check`: passed (Git's configured LF/CRLF conversion notices are not source check failures).

No versioned data/schema migration, production deployment, commit or push was performed. Prior Phase 9.3.1 working-tree changes remain intact.
