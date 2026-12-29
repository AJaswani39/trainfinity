# Benchmarkfinity — Phase 7.6 performance benchmarks

## Current validation pointer (2026-12-29)

The Phase 7.6 numbers below are a historical benchmark baseline, not measurements of the current dashboard or production/device guarantees. Phase 9.3.2 reran Benchmarkfinity (14 areas, 10 stress scenarios, zero failed leak checks), profiled one/three/nine dashboard sections in Chromium with retained-report replay, and measured retained SQL separately on isolated read-only snapshots. Those query costs differ substantially from the small-fixture timings below. See [PHASE_9_3_2.md](PHASE_9_3_2.md#browser-performance-measurements) for current trace methodology, results, cold-query limits and the still-outstanding device checks.


Measurable performance benchmarks for desktop and Android usage of trainFinity,
built on the existing diagnostics (Pollfinity, Renderfinity, Mapfinity,
connectivity, Storagefinity) rather than new instrumentation.

| | |
|---|---|
| Measured | 2026-12-15 (final run after the fixes below) |
| Codebase | commit `c7f721e89002de6f69e6724b22db382b4ec4e0b0` (Phase 7.5) plus the benchmark harness and the fixes below (all uncommitted when measured) |
| Host | 13th Gen Intel i7-1355U (12 logical CPUs), 16 GB RAM, Windows x64, Node v22.14.0 |
| Regenerate | `npm run bench -- --json=scripts/benchmark-results.json` (full) or append `--quick` |
| Harness tests | `npm run test:benchmarks` (exact-count invariants; also runs inside `test:mobile`) |

## Fixes applied from the first measurement pass

The first full run surfaced four items that were then fixed and re-measured
(this document reports the final numbers; before/after pairs are noted):

1. **Dead GPS counters** — `nearbyRecalculations`/`walkRecalculations` were
   never incremented. Now recorded from the App nearby memo and LocationPanel
   walk memo via DEV-guarded recorders in `useDeviceLocation.ts`.
2. **`journeyEvidence` live-rail cost** — profiled split: ~12 ms fixed loop
   cost even with zero predictions, plus ~30 ms of `stationKey` churn in
   schedule matching at 587 predictions (20k `stationKey` calls cost 25.4 ms).
   Fixes: bounded memoization of the pure `stationKey` function
   (`shared/stationNames.ts`, 20k calls now 1.65 ms), signature-grouped
   matching in `matchSchedules` (`src/departures.ts`), and skipping the
   reconcile build when there are no usable predictions (delay propagation
   still runs — it also guards out-of-order scheduled calls). Result:
   51.71 ms → **11.84 ms median** at identical output (2,478 timing entries).
3. **`history()` alert probe** — verified already optimal for alert documents:
   migration 8 ships `CREATE INDEX events_alert_data ON events(id) WHERE
   alert_data IS NOT NULL`, and EXPLAIN QUERY PLAN shows
   `SCAN e USING INDEX events_alert_data`. A guard test now pins this. The
   deliberate NOT INDEXED recent-window probe in `primary()` is by design
   (bounded fast path + full-scan fallback) and unchanged.
4. **Harness Mapfinity readout** — snapshot reads 0 were publish deferral
   (`schedulePublish` defers to a microtask when `window` exists), not an
   enable problem. The runner now calls `refreshMapDiagnostics()` before
   reading; snapshot (2,400) now equals the harness's independent count.

## How to read these numbers

Every result carries one classification. Nothing classified below its evidence is
ever upgraded in prose:

- **measured** — real application/backend code paths executed and timed or
  counted in the harness process against deterministic fixtures.
- **measured-proxy** — real code paths, but in a stand-in environment (Node
  instead of a browser/WebView, fake Leaflet markers, a virtual clock, a
  low-end-model of the GPS filter). Directionally useful, not device numbers.
- **estimated** — arithmetic extrapolation from measured fixture values.
  Assumptions are stated inline. The only estimates in this document are the
  storage-growth-per-day figures in area 12.
- **not measured** — requires a physical device or browser. Covered by the
  [physical Android checklist](#physical-android-testing-checklist), never
  silently filled in.

Hard rules honored by construction (`scripts/benchmarkfinity.mjs`):

- **No live MARTA polling.** Server loaders and fetches are counting stubs;
  the only HTTP is loopback to the local Express app with a stub loader.
- **Historyfinity is never touched.** SQLite runs on `:memory:` or a temp file
  in the OS temp directory that is deleted afterwards. The production
  `.trainfinity/history.sqlite` (391,843,840 bytes + WAL at measure time) was
  only `stat`-ed, never opened. A dedicated check proves simulated payloads are
  rejected at the database boundary (area 11), so stress fixtures cannot
  contaminate history even if a future change wires them differently.
- **Deterministic fixtures.** Seeded generators (`scripts/benchmarkFixtures.mjs`);
  identical inputs every run. Wall-clock timings still vary with host load —
  medians and worst cases are reported, and the test suite asserts only exact
  counts/invariants, never timing thresholds.
- No paid dependencies (Node built-ins + existing packages only), no
  notifications, no unrelated refactoring. The only production-code-adjacent
  changes are `package.json` scripts.

## Existing diagnostics and optimizations reused

| System | Where | Reused for |
|---|---|---|
| Pollfinity + API diagnostics | `src/pollfinity.ts`, `src/apiDiagnostics.ts`, dev panel `src/PollfinityDiagnostics.tsx` | Areas 8, 13; single-flight/backoff/hidden-pause counts |
| Renderfinity | `src/renderDiagnostics.ts`, `src/RenderProfiler.tsx` | Area 7 selector registry; `planJourneys` calculation counter |
| Mapfinity | `src/mapDiagnostics.ts`, `src/mapViewport.ts`, `src/busMapLayout.ts`, `TrainMotion` (`src/trainMotion.ts`) | Areas 3, 4; stress S1–S3, S6, S8 |
| Connectivity | `src/connectivity.ts` (60 s healthy probe, 2 s→60 s backoff, epochs) | Areas 13, 14 |
| GPSfinity filters/metrics | `src/useDeviceLocation.ts`, `src/location.ts` | Area 9 |
| Storagefinity | `src`… `server/history/database.ts` `storageReport()`, retention/budget/cleanup | Areas 11, 12 |

There is no single "Batteryfinity" module; its optimizations are distributed
and were verified by the harness exercising the real mechanisms:

- One shared timer/ticker per poll cadence and per `useNow` interval, with
  subscriber refcounting and full teardown (`pollfinity.ts`, `useNow.ts`).
- Polls pause while hidden/offline/backgrounded, resume immediately on return,
  and back off exponentially on failure (`pollfinity.ts`, `connectivity.ts`).
- Map motion pauses while the map moves or the app is hidden, cancels
  offscreen transitions, runs raw (no animation) under light-motion
  preferences (reduced-motion, save-data, coarse pointers on ≤4-core devices)
  and caps at 30 fps on compact screens (`trainMotion.ts`, `useMapMotion.ts`,
  `useDisplayPreferences.ts`). **No battery saving is claimed for any of this —
  none was measured. See the checklist.**
- Viewport filtering, bus-stop zoom gates (14 desktop / 15 compact), and
  zoom-adaptive clustering keep DOM nodes bounded (`mapViewport.ts`,
  `busMapLayout.ts`).
- GPS: high-accuracy watch with 5 s minimum interval, 50 m movement and 50 m
  accuracy-change significance filters, 50 m nearby-refresh threshold, and
  foreground/follow gating (`useDeviceLocation.ts`, `location.ts`).
- Server: per-feed TTL caches with single-flight refresh and stale retention on
  upstream failure (`server/app.ts`).
- Storage: hourly snapshots, batched retention cleanup, WAL checkpointing,
  128 MiB occupied-page budget (`server/history/database.ts`).

## Results — the 14 benchmark areas

All timings are milliseconds from this host unless stated. "n" is the sample
count after warmup. Full raw output: regenerate the JSON above.

### 1. Application startup time — measured-proxy

Browser/WebView cold start is **not measured** (checklist item A1).

| Measurement | Median | p95 | Worst |
|---|---|---|---|
| `dist/` total (31 files) | 6,920,418 bytes | — | — |
| `dist/` JS+CSS gzipped | 222,139 bytes | — | — |
| Largest assets | `martaAlertIndex` JSON 4,151,264 B · `martaSchedule` JSON 1,421,031 B · `martaBusCatalog` JSON 567,768 B · main JS 382,729 B · TransitMap JS 169,770 B | — | — |
| Node child-process import of `src/store.ts` graph (proxy, incl. Node+tsx spawn) | 1,474.4 (n=3) | 3,665.8 | 3,665.8 |
| Node child-process import of `server/app.ts` graph (proxy) | 2,593.4 (n=3) | 4,175.0 | 4,175.0 |
| SQLite `:memory:` open+migrate+close | 56.6 (n=5) | 59.6 | 59.6 |
| Express `createApp` construction | 0.73 (n=10) | 1.33 | 1.33 |

The child-process figures are dominated by process spawn and tsx transpilation;
treat them as upper bounds, never as browser startup times. The actionable
desktop/Android startup facts here are the bundle sizes: ~222 KB gzipped
JS/CSS, plus ~5.1 MB of timetable JSON that the PWA precaches
(`precache 33 entries (6735.66 KiB)` at build time).

### 2. Initial map loading time — measured-proxy

Leaflet creation, tile/network loading, and first paint are **not measured**.

| Measurement | Median | p95 | Worst |
|---|---|---|---|
| Parse `martaRail.json` (60,819 B) | 1.28 (n=20) | 2.86 | 2.89 |
| Parse `martaBusCatalog.json` (567,768 B) | 10.42 (n=20) | 16.23 | 22.82 |
| Build BusMap `stopPoints` (6,896 stops, map+sort) | 12.49 (n=20) | 19.67 | 20.05 |
| First viewport pass (latitude band + bounds filter) | 0.22 (n=50) | 0.87 | 4.87 |

First-pass result: 2,712 of 6,896 stops inside the fixture Atlanta bounds.

### 3. Live vehicle marker update performance — measured

Real `TrainMotion.update` with fake Leaflet markers standing in for divIcons
(DOM writes/paint excluded). 40 trains, 30 s cadence simulated.

| Scenario | Per round (40 updates) median | p95 | Worst | Per marker median |
|---|---|---|---|---|
| Smoothed | 1.11 ms (n=30) | 9.54 | 10.11 | 0.028 ms |
| Raw (light-motion) | 0.23 ms (n=30) | 0.71 | 0.79 | 0.006 ms |

Harness recorded 2,400 per-marker updates into Mapfinity diagnostics and the
snapshot counter agrees exactly (2,400; max marker update 1.66 ms) after an
explicit `refreshMapDiagnostics()` flush — with a fake `window` installed,
Mapfinity publishes on a microtask, so a synchronous read would show stale
zeros. DOM writes/paint remain excluded (fake divIcon stand-in).

### 4. Map panning/zooming responsiveness (data passes) — measured-proxy

Leaflet frame times need a real map (checklist item A3). The framework-free
passes that run per settled pan/zoom:

| Measurement | Median | p95 | Worst |
|---|---|---|---|
| `latitudeBand` over 6,896 stops | 0.011 (n=100) | 0.012 | 0.109 |
| `filterViewport`, whole network visible | 0.181 (n=50) | 0.664 | 3.378 |
| `filterViewport`, small window | 0.379 (n=50) | 0.597 | 1.696 |

Exact configuration values confirmed from the real module: bus-stop minimum
zoom 14 (desktop) / 15 (compact); cluster cells at zoom 14/17 desktop are
64 px / 0 px (no clustering), vehicle cluster cells at zoom 10/14 are 80 px /
0 px. Viewport changes are already debounced 80 ms after settle and throttled
to 160 ms during drags (`useMapViewport.ts`) — code-verified, not frame-timed.

### 5. Journey calculation duration — measured

Client planner over the bundled official timetable for one service day
(587 trips, 8,515 calls materialized), scheduled-only evidence unless noted.
This is the most expensive client-side computation in the app.

| Measurement | Median | p95 | Worst |
|---|---|---|---|
| `materializeJourneys` (one service day) | 45.68 (n=5) | 50.43 | 50.43 |
| `journeyEvidence`, scheduled-only | 0.15 (n=20) | 0.44 | 0.54 |
| `journeyEvidence` with 587 deterministic live predictions | 11.84 (n=20) | 17.40 | 17.47 |
| `planJourneys` AIRPORT→INDIAN CREEK (145 journeys) | 58.59 (n=25) | 81.97 | 102.04 |
| `planJourneys` reverse (72 journeys) | 47.70 (n=25) | 89.20 | 124.01 |
| `planJourneys` NORTH SPRINGS→AIRPORT | 46.73 (n=25) | 75.44 | 87.99 |
| `planJourneys` reverse | 54.16 (n=25) | 81.70 | 83.68 |
| `planJourneys` DORAVILLE→INMAN PARK | 46.02 (n=25) | 75.11 | 77.68 |
| `planJourneys` reverse | 41.40 (n=25) | 48.72 | 85.09 |
| Server `multimodalPlan`, 420 synthetic trips | 10.25 (n=15) | 14.34 | 14.34 |
| Server `multimodalPlan`, adjusted+cancellations | 10.97 (n=15) | 19.18 | 19.18 |
| `stopWalks` build over 6,934 real locations | 4.49 (n=5) | 8.58 | 8.58 |
| `BusTimetable` construct (gunzip+index) | 454.19 (n=3) | 556.88 | 556.88 |
| `BusTimetable.trips` 3 h window (1,185 trips) | 38.01 (n=3) | 75.26 | 75.26 |

The evidence-with-live-rail path is the largest per-recompute client cost but
was cut from 51.71 ms to 11.84 ms median by the fixes listed at the top
(bounded `stationKey` memo, grouped schedule matching, empty-prediction
skip). It remains memoized upstream per evidence change (`JourneyPanel`
memo; the server worker caches the materialized rail day), so the cost lands
on poll/evidence-minute boundaries, not per frame. Phone CPUs will be several
times slower than this host — treat the absolute numbers as desktop-only.

### 6. Rescuefinity alternative search duration — measured

Rail path: `planJourneys` + the JourneyPanel alternative mapping +
`rankRescueAlternatives` (the panel's 300 ms UI debounce excluded by design).

| Measurement | Median | p95 | Worst |
|---|---|---|---|
| Full rail search (AIRPORT→INDIAN CREEK, 145 alternatives) | 60.62 (n=25) | 82.17 | 272.44 |
| `rankRescueAlternatives`, 100 synthetic | ~0.6 (n=50) | — | — |
| `rankRescueAlternatives`, 1,000 synthetic | 9.53 (n=50) | 15.40 | 38.70 |

Ranking is not a bottleneck at realistic cardinalities; the search cost is the
underlying `planJourneys` cost from area 5.

### 7. Redux selector recomputation frequency — measured (exact counts)

| Action sequence | `railTrains` recomputations | `railArrivals` |
|---|---|---|
| After first snapshot + reads | 1 | 1 |
| + repeated reads | 1 | 1 |
| + `refreshRail` pending toggle | 1 | 1 |
| + unrelated disruption dispatch | 1 | 1 |
| + identical snapshot (new objects, same values) | 2 | 2 |
| + one-train-moved snapshot | 3 | 3 |

Two facts matter. (1) The selector *input* is the whole snapshot object
(`selectRailSnapshot`), so each new poll snapshot — even unchanged — runs the
trivial result function exactly once more. (2) `shareById` keeps the returned
trains array **reference-identical** when nothing moved
(`identicalSnapshotArrayStable: true`), and shares unchanged items when one
train moved (`movedSnapshotSharesUnchangedItem: true`) — so components do not
re-render. Dispatch+select cycle at 2-train scale: median 0.45 ms, worst
5.02 ms (n=200).

### 8. API requests per minute — measured

Browser side: real Pollfinity on a virtual clock at the wired intervals,
counting actual `run()` executions in 60 virtual seconds (initial execution
included):

| Key | Interval | Executions in first 60 virtual s | Sustained rate |
|---|---|---|---|
| rail | 30 s | 3 | 2/min |
| `/api/alerts` (client poll) | 60 s | 2 | 1/min (server TTL still 120 s) |
| `/api/bus` | 30 s | 3 | 2/min |
| bus geometry | 3,600 s | 1 | 1/hour (60 s failure base) |
| connectivity health (when connected) | 60 s | — | 1/min |

Failure backoff observed exactly: 1000 → 2000 → 4000 → 8000 ms (capped in the
probe). Hidden tab: 0 timers, 0 executions over 120 virtual seconds; visible
again: exactly 1 immediate execution per key.

Server side (loopback HTTP, counting stub loader — no MARTA involved):
20 concurrent `/api/rail` + 20 sequential within TTL caused **1** upstream
load (single-flight + cache). `/api/health` × 10 caused 0 loader calls.
Loopback latencies (median): concurrent batch 70.4 ms, cached sequential
3.5 ms, health 3.8 ms. Stale retention verified: with a 60 ms TTL and a loader
that then fails, `/api/rail` still returns 200 with `"status":"stale"`.

### 9. GPS subscription efficiency — measured-proxy

Real `findNearby`/`shouldRefreshNearby` over all 6,934 boarding stops;
the acceptance filter is a model of the hook constants
(`useDeviceLocation.ts`: 5 s minimum interval, 50 m move, 50 m accuracy
change) applied to a synthetic 600 s, 1 Hz walking track.
GPS radio/battery cost is **not measured** (checklist item A5).

| Measurement | Median | p95 | Worst |
|---|---|---|---|
| `findNearby` 250 m | 1.82 ms (n=100) | 3.49 | 5.81 |
| `findNearby` 2 km (164 matches) | 1.17 ms (n=100) | 3.27 | 4.72 |
| `shouldRefreshNearby` over 600 steps | 0.27 ms (n=50) | 0.53 | 0.53 |

Simulated track: 600 fixes offered → **14 accepted, 586 filtered** by the
5 s/50 m/50 m rules. `findNearby` is O(all stops) per accepted fix; App
memoizes per fix, so this is per-accepted-update cost, not per-frame.
The dev-panel counters `nearbyRecalculations`/`walkRecalculations` are now
wired (recorded from the App nearby memo and LocationPanel walk memo). They
were dead in the first measurement pass; see "Fixes applied" above.

### 10. Frontend/backend memory consumption — measured-proxy

Node harness process only (browser/WebView heap and Android PSS are checklist
items). After forced GC where available:

| Phase | heapUsed | RSS |
|---|---|---|
| Process start (after imports) | 36.2 MB | 115.7 MB |
| After SQLite scenarios | 124.4 MB | 586.3 MB |
| After stress scenarios | 130.9 MB | 686.0 MB |

Most growth is harness-retained fixture/timetable data held in one long-lived
process, not app leaks — the actionable leak evidence is the retained-state
checks below (all pass). Backend loopback server ran in-process; its isolated
heap is not separable here.

### 11. SQLite query performance — measured

`:memory:` HistoryDatabase, 40 deterministic moving trains + predictions,
200 samples at 30 s cadence (8,000 positions, 16,240 events, 320 runs stored).

| Measurement | Median | p95 | Worst |
|---|---|---|---|
| Ingest per 30 s sample (`db.success`, 40 trains) | 23.86 (n=200) | 40.39 | 80.29 |
| `history({}, 100)` | 3.25 (n=50) | 5.34 | 6.38 |
| `history({station, line}, 50)` | 2.22 (n=50) | 4.24 | 5.50 |
| `trainPath` | 0.09 (n=50) | 0.57 | 1.24 |
| `stats()` | 0.04 (n=50) | 0.12 | 0.26 |
| `storageReport(true)` (fresh, uncached) | 32.44 (n=20) | 34.31 | 35.82 |

Ingest runs on a worker thread in production, off the HTTP path. Caveat:
`history()` merges column matches (a deliberate bounded NOT INDEXED
recent-window probe in `primary()`, with a full-scan fallback for older
matches) with alert-document matches, which use the `events_alert_data`
partial index — EXPLAIN-verified (`SCAN e USING INDEX events_alert_data`)
and pinned by a harness test. Fixture-scale timings still understate cost
against the 392 MB production database, which was not opened. Simulated-
payload rejection verified (`simulatedPayloadRejected: true`).

### 12. Database storage growth — measured + estimated

Measured on a temp-file database (deleted after): 3,260,416 occupied bytes for
12,282 rail records (**265.5 bytes/record** blended across positions/events/
runs in an event-heavy fixture); bus positions cost **122.9 marginal
bytes/position** (occupied-bytes delta / 6,000 records).

**Estimated** (assumes every 30 s sample moves, 24 h/day — an upper-bound
model, not a production measurement):

| Scenario | Estimated growth/day |
|---|---|
| Rail, 40 trains × 2,880 samples (122.8 records/sample in fixture) | ≈ 93.9 MB/day |
| Bus, 500 vehicles × 2,880 samples at 122.9 B/position | ≈ 176.9 MB/day |

Real growth is lower (unchanged positions deduplicate; events are sparser than
the fixture's constantly-changing delays; bus writes are subject to the
Storagefinity budget). The production truth is the Storagefinity panel's
snapshot-derived growth figure. Production files at measure time (stat only):
database 391,843,840 B, WAL 7,914,552 B, SHM 32,768 B.

### 13. Background/foreground lifecycle — measured-proxy

Real Pollfinity/connectivity/`useNow`/`TrainMotion` logic under fake
visibility/foreground events. The Capacitor native wiring
(`androidLifecycle.ts`) needs the shell — checklist item A6.

- Hidden: poll timers 4 → **0**, 0 executions over 120 virtual seconds;
  `useNow` ticker stops (0 ticks in 3 hidden seconds, timers 0).
- Visible/foreground: exactly 1 immediate poll execution per key; ticker
  resumes; connectivity `paused → connected` on foreground.
- `TrainMotion`: pause cancels all frames/animations (10 active → 0, frames
  1 → 0); resume re-arms frames (→ 1).

### 14. Backend reconnection recovery time — measured-proxy

Real connectivity state machine, virtual clock, mock fetch (latency ≈2 ms is
the mock's, not a network measurement). Observed backoff delays:
**2000, 4000, 8000, 16000, 32000, 60000 ms** — after which a probe succeeds,
status flips to `connected`, and the epoch increments by exactly 1 (8 fetch
calls total including the successful one). Worst-case scheduled recovery is
therefore the current backoff delay (≤60 s) plus one real round trip;
"Test connection" bypasses the wait. End-to-end device recovery (radio,
Tailscale, server restart) is checklist item A7. Physical server
stop/start with stale display retention is covered logically by area 8.

## Stress tests

| # | Scenario | Classification | Headline result |
|---|---|---|---|
| S1 | 2,000 live vehicles | measured | 47.21 ms median per round of 2,000 smoothed updates (0.024 ms/marker), worst round 106.77 ms (n=5) |
| S2 | Dense stop clusters (6,896 stops in one cell) | measured | `latitudeBand` 0.012 ms median; `filterViewport` 0.41 ms median |
| S3 | Rapid pan/zoom churn (4 viewports/iteration, 6,934 stops) | measured-proxy | 1.21 ms median per iteration (n=100), worst 4.34 ms |
| S4 | Repeated tab navigation (200 subscribe/unsubscribe cycles + selector reads) | measured-proxy | 0.29 ms median per cycle; 0 poll entries retained afterwards |
| S5 | Consecutive cancellations (1/3/5/10 cancelled first-legs) | measured | `planJourneys` median 100.0 / 107.1 / 125.9 / 97.0 ms; journeys 144→135, failures 2→11 as cancellations grow |
| S6 | Journey Watch + map interaction (plan + 40 marker updates + frame pump) | measured-proxy | 47.43 ms median per combined iteration (n=100), worst 145.64 ms — dominated by `planJourneys` |
| S7 | Backend disconnect/reconnect | measured-proxy | See areas 8/13/14: 0 calls while down, exact backoff, epoch +1 on recovery, stale snapshot served |
| S8 | Extended usage (scaled): 20,000 updates, 500-vehicle fleet, remove/re-add | measured-proxy | 0.075 ms/update median-bound; heap after GC grew +35,176 B over 10 samples (≈+3.9 KB/sample on a 132 MB heap — noise); tracked vehicles exactly 500/500 at end |
| S9 | Midnight service-day rollover | measured | `operatingDay` flips 2026-12-13 → 2026-12-14 at 03:00 Atlanta; materialize 32.35 ms (587 trips) → 38.84 ms (784 trips); DST spring gap unparseable, fall ambiguous resolves — all as designed |

S5 note: the failure count includes downstream missed-connection failures the
planner derives from each cancellation; journey counts decline gracefully
rather than collapsing.

## Leak checks

Retained-state after cleanup — every check must return to baseline (all pass):

| Check | Baseline → after |
|---|---|
| TrainMotion tracked vehicles after removing 40 (×2 scenarios) | 0 → 0 |
| Pollfinity entries after unsubscribe-all | 0 → 0 |
| Fake-clock timers after unsubscribe-all | 0 → 0 |
| Fake-clock timers after `useNow` unsubscribe | 0 → 0 |
| Pollfinity entries after 200 tab-churn cycles | 0 → 0 |
| TrainMotion tracked vehicles after removing 2,000 | 0 → 0 |
| TrainMotion tracked vehicles after extended usage | 500 → 500 |

Code-inspected bounds (not churn-timed): BusMap cluster-icon cache clears at
128 entries; HistoryDatabase prepared-statement cache clears at 128;
`apiDiagnostics` latency window caps at 200 samples, Pollfinity's at 100
(both `shift()`-based, bounded).

## Bottlenecks and findings

1. **`journeyEvidence` with live rail remains the top client cost** (~11.8 ms
   median on this desktop CPU per evidence rebuild at 587 predictions, down
   from 51.7 ms after the `stationKey` memo + grouped matching + empty-skip
   fixes). It rebuilds trip/call maps and propagates delay across all trips
   per call; memoized upstream per evidence change. Profile on a phone before
   optimizing further.
2. **`planJourneys` worst cases spike** (medians ≈41–59 ms, worsts 78–272 ms
   across scenarios). These land on poll boundaries while a Watch is active;
   the 300 ms rescue debounce in the panel absorbs user-visible churn, but a
   low-end phone will feel the recompute. No planner rewrite is justified by
   desktop numbers alone — device profiling first (checklist A8/A10).
3. **`storageReport(true)` fresh cost** (~32–36 ms at fixture scale) is the
   slowest SQLite read; the 60 s in-database cache keeps the panel cheap.
4. **`history()` primary probe** is a deliberate bounded NOT INDEXED
   recent-window scan with fallback; alert-document fetches are partial-index
   covered and EXPLAIN-verified. Production-scale primary cost is the known
   unmeasured risk.
5. **Storage growth is event-dominated**: at fixture rates the daily estimate
   is tens of MB/day; the budget/retention machinery exists precisely because
   of this, and production snapshots are the truth.
6. **Resolved during this phase:** dead GPS counters (now wired), Mapfinity
   snapshot publish deferral under fake-window harnesses (flush via
   `refreshMapDiagnostics()`), and the `stationKey` hotspot (bounded memo).

## Physical Android testing checklist

Requires: a physical Android device, the debug APK (`npm run mobile:apk`)
or a LAN-served dev build if dev panels are needed, `adb`, and ideally
Chrome/WebView remote debugging (`chrome://inspect`). Record device model,
Android version, WebView version, battery %, and network type for every run.
**No item below was executed for this document — all are outstanding.**

- [ ] **A1 Cold start.** Force-stop the app; launch with `adb shell am start`;
  time to first interactive map via PerformanceObserver/navigation timing in
  WebView remote debugging, 5 launches, report median+worst. Compare airplane
  mode (precached) vs cleared WebView storage (cold download).
- [ ] **A2 First map paint.** Cold start on Wi-Fi and on LTE: time until train
  markers first paint; check tile-less (private-map) fallback behaves.
- [ ] **A3 Pan/zoom frames.** 60 s of continuous pan/pinch on the bus map at
  zoom 14 (dense stops) and the rail map; capture `adb shell dumpsys gfxinfo
  <package> framestats` and the Mapfinity movement-frame stats if a dev build
  is used. Pass: no sustained >50 ms frames attributable to JS tasks.
- [ ] **A4 Marker smoothness.** Watch live trains for 2 min at 30 fps compact
  cap; confirm no visible judder beyond the cap and that cadence shifts to
  raw under system reduced-motion.
- [ ] **A5 GPS follow battery.** Enable follow-my-position, walk/drive 10 min;
  record `dumpsys batterystats` delta for the app and the accepted-fix count
  (dev panel). Turn follow off mid-walk; confirm the watch stops (accepted
  count freezes) and resumes on re-enable.
- [ ] **A6 Background behavior.** Foreground 1 min (note Pollfinity
  requests/min), background with screen on 2 min, screen off 5 min. Pass:
  dev-panel/API counters flat while backgrounded; ≤1 execution/key within a
  second of return to foreground; no duplicate watchers after 10 rapid
  foreground/background cycles.
- [ ] **A7 Backend recovery.** With the app open: stop the server (or block
  the Tailscale route); confirm keeps-last-display/stale badges and tapering
  probe cadence. Restart the server; time from restart to `connected` with
  epoch increment; compare against the ≤60 s backoff bound from area 14.
  Repeat with "Test connection" for the immediate-probe path.
- [ ] **A8 Extended usage.** 60 min soak alternating maps/tabs with a Journey
  Watch active: sample WebView heap (chrome://inspect Memory) at 0/20/40/60
  min and Android PSS (`dumpsys meminfo`). Pass: no monotonic heap growth
  after GC; compare with S8's flat slope.
- [ ] **A9 Rollover.** On a dev build, use the simulation clock to cross
  03:00 Atlanta (and, if time permits, the spring-forward gap): confirm the
  service date flips, timetables rebuild once, and Watchfinity state stays
  consistent. Release-build equivalent: leave the app open across 03:00 local.
- [ ] **A10 Thermal/JIT note.** Repeat A3 after 10 min of navigation; report
  any frame-time degradation vs the cold run (thermal throttling is a device
  property, not an app bug — record it, don't chase it in code).

## Limitations

- All timings are from one desktop host (i7-1355U). Phones will be slower,
  especially areas 5/6; **no phone number in this document is measured**, and
  no battery saving is claimed anywhere — Batteryfinity mechanisms were
  verified present and exercised, not power-metered.
- Browser-only costs (Leaflet rendering, tile paint, DOM marker churn,
  WebView heap) are proxies at best here; see checklist A2/A3/A8.
- SQLite numbers are fixture-scale on `:memory:`/temp files; the 392 MB
  production database was not opened, so `history()` cost at production scale
  (area 11 caveat) remains unmeasured.
- Storage-per-day figures are estimates under a deliberately worst-case
  always-moving model.
- Area 9's filter counts come from a model of documented hook constants over a
  synthetic track, not a recorded device trace.
- Mapfinity snapshots publish on a microtask when `window` exists; the harness
  flushes via `refreshMapDiagnostics()` before reading (area 3).

## Regenerating / extending

```bash
npm run bench                                  # full run (~2-3 min)
npm run bench -- --quick --json=results.json   # reduced iterations
npm run test:benchmarks                        # exact-count invariants only
```

Scenarios live in `scripts/benchmarkfinity.mjs` (one numbered block per area,
S1–S9 for stress), fixtures in `scripts/benchmarkFixtures.mjs`, statistics in
`scripts/benchmarkStats.mjs`. Keep the rules: deterministic fixtures, stub
loaders, `:memory:`/temp databases only, classification on every result.
