import { useEffect, useRef, useState, type FormEvent } from 'react'
import { AlertTriangle, ArrowDown, ArrowUp, Clock, Minus } from 'lucide-react'
import { atlantaZone } from '../shared/atlantaTime.ts'
import { stationKey } from '../shared/stationNames.ts'
import type {
  DataQualityWarning, RecurringPattern, TrendMetric, TrendReport,
} from '../shared/history.ts'
import { railLines, railStations } from './railNetwork.ts'
import { isDisconnected, useConnectivity } from './connectivity.ts'
import { fetchApi } from './transitApi.ts'
import {
  classificationHint, classificationLabel, formatChange, formatTrendValue,
  insufficientReasons, resolveTrendState,
} from './trendState.ts'

const clock = new Intl.DateTimeFormat('en-US', {
  timeZone: atlantaZone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
})

function Time({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{clock.format(at)}</time>
}

function number(value: number | null) {
  return value === null ? '—' : value.toLocaleString()
}

async function trendJson<T>(query: string, signal?: AbortSignal): Promise<T> {
  const response = await fetchApi('/api/history/trends' + query, { signal })
  if (!response.ok) throw new Error('Trend report is unavailable')
  return response.json() as Promise<T>
}

interface TrendFilters {
  mode: 'rail' | 'bus'
  window: '7' | '14' | '30' | '90'
  from: string
  to: string
  line: string
  direction: string
  station: string
  dayOfWeek: string
  timeOfDay: string
}

const initialFilters: TrendFilters = {
  mode: 'rail',
  window: '7',
  from: '',
  to: '',
  line: '',
  direction: '',
  station: '',
  dayOfWeek: '',
  timeOfDay: '',
}

function SeverityBadge({ severity }: { severity: DataQualityWarning['severity'] }) {
  const label = { info: 'Info', warning: 'Warning', error: 'Error' }[severity]
  return <span className={`severity severity-${severity}`}>{label}</span>
}

function Warnings({ warnings }: { warnings: DataQualityWarning[] }) {
  if (warnings.length === 0) return <p className="trend-note">No data quality warnings.</p>
  return (
    <ul className="trend-warnings">
      {warnings.map(warning => (
        <li key={`${warning.code}|${warning.message}`}>
          <SeverityBadge severity={warning.severity} /> {warning.message} <span className="warning-code">({warning.code})</span>
        </li>
      ))}
    </ul>
  )
}

function ClassificationBadge({ classification }: { classification: TrendReport['metrics'][number]['classification'] }) {
  return <span className={`severity severity-classification-${classification.replaceAll('-', '')}`}>{classificationLabel(classification)}</span>
}

function MetricCard({ metric }: { metric: TrendMetric }) {
  const arrow = metric.classification === 'improving' ? <ArrowUp size={15} aria-hidden="true" />
    : metric.classification === 'worsening' ? <ArrowDown size={15} aria-hidden="true" />
      : metric.classification === 'stable' ? <Minus size={15} aria-hidden="true" />
        : <AlertTriangle size={15} aria-hidden="true" />
  return (
    <article className="coverage-metric trend-metric">
      <div>
        <div className="coverage-metric-value">
          {formatTrendValue(metric, metric.current.value)} {arrow}
        </div>
        <div className="coverage-metric-label">{metric.label}</div>
        <div className="coverage-metric-note">
          Current {formatTrendValue(metric, metric.current.value)} · Previous {formatTrendValue(metric, metric.previous.value)}
          {' · '}{formatChange(metric)}
        </div>
        <div className="trend-metric-meta">
          Samples {number(metric.current.sampleSize)} / {number(metric.previous.sampleSize)}
          {' · Coverage '}{((metric.current.coverage) * 100).toFixed(0)}% / {((metric.previous.coverage) * 100).toFixed(0)}%
          {' · '}<ClassificationBadge classification={metric.classification} />
        </div>
        <MetricEvidence metric={metric} />
      </div>
    </article>
  )
}

function MetricEvidence({ metric }: { metric: TrendMetric }) {
  const reasons = insufficientReasons(metric)
  return (
    <details className="trend-evidence">
      <summary>Evidence and limitations</summary>
      <ul>
        <li>Current sample: {number(metric.current.sampleSize)} observations; previous sample: {number(metric.previous.sampleSize)}.</li>
        <li>Current service days: {number(metric.current.serviceDays)}; missing: {number(metric.current.missingServiceDays)}; partial: {number(metric.current.partialServiceDays)}.</li>
        <li>Previous service days: {number(metric.previous.serviceDays)}; missing: {number(metric.previous.missingServiceDays)}; partial: {number(metric.previous.partialServiceDays)}.</li>
        <li>Absolute change: {metric.absoluteChange === null ? '—' : metric.absoluteChange.toFixed(2)}
          {' · Relative change: '}{metric.relativeChange === null ? 'undefined (zero previous denominator)' : `${metric.relativeChange.toFixed(1)}%`}
          {' · Percentage-point change: '}{metric.percentagePointChange === null ? 'not applicable' : `${metric.percentagePointChange.toFixed(2)} pp`}</li>
        <li>Statistical test: not performed; significance: not assessed.</li>
        {reasons.map(reason => <li key={reason}>{reason}</li>)}
      </ul>
    </details>
  )
}

function Overview({ report }: { report: TrendReport }) {
  const counts = report.metrics.reduce<Record<string, number>>((acc, metric) => {
    acc[metric.classification] = (acc[metric.classification] ?? 0) + 1
    return acc
  }, {})
  const groups = [
    { key: 'improving' as const, title: 'Improving', icon: <ArrowUp size={17} aria-hidden="true" /> },
    { key: 'worsening' as const, title: 'Worsening', icon: <ArrowDown size={17} aria-hidden="true" /> },
    { key: 'stable' as const, title: 'Stable', icon: <Minus size={17} aria-hidden="true" /> },
    { key: 'insufficient-evidence' as const, title: 'Insufficient evidence', icon: <AlertTriangle size={17} aria-hidden="true" /> },
    { key: 'not-comparable' as const, title: 'Not comparable', icon: <AlertTriangle size={17} aria-hidden="true" /> },
  ]
  return (
    <section className="trend-section" aria-labelledby="trend-overview-heading">
      <h3 id="trend-overview-heading">A. Trend Overview</h3>
      <div className="coverage-grid trend-summary-grid">
        {groups.map(group => (
          <div className="coverage-metric" key={group.key}>
            <div>
              <div className="coverage-metric-value">{counts[group.key] ?? 0} {group.icon}</div>
              <div className="coverage-metric-label">{group.title}</div>
              <div className="coverage-metric-note">{classificationHint(group.key)}</div>
            </div>
          </div>
        ))}
      </div>
      <div className="trend-metric-list">
        {report.metrics.map(metric => <MetricCard key={metric.id} metric={metric} />)}
      </div>
    </section>
  )
}

function PeriodComparison({ report }: { report: TrendReport }) {
  return (
    <section className="trend-section" aria-labelledby="trend-comparison-heading">
      <h3 id="trend-comparison-heading">B. Period Comparison</h3>
      <div className="coverage-grid">
        <div className="coverage-metric">
          <div>
            <div className="coverage-metric-value">{report.currentWindow.days} days</div>
            <div className="coverage-metric-label">Current window</div>
            <div className="coverage-metric-note">{report.currentWindow.from} → {report.currentWindow.to}</div>
          </div>
        </div>
        <div className="coverage-metric">
          <div>
            <div className="coverage-metric-value">{report.previousWindow.days} days</div>
            <div className="coverage-metric-label">Previous window</div>
            <div className="coverage-metric-note">{report.previousWindow.from} → {report.previousWindow.to}</div>
          </div>
        </div>
        <div className="coverage-metric">
          <div>
            <div className="coverage-metric-value">{number(report.currentCoverage.observationCount)}</div>
            <div className="coverage-metric-label">Current observations</div>
            <div className="coverage-metric-note">{number(report.currentCoverage.scheduledDepartures)} scheduled departures</div>
          </div>
        </div>
        <div className="coverage-metric">
          <div>
            <div className="coverage-metric-value">{number(report.previousCoverage.observationCount)}</div>
            <div className="coverage-metric-label">Previous observations</div>
            <div className="coverage-metric-note">{number(report.previousCoverage.scheduledDepartures)} scheduled departures</div>
          </div>
        </div>
      </div>
      <div className="trend-table-wrap">
        <table className="trend-table">
          <caption className="sr-only">Current and previous period metric comparison</caption>
          <thead>
            <tr>
              <th scope="col">Metric</th>
              <th scope="col">Current</th>
              <th scope="col">Previous</th>
              <th scope="col">Absolute change</th>
              <th scope="col">Relative change</th>
              <th scope="col">Percentage-point change</th>
              <th scope="col">Samples (current / previous)</th>
              <th scope="col">Coverage (current / previous)</th>
              <th scope="col">Classification</th>
            </tr>
          </thead>
          <tbody>
            {report.metrics.map(metric => (
              <tr key={metric.id}>
                <th scope="row">{metric.label}</th>
                <td>{formatTrendValue(metric, metric.current.value)}</td>
                <td>{formatTrendValue(metric, metric.previous.value)}</td>
                <td>{metric.absoluteChange === null ? '—' : `${metric.absoluteChange > 0 ? '+' : ''}${metric.absoluteChange.toFixed(2)}`}</td>
                <td>{metric.relativeChange === null ? 'undefined (zero previous)' : `${metric.relativeChange > 0 ? '+' : ''}${metric.relativeChange.toFixed(1)}%`}</td>
                <td>{metric.percentagePointChange === null ? '—' : `${metric.percentagePointChange > 0 ? '+' : ''}${metric.percentagePointChange.toFixed(2)} pp`}</td>
                <td>{number(metric.current.sampleSize)} / {number(metric.previous.sampleSize)}</td>
                <td>{(metric.current.coverage * 100).toFixed(0)}% / {(metric.previous.coverage * 100).toFixed(0)}%</td>
                <td><ClassificationBadge classification={metric.classification} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {report.metrics.some(metric => insufficientReasons(metric).length > 2) && (
        <details className="trend-evidence">
          <summary>Evidence notes for metrics with limitations</summary>
          <ul>
            {report.metrics.filter(metric => insufficientReasons(metric).length > 2).map(metric => (
              <li key={metric.id}>
                <strong>{metric.label}</strong>
                <ul>{insufficientReasons(metric).map(reason => <li key={reason}>{reason}</li>)}</ul>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}

function CoverageSection({ report }: { report: TrendReport }) {
  const rows = [
    { label: 'Calendar days', current: report.currentCoverage.calendarDays, previous: report.previousCoverage.calendarDays },
    { label: 'Observation service days', current: report.currentCoverage.observationServiceDays, previous: report.previousCoverage.observationServiceDays },
    { label: 'Scheduled service days', current: report.currentCoverage.scheduledServiceDays, previous: report.previousCoverage.scheduledServiceDays },
    { label: 'Missing service days', current: report.currentCoverage.missingServiceDays, previous: report.previousCoverage.missingServiceDays },
    { label: 'Partial service days', current: report.currentCoverage.partialServiceDays, previous: report.previousCoverage.partialServiceDays },
    { label: 'Inferred arrivals', current: report.currentCoverage.inferredArrivals, previous: report.previousCoverage.inferredArrivals },
    { label: 'Predictions', current: report.currentCoverage.predictions, previous: report.previousCoverage.predictions },
    { label: 'Confirmed cancellations', current: report.currentCoverage.confirmedCancellations, previous: report.previousCoverage.confirmedCancellations },
    { label: 'Promotions', current: report.currentCoverage.promotions, previous: report.previousCoverage.promotions },
  ]
  return (
    <section className="trend-section" aria-labelledby="trend-coverage-heading">
      <h3 id="trend-coverage-heading">Historical Data Coverage</h3>
      <div className="coverage-grid">
        <div className="coverage-metric">
          <div>
            <div className="coverage-metric-value">{(report.currentCoverage.coverage * 100).toFixed(1)}%</div>
            <div className="coverage-metric-label">Current observation coverage</div>
            <div className="coverage-metric-note">Completeness {(report.currentCoverage.completeness * 100).toFixed(1)}%</div>
          </div>
        </div>
        <div className="coverage-metric">
          <div>
            <div className="coverage-metric-value">{(report.previousCoverage.coverage * 100).toFixed(1)}%</div>
            <div className="coverage-metric-label">Previous observation coverage</div>
            <div className="coverage-metric-note">Completeness {(report.previousCoverage.completeness * 100).toFixed(1)}%</div>
          </div>
        </div>
        <div className="coverage-metric">
          <div>
            <div className="coverage-metric-value">{report.currentCoverage.comparable ? 'Comparable' : 'Incomplete'}</div>
            <div className="coverage-metric-label">Current period comparability</div>
            <div className="coverage-metric-note">{report.currentCoverage.incompleteServiceDays} incomplete day(s)</div>
          </div>
        </div>
        <div className="coverage-metric">
          <div>
            <div className="coverage-metric-value">{report.previousCoverage.comparable ? 'Comparable' : 'Incomplete'}</div>
            <div className="coverage-metric-label">Previous period comparability</div>
            <div className="coverage-metric-note">{report.previousCoverage.incompleteServiceDays} incomplete day(s)</div>
          </div>
        </div>
      </div>
      <div className="trend-table-wrap">
        <table className="trend-table">
          <caption className="sr-only">Coverage counts for the current and previous windows</caption>
          <thead><tr><th scope="col">Coverage measure</th><th scope="col">Current</th><th scope="col">Previous</th></tr></thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.label}>
                <th scope="row">{row.label}</th>
                <td>{number(row.current)}</td>
                <td>{number(row.previous)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(report.currentCoverage.comparabilityLimitations.length > 0 || report.previousCoverage.comparabilityLimitations.length > 0) && (
        <details className="trend-evidence">
          <summary>Coverage limitations</summary>
          <ul>
            {report.currentCoverage.comparabilityLimitations.map(reason => <li key={`current-${reason}`}>Current: {reason}</li>)}
            {report.previousCoverage.comparabilityLimitations.map(reason => <li key={`previous-${reason}`}>Previous: {reason}</li>)}
          </ul>
        </details>
      )}
    </section>
  )
}

function PatternsSection({ patterns }: { patterns: RecurringPattern[] }) {
  const recurring = patterns.filter(pattern => pattern.recurring)
  const isolated = patterns.filter(pattern => pattern.isolated)
  return (
    <section className="trend-section" aria-labelledby="trend-patterns-heading">
      <h3 id="trend-patterns-heading">C. Recurring Service Patterns</h3>
      <p className="trend-note">
        Recurring patterns require observations across multiple service dates. Repeated alerts or repeated observations of the same event do not inflate recurrence counts.
        Historical correlation is not causation.
      </p>
      {patterns.length === 0 && <p className="trend-empty">No recurring or isolated patterns were found for the selected scope and window.</p>}
      {recurring.length > 0 && (
        <>
          <h4>Recurring patterns ({recurring.length})</h4>
          <ul className="trend-pattern-list">
            {recurring.map(pattern => <PatternRow key={pattern.id} pattern={pattern} />)}
          </ul>
        </>
      )}
      {isolated.length > 0 && (
        <>
          <h4>Isolated incidents ({isolated.length})</h4>
          <ul className="trend-pattern-list">
            {isolated.map(pattern => <PatternRow key={pattern.id} pattern={pattern} />)}
          </ul>
        </>
      )}
    </section>
  )
}

function PatternRow({ pattern }: { pattern: RecurringPattern }) {
  return (
    <li className="coverage-metric trend-pattern">
      <div>
        <div className="coverage-metric-value">
          {pattern.occurrences} service date{pattern.occurrences === 1 ? '' : 's'} · {pattern.observationCount} observation{pattern.observationCount === 1 ? '' : 's'}
          {pattern.recurring ? ' · Recurring' : ' · Isolated'}
        </div>
        <div className="coverage-metric-label">{pattern.label}</div>
        <div className="coverage-metric-note">
          {pattern.category} · {pattern.dimension} · {pattern.metric}
          {pattern.firstServiceDate && pattern.lastServiceDate ? ` · ${pattern.firstServiceDate} → ${pattern.lastServiceDate}` : ''}
          {' · '}<span className="warning-code">Causation not claimed</span>
        </div>
        <div className="trend-metric-meta">Severity: {pattern.severity} · Sample size: {pattern.evidence.sampleSize} · Coverage: {(pattern.evidence.observationCoverage * 100).toFixed(0)}%</div>
      </div>
      {pattern.evidence.limitations.length > 0 && (
        <details className="trend-evidence">
          <summary>Limitations</summary>
          <ul>{pattern.evidence.limitations.map(reason => <li key={reason}>{reason}</li>)}</ul>
        </details>
      )}
    </li>
  )
}

function PromotionSection({ report }: { report: TrendReport }) {
  const promotions = report.promotions
  const evidence = promotions.evidence
  const totalLost = promotions.current.serviceWindowLostMinutesTotal + promotions.previous.serviceWindowLostMinutesTotal
  return (
    <section className="trend-section" aria-labelledby="trend-promotions-heading">
      <h3 id="trend-promotions-heading">D. Last-Departure Trends</h3>
      <div className="coverage-grid">
        <div className="coverage-metric">
          <div>
            <div className="coverage-metric-value">{promotions.current.promotionEvents} → {promotions.previous.promotionEvents}</div>
            <div className="coverage-metric-label">Promotion events (current → previous)</div>
            <div className="coverage-metric-note">{promotions.classificationBasis === 'promotion-rate' ? 'Classified by promotion rate' : 'Classified by promotion count'} · {classificationLabel(promotions.classification)}</div>
          </div>
        </div>
        <div className="coverage-metric">
          <div>
            <div className="coverage-metric-value">{promotions.current.distinctServiceDates} / {promotions.previous.distinctServiceDates}</div>
            <div className="coverage-metric-label">Distinct affected service dates</div>
            <div className="coverage-metric-note">Current / previous</div>
          </div>
        </div>
        <div className="coverage-metric">
          <div>
            <div className="coverage-metric-value">{totalLost.toFixed(1)} min</div>
            <div className="coverage-metric-label">Service availability lost</div>
            <div className="coverage-metric-note">Current + previous window total</div>
          </div>
        </div>
        <div className="coverage-metric">
          <div>
            <div className="coverage-metric-value">{evidence.confirmedCancellationPromotions}</div>
            <div className="coverage-metric-label">Confirmed cancellation promotions</div>
            <div className="coverage-metric-note">{evidence.observedInRealTime} observed · {evidence.historicalReconstructions} reconstructed</div>
          </div>
        </div>
      </div>
      <div className="trend-promotion-grid">
        <div className="coverage-metric">
          <div>
            <div className="coverage-metric-value">{promotions.current.routes} / {promotions.previous.routes}</div>
            <div className="coverage-metric-label">Routes (current / previous)</div>
            <div className="coverage-metric-note">Lines: {promotions.current.lines} / {promotions.previous.lines} · Directions: {promotions.current.directions} / {promotions.previous.directions}</div>
          </div>
        </div>
        <div className="coverage-metric">
          <div>
            <div className="coverage-metric-value">{promotions.current.serviceWindowLostMinutesTotal.toFixed(1)} / {promotions.previous.serviceWindowLostMinutesTotal.toFixed(1)} min</div>
            <div className="coverage-metric-label">Service window lost (current / previous)</div>
            <div className="coverage-metric-note">Median {promotions.current.medianServiceWindowLostMinutes?.toFixed(1) ?? '—'} / {promotions.previous.medianServiceWindowLostMinutes?.toFixed(1) ?? '—'} min · Max {promotions.current.maxServiceWindowLostMinutes?.toFixed(1) ?? '—'} / {promotions.previous.maxServiceWindowLostMinutes?.toFixed(1) ?? '—'} min</div>
          </div>
        </div>
        <div className="coverage-metric">
          <div>
            <div className="coverage-metric-value">{promotions.recoveryOptions.rescueCount}</div>
            <div className="coverage-metric-label">Historical rescue records</div>
            <div className="coverage-metric-note">{promotions.recoveryOptions.note}</div>
          </div>
        </div>
        <div className="coverage-metric">
          <div>
            <div className="coverage-metric-value">{evidence.inferredPromotions} / {evidence.predictedPromotions} / {evidence.unknownOutcomes}</div>
            <div className="coverage-metric-label">Inferred / predicted / unknown outcomes</div>
            <div className="coverage-metric-note">These are not counted as confirmed promotions.</div>
          </div>
        </div>
      </div>
      <details className="trend-evidence">
        <summary>Promotion evidence and methodology</summary>
        <ul>
          <li>{evidence.note}</li>
          <li>Current sample: {evidence.currentSampleSize} scheduled departures; previous sample: {evidence.previousSampleSize}.</li>
          <li>Current observations: {evidence.currentObservations}; previous observations: {evidence.previousObservations}.</li>
          <li>Current service days: {evidence.currentServiceDays}; previous: {evidence.previousServiceDays}.</li>
          <li>Observed or inferred replacement final departure is recorded per promotion; service-window loss is revised final minus original final, reported as minutes.</li>
          <li>No statistical test was performed; the classification is threshold-based and does not establish statistical significance.</li>
          {promotions.limitations.map(reason => <li key={reason}>{reason}</li>)}
        </ul>
      </details>
      <div className="trend-table-wrap">
        <table className="trend-table">
          <caption className="sr-only">Last-departure promotions by route, direction, day of week, and time of day</caption>
          <thead>
            <tr><th scope="col">Dimension</th><th scope="col">Label</th><th scope="col">Promotions</th><th scope="col">Service dates</th><th scope="col">Route / station / destination / journey levels</th><th scope="col">Observed / reconstructed</th><th scope="col">Median window lost</th><th scope="col">Max window lost</th></tr>
          </thead>
          <tbody>
            {[
              ...promotions.byRoute.map(group => ({ dimension: 'Route', group })),
              ...promotions.byDirection.map(group => ({ dimension: 'Direction', group })),
              ...promotions.byDayOfWeek.map(group => ({ dimension: 'Day of week', group })),
              ...promotions.byTimeOfDay.map(group => ({ dimension: 'Time of day', group })),
            ].map(({ dimension, group }) => (
              <tr key={`${dimension}-${group.label}`}>
                <th scope="row">{dimension}</th>
                <td>{group.label}</td>
                <td>{group.promotions}</td>
                <td>{group.serviceDates}</td>
                <td>{group.routeLevel} route · {group.stationLevel} station · {group.destinationLevel} destination · {group.journeyLevel} journey</td>
                <td>{group.observedInRealTime} / {group.historicalReconstructions}</td>
                <td>{group.medianServiceWindowLostMinutes === null ? '—' : `${group.medianServiceWindowLostMinutes.toFixed(1)} min`}</td>
                <td>{group.maxServiceWindowLostMinutes === null ? '—' : `${group.maxServiceWindowLostMinutes.toFixed(1)} min`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {promotions.warnings.length > 0 && <Warnings warnings={promotions.warnings} />}
    </section>
  )
}

function BarChart({ labels, current, previous, ariaLabel, unitLabel }: {
  labels: string[]
  current: number[]
  previous: number[]
  ariaLabel: string
  unitLabel: string
}) {
  const width = 680
  const height = 260
  const padding = 34
  const chartWidth = width - padding * 2
  const chartHeight = height - padding * 2
  const max = Math.max(1, ...current, ...previous)
  const groupWidth = chartWidth / Math.max(1, labels.length)
  const barWidth = Math.max(2, Math.min(24, groupWidth * 0.3))
  return (
    <figure>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={ariaLabel} className="trend-chart">
        <title>{ariaLabel}</title>
        {[0, 0.25, 0.5, 0.75, 1].map(step => (
          <line key={step} x1={padding} x2={width - padding} y1={padding + chartHeight * (1 - step)} y2={padding + chartHeight * (1 - step)} stroke="#263344" strokeWidth="1" />
        ))}
        {labels.map((label, index) => {
          const center = padding + groupWidth * index + groupWidth / 2
          const currentHeight = (current[index] ?? 0) / max * chartHeight
          const previousHeight = (previous[index] ?? 0) / max * chartHeight
          return (
            <g key={`${label}-${index}`}>
              <rect x={center - barWidth * 1.35} y={padding + chartHeight - currentHeight} width={barWidth} height={currentHeight} fill="#4f9dd9">
                <title>{`${label}: current ${current[index] ?? 0} ${unitLabel}`}</title>
              </rect>
              <rect x={center + 2} y={padding + chartHeight - previousHeight} width={barWidth} height={previousHeight} fill="#d99a4f">
                <title>{`${label}: previous ${previous[index] ?? 0} ${unitLabel}`}</title>
              </rect>
              <text x={center} y={height - 8} textAnchor="middle" fill="#a6b5c8" fontSize="10">{label.length > 18 ? `${label.slice(0, 16)}…` : label}</text>
            </g>
          )
        })}
      </svg>
      <figcaption>Current (blue) versus previous (orange). Values: {unitLabel}.</figcaption>
    </figure>
  )
}

function ChartTable({ labels, current, previous }: { labels: string[]; current: number[]; previous: number[] }) {
  return (
    <div className="trend-table-wrap">
      <table className="trend-table">
        <caption className="sr-only">Chart values</caption>
        <thead><tr><th scope="col">Label</th><th scope="col">Current</th><th scope="col">Previous</th></tr></thead>
        <tbody>
          {labels.map((label, index) => (
            <tr key={`${label}-${index}`}>
              <th scope="row">{label}</th>
              <td>{number(current[index] ?? null)}</td>
              <td>{number(previous[index] ?? null)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function Visualizations({ report }: { report: TrendReport }) {
  const comparableMetrics = report.metrics
    .filter(metric => metric.current.value !== null && metric.previous.value !== null)
    .slice(0, 8)
  const comparisonLabels = comparableMetrics.map(metric => metric.label)
  const comparisonCurrent = comparableMetrics.map(metric => metric.current.value ?? 0)
  const comparisonPrevious = comparableMetrics.map(metric => metric.previous.value ?? 0)
  const dayGroups = report.promotions.byDayOfWeek
  const timeGroups = report.promotions.byTimeOfDay
  const dayTotal = dayGroups.reduce((sum, group) => sum + group.promotions, 0)
  const timeTotal = timeGroups.reduce((sum, group) => sum + group.promotions, 0)
  const showComparison = comparableMetrics.length > 0
  const showCoverage = report.currentCoverage.calendarDays > 0 && report.previousCoverage.calendarDays > 0
  return (
    <section className="trend-section" aria-labelledby="trend-visualizations-heading">
      <h3 id="trend-visualizations-heading">E. Historical Visualizations</h3>
      <p className="trend-note">Charts render only when the underlying data is present. Each chart includes a data table for accessibility and precise values.</p>
      {!showComparison && <p className="trend-empty">Not enough comparable metric values to render a period comparison chart.</p>}
      {showComparison && (
        <>
          <h4>Current versus previous period</h4>
          <BarChart
            labels={comparisonLabels}
            current={comparisonCurrent}
            previous={comparisonPrevious}
            unitLabel="metric units"
            ariaLabel="Current versus previous period metric values"
          />
          <ChartTable labels={comparisonLabels} current={comparisonCurrent} previous={comparisonPrevious} />
        </>
      )}
      {showCoverage && (
        <>
          <h4>Coverage by window</h4>
          <BarChart
            labels={['Calendar days', 'Observation service days', 'Scheduled service days']}
            current={[report.currentCoverage.calendarDays, report.currentCoverage.observationServiceDays, report.currentCoverage.scheduledServiceDays]}
            previous={[report.previousCoverage.calendarDays, report.previousCoverage.observationServiceDays, report.previousCoverage.scheduledServiceDays]}
            unitLabel="days"
            ariaLabel="Service-day coverage by window"
          />
          <ChartTable
            labels={['Calendar days', 'Observation service days', 'Scheduled service days']}
            current={[report.currentCoverage.calendarDays, report.currentCoverage.observationServiceDays, report.currentCoverage.scheduledServiceDays]}
            previous={[report.previousCoverage.calendarDays, report.previousCoverage.observationServiceDays, report.previousCoverage.scheduledServiceDays]}
          />
        </>
      )}
      {dayTotal === 0 && <p className="trend-empty">No promotion records are available for a day-of-week chart.</p>}
      {dayTotal > 0 && (
        <>
          <h4>Last-departure promotions by day of week</h4>
          <BarChart
            labels={dayGroups.map(group => group.label)}
            current={dayGroups.map(group => group.promotions)}
            previous={dayGroups.map(() => 0)}
            unitLabel="promotions"
            ariaLabel="Last-departure promotions by day of week"
          />
          <ChartTable labels={dayGroups.map(group => group.label)} current={dayGroups.map(group => group.promotions)} previous={dayGroups.map(() => 0)} />
        </>
      )}
      {timeTotal === 0 && <p className="trend-empty">No promotion records are available for a time-of-day chart.</p>}
      {timeTotal > 0 && (
        <>
          <h4>Last-departure promotions by time of day</h4>
          <BarChart
            labels={timeGroups.map(group => group.label)}
            current={timeGroups.map(group => group.promotions)}
            previous={timeGroups.map(() => 0)}
            unitLabel="promotions"
            ariaLabel="Last-departure promotions by time of day"
          />
          <ChartTable labels={timeGroups.map(group => group.label)} current={timeGroups.map(group => group.promotions)} previous={timeGroups.map(() => 0)} />
        </>
      )}
    </section>
  )
}

export default function TrendDashboard() {
  const [filters, setFilters] = useState<TrendFilters>(initialFilters)
  const [applied, setApplied] = useState<TrendFilters>(initialFilters)
  const [report, setReport] = useState<TrendReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const abort = useRef<AbortController | null>(null)
  const { status } = useConnectivity()
  const disconnected = isDisconnected(status)

  useEffect(() => {
    if (!disconnected) return
    queueMicrotask(() => {
      setLoading(false)
      setError('The backend is disconnected. Trendfinity cannot load historical trends right now.')
    })
  }, [disconnected])

  useEffect(() => {
    if (disconnected) return
    abort.current = new AbortController()
    const params = new URLSearchParams({
      mode: applied.mode,
      window: applied.window,
      line: applied.line,
      direction: applied.direction,
      station: applied.station,
      dayOfWeek: applied.dayOfWeek,
      timeOfDay: applied.timeOfDay,
    })
    if (applied.from) params.set('from', applied.from)
    if (applied.to) params.set('to', applied.to)
    queueMicrotask(() => {
      setLoading(true)
      setError(null)
    })
    void trendJson<TrendReport>('?' + params.toString(), abort.current.signal).then(
      data => {
        if (abort.current?.signal.aborted) return
        setReport(data)
        setLoading(false)
      },
      () => {
        if (abort.current?.signal.aborted) return
        setError('Trend report is unavailable. Check the connection and try again.')
        setLoading(false)
      },
    )
    return () => abort.current?.abort()
  }, [applied, disconnected])

  function apply(event: FormEvent) {
    event.preventDefault()
    setApplied(filters)
    setReport(null)
    setError(null)
  }

  const stationOptions = [...railStations].sort((first, second) => first.name.localeCompare(second.name))
  const dayOptions = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
  const timeOptions = ['morning', 'afternoon', 'evening', 'night']
  const state = resolveTrendState({
    loading,
    error,
    data: report,
    emptyMessage: 'No trend data was returned for the selected filters and window.',
  })

  return (
    <section className="trend-dashboard" aria-label="Trendfinity historical trend analysis">
      <h2><Clock size={20} aria-hidden="true" /> Trendfinity — Historical Trend Analysis</h2>
      <p className="panel-note">
        Bounded comparisons of retained historical observations. This is not forecasting; classifications are threshold-based and no statistical significance is claimed.
      </p>

      <form className="trend-filters" onSubmit={apply}>
        <label>
          Mode
          <select value={filters.mode} onChange={event => setFilters({ ...filters, mode: event.target.value as 'rail' | 'bus' })}>
            <option value="rail">Rail</option>
            <option value="bus">Bus</option>
          </select>
        </label>
        <label>
          Window
          <select value={filters.window} onChange={event => setFilters({ ...filters, window: event.target.value as TrendFilters['window'] })}>
            <option value="7">Last 7 days</option>
            <option value="14">Last 14 days</option>
            <option value="30">Last 30 days</option>
            <option value="90">Last 90 days</option>
          </select>
        </label>
        <label>
          Line / route
          <select value={filters.line} onChange={event => setFilters({ ...filters, line: event.target.value })}>
            <option value="">All</option>
            {railLines.map(line => <option key={line.code} value={line.code}>{line.name} ({line.code})</option>)}
          </select>
        </label>
        <label>
          Direction
          <select value={filters.direction} onChange={event => setFilters({ ...filters, direction: event.target.value })}>
            <option value="">All</option>
            <option value="N">Northbound</option>
            <option value="S">Southbound</option>
            <option value="E">Eastbound</option>
            <option value="W">Westbound</option>
          </select>
        </label>
        <label>
          Station / stop
          <select value={filters.station} onChange={event => setFilters({ ...filters, station: event.target.value })}>
            <option value="">All</option>
            {stationOptions.map(station => <option key={station.id} value={stationKey(station.name)}>{station.name}</option>)}
          </select>
        </label>
        <label>
          Day of week
          <select value={filters.dayOfWeek} onChange={event => setFilters({ ...filters, dayOfWeek: event.target.value })}>
            <option value="">All</option>
            {dayOptions.map(day => <option key={day} value={day}>{day}</option>)}
          </select>
        </label>
        <label>
          Time of day
          <select value={filters.timeOfDay} onChange={event => setFilters({ ...filters, timeOfDay: event.target.value })}>
            <option value="">All</option>
            {timeOptions.map(option => <option key={option} value={option}>{option[0].toUpperCase() + option.slice(1)}</option>)}
          </select>
        </label>
        <label>
          From
          <input type="date" value={filters.from} max={filters.to || undefined} onChange={event => setFilters({ ...filters, from: event.target.value })} />
        </label>
        <label>
          To
          <input type="date" value={filters.to} min={filters.from || undefined} onChange={event => setFilters({ ...filters, to: event.target.value })} />
        </label>
        <button className="board-button" type="submit">Apply filters</button>
        {JSON.stringify(applied) !== JSON.stringify(filters) && (
          <button className="board-button" type="button" onClick={() => setFilters(applied)}>Reset</button>
        )}
      </form>

      {disconnected && <p role="alert" className="trend-error">The backend is disconnected. Trendfinity cannot load historical trends right now.</p>}

      {state.status === 'loading' && <p role="status">Loading trend report…</p>}
      {state.status === 'error' && <p role="alert" className="trend-error">{state.message}</p>}
      {state.status === 'empty' && <p role="status" className="trend-empty">{state.message}</p>}
      {state.status === 'ready' && (
        <>
          <p className="trend-generated">
            Report generated <Time at={state.data.generatedAt} /> · Anchor: {state.data.anchor.source}
            {state.data.anchor.date ? ` (${state.data.anchor.date})` : ''} · Current: {state.data.currentWindow.from} → {state.data.currentWindow.to}
            {' · Previous: '}{state.data.previousWindow.from} → {state.data.previousWindow.to}
          </p>
          <Warnings warnings={state.data.warnings} />
          <Overview report={state.data} />
          <PeriodComparison report={state.data} />
          <CoverageSection report={state.data} />
          <PatternsSection patterns={state.data.patterns} />
          <PromotionSection report={state.data} />
          <Visualizations report={state.data} />
          <details className="trend-evidence">
            <summary>Data provenance, limits, and metric support</summary>
            <ul>
              {state.data.dataProvenance.map(item => <li key={item}>{item}</li>)}
              <li>Result limits: {state.data.resultLimits.maxMetrics} metrics, {state.data.resultLimits.maxPatterns} patterns, truncated: {String(state.data.resultLimits.truncatedPatterns)}.</li>
              <li>Missing observations are never interpreted as cancellations, perfect reliability, or stranded journeys. Simulated records are excluded.</li>
              <li>No statistical test was performed; classifications are threshold-based and do not establish statistical significance.</li>
            </ul>
            {state.data.metricSupport.map(support => (
              <p key={support.metric}><strong>{support.metric}:</strong> {support.supported ? 'Supported' : 'Not supported'} — {support.basis}
                {support.limitation ? ` Limitation: ${support.limitation}` : ''}</p>
            ))}
          </details>
        </>
      )}
    </section>
  )
}