# Predictionfinity — Historical MARTA Departure Prediction Analysis

## Overview

Predictionfinity evaluates the accuracy, stability, and reliability of historical MARTA rail and bus departure predictions using the retained history database. It provides a comprehensive dashboard (`GET /api/history/predictions`, **Predictionfinity** panel) for analyzing how well MARTA's real-time predictions match actual outcomes, how stable predictions are over time, and how predictions behave during service disruptions.

**Endpoint:** `GET /api/history/predictions`
**Panel:** More → Predictionfinity
**Data source:** Retained SQLite history (`.trainfinity/history.sqlite`)

## Features

### 1. Prediction Accuracy at Forecast Horizons

Accuracy is computed at six standard forecast horizons: **1, 3, 5, 10, 15, 30 minutes** before the predicted target time.

For each horizon:
- **Sample size** — unique trip-stop-events with a prediction in the horizon window and a matching verified observation (`Arrival inferred`)
- **MAE** — Mean Absolute Error (seconds): `|predicted − observed|`
- **Median AE** — Median Absolute Error (seconds)
- **RMSE** — Root Mean Squared Error (seconds)
- **P90 AE** — 90th percentile of absolute error (seconds)
- **Bias** — Mean signed error (seconds): `predicted − observed`; positive = late predictions

**Matching rules:**
- One representative prediction per trip-stop-event per horizon (latest prediction snapshot retained)
- Predictions matched to verified observations by `departureId` when available; otherwise by line/direction/destination/station/serviceDate/targetAt
- Forecast horizon window: prediction timestamp `at` must satisfy `targetAt - horizonMs ≤ at < targetAt`

**Aggregations:** Overall, by route, station, direction, hour of day, day of week.

### 2. Prediction Stability Analysis

All predictions (not only those with verified observations) are analyzed for stability anomalies:

| Anomaly | Definition |
|---------|------------|
| Sudden changes | Target timestamp shift >60 s exceeding 2× elapsed time |
| Countdown resets | Target shift >120 s forward |
| Frozen predictions | Target unchanged for >5 min while polling continues |
| Disappearing predictions | Gap >3 min after last prediction before target |
| Reappearing predictions | Prediction returns within 30 min after disappearing |
| Oscillations | 3+ direction reversals of target timestamp |
| Persistence beyond target | Prediction continues >60 s past target time |

**Aggregations:** By route, by station.

### 3. Cancellation Integration (with Cancellationfinity)

Correlates predictions with explicitly confirmed cancellations:

- **Confirmed cancellations with predictions** — cancellation calls that had active predictions
- **Predictions persisting after cancellation** — predictions continuing after the cancellation announcement
- **Countdown resets after cancellation** — sudden forward shifts coinciding with cancellation
- **Predictions reappearing for cancelled trips** — predictions that reappear after disappearing post-cancellation
- **Reinstatement predictions** — predictions appearing after confirmed reinstatement evidence
- **Mean/median persistence** — time from cancellation to last prediction for the same trip-stop-event

**Deduplication:** Repeated and renewed cancellation alerts for the same call are collapsed; expired alerts without reinstatement evidence are not counted as reinstatements.

### 4. Final-Trip Integration (with LastTrainfinity / Promotionfinity)

- **Original final departures** — final scheduled departures per line/direction/destination/station/service day
- **Promoted ultimate departures** — earlier trips becoming the final departure after a later final trip is cancelled (Ultimate Promotion)
- **Final viable journey predictions** — predictions associated with final or promoted trips
- **Instability near Death Gates** — prediction instability when a final trip is promoted
- **Predictions persisting for cancelled ultimate trips** — predictions that continue after the ultimate trip is confirmed cancelled
- **Prediction changes affecting final connections** — prediction shifts that would affect a connecting transfer

**Death Gate** = promotion of a final scheduled departure due to confirmed cancellation. Distinction preserved between scheduled, predicted, observed, and confirmed cancelled events.

### 5. Observation Coverage

- Total service days in range
- Days with predictions
- Days with verified observations
- Prediction sample size
- Verified observation sample size
- Verified observation completeness ratio
- Service date range

### 6. Filtering

| Parameter | Type | Description |
|-----------|------|-------------|
| `from` | `YYYY-MM-DD` | Start of date range (GTFS service day) |
| `to` | `YYYY-MM-DD` | End of date range (GTFS service day) |
| `mode` | `rail` \| `bus` | Transit mode (default: rail) |
| `line` | string | Rail line code (GOLD, RED, BLUE, GREEN) or bus route |
| `direction` | `N` \| `S` \| `E` \| `W` | Direction |
| `station` | string | Station name (normalized to station key) |
| `finalTripsOnly` | boolean | Analyze only final trips (default: false) |

