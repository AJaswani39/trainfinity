# Intelligencefinity - implementation status

Updated 2026-12-29 through Phase 9.3.2. Phase 8.9 was an earlier stabilization checkpoint; its old test totals, empty-bus limitations and production-build blocker no longer describe this checkout.

## Current surfaces

| Capability | Endpoint | Current dashboard section |
| --- | --- | --- |
| Coverage | `/api/history/coverage` | Coverage |
| Predictions | `/api/history/predictions` | Prediction accuracy |
| Reliability | `/api/history/reliability` | Connection reliability |
| Delays | `/api/history/delay` | Delays |
| Cancellations | `/api/history/cancellations` | Service alerts (`KeenchhfinityDashboard`) |
| Promotions | `/api/history/promotions` | Final service changes |
| Trends | `/api/history/trends` | Trends |
| Events, statistics, storage, recorded paths | `/api/history`, `/stats`, `/storage`, `/path` under the history prefix | Archive |
| Alert incidents/revisions | `/api/history/alert-lifecycle`, `/timeline` under that prefix | Alert lifecycle |

All nine sections reuse the existing [Intelligence Dashboard](INTELLIGENCE_DASHBOARD.md). Trend pattern/promotion sub-endpoints remain available. Historical bus reports read retained positions, matched trip updates and schedules from the separate bus archive; absence of confirmed outcomes remains explicit.

## Current guarantees and limitations

- Shared filters are projected only to supported reports; combined historical aggregation is not available.
- Screen and report-export requests share validation and command construction. Empty/missing evidence is not fabricated.
- The writer, report and overview worker split, bounded queues, caches and retention remain in place.
- Scheduled, predicted, inferred/observed and confirmed evidence remain distinct. Bus reliability's legacy sample/margin fields need mode-aware interpretation.
- Historical feasibility does not establish passenger journey completion. No new forecasting, confidence scores, ranking or historical journey adapter was introduced.
- Cold retained SQL can exceed existing deadline/watchdog budgets; full live warm-load and device validation remain outstanding.

## Validation and phase history

[Phase 9.3.1](PHASE_9_3_1.md) records the nine-section consolidation and export correction. [Phase 9.3.2](PHASE_9_3_2.md) records filter/race/lifecycle/layout hardening, current field semantics, 349 passing source tests, 14 browser checks, clean lint/TypeScript, successful web/mobile builds, and benchmark/retained-data measurements. Older [Benchmarkfinity results](BENCHMARKS.md) remain dated measurements rather than current performance guarantees.

The historical multi-agency proposal in [PHASE_9_READINESS.md](PHASE_9_READINESS.md) remains unimplemented; it is separate from the completed Phase 9 return-planning and dashboard work. Phase 9.3.3 readiness is conditional on evidence suitability and retained-query performance, as documented in the hardening report.
