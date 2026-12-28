# Trainfinity Intelligence Dashboard

Phase 8.7 consolidates existing intelligence capabilities (Coverage, Delay, Cancellation, Promotion, Prediction, Reliability, Trend) into a single collapsible "Intelligence Dashboard" section in the main app sheet. Each subsection loads independently via React.lazy + Suspense with ErrorBoundary isolation, so a failure in one does not make the whole dashboard unusable.

## Architecture
- Component: src/history/IntelligenceDashboard.tsx
- Reuses existing dashboards; no new business logic or scoring.
- Navigation: details section in App.tsx sheet (data-panel="more").

## Data provenance
All metrics come from existing backend endpoints (/api/history/*). No fabrication.

## Limitations
- Backend-only intelligence surfaces already exposed remain reused.
- Collapsed sections do not mount their dashboards (no unnecessary historical requests).
EOF