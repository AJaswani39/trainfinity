# Data Quality — Historical Data Integrity and Coverage (Phase 8.1)

This document records the findings of the Phase 8.1 historical data audit for trainFinity. It is grounded in the retained SQLite history (`.trainfinity/history.sqlite`) and the collection logic in `server/history/`. No records were fabricated, simulated, or inferred beyond what the database contains.

## Scope

- Audit available historical transit records.
- Observation coverage by date and hour.
- Coverage by rail line and bus route.
- Gaps in historical data collection.
- Backend downtime vs. service downtime.
- Scheduled, predicted, and observed events.
- Explicitly confirmed cancellations.
- Duplicate and inconsistent records.
- Incomplete service days.
- GTFS service-day attribution.
- Data freshness and observation timestamps.
- Sample sizes for future analytics.
- Supported vs. unsupported metrics.

The coverage report is served at `GET /api/history/coverage` and displayed by the **Coveragefinity** panel (More → Coveragefinity). It is computed read-only, preserves retention policies, introduces no cloud infrastructure, and implements no notifications.

## Audit findings (retained history database)

### Observation period and volume

| Measure | Value |
|---|---|
| First event | 2026-12-10 |
| Last event | 2026-12-14 |
| Service days with events | 5 (2026-12-10 … 2026-12-14) |
| Total recorded events | 1,047,728 |
| Departure records | 78,255 |
| Train position records | 82,413 |
| Train runs | 4,332 |
| Service alerts | 46 |
| Bus position records | 0 |

### Coverage by rail line

| Line | Runs | Events |
|---|---|---|
| GOLD | 1,367 | — |
| RED | 1,241 | — |
| BLUE | 1,014 | — |
| GREEN | 710 | — |

Four rail lines are covered. Rail positions and departures are retained per run.

### Coverage by bus route

No bus position history has been collected (`bus_positions` is empty). Bus route coverage is therefore empty, and any bus-related analytics (headway, frequency, on-time) are unsupported until bus position collection is retained.

### Collection gaps

101 gaps are recorded, split into two scopes:

- `feed` — monitoring/backend gaps. These are **backend downtime / collection interruptions**, not service downtime.
- `positions` — train position feed gaps.

Examples from the retained data:
- `MARTA refresh unavailable` — the upstream MARTA rail refresh failed (backend downtime).
- `Monitoring restarted` — collection resumed after an interruption.

### Confirmed cancellations

Zero explicitly confirmed cancellations are recorded. Per the constraints, absence of observations is **not** interpreted as a cancellation or as Cosmic Silence.

### Event classification

Events are distinguished by kind and certainty:

| Category | Kinds | Role |
|---|---|---|
| Scheduled | `Scheduled` | GTFS schedule events |
| Predicted | `Prediction received/updated/expired/withdrawn`, `Delay increased/decreased` | MARTA predictions |
| Observed | `Train last observed` | Observed monitor events |
| Inferred | `Arrival inferred` | Inferred, not confirmed |
| Alerts | `Alert observed/modified/withdrawn`, `Confirmed cancellation` | Alert lifecycle |

Predictions are **not** treated as confirmed departures; MARTA provides no confirmed arrival or departure times.

### Duplicates and inconsistencies

Exact-duplicate groups are tracked for train positions, bus positions, and alert events (keyed by `run_id/at/latitude/longitude`, `vehicle_id/observed_at`, and `alert_key` respectively). Foreign-key violations and the last integrity status are reported via Storagefinity's integrity check.

One data inconsistency was identified: **alert events store `service_date` in GTFS `YYYYMMDD` form**, while history events store it in `YYYY-MM-DD` form. The coverage report normalizes both before attributing service days; this should be unified in collection.

### GTFS service-day attribution

Records use a 3:00 AM Atlanta cutoff: trains after midnight are attributed to the preceding service day. The coverage report validates retained service dates against the bundled GTFS calendar (December 12, 2026 – April 16, 2027) and reports events falling outside it.

### Data freshness

- Newest event timestamp (`last`).
- Newest departure `last_seen`.
- Monitor `last_success` / `last_attempt` / `healthy`.
- Last alert sample per source.

### Sample sizes

Per-service-day event counts, position observations per train run, and departure records per rail line are available (min/median/max/count) for sizing future analytics.