### 7. Data Quality Warnings

| Code | Severity | Description |
|------|----------|-------------|
| `simulated-records` | error | Simulated records found in database; excluded from analytics |
| `ongoing-backend-gap` | warning | N monitoring/backend gaps ongoing; recent prediction coverage may be incomplete |
| `service-days-missing` | warning | N service days in range lack scheduled departures; prediction analysis may be incomplete |
| `no-prediction-data` | info | No predictions match the selected range and filters |
| `no-verified-observations` | warning | No verified observations available; accuracy metrics unavailable |
| `no-bus-prediction-data` | info | No bus prediction data available; bus schedule and position history not collected |

### 8. Metric Support Matrix

| Metric | Supported | Basis | Limitation |
|--------|-----------|-------|------------|
| Prediction accuracy at horizons | Yes (if verified obs) | Verified observations matched to predictions | Requires `Arrival inferred` events |
| Prediction stability | Yes (if predictions) | All predictions | No verified observations needed |
| Cancellation prediction anomalies | Yes (if cancellations) | Confirmed cancellations with predictions | Requires explicit cancellation alerts |
| Final-trip prediction analysis | Yes (if final trips) | Scheduled final trips + predictions | Requires schedule data |

## Constraints & Guarantees

- **No fabricated data:** Missing observations are never fabricated; missing predictions are never treated as cancellations; no outcomes are invented.
- **Signed error convention:** `signed error = predicted − observed` (positive = prediction was later than actual).
- **Simulation exclusion:** Simulated records are rejected at the database boundary (`source === 'Simulation'`).
- **Backend ≠ service:** Backend/collection downtime is reported as gaps, never interpreted as service downtime or Cosmic Silence.
- **No notifications, no paid dependencies, no cloud infrastructure.**
- **Storage retention preserved:** Analysis reads from retained history only; no writes.
- **Deterministic:** All aggregations use fixed algorithms (median from sorted arrays, percentile90 from sorted arrays, RMSE from sum of squares).

## API Response Structure

```typescript
interface PredictionReport {
  generatedAt: number
  schemaVersion: number
  scope: PredictionScope
  serviceRange: { from: string | null; to: string | null; days: number }
  summary: {
    totalPredictionsAnalyzed: number
    totalTripStopEvents: number
    accuracyAvailable: boolean
    stabilityAvailable: boolean
    cancellationIntegrationAvailable: boolean
    finalTripIntegrationAvailable: boolean
  }
  accuracyByHorizon: { label: string; horizons: Record<PredictionHorizon, PredictionAccuracyStats> }[]
  accuracyByRoute: PredictionAccuracyGroup[]
  accuracyByStation: PredictionAccuracyGroup[]
  accuracyByDirection: PredictionAccuracyGroup[]
  accuracyByHour: PredictionAccuracyGroup[]
  accuracyByDayOfWeek: PredictionAccuracyGroup[]
  stabilityByRoute: PredictionStabilityGroup[]
  stabilityByStation: PredictionStabilityGroup[]
  cancellationPredictions: CancellationPredictionStats
  finalTripPredictions: FinalTripPredictionStats
  observationCoverage: ObservationCoverage
  warnings: DataQualityWarning[]
  metricSupport: MetricSupport[]
}
```

## Related Files

- `server/history/predictions.ts` — Core analytics logic
- `server/history/database.ts` — `HistoryDatabase.predictionReport()` method
- `server/history/routes.ts` — `GET /api/history/predictions` endpoint
- `server/history/worker.ts` — Worker command handler
- `server/history/prediction.test.ts` — 25 deterministic regression tests
- `src/history/PredictionDashboard.tsx` — React dashboard component
- `shared/history.ts` — TypeScript types (`PredictionReport`, `PredictionScope`, etc.)

## Running Tests

```bash
# Run all history tests including Predictionfinity
npm run test:history

# Run only prediction tests
node --import tsx --test server/history/prediction.test.ts
```

## Implementation Notes

- **Horizon windows:** A prediction at time `t` with target `T` belongs to horizon `H` if `T - H_ms ≤ t < T`. A prediction can belong to multiple horizons.
- **Deduplication:** Within each horizon, duplicate snapshots for the same trip-stop-event are collapsed by keeping the latest prediction (`at` timestamp).
- **Attribution:** Trip-stop-event identity uses `departureId` when present; otherwise composite key of line/direction/destination/station/serviceDate/targetAt.
- **Service day:** GTFS service day uses 3:00 AM Atlanta cutoff (normalized via `normalizeServiceDate`).
- **Bus mode:** Returns empty report with `no-bus-prediction-data` warning; bus position/prediction history not yet collected.