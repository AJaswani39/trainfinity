# Intelligence Dashboard

Current through Phase 9.3.2 (2026-12-29). Implementation and measurements: [Phase 9.3.1](PHASE_9_3_1.md), [Phase 9.3.2](PHASE_9_3_2.md).

## Open the dashboard

Open **Intelligence Dashboard** in the desktop sidebar or **More** on mobile. Its nine expandable sections are Coverage, Prediction accuracy, Connection reliability, Delays, Service alerts, Final service changes, Trends, Archive (service history and storage), and Alert lifecycle. Navigation opens and focuses a section; each section links back to shared filters. Collapse all stops the mounted sections' subscriptions.

`src/history/IntelligenceDashboard.tsx` reuses the existing reports with lazy loading, a shared Suspense boundary per section and independent ErrorBoundary isolation. Expansion state persists locally. The shared filter state lasts for the dashboard session; section-specific controls remain available. Station boards retain their own station history view.

## Filters and evidence

Shared mode, route/line, station/stop, direction and inclusive service dates apply only where supported. Use Rail or Bus; combined historical aggregation is unavailable and report/export endpoints reject unsupported mode values. Reliability accepts an exact Atlanta hour; Trends accepts morning/afternoon/evening/night, requires both explicit date bounds and limits its window to 90 days. Incompatible Trends requests are suspended with an explanation.

Coverage remains network-wide. Archive shares rail line/station but keeps its single service date, destination and pagination. Lifecycle shares rail line and keeps status/duration/page controls. These two archives leave shared rail scope unset in Bus mode. Service alerts also retains an explicitly labeled live rail panel and whole-retention rail cancellation summary; those are independent of the scoped historical cancellation analysis.

Scheduled intent, predictions, observed feed evidence, inferred events and explicit confirmations stay distinct. Bus reliability's legacy fields describe modeled connections, prediction margins and service-day coverage, not observed boarding outcomes. See [reliability field semantics](PHASE_9_3_2.md#reliability-fields-and-future-journey-specific-use).

## Requests, exports and compatibility

`useHistoryReport` canonicalizes request keys, shares identical in-flight polls, polls at most once per minute while active, backs off on failures, and coalesces scope changes inside 150 ms. Initial load and same-scope resume remain immediate. Old-scope rows/exports are hidden during a change; failed same-scope refreshes retain data with a stale warning; when the backend is globally unavailable, each section shows a per-section staleness banner while preserving the last successful result. Archive pagination uses cancellation and generation guards. Inactive/closed sections detach subscriptions; inactive lifecycle age labels stop ticking. Statistics and Storage use the same hook, and collapsing Storage suspends that subscription.

JSON/CSV report exports use the same validated backend handler and worker command as the on-screen report. Event exports remain chronological and preserve their separate event-history filters. The writer, dashboard-read and overview workers, report calculations, schema and retention policies are unchanged.

## Validation and remaining limits

Phase 9.3.2 passed 349 source regression tests, 15 Chromium flow/timer checks, focused intelligence tests, lint, TypeScript, web/PWA and mobile asset builds. Benchmarkfinity completed 14 areas/10 stress scenarios with zero failed leak checks. Browser payloads were retained-report replay; retained SQL was measured separately through read-only workers on isolated snapshots.

Cold retained queries remain expensive, some beyond existing deadline budgets. No production HTTP latency, physical-device performance, screen-reader conformance, calibrated confidence or journey-ranking improvement is claimed. Historical reliability still is not automatically supplied to journey evaluation. See the phase report for reproducible commands, measurements and conditional Phase 9.3.3 readiness.
