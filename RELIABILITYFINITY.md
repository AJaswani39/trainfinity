# Reliabilityfinity — Historical Transit Connection Reliability Analysis

Current through Phase 9.3.2 (2026-12-29). [Mode-aware field catalog and retained evidence](PHASE_9_3_2.md#reliability-fields-and-future-journey-specific-use) is the current contract reference. Historical builder scenarios below do not establish that all transfer modes have collected production evidence.

## Overview

Reliabilityfinity evaluates the historical reliability of transit connections, transfer feasibility, and end-to-end journey vulnerability using the retained history database. It provides a comprehensive dashboard (`GET /api/history/reliability`, **Connection reliability** section of the Intelligence Dashboard) for analyzing how reliably passengers could make connections across the MARTA rail and bus network, integrating data from all previous Intelligencefinity phases.

**Endpoint:** `GET /api/history/reliability`
**Panel:** More → Intelligence Dashboard → Connection reliability
**Data source:** Rail history (`.trainfinity/history.sqlite`) and the separate matched-update bus archive (`.bus.sqlite` suffix)

## Features

### 1. Transfer Analysis

The shared types and deterministic builder fixtures represent four transfer types. The production rail reader reconstructs its rail cohort; Bus mode derives bus-to-bus connections. Mixed-mode historical collection/aggregation is not established by these enum values:

| Transfer Type | Description |
|---------------|-------------|
| Rail-to-rail | Connecting rail lines at shared stations (Five Points, Peachtree Center, etc.) |
| Rail-to-bus | Rail arrival connecting to bus departure at same station/stop |
| Bus-to-rail | Bus arrival connecting to rail departure |
| Bus-to-bus | Connecting bus routes at shared stops |

Connections are associated using:
- Trip identifiers
- Route identifiers
- Transfer stations or stops
- Direction
- GTFS service day
- Scheduled arrival and departure times
- Predicted arrival and departure times
- Verified observed times (from `Arrival inferred` events)
- Applicable walking and boarding buffers

**Critical distinction:** Scheduled, predicted, and observed transfer feasibility are kept separate. A feasible transfer does not imply a passenger actually completed it.

### 2. Transfer Margin Calculation

Transfer margin = connecting departure time − incoming arrival time − required transfer time − boarding buffer.

- **Required transfer time:** 3 minutes (configurable, represents physical walking)
- **Boarding buffer:** 2 minutes (configurable safety buffer)
- **Total buffer:** 5 minutes

Analyzed for three bases:
- **Scheduled margins** — from GTFS timetable
- **Predicted margins** — from MARTA real-time predictions
- **Observed margins** — from verified `Arrival inferred` events

Statistics computed:
- Median transfer margin
- P10 (10th percentile) transfer margin
- P25 transfer margin
- Min/max margins
- Negative margin count and percentage
- Distribution buckets (< −10 min through > 30 min)

### 3. Historical Reliability Metrics

For the Rail historical-reliability object, where observed evidence exists (see the Bus distinction immediately below):

| Metric | Definition |
|--------|------------|
| Observed feasible connection rate | Connections with observed margin ≥ 0 / total observed connections |
| Observed infeasible connection rate | Connections with observed margin < 0 / total observed connections |
| Median transfer margin | Median observed margin (ms) |
| P10 transfer margin | 10th percentile observed margin (ms) |
| Cancellation-related failures | Connections where confirmed cancellation caused infeasibility |
| Delay-related failures | Connections where predicted delay caused infeasibility |
| Final-connection vulnerability | Final scheduled connections that became infeasible |
| Sample size | Total connections with verified observations |
| Observation coverage | Observed connections / total reconstructed connections |
| Evidence quality | **Insufficient** (<10), **Sparse** (10–29), **Sufficient** (≥30) |

**Denominators are explicit.** Incomplete observations are never treated as successful or failed connections. Rates are null with zero observed samples. Nonzero sparse/insufficient samples can still yield rates accompanied by evidence-quality warnings; the count thresholds are not calibrated confidence. Predicted feasibility is kept strictly separate from observed feasibility.

### Mode-dependent legacy fields

In Bus mode, the same `historicalReliability` shape uses modeled connection counts, prediction-based median/P10 margins and service-day coverage. Observed feasibility counts remain zero and rates null. A `sufficient` modeled sample label is not sufficient observed evidence. The current UI names these bases explicitly. Never pass the bare bus object to a journey evaluator as observed reliability; retain `scope.mode`, freshness, warnings and metric support. No automatic historical adapter currently supplies `useReturnJourney`.

### 4. Final Journey Reliability

Integrates all previous Intelligencefinity phases:

| Integration | Analysis |
|-------------|----------|
| LastTrainfinity | Final scheduled connections per line/direction/destination/station |
| Cancellationfinity | Confirmed cancellations affecting final trips |
| Promotionfinity | Ultimate Promotions, chained promotions, retroactive Death Gates, Death Gate reversals |
| Predictionfinity | Predictions for final/promoted trips, instability near Death Gates |

Analyzes:
- Final scheduled connections
- Promoted ultimate connections (Ultimate Promotion)
- Final viable journeys (including transfers)
- Chained Ultimate Promotions
- Retroactive Death Gates with confirmed reinstatements
- Cascading transfer failures
- Confirmed reinstatements
- Death Gate reversals
- Service window reductions (average/median/max minutes)

**Key distinction preserved:**
- A train being available
- A destination being reachable
- A complete multimodal journey being feasible

A final train remaining available does not necessarily mean the destination is reachable.

### 5. Cascading Strandfinity

Identifies historical situations where a journey may have failed:

1. An incoming service is delayed or cancelled.
2. A connecting service becomes infeasible (margin < 0).
3. No later feasible connection exists at that transfer point.
4. No supported alternative journey remains.

Classified as **potential historical journey failures** only when necessary evidence exists. Distinguishes:
- **Scheduled vulnerability** — infeasible even on schedule
- **Predicted journey failure** — predicted margin < 0
- **Observed connection infeasibility** — verified margin < 0
- **Confirmed service cancellation** — explicit cancellation alert
- **Unknown journey outcome** — insufficient evidence to determine

**Never claims actual passenger stranding** without explicit evidence.

### 6. Historical Rescue Analysis

Where evidence permits, reconstructs rescue opportunities:

- Availability of alternative journeys
- Alternative transfer stations
- Alternative rail or bus routes
- Additional travel time required
- Additional walking requirements
- Remaining departure opportunities after failure
- Historical rescue margins

Reuses existing Rescuefinity logic. Distinguishes:
- Alternatives reconstructed from historical data
- Alternatives actually identified in real time

**Does not use current schedules** to reconstruct historical journeys unless applicability to that historical service day is established.

### 7. Historical Filtering

Supported filters:

| Parameter | Type | Description |
|-----------|------|-------------|
| `from`, `to` | `YYYY-MM-DD` | Date range (GTFS service day) |
| `line` | string | Rail line code or bus route |
| `direction` | `N`\|`S`\|`E`\|`W` | Rail direction; unavailable for bus reliability |
| `station` | string | Rail station key or bus stop ID |
| `destination` | string | Rail destination; unavailable for bus reliability |
| `transferStation` | string | Specific transfer station |
| `incomingRoute` | string | Incoming route filter |
| `connectingRoute` | string | Connecting route filter |
| `transferMode` | string | `rail-to-rail`\|`rail-to-bus`\|`bus-to-rail`\|`bus-to-bus` |
| `timeOfDay` | `0-23` | Hour of day (Atlanta) |
| `dayOfWeek` | string | Day of week name |
| `finalConnectionsOnly` | boolean | Final connections only |
| `evidenceQuality` | string | `all`\|`scheduled`\|`predicted`\|`observed` |
| `mode` | `rail`\|`bus` | Transit mode |

Unsupported combined mode and invalid dates are rejected. A requested transfer mode does not create missing source evidence; inspect warnings and metric support. Shared dates/hour and local transfer/evidence controls are described in the [dashboard guide](INTELLIGENCE_DASHBOARD.md).

### 8. Reliabilityfinity Dashboard

Responsive dashboard consistent with existing trainFinity analytics. Displays:

- **Summary metrics** — total connections, feasibility counts, margins, failure counts, coverage
- **Risk classification** — comfortable/narrow/critical/infeasible/unknown counts
- **Transfer margin distribution** — scheduled/predicted/observed buckets
- **By transfer station** — vulnerability hotspots
- **By incoming/connecting route** — route-level reliability
- **By transfer mode** — rail-to-rail, rail-to-bus, bus-to-rail, bus-to-bus
- **By hour/day of week** — temporal patterns
- **Cascading strand events** — potential journey failures
- **Historical rescues** — alternative journey reconstructions
- **Service window reductions** — from Ultimate Promotions
- **Metric support matrix** — explicit supported/unsupported status
- **Data quality warnings** — simulated records, backend gaps, missing days, evidence quality

**Clearly labels:**
- Scheduled feasibility
- Predicted feasibility
- Observed feasibility
- Insufficient evidence

Provides loading, empty, unavailable, and error states. Reuses existing charting and UI components.

### 9. Historical Risk Classification

Descriptive classifications based on transfer margin:

| Classification | Threshold | Meaning |
|----------------|-----------|---------|
| Comfortable | ≥ 10 min | Ample transfer time |
| Narrow | 2 min ≤ margin < 10 min | Tight margin |
| Critical | 0 ≤ margin < 2 min | Very small nonnegative margin |
| Infeasible | < 0 min | Cannot make connection |
| Unknown | No usable margin | No scheduled/predicted/observed margin |

**These are code constants, not a confidence model or a dashboard configuration control.** `classifyRisk` uses the observed margin when available, otherwise predicted, otherwise scheduled. See `RISK_THRESHOLDS` in `server/history/reliability.ts`.

**Constraints:**
- Historical classifications never override live journey feasibility
- Historical observations never converted to unsupported individual journey probabilities
- Does not automatically modify Journey Watch, Death Gate thresholds, or transfer safety buffers

### 10. Backend Performance and API contract

The endpoint preserves existing read workers, indexes, cache/coalescing and queue/deadline budgets. Responses are assembled on demand; server report caches have a 60-second TTL. Frontend active reports refresh at most once a minute with backoff and scope coalescing. Retained ranges can be expensive; no universal sub-50-ms latency or absence of combinatorial work is guaranteed.

The authoritative `ReliabilityReport`, `HistoricalReliability` and cohort types are in [shared/history.ts](shared/history.ts). Responses carry generated/collected timestamps, schema/scope/service range, summary and grouped margins/feasibility, mode-dependent historical fields, reconstructed events/rescues/reductions, distributions, warnings, metric support and coverage. See [the current field catalog](PHASE_9_3_2.md#reliability-fields-and-future-journey-specific-use) for denominator and evidence differences.

## Related Files

- `server/history/reliability.ts` — Core analytics logic
- `server/history/database.ts` — `HistoryDatabase.reliabilityReport()` method
- `server/history/routes.ts` — `GET /api/history/reliability` endpoint
- `server/history/worker.ts` — Worker command handler
- `server/history/reliability.test.ts` — deterministic reliability regressions; bus archive cases also run in `server/bus.test.ts`
- `src/history/ReliabilityDashboard.tsx` — React dashboard component
- `shared/history.ts` — TypeScript types (`ReliabilityReport`, `ReliabilityScope`, etc.)

## Running Tests

```bash
# Run all history tests including Reliabilityfinity
npm run test:history

# Run only reliability tests
node --import tsx --test server/history/reliability.test.ts
```

## Implementation Notes

### Transfer Attribution Methodology

Transfers are reconstructed by:
1. Finding all scheduled stops at each station for each service day
2. Grouping by line/direction/destination/service date
3. Pairing incoming trips with later departing connecting trips at the same station
4. Excluding same-line/same-direction/same-destination pairs (not transfers)
5. Applying 3 min required transfer + 2 min boarding buffer
6. Enriching with promotion/cancellation data from Promotionfinity

### Reliability Denominators

All rates use explicit denominators:
- **Scheduled feasibility rate** = feasible scheduled / total scheduled connections
- **Predicted feasibility rate** = feasible predicted / total predicted connections (where predictions exist)
- **Observed feasibility rate** = feasible observed / total observed connections (where observations exist)
- **Cancellation failure rate** = cancellation failures / total final connections
- **Observation coverage** = observed connections / total reconstructed connections

### Historical Evidence Requirements

| Metric | Minimum Evidence |
|--------|------------------|
| Scheduled feasibility | GTFS schedule data |
| Predicted feasibility | MARTA prediction events |
| Observed feasibility | `Arrival inferred` events (both incoming and connecting) |
| Cancellation failures | Confirmed cancellation alerts |
| Cascading failures | Confirmed cancellations on both legs |
| Rescue alternatives | Alternative scheduled departures after failure |
| Service window reductions | Confirmed Ultimate Promotions |

### Risk Classification Thresholds

See the classification table above and `classifyRisk` for the exact intervals. Zero-to-two-minute margins are critical; two-to-ten-minute margins are narrow; ten minutes or more is comfortable; negative margins are infeasible; null is unknown. This remains descriptive, not a probability of completing a journey.

### Cascading Failure Methodology

A cascading failure is recorded when:
1. A final trip on line A is cancelled (confirmed via alert)
2. This causes a transfer at station X to become infeasible
3. A final trip on line B at station X is also cancelled
4. No later feasible connection exists on line B
5. No alternative journey is supported by historical data

### Historical Rescue Reconstruction

Rescues are reconstructed by:
1. Identifying observed infeasible connections
2. Searching for alternative departures at the same station after the failed connection
3. Filtering to different routes (different line/route code)
4. Calculating additional travel time, walk time, remaining opportunities
5. Computing rescue margin (alternative departure − incoming arrival − buffer)

**Bounded search:** Only considers alternatives within the same service day.

### Performance Considerations

[Phase 9.3.2](PHASE_9_3_2.md#retained-historical-database-measurements) measured the cold read-only rail reliability report at about 10.1 seconds on its retained snapshot, while other cold reports were slower. These are separate from small deterministic fixture timings and are not production HTTP latency guarantees. Worker isolation, cache/coalescing and bounded queues remain important; filters alone do not guarantee inexpensive reconstruction.

### Known Limitations

1. **Bus observations remain inferred** — bus positions and trip updates are collected, but no confirmed bus arrival/departure times are available
2. **Observed margins sparse** — `Arrival inferred` events only available when train position is within 80m of station at prediction time
3. **No confirmed arrival/departure times** — MARTA provides only predictions; observed margins are inferred, not confirmed
4. **Transfer times estimated** — 3 min required transfer + 2 min buffer are configurable defaults, not measured per station
5. **Historical reconstruction only** — connections rebuilt from schedule, not from actual passenger journeys
6. **No real-time validation** — historical feasibility does not imply actual passenger completion
7. **Single-day scope** — rescues and alternatives only searched within same service day
8. **Prediction data limited** — predicted margins only available where MARTA provided predictions for both legs

## Test Coverage

The original Phase 8.6 fixture coverage included the following scenarios (not claims of production evidence availability). Current validation runs `npm run test:history`, `npm run test:bus` and `npm run test:intelligence`; the combined Phase 9.3.2 source run passed 349 tests:

1. Successful scheduled rail transfer
2. Successful scheduled bus transfer
3. Rail-to-bus connection
4. Bus-to-rail connection
5. Negative transfer margin
6. Insufficient walking time
7. Incoming service delay (via promotion)
8. Connecting service delay (via promotion)
9. Connecting service cancellation
10. Incoming service cancellation
11. Final connection cancellation
12. Chained Ultimate Promotion
13. Retroactive Death Gate
14. Cascading transfer infeasibility
15. Confirmed reinstatement
16. Death Gate reversal
17. Available alternative journey
18. No supported alternative journey
19. Midnight service-day rollover (via service date handling)
20. Short-turn rail service (via promotion shortTurn flag)
21. Partial-trip cancellation (via promotion partial classification)
22. Missing verified observations (observedFeasible = null)
23. Backend collection gaps (openFeedGaps warning)
24. Insufficient historical samples (evidence quality classification)
25. Ambiguous trip identifiers (handled via station/line/direction/destination keys)
26. Historical schedule changes (GTFS service day attribution)
27. Duplicate historical observations (deduplicated at collection)
28. Simulated data exclusion (simulatedRecords warning)
29. Historical date filtering (from/to parameters)
30. Bounded alternative journey reconstruction (same service day only)

All tests use deterministic fixtures, no live MARTA API polling, no production database contamination.

## Constraints & Guarantees

- **No fabricated data:** Missing observations never fabricated; missing predictions never treated as cancellations; no outcomes invented.
- **Predictions ≠ observations:** MARTA predictions are never treated as confirmed departures.
- **Missing ≠ failed:** Missing observations are never treated as successful or failed transfers.
- **Backend ≠ service:** Backend/collection downtime reported as gaps, never as service downtime or Cosmic Silence.
- **No stranding claims:** No passenger stranding claimed without explicit evidence.
- **Historical ≠ live:** Historical feasibility never overrides live journey feasibility.
- **No probability conversion:** Historical observations never converted to unsupported individual journey probabilities.
- **Buffer preservation:** Does not modify Journey Watch, Death Gate thresholds, or transfer safety buffers.
- **Simulation exclusion:** Simulated records rejected at database boundary (`source === 'Simulation'`).
- **Retention preserved:** Analysis reads from retained history only; no writes.
- **Deterministic:** All aggregations use fixed algorithms (median from sorted arrays, percentile from sorted arrays).
- **No paid dependencies, cloud infrastructure, or notifications.**