## Supported vs. unsupported metrics

Supported by available data:
- Observation period, total observations, data freshness.
- Rail coverage by line, positions, runs, departures.
- Coverage by date and hour.
- GTFS service-day attribution (within the bundled calendar).
- Backend vs. collection downtime (via monitoring gaps).
- Sample sizes for analytics.
- Gap and duplicate tracking.

Not supported (or only partially):
- **Bus coverage by route** — no bus position history collected.
- **On-time performance by line** — scheduled times and predictions exist, but MARTA provides no confirmed arrival/departure times; computing reliability would conflate predictions with confirmed departures.
- **Service reliability / cancellations** — no confirmed cancellations recorded; missing observations are not interpreted as cancellations.
- **Service downtime** — cannot be determined from absence of observations; only backend/collection unavailability is reported.

## Constraints honored

- No missing historical records were fabricated.
- Missing observations are not interpreted as cancellations.
- Backend downtime is not interpreted as Cosmic Silence.
- Predictions are not treated as confirmed departures.
- No misleading reliability percentages are calculated.
- No simulated data is included (simulated records are rejected at the database boundary).
- No personal location history is collected or persisted.
- Existing storage retention policies are preserved.
- No cloud infrastructure is introduced.
- No notifications are implemented.

## Delay reporting (Phase 8.2)

Delay statistics are served at `GET /api/history/delay` and displayed by the **Delay Dashboard** panel. Observed delay is derived from `Arrival inferred` events (`target_at − scheduled_at`); MARTA provides no confirmed arrival or departure times, so observed delays are inferred rather than confirmed. Predicted delay is taken from the latest prediction event per departure (`Prediction received|updated|Delay increased|Delay decreased`), deduplicated per trip. Departures with a `Confirmed cancellation` are excluded, as are simulated records.

- Missing observations are treated as unknown (null), never as on-time.
- Cancellations are never counted as ordinary delays.
- Bus mode has no historical observations; it returns an empty report with a `no-bus-delay-data` warning.
- Incomplete date-range coverage is reported as a `service-days-missing` warning; sparse observed coverage as `observed-delays-sparse`.
- No delay values are fabricated; empty ranges return null medians/p90s and a `no-delay-data` warning.

Delay distributions use fixed buckets (< −5 min through > 60 min). Aggregations are computed by line, direction, station, hour of day, and day of week, plus final-trip (last departure per run) observed and predicted stats. Median and p90 are computed deterministically from sorted arrays.

## Cancellation reporting (Phase 8.3)

Confirmed MARTA rail cancellations are served at `GET /api/history/cancellations` and displayed by the **Cancellation Dashboard** panel. Only explicit, alert-confirmed cancellations count; missing observations are never interpreted as cancellations.

- Repeated and renewed alerts for the same call are deduplicated; renewed alerts do not inflate counts.
- Expired alerts without post-cancellation evidence are not reinstatements.
- Reinstatement evidence must occur after the cancellation (`at > cancellation.at`).
- Full-trip vs partial-trip classification, short-turn detection, final-trip detection, and consecutive-cancelled-trip sequences are computed from retained schedule/position/alert history.
- The cancellation rate is reported only when coverage supports it (scheduled departures > 0 and no missing service days); otherwise `rate` is `null` and `rateSupported` is `false`.
- Aggregations are grouped by route, direction, station, hour of day, and day of week.
- Bus mode returns an empty report (`no-bus-cancellation-data`); simulated records are reported as an error and excluded; ongoing backend gaps produce a warning.
- Date-range filtering normalizes GTFS `YYYYMMDD` service dates against ISO `YYYY-MM-DD` query bounds.

## Promotion analysis (Phase 8.4)

Historical Ultimate Promotions are served at `GET /api/history/promotions` and displayed by the **Promotion Dashboard** panel. Only confirmed Ultimate Promotions on final scheduled departures caused by service disruptions are counted; the logic reuses watchfinity.ts Ultimate Promotion feasibility logic exactly.

- Original final scheduled departures are identified from retained GTFS schedule; revised final departures are recorded after confirmed cancellations.
- Chained promotions (consecutive cancellations of the same final trip) are grouped into sequences with from/to timestamps.
- Service window reduction is computed per promotion (`revised − original`), reported as average, median, and maximum in minutes.
- Promotion levels are classified: **route** (final run for line/direction/destination), **station** (final at a specific station), **destination** (final reaching a destination), **journey** (last viable journey including transfers).
- **Retroactive Death Gates** are detected when a final trip is promoted then reinstated; reinstatements must occur after the original final departure time.
- **Cascading transfer failures** are detected when a promotion on one line causes a connecting transfer on another line at the same station to fail.
- **Death Gate reversals** are recorded when a retroactive Death Gate is reversed by a confirmed reinstatement, with the reversal timestamp preserved.
- Repeated promotion alerts for the same final trip are deduplicated; `duplicates` count is tracked but not double-counted.
- **Historical reconstruction** (`historicalReconstruction: true`) vs **real-time observation** (`observedInRealTime: true`) is distinguished by whether the promotion was confirmed >24 hours before report generation.
- Both rail and bus modes are supported; bus final trips use the same feasibility logic.
- Short-turn services (run continues after the promoted station) and partial cancellations are identified and classified.
- Configurable historical date ranges filter by GTFS service date (normalized from `YYYYMMDD` to `YYYY-MM-DD`).
- Observation coverage (total service days, days with promotions, sample size, completeness ratio) is reported.
- Data-quality warnings: `simulated-records` (error), `ongoing-backend-gap` (warning), `service-days-missing` (warning), `no-promotion-data` / `no-bus-promotion-data` (info), `no-confirmed-promotions` / `no-confirmed-bus-promotions` (info).
- Constraints honored: missing predictions do not trigger confirmed promotions; expired alerts do not imply service restoration; backend downtime is not Cosmic Silence; no fabricated historical outcomes; no claiming passengers stranded without evidence; simulated records are excluded at the database boundary; GTFS schedule attribution is preserved; feasibility logic is reused from watchfinity.ts; storage retention limits are preserved; no paid dependencies or cloud infrastructure; no notifications.

## Prediction analysis (Phase 8.5)

Historical MARTA departure prediction accuracy, stability, and reliability are served at `GET /api/history/predictions` and displayed by the **Predictionfinity** panel.

### Accuracy metrics

Per forecast horizon (1, 3, 5, 10, 15, 30 minutes), computed from verified observations (`Arrival inferred` events matched to predictions by departure ID or trip-stop-event identity):

- **Sample size** — number of unique trip-stop-events with a prediction in the horizon window and a matching verified observation.
- **MAE** — Mean Absolute Error (seconds), `|predicted − observed|`.
- **Median AE** — Median Absolute Error (seconds).
- **RMSE** — Root Mean Squared Error (seconds).
- **P90 AE** — 90th percentile of absolute error (seconds).
- **Bias** — Mean signed error (seconds), `predicted − observed`; positive = late predictions.

Duplicate polling snapshots are deduplicated per trip-stop-event per horizon by keeping the latest prediction. One representative prediction per trip-stop-event per horizon. Forecast horizon windows: prediction timestamp must be within the horizon window before the predicted target time.

Accuracy is reported overall and grouped by route, station, direction, hour of day, and day of week.

### Stability analysis

All predictions (not only those with verified observations) are analyzed for stability anomalies:

- **Sudden changes** — target timestamp shift >60 s exceeding 2× elapsed time.
- **Countdown resets** — target shift >120 s forward.
- **Frozen predictions** — target unchanged for >5 min while polling continues.
- **Disappearing predictions** — gap >3 min after last prediction before target.
- **Reappearing predictions** — prediction returns within 30 min after disappearing.
- **Oscillations** — 3+ direction reversals of target timestamp.
- **Persistence beyond target** — prediction continues >60 s past target time.

Stability is reported grouped by route and station.

### Cancellation integration

Correlates predictions with confirmed cancellations (from Cancellationfinity):

- **Confirmed cancellations with predictions** — cancellation calls that had active predictions.
- **Predictions persisting after cancellation** — predictions continuing after the cancellation announcement.
- **Countdown resets after cancellation** — sudden forward shifts coinciding with cancellation.
- **Predictions reappearing for cancelled trips** — predictions that reappear after disappearing post-cancellation.
- **Reinstatement predictions** — predictions appearing after confirmed reinstatement evidence.
- **Mean/median persistence** — time from cancellation to last prediction for the same trip-stop-event.

