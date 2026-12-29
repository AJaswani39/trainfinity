import { UnifiedFilterProvider } from './UnifiedFilterProvider.tsx'
import { UnifiedFilters, unifiedDefaults } from './unifiedFilters.ts'
import { HistoryFilters } from './components/HistoryFilters.tsx'
import { useContext } from 'react'
import { PanelActivity } from '../panelActivity.ts'
import { lazy, Suspense, useEffect, useState } from 'react'
import ErrorBoundary from '../ErrorBoundary.tsx'

const STORAGE_KEY = 'trainfinity:intelligence-dashboard:open-sections'

function loadOpenSections(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const value: unknown = JSON.parse(raw)
      if (value && typeof value === 'object' && !Array.isArray(value)) return Object.fromEntries(Object.entries(value).filter(([, open]) => typeof open === 'boolean'))
    }
  } catch (error) { console.error(error)
    // ignore
  }
  return { coverage: true }
}

const HistoryPanel = lazy(() => import('./HistoryPanel.tsx'))
const TTLPanel = lazy(() => import('./TTLPanel.tsx'))
const CoverageDashboard = lazy(() => import('./CoverageDashboard.tsx'))
const DelayDashboard = lazy(() => import('./DelayDashboard.tsx'))
const KeenchhfinityDashboard = lazy(() => import('./KeenchhfinityDashboard.tsx'))
const PromotionDashboard = lazy(() => import('./PromotionDashboard.tsx').then(m => ({ default: m.default })))
const PredictionDashboard = lazy(() => import('./PredictionDashboard.tsx'))
const ReliabilityDashboard = lazy(() => import('./ReliabilityDashboard.tsx'))
const TrendfinityDashboard = lazy(() => import('./TrendDashboard.tsx'))

const navigation = [
  ['coverage', 'network', 'Coverage'], ['prediction', 'prediction', 'Prediction accuracy'],
  ['reliability', 'connection', 'Reliability'], ['delay', 'delays', 'Delays'],
  ['cancellation', 'service', 'Service alerts'], ['promotion', 'final', 'Final service'],
  ['trend', 'trends', 'Trends'], ['archive', 'archive', 'Archive'], ['lifecycle', 'lifecycle', 'Alert lifecycle'],
] as const

function focusTarget(id: string, selector: string) {
  requestAnimationFrame(() => document.getElementById(id)?.querySelector<HTMLElement>(selector)?.focus())
}

function Section({ title, open, onToggle, children }: { title: string; open: boolean; onToggle: (open: boolean) => void; children: React.ReactNode }) {
  return (
    <details id={title.split(' ')[0].toLowerCase()} className="panel history-section" open={open} onToggle={event => { if (event.target === event.currentTarget) onToggle(event.currentTarget.open) }}>
      <summary>{title}</summary>
      {open && <ErrorBoundary><Suspense fallback={<p role="status">Loading {title.toLowerCase()}...</p>}>{children}<a className="intelligence-back" href="#intelligence-filters" onClick={() => focusTarget('intelligence-filters', 'select')}>Back to shared filters</a></Suspense></ErrorBoundary>}
    </details>
  )
}

