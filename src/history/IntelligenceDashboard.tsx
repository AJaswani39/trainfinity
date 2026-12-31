import { sameFilters } from './filterState.ts'
import { UnifiedFilterProvider } from './UnifiedFilterProvider.tsx'
import { UnifiedFilters, unifiedDefaults } from './unifiedFilters.ts'
import { HistoryFilters, type HistoryFilterField } from './components/HistoryFilters.tsx'
import { useContext, lazy, Suspense, useEffect, useRef, useState, type MouseEvent } from 'react'
import { PanelActivity } from '../panelActivity.ts'
import ErrorBoundary from '../ErrorBoundary.tsx'
import { intelligenceGroups, intelligenceReports, intelligenceHref, type IntelligencePage } from './intelligenceNavigation.ts'
import { leaveIntelligence, navigateIntelligence, useIntelligenceLocation } from './intelligenceLocation.ts'

const HistoryPanel = lazy(() => import('./HistoryPanel.tsx'))
const StorageOverview = lazy(() => import('./HistoryPanel.tsx').then(module => ({ default: module.StorageOverview })))
const TTLPanel = lazy(() => import('./TTLPanel.tsx'))
const CoverageDashboard = lazy(() => import('./CoverageDashboard.tsx'))
const DelayDashboard = lazy(() => import('./DelayDashboard.tsx'))
const LiveAlertsDashboard = lazy(() => import('./KeenchhfinityDashboard.tsx').then(module => ({ default: module.LiveAlertsDashboard })))
const CancellationHistory = lazy(() => import('./KeenchhfinityDashboard.tsx').then(module => ({ default: module.CancellationHistory })))
const PromotionDashboard = lazy(() => import('./PromotionDashboard.tsx'))
const PredictionDashboard = lazy(() => import('./PredictionDashboard.tsx'))
const ReliabilityDashboard = lazy(() => import('./ReliabilityDashboard.tsx'))
const TrendDashboard = lazy(() => import('./TrendDashboard.tsx'))

function ReportContent({ page, onPath, simulation }: { page: IntelligencePage; onPath: (runId: number) => void; simulation: boolean }) {
  switch (page) {
    case 'delay': return <DelayDashboard />
    case 'prediction': return <PredictionDashboard />
    case 'reliability': return <ReliabilityDashboard />
    case 'alerts': return <LiveAlertsDashboard />
    case 'cancellations': return <CancellationHistory />
    case 'promotion': return <PromotionDashboard />
    case 'trends': return <TrendDashboard />
    case 'coverage': return <CoverageDashboard />
    case 'archive': return simulation ? <p role="status">Service history unavailable in simulation mode. Simulated events are never recorded.</p> : <HistoryPanel onPath={onPath} />
    case 'lifecycle': return <TTLPanel />
    case 'storage': return simulation ? <p role="status">Storage report unavailable in simulation mode.</p> : <StorageOverview />
    default: return null
  }
}

