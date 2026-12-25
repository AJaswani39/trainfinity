import { lazy, Suspense, useEffect, useState } from 'react'
import ErrorBoundary from './ErrorBoundary.tsx'

const STORAGE_KEY = 'trainfinity:intelligence-dashboard:open-sections'

function loadOpenSections(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) return JSON.parse(raw) as Record<string, boolean>
  } catch (error) { console.error(error)
    // ignore
  }
  return { coverage: true }
}

const CoverageDashboard = lazy(() => import('./CoverageDashboard.tsx'))
const DelayDashboard = lazy(() => import('./DelayDashboard.tsx'))
const CancellationDashboard = lazy(() => import('./CancellationDashboard.tsx'))
const PromotionDashboard = lazy(() => import('./PromotionDashboard.tsx').then(m => ({ default: m.default })))
const PredictionDashboard = lazy(() => import('./PredictionDashboard.tsx'))
const ReliabilityDashboard = lazy(() => import('./ReliabilityDashboard.tsx'))
const TrendfinityDashboard = lazy(() => import('./TrendDashboard.tsx'))

function Section({ title, open, onToggle, children }: { title: string; open: boolean; onToggle: (open: boolean) => void; children: React.ReactNode }) {
  return (
    <details className="panel history-section" open={open} onToggle={event => onToggle(event.currentTarget.open)}>
      <summary>{title}</summary>
      {open && <ErrorBoundary>{children}</ErrorBoundary>}
    </details>
  )
}

export default function IntelligenceDashboard() {
  const [openSections, setOpenSections] = useState<Record<string, boolean>>(loadOpenSections)
  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(openSections)) } catch (error) { console.error(error) /* ignore */ }
  }, [openSections])
  const toggle = (key: string) => (open: boolean) =>
    setOpenSections(prev => ({ ...prev, [key]: open }))

  return (
    <div className="intelligence-dashboard">
      <h2>Intelligence Dashboard</h2>
      <p className="panel-note">Consolidated transit intelligence. Each section loads independently; a failure in one does not affect others.</p>
      <Section title="Network Overview — Coverage &amp; Data Quality" open={!!openSections.coverage} onToggle={toggle('coverage')}>
        <Suspense fallback={<p>Loading coverage…</p>}><CoverageDashboard /></Suspense>
      </Section>
      <Section title="Predictionfinity" open={!!openSections.prediction} onToggle={toggle('prediction')}>
        <Suspense fallback={<p>Loading predictions…</p>}><PredictionDashboard /></Suspense>
      </Section>
      <Section title="Reliabilityfinity" open={!!openSections.reliability} onToggle={toggle('reliability')}>
        <Suspense fallback={<p>Loading reliability…</p>}><ReliabilityDashboard /></Suspense>
      </Section>
      <Section title="Delayfinity" open={!!openSections.delay} onToggle={toggle('delay')}>
        <Suspense fallback={<p>Loading delays…</p>}><DelayDashboard /></Suspense>
      </Section>
      <Section title="Cancellationfinity" open={!!openSections.cancellation} onToggle={toggle('cancellation')}>
        <Suspense fallback={<p>Loading cancellations…</p>}><CancellationDashboard /></Suspense>
      </Section>
      <Section title="Promotionfinity" open={!!openSections.promotion} onToggle={toggle('promotion')}>
        <Suspense fallback={<p>Loading promotions…</p>}><PromotionDashboard /></Suspense>
      </Section>
      <Section title="Trendfinity" open={!!openSections.trend} onToggle={toggle('trend')}>
        <Suspense fallback={<p>Loading trends…</p>}><TrendfinityDashboard /></Suspense>
      </Section>
    </div>
  )
}
