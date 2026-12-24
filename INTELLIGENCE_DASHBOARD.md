# Trainfinity Intelligence Dashboard

Phase 8.7 consolidates existing intelligence capabilities (Coverage, Delay, Cancellation, Promotion, Prediction, Reliability) into a single collapsible "Intelligence Dashboard" section in the main app sheet. Each subsection loads independently via React.lazy + Suspense, so a failure in one does not make the whole dashboard unusable.

## Architecture
- Component: src/IntelligenceDashboard.tsx
- Reuses existing dashboards; no new business logic or scoring.
- Navigation: details section in App.tsx sheet (data-panel="more").

## Data provenance
All metrics come from existing backend endpoints (/api/history/*). No fabrication.

## Limitations
- No new forecasting or trend analysis (Phase 8.8 untouched).
- Backend-only intelligence surfaces already exposed remain reused.
EOF