Repeated and renewed cancellation alerts are deduplicated; expired alerts without reinstatement evidence are not reinstatements. Polling intervals and collection gaps mean exact disappearance times are not claimed; only observation intervals are available.

### Final-trip integration (LastTrainfinity / Promotionfinity)

- **Original final departures** — final scheduled departures per line/direction/destination/station/service day.
- **Promoted ultimate departures** — earlier trips becoming the final departure after a later final trip is cancelled (Ultimate Promotion).
- **Final viable journey predictions** — predictions associated with final or promoted trips.
- **Instability near Death Gates** — prediction instability when a final trip is promoted.
- **Predictions persisting for cancelled ultimate trips** — predictions that continue after the ultimate trip is confirmed cancelled.
- **Prediction changes affecting final connections** — prediction shifts that would affect a connecting transfer.

Death Gate = promotion of a final scheduled departure due to confirmed cancellation. Distinction is preserved between scheduled, predicted, observed, and confirmed cancelled events.

### Observation coverage

- Total service days in range
- Days with predictions
- Days with verified observations
- Prediction sample size
- Verified observation sample size
- Verified observation completeness ratio
- Service date range

### Filtering

Supported filters: date range (`from`, `to`), mode (`rail`/`bus`), line/route, direction, station, `finalTripsOnly` (final trips only).

### Data-quality warnings

- `simulated-records` (error) — simulated records found in database, excluded from analytics.
- `ongoing-backend-gap` (warning) — N monitoring/backend gaps ongoing; recent prediction coverage may be incomplete.
- `service-days-missing` (warning) — N service days in range lack scheduled departures; prediction analysis may be incomplete.
- `no-prediction-data` (info) — no predictions match the selected range and filters.
- `no-verified-observations` (warning) — no verified observations available; accuracy metrics unavailable.
- `no-bus-prediction-data` (info) — no bus prediction data available; bus schedule and position history not collected.

### Constraints honored

- No missing observations fabricated; no missing predictions fabricated.
- Simulated records excluded at database boundary.
- Backend downtime is not service downtime.
- Signed error = predicted − observed.
- No notifications; no paid dependencies; no cloud infrastructure.
- Storage retention policies preserved.

## Tests

Deterministic tests live in `server/history/coverage.test.ts` (11 tests) covering hour bucketing, event classification, gap/backend-downtime distinction, incomplete-day detection, confirmed-cancellation handling, duplicate/integrity warnings, metric support, and end-to-end `HistoryDatabase.coverageReport()`; `server/history/delay.test.ts` (11 tests) covering observed vs. predicted delay separation, prediction deduplication, early departures, cancellation exclusion, missing-observation handling, final-trip analysis, configurable date ranges, line/direction/station/hour/day-of-week aggregation, empty-report behavior, and bus-mode unsupported handling; `server/history/cancellation.test.ts` (20 tests) covering cancellation parsing, full-trip/partial-trip classification, deduplication, reinstatements, rate support, aggregations, bus-mode empty reports, simulated-record exclusion, and backend-gap warnings; `server/history/promotion.test.ts` (18 tests) covering empty reports, final-trip cancellation promotion, consecutive cancellations, short-turn detection, retroactive Death Gates with reinstatements, cascading transfer failures, promotion level classification, service window reduction statistics, deduplication, configurable date ranges, route/direction/station/destination/hour/day-of-week aggregation, empty bus report, simulated-record error, backend-gap warning, missing-service-day warning, observation coverage, historical vs real-time distinction, and database integration; and `server/history/prediction.test.ts` (25 tests) covering perfect/early/late accuracy, multiple horizons, duplicate deduplication, stability patterns (normal, sudden reset, frozen, disappearing, reappearing), cancellation correlation (persistence, reinstatement, deduplication), final-trip integration (original final, promoted ultimate, Death Gates), midnight rollover, missing observations, backend gaps, insufficient samples, ambiguous identifiers, date filtering, arrival vs departure attribution, cancellation persistence, bus mode, simulated exclusion, and signed error convention. All history tests pass (`npm run test:history`), alongside `eslint`, `tsc -b`, and `npm run build`.
