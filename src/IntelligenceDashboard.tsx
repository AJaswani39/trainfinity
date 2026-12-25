import { lazy, Suspense } from 'react'

const CoverageDashboard = lazy(() => import('./CoverageDashboard.tsx'))
const DelayDashboard = lazy(() => import('./DelayDashboard.tsx'))
const CancellationDashboard = lazy(() => import('./CancellationDashboard.tsx'))
const PromotionDashboard = lazy(() => import('./PromotionDashboard.tsx').then(m => ({ default: m.default })))
const PredictionDashboard = lazy(() => import('./PredictionDashboard.tsx'))
const ReliabilityDashboard = lazy(() => import('./ReliabilityDashboard.tsx'))
const TrendfinityDashboard = lazy(() => import('./TrendDashboard.tsx'))

export default function IntelligenceDashboard() {
  return (
    <div className="intelligence-dashboard">
      <h2>Intelligence Dashboard</h2>
      <p className="panel-note">Consolidated transit intelligence. Each section loads independently; a failure in one does not affect others.</p>
      <details className="panel history-section" open>
        <summary>Network Overview — Coverage &amp; Data Quality</summary>
        <Suspense fallback={<p>Loading coverage…</p>}><CoverageDashboard /></Suspense>
      </details>
      <details className="panel history-section">
        <summary>Predictionfinity</summary>
        <Suspense fallback={<p>Loading predictions…</p>}><PredictionDashboard /></Suspense>
      </details>
      <details className="panel history-section">
        <summary>Reliabilityfinity</summary>
        <Suspense fallback={<p>Loading reliability…</p>}><ReliabilityDashboard /></Suspense>
      </details>
      <details className="panel history-section">
        <summary>Delayfinity</summary>
        <Suspense fallback={<p>Loading delays…</p>}><DelayDashboard /></Suspense>
      </details>
      <details className="panel history-section">
        <summary>Cancellationfinity</summary>
        <Suspense fallback={<p>Loading cancellations…</p>}><CancellationDashboard /></Suspense>
      </details>
      <details className="panel history-section">
        <summary>Promotionfinity</summary>
        <Suspense fallback={<p>Loading promotions…</p>}><PromotionDashboard /></Suspense>
      </details>
      <details className="panel history-section">
        <summary>Trendfinity</summary>
        <Suspense fallback={<p>Loading trends…</p>}><TrendfinityDashboard /></Suspense>
      </details>
    </div>
  )
}
