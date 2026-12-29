# trainFinity roadmap

Phase history reconstructed from Git history and the linked implementation reports. Current status checked 2026-12-29. Detail for the most recent phase
lives in its linked document; earlier phases are summarized by their commit
subjects.

## Completed

- v0.0–v0.4 — Mapfinity, Live Trainfinity, Motionfinity, Railfinity,
  Departurefinity (initial map, live trains, motion, departures foundation)
- v0.5 — Historyfinity (persistent history database)
- v0.6 — Keenchhfinity
- v0.7 — TTLfinity (time-to-live / countdowns)
- v0.8 — LastTrainfinity
- v0.9 — Busfinity and Responsivefinity
- Phase 2 — PWAfinity (installable offline-capable web app)
- Phase 3 — Mobilefinity (Capacitor Android shell)
- Phase 4 — Backendfinity (server-side feeds, caching, history service)
- Phase 5 — Locationfinity, incl. 5.2 Nearbyfinity and 5.3 Walkfinity
- Integrationfinity — multimodal journey planning (rail + bus, walking)
- Watchfinity — persistent Journey Watch, IDMfinity Ultimate Promotion,
  Death Gate Countdown, Rescuefinity alternatives, development disruption
  simulator, Regressionfinity edge-case coverage
- Pollfinity — centralized polling (single-flight, backoff, hidden pause)
- Renderfinity — render/selector optimizations and diagnostics
- Phase 7.3 — Mapfinity rendering optimization (fixes 1–3)
- Phase 7.4 — GPSfinity optimization (subscription filtering, lifecycle)
- Phase 7.5 — Storagefinity audit (storage report, budgeted retention)
- **Phase 7.6 — Benchmarkfinity** — measurable desktop/Android performance
  benchmarks reusing the existing diagnostics, with deterministic fixtures,
  median/worst-case reporting, leak checks, and a physical-Android checklist.
  Results: [BENCHMARKS.md](BENCHMARKS.md)
- **Phase 8.1 — Historical Data Integrity and Coverage** — coverage audit over
  the retained history database (`GET /api/history/coverage`, Coveragefinity
  panel): observation period, rail/bus coverage by route, per-date and per-hour
  coverage, collection gaps, backend-vs-service downtime distinction, scheduled
  / predicted / observed classification, confirmed cancellations, duplicate and
  inconsistency detection, incomplete service days, GTFS service-day
  attribution, freshness, sample sizes, and supported vs. unsupported metrics,
  with deterministic tests and a DATA_QUALITY.md findings document.
  Results: [DATA_QUALITY.md](DATA_QUALITY.md)
- **Phase 8.2 — Delay Reporting Dashboard** — observed and predicted delay
  statistics (`GET /api/history/delay`, DelayDashboard panel): median/p90/min/max
  and early-departure counts for observed delays (from `Arrival inferred`)
  and predicted delays (latest prediction per trip), distribution buckets,
  aggregations by line/direction/station/hour-of-day/day-of-week, final-trip
  analysis, configurable date ranges, data-quality warnings, and deterministic
  regression tests. The original phase shipped an empty bus placeholder; current bus archive reporting supersedes it.
  No missing observations are fabricated or treated as on-time.
- **Phase 8.3 — Cancellationfinity** — confirmed MARTA rail cancellation
  tracking (`GET /api/history/cancellations`, CancellationDashboard panel):
  explicitly confirmed cancellations only, deduplicated across repeated and
  renewed alerts; reinstatements; full-trip vs partial-trip classification;
  short-turn and final-trip detection; consecutive cancelled trips; rate only
  where coverage supports it; aggregations by route/direction/station/hour/day
  of week; coverage and data-quality sections; an initial empty bus placeholder (now superseded); simulated-record
  exclusion; backend-gap warnings; date-range filtering; deterministic tests.
  No missing observations are fabricated; backend downtime is not service
  downtime; no notifications; no paid dependencies.
- **Phase 8.4 — Promotionfinity** — historical Ultimate Promotion analysis
  (`GET /api/history/promotions`, PromotionDashboard panel): confirmed Ultimate
  Promotions on final scheduled departures caused by service disruptions,
  reusing watchfinity.ts Ultimate Promotion logic; original vs revised final
  departures; chained promotions; service window reduction (avg/median/max);
  promotion levels (route/station/destination/journey); retroactive Death Gates
  with reinstatements; cascading transfer failures; Death Gate reversals;
  deduplication; historical vs real-time distinction; rail and bus support;
  short-turn and partial cancellation handling; configurable date ranges;
  observation coverage and sample sizes; data-quality warnings (simulated
  records, backend gaps, missing service days, no-promotion-data); deterministic
  regression tests. No missing predictions trigger promotions; expired alerts
  do not imply restoration; backend downtime is not Cosmic Silence; no
  fabricated outcomes; no claiming passengers stranded without evidence;
  excludes simulated records; preserves GTFS schedule attribution; reuses
  feasibility logic; preserves storage limits; no paid dependencies; no
  notifications.
- **Phase 8.5 — Predictionfinity** — historical MARTA departure prediction
  accuracy, stability, and reliability analysis (`GET /api/history/predictions`,
  PredictionDashboard panel): prediction accuracy at 1/3/5/10/15/30 min forecast
  horizons (MAE, median AE, RMSE, P90, bias, sample size); stability analysis
  (sudden countdown changes, countdown resets, frozen predictions, disappearing
  and reappearing predictions, oscillations, persistence beyond target);
  integration with Cancellationfinity (predictions persisting after confirmed
  cancellations, countdown resets after cancellation, reinstatement predictions,
  deduplicated cancellation alerts); integration with LastTrainfinity/Promotionfinity
  (original final departures, promoted ultimate departures, final viable journey
  predictions, instability near Death Gates, predictions for cancelled ultimate
  trips, prediction changes affecting final connections); observation coverage
  reporting; filtering by date range, rail/bus, route, direction, station, time
  of day, forecast horizon, final trips only; data-quality warnings (simulated
  records, backend gaps, missing service days, no-verified-observations,
  no-prediction-data, no-bus-prediction-data); deterministic regression tests
  (25 scenarios). Signed error = predicted − observed. No missing observations
  fabricated; no notifications; no paid dependencies.
- **Phase 8.6 — Reliabilityfinity** — historical transit connection reliability,
  transfer feasibility, and end-to-end journey vulnerability analysis
  (`GET /api/history/reliability`, ReliabilityDashboard panel): transfer analysis
  for rail-to-rail, rail-to-bus, bus-to-rail, and bus-to-bus connections using
  trip identifiers, route identifiers, transfer stations, direction, GTFS service
  day, scheduled/predicted/observed times, and walking/boarding buffers;
  transfer margin calculation (connecting departure − incoming arrival − required
  transfer time − boarding buffer) for scheduled, predicted, and observed bases;
  historical reliability metrics (observed feasible/infeasible connection rates,
  median/P10 transfer margins, cancellation-related and delay-related connection
  failures, final-connection vulnerability, sample sizes, evidence quality);
  final journey reliability integrating LastTrainfinity, Cancellationfinity,
  Promotionfinity, and Predictionfinity (final scheduled connections, promoted
  ultimate connections, final viable journeys, chained Ultimate Promotions,
  retroactive Death Gates, cascading transfer failures, confirmed reinstatements,
  Death Gate reversals, service window reductions); cascading Strandfinity
  identification (incoming delay/cancellation → connecting infeasibility → no
  later feasible connection → no alternative journey); historical rescue analysis
  (alternative journeys, transfer stations, routes, additional travel/walk time,
  remaining departure opportunities, rescue margins); historical filtering by
  date range, origin, destination, transfer station, incoming/connecting routes,
  transit mode, time of day, day of week, final connections only, evidence quality;
  responsive dashboard with connection feasibility, transfer margins, vulnerability
  by location, delay/cancellation failures, cascading failures, rescue
  opportunities, service window reductions, timelines, sample sizes, coverage,
  evidence quality warnings; risk classification (comfortable/narrow/critical/
  infeasible/unknown) with configurable thresholds; backend aggregation
  reusing existing indexes; 30 deterministic regression tests covering all
  transfer types, margins, failures, promotions, cascading, rescues, and
  edge cases. No fabricated observations; predictions never treated as verified;
  missing observations never treated as success/failure; backend downtime not
  Cosmic Silence; no passenger stranding claimed without evidence; historical
  feasibility not presented as journey completion; no unsupported probabilities;
  insufficient samples not hidden; simulated data excluded; retention policies
  preserved; live feasibility logic preserved; safety buffers preserved; no
  paid dependencies; no cloud; no notifications.

- **Phase 8.7 — Intelligence Dashboard** — initial lazy report consolidation; current guide: [INTELLIGENCE_DASHBOARD.md](INTELLIGENCE_DASHBOARD.md).
- **Phase 8.8 — Trendfinity** — bounded retained-history comparisons and recurring-pattern analysis.
- **Phase 8.9 — Intelligencefinity** — earlier stabilization checkpoint, superseded by the current [status](INTELLIGENCEFINITY.md).
- **Phase 9.1 — YOUR WAY BACK** — unified rail/bus/walking return evaluation and supported earlier-departure alternatives.
- **Phase 9.1.1 — Consolidation and stabilization** — retired duplicate panels, corrected journey integration and simplified shared code. See [CONSOLIDATION_REPORT.md](CONSOLIDATION_REPORT.md).
- **Phase 9.3.1 — Unified Transit Intelligence** — nine existing analytics/history sections in one dashboard, shared supported filters, request identity and export parity. [Report](PHASE_9_3_1.md).
- **Phase 9.3.2 — Intelligence Hardening** — filter compatibility/races, pagination, activity cleanup, diagnostics cadence, keyboard/mobile layout and mode-aware evidence labels. Validated with 349 source tests, 14 browser checks, lint, TypeScript, web/mobile builds and benchmark/retained-data profiling. [Report and limitations](PHASE_9_3_2.md).

The Phase 8 entries above describe their delivery checkpoints, not a promise that every builder/test fixture has corresponding production evidence today. Bus archive reports now supersede the early empty-bus placeholders. Production historical reliability remains mode-specific; a four-value transfer-mode enum does not establish mixed-mode evidence support.

## Outstanding

- Phase 9.3.3 scope/readiness is conditional: cold retained queries can exceed existing budgets, the measured rail cohort lacked observed connection outcomes, and legacy bus reliability fields need a mode-aware adapter. No automatic historical confidence or journey-ranking integration has been added.
- Combined historical Rail + Bus aggregation is unsupported. Multi-agency expansion remains a proposal in [PHASE_9_READINESS.md](PHASE_9_READINESS.md), separate from completed Phase 9 MARTA work.
- Complete live warm-load/queue and screen-reader validation; browser replay and read-only snapshot measurements do not establish these results.
- Execute the physical Android checklist in [BENCHMARKS.md](BENCHMARKS.md) and record device cold-start, frame/GPS/background/recovery/soak/rollover results.
- Profile journey evidence/planning on a low-end phone; existing desktop benchmark numbers remain proxies, not device guarantees.