export default function IntelligenceDashboard({ active = true, onPath, simulation = false }: { active?: boolean; onPath: (runId: number) => void; simulation?: boolean }) {
  const [openSections, setOpenSections] = useState<Record<string, boolean>>(loadOpenSections)
  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(openSections)) } catch (error) { console.error(error) /* ignore */ }
  }, [openSections])
  const toggle = (key: string) => (open: boolean) =>
    setOpenSections(prev => !!prev[key] === open ? prev : { ...prev, [key]: open })

  return (
    <UnifiedFilterProvider><PanelActivity.Provider value={active}><div className="intelligence-dashboard">
      <h2>Intelligence Dashboard</h2>
      <p className="panel-note">Consolidated transit intelligence. Each section loads independently; a failure in one does not affect others.</p>
      <SharedFilters />
      <nav className="intelligence-nav" aria-label="Intelligence sections">{navigation.map(([key, id, label]) => <a key={key} href={'#' + id} aria-controls={id} onClick={() => {
        setOpenSections(previous => previous[key] ? previous : { ...previous, [key]: true })
        focusTarget(id, 'summary')
      }}>{label}</a>)}</nav>
      <button className="board-button" type="button" onClick={() => setOpenSections(previous => Object.values(previous).some(Boolean) ? {} : previous)}>Collapse all sections</button>
      <p className="panel-note">Observed: recorded feed or position evidence. Inferred: derived from observations, not proof of boarding or doors opening. Scheduled: timetable intent. Confirmed: explicit source evidence under each report’s rules. Predictions remain separate from observations.</p>
      <Section title="Network Overview — Coverage &amp; Data Quality" open={!!openSections.coverage} onToggle={toggle('coverage')}>
        <CoverageDashboard />
      </Section>
      <Section title="Prediction accuracy" open={!!openSections.prediction} onToggle={toggle('prediction')}>
        <PredictionDashboard />
      </Section>
      <Section title="Connection reliability" open={!!openSections.reliability} onToggle={toggle('reliability')}>
        <ReliabilityDashboard />
      </Section>
      <Section title="Delays" open={!!openSections.delay} onToggle={toggle('delay')}>
        <DelayDashboard />
      </Section>
      <Section title="Service alerts" open={!!openSections.cancellation} onToggle={toggle('cancellation')}>
        <KeenchhfinityDashboard />
      </Section>
      <Section title="Final service changes" open={!!openSections.promotion} onToggle={toggle('promotion')}>
        <PromotionDashboard />
      </Section>
      <Section title="Trends" open={!!openSections.trend} onToggle={toggle('trend')}>
        <TrendfinityDashboard />
      </Section>
      <Section title="Archive — Service history & storage" open={!!openSections.archive} onToggle={toggle('archive')}>
        {simulation ? <p role="status">Service history unavailable in simulation mode. Simulated events are never recorded.</p> : <HistoryPanel onPath={onPath} />}
      </Section>
      <Section title="Lifecycle — Alert history" open={!!openSections.lifecycle} onToggle={toggle('lifecycle')}>
        <TTLPanel />
      </Section>
    </div></PanelActivity.Provider></UnifiedFilterProvider>
  )
}

function SharedFilters() {
  const shared = useContext(UnifiedFilters)!
  return <>
    <HistoryFilters id="intelligence-filters" ariaLabel="Shared intelligence filters" unifiedControls fields={[{ type: 'mode' }, { type: 'line' }, { type: 'station' }, { type: 'direction' }, { type: 'dateRange' }, { type: 'custom', render: ({ filters, setFilters }) => <>
      <label>Time of day (Trends)<select value={filters.timeOfDay} onChange={event => setFilters({ ...filters, timeOfDay: event.target.value })}><option value="">All</option>{['morning', 'afternoon', 'evening', 'night'].map(value => <option key={value}>{value}</option>)}</select></label>
      <label>Atlanta hour (Reliability)<input type="number" min="0" max="23" value={filters.reliabilityHour} onChange={event => setFilters({ ...filters, reliabilityHour: event.target.value })} /></label>
    </> }]} initialFilters={unifiedDefaults} appliedFilters={shared.filters} onApply={next => shared.apply({ ...next, latestServiceDay: next.from || next.to ? '' : '1' })} className="history-filters intelligence-filters" />
    <p className="panel-note">Choose Rail or Bus; combined rail + bus reports are unavailable because their evidence differs. Dates are inclusive Atlanta service-day labels (03:00 boundary). Shared scope applies to supported reports. Coverage is network-wide. Archive and Lifecycle share the rail line; Archive also shares the rail station. Their remaining filters and pagination stay local; bus mode leaves these archives unscoped. Blank dates use each report’s latest retained service day, which can differ between Rail and Bus; Trends keeps its own window. Time categories apply only to Trends; Reliability supports an exact hour. Section-specific controls remain available.</p>
  </>
}
