# Consolidation and stabilization status

Updated 2026-12-29. This file summarizes the earlier Phase 9.1.1 consolidation and the current Phase 9.3.1/9.3.2 state. Earlier statements about deferred watch integration, failing lifecycle tests, a lint warning and an unavailable production build are superseded by the validation below.

## Earlier Phase 9.1.1 changes

The consolidation removed the unused `JourneyPanel`, `MultimodalPanel`, `LocationOrigin` and `useBoardingOrigin` cluster; placed return planning in `src/journeys/YourWayBack.tsx`; and reused the existing Intelligence Dashboard instead of separate report panels. It corrected the disabled origin selection, past departure handling, bus stop/rail station identity confusion, shared bus endpoint selection, empty-period alert handling, DST ambiguity, configurable walking estimates and desktop layout. Shared trend reads remain in `server/history/routes.ts`.

The unused standalone `server/lastBusfinity.ts` helper was subsequently retired. [Last-bus planning](LASTBUSFINITY.md) uses the existing full-service-day multimodal planner and bus worker.

## Current journey integration

`YourWayBack` supports parked-car, pickup, walking, connecting-bus and bus-only requests through the existing return evaluator. It offers **Watch this journey** for viable evaluations with fresh predictions, using `src/journeys/journeyWatch.ts` and the existing Journey Watch state. It displays supported earlier-departure rescue options; the existing Watchfinity/Rescuefinity UI continues separately. This is not a claim of exhaustive multimodal rescue coverage or a guaranteed passenger outcome.

Bus-only requests use bus stop identifiers and exclude rail legs. Connecting-bus requests let the multimodal planner choose actual transfers; the optional route selection narrows stop search. Historical reliability remains null at the production evaluator entry point; no confidence or ranking changes have been added.

## Current intelligence integration

Nine sections now share one dashboard, supported filter state, canonical request identity and report status/export controls. Archive and Alert lifecycle moved into it. Scope/race/pagination handling, hidden subscription/timer cleanup, diagnostics cadence, navigation focus, mobile layout and bus evidence labels were hardened without schema or worker-boundary changes.

See [the dashboard guide](INTELLIGENCE_DASHBOARD.md), [Phase 9.3.1](PHASE_9_3_1.md) and [Phase 9.3.2](PHASE_9_3_2.md) for exact architecture and supported filters.

## Latest validation

- 349 source regression tests passed, zero failures, including lifecycle, history, journeys, return integration and script tests.
- 15 Chromium interaction/timer checks passed; desktop, 390 px and 320 px mobile viewports used retained-report replay with explicit delayed/error/empty fixtures.
- Focused intelligence tests, lint (no warnings), app/server TypeScript and web/PWA/mobile asset builds passed.
- Benchmarkfinity: 14 areas, 10 stress scenarios, zero failed leak checks. Cold retained SQL was measured independently on isolated read-only snapshots.

These results supersede earlier phase-local test totals. They do not establish live production latency, physical Android performance or screen-reader conformance. Cold retained reports and absent observed samples remain important limits for Phase 9.3.3. Existing policy and issue templates are unchanged. Consult Git history for commits/pushes; a documentation checkpoint is not a deployment record.