export default function IntelligenceDashboard({ active = true, onPath, simulation = false, onExit }: {
  active?: boolean; onPath: (runId: number) => void; simulation?: boolean; onExit?: () => void
}) {
  const location = useIntelligenceLocation()
  const [lastScope, setLastScope] = useState(location.filters)
  if (location.matched && !sameFilters(lastScope, location.filters)) setLastScope(location.filters)
  const scope = location.matched ? location.filters : lastScope
  const page = location.page
  const selected = intelligenceReports.find(report => report.id === page)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (!active) return
    const previousTitle = document.title
    document.title = `${selected?.title ?? 'Intelligence'} | trainFinity`
    heading.current?.focus({ preventScroll: true })
    heading.current?.scrollIntoView({ block: 'start' })
    return () => { document.title = previousTitle }
  }, [page, active, selected])
  const href = (target: IntelligencePage) => intelligenceHref(target, scope)
  const follow = (target: IntelligencePage) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    navigateIntelligence(target, scope)
  }
  return <UnifiedFilterProvider filters={scope} onApply={filters => navigateIntelligence(page, filters)}>
    <PanelActivity.Provider value={active}>
      <div className="intelligence-dashboard">
        <header className="intelligence-header">
          <div><p className="intelligence-eyebrow">Transit intelligence</p><h2>Intelligence Dashboard</h2></div>
          <button className="board-button" type="button" onClick={() => onExit ? onExit() : leaveIntelligence()}>Back to live map</button>
        </header>
        <div className="intelligence-layout">
          <nav className="intelligence-sidebar" aria-label="Intelligence reports">
            <a href={href('home')} onClick={follow('home')} aria-current={page === 'home' ? 'page' : undefined}>Overview</a>
            {intelligenceGroups.map(group => <section key={group.id}>
              <h3>{group.title}</h3>
              {intelligenceReports.filter(report => report.group === group.id).map(report =>
                <a key={report.id} href={href(report.id)} onClick={follow(report.id)} aria-current={page === report.id ? 'page' : undefined}>{report.title}</a>)}
            </section>)}
          </nav>
          <div className="intelligence-main">
            <label className="intelligence-mobile-nav">Choose a report
              <select value={page} onChange={event => navigateIntelligence(event.target.value as IntelligencePage, scope)}>
                <option value="home">Overview</option>
                {intelligenceGroups.map(group => <optgroup key={group.id} label={group.title}>
                  {intelligenceReports.filter(report => report.group === group.id).map(report => <option key={report.id} value={report.id}>{report.title}</option>)}
                </optgroup>)}
              </select>
            </label>
            <div className="intelligence-page-header">
              {selected && <a className="intelligence-back" href={href('home')} onClick={follow('home')}>← All intelligence</a>}
              <h2 ref={heading} tabIndex={-1}>{selected?.title ?? 'Explore intelligence'}</h2>
              <p>{selected ? intelligenceGroups.find(group => group.id === selected.group)?.title : 'Choose a report to explore service performance, disruptions or historical evidence.'}</p>
            </div>
            {location.invalid && <p role="alert">That intelligence page was not found. Choose a report below.</p>}
            {page === 'home' ? <div className="intelligence-directory">
              {intelligenceGroups.map(group => <section className="intelligence-group-card" key={group.id}>
                <h3>{group.title}</h3><p>{group.description}</p>
                <ul>{intelligenceReports.filter(report => report.group === group.id).map(report => <li key={report.id}>
                  <a href={href(report.id)} onClick={follow(report.id)}>{report.title}<span aria-hidden="true"> →</span></a>
                </li>)}</ul>
              </section>)}
            </div> : <>
              <SharedFilters key={page} page={page} />
              <div className="intelligence-page-body" data-report={page}>
                {active && <ErrorBoundary key={page}><Suspense fallback={<p role="status">Loading {selected?.title.toLowerCase()}…</p>}>
                  <ReportContent page={page} onPath={onPath} simulation={simulation} />
                </Suspense></ErrorBoundary>}
              </div>
              <details className="intelligence-methodology"><summary>How to read these reports</summary>
                <p>Observed means recorded feed or position evidence. Inferred means derived from observations, not proof of boarding or doors opening. Scheduled describes timetable intent. Confirmed requires explicit source evidence. Predictions remain separate from observations.</p>
              </details>
            </>}
          </div>
        </div>
      </div>
    </PanelActivity.Provider>
  </UnifiedFilterProvider>
}

function SharedFilters({ page }: { page: IntelligencePage }) {
  const shared = useContext(UnifiedFilters)!
  if (page === 'coverage') return <p className="panel-note">Coverage and data quality describe the full network and retained history.</p>
  if (page === 'alerts') return null
  if (page === 'storage') return <p className="panel-note">Storage diagnostics describe the history database and its retention settings.</p>
  const archive = page === 'archive' || page === 'lifecycle'
  const fields: HistoryFilterField[] = [{ type: 'mode' }]
  if (!archive || shared.filters.mode === 'rail') {
    fields.push({ type: 'line' })
    if (page !== 'lifecycle') fields.push({ type: 'station' })
    if (!archive) {
      if (shared.filters.mode !== 'bus' || page === 'promotion') fields.push({ type: 'direction' })
      fields.push({ type: 'dateRange' })
    }
  }
  if (page === 'trends') fields.push({ type: 'custom', render: ({ filters, setFilters }) =>
    <label>Time of day<select value={filters.timeOfDay} onChange={event => setFilters({ ...filters, timeOfDay: event.target.value })}>
      <option value="">All</option>{['morning', 'afternoon', 'evening', 'night'].map(value => <option key={value}>{value}</option>)}
    </select></label> })
  if (page === 'reliability') fields.push({ type: 'custom', render: ({ filters, setFilters }) =>
    <label>Atlanta hour<input type="number" min="0" max="23" value={filters.reliabilityHour} onChange={event => setFilters({ ...filters, reliabilityHour: event.target.value })} /></label> })
  return <>
    <HistoryFilters id="intelligence-filters" ariaLabel="Report scope" unifiedControls fields={fields} initialFilters={unifiedDefaults}
      appliedFilters={shared.filters} onApply={next => shared.apply({ ...next, latestServiceDay: next.from || next.to ? '' : '1' })} className="history-filters intelligence-filters" />
    <p className="panel-note">{archive
      ? 'Rail history · Rail filters apply in Rail mode. Bus mode leaves this archive unscoped.'
      : page === 'trends' ? 'Shared scope · Inclusive Atlanta service days (03:00 boundary). Blank dates use the comparison window below.' : `Shared scope · Inclusive Atlanta service days (03:00 boundary). Blank dates use the latest retained service day.${shared.filters.mode === 'bus' ? ' Advance feed updates can make this a future service date.' : ''}`}</p>
  </>
}
