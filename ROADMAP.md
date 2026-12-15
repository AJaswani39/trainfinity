# trainFinity roadmap

Phase history reconstructed from git history. Detail for the most recent phase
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

## Outstanding (from BENCHMARKS.md)

- Execute the physical Android checklist (cold start, frame times, GPS
  battery, background behavior, backend recovery, soak, rollover) on a real
  device and record measured device numbers alongside the desktop proxies.
- Profile `journeyEvidence`/`planJourneys` on a low-end phone; desktop cost
  was cut ~4.4× by the `stationKey` memo, grouped schedule matching, and the
  empty-prediction skip, but device numbers remain unmeasured.
