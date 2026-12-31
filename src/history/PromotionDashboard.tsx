import { ReportStatus } from './components/ReportStatus.tsx'
import { useReportFilters } from './unifiedFilters.ts'
import { HistorySection, HistoryTable } from './components/HistorySection.tsx'
import { memo } from 'react'
import type { PromotionReport } from '../../shared/history.ts'
import { formatMs, time } from '../format.ts'
import { HistoryWarnings } from './components/HistoryWarnings.tsx'
import { HistoryMetric } from './components/HistoryMetric.tsx'
import { HistoryFilters, type HistoryFilterField } from './components/HistoryFilters.tsx'
import { ExportButton } from './components/ExportButton.tsx'
import { useHistoryReport } from './useHistory.ts'

function Time({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{time.format(at)}</time>
}

const initialFilters: Record<string, string> = { mode: 'rail', line: '', direction: '', station: '', destination: '', from: '', to: '', latestServiceDay: '1' }

const destinationOptions = ['DORAVILLE', 'NORTH SPRINGS', 'AIRPORT', 'HAMILTON E. HOLMES', 'INDIAN CREEK', 'EDGEWOOD/CANDLER PARK', 'BANKHEAD', 'KING MEMORIAL']

const filterFields: HistoryFilterField[] = [
  { type: 'mode' },
  { type: 'line' },
  { type: 'direction' },
  { type: 'station' },
  {
    type: 'custom',
    render: ({ filters, setFilters }) => (
      <label>
        Destination
        {filters.mode === 'bus' ? <input value={filters.destination ?? ''} placeholder="All destinations" onChange={event => setFilters({ ...filters, destination: event.target.value })} /> : <select value={filters.destination ?? ''} onChange={event => setFilters({ ...filters, destination: event.target.value })}>
          <option value="">All destinations</option>
          {destinationOptions.map(dest => <option key={dest} value={dest}>{dest}</option>)}
        </select>}
      </label>
    ),
  },
  { type: 'from' },
  { type: 'to' },
]

export default memo(function PromotionDashboard() {
  const [applied, setApplied] = useReportFilters(initialFilters, 'promotions')
  const { data: report, error, isLoading, stale } = useHistoryReport<PromotionReport>('/api/history/promotions', applied)

  const filters = <HistoryFilters
    fields={filterFields}
    initialFilters={initialFilters}
    appliedFilters={applied}
    onApply={(next) => {
      setApplied(next)
    }}
    showReset={false}
    className="promotion-filters"
  />
  if (!report) return <>{filters}<ReportStatus label="Final service changes" error={error} isLoading={isLoading} stale={stale} /></>

  const { summary, byRoute, byStation, byDirection, byDestination, byHour, byDayOfWeek, chainedSequences, retroactiveDeathGates, cascadingTransferFailures, deathGateReversals, records, warnings, metricSupport, observationCoverage, serviceRange } = report

  return (
    <section className="promotion-dashboard" aria-label="Final service changes Dashboard">
      <h2>Final service changes</h2><ReportStatus label="Final service changes" error={error} generatedAt={report.generatedAt} cache={report.cache} stale={stale} />
      {serviceRange.from && serviceRange.to && <p>Service dates {serviceRange.from} to {serviceRange.to}{warnings.some(warning => warning.code === 'future-bus-service-date') && ' · Includes future service dates (advance feed updates)'}</p>}
      <ExportButton kind="promotions" params={applied} />

      {filters}

      <HistoryWarnings warnings={warnings} />

      <HistorySection className="promotion-section" title={<>Summary</>}>
        <div className="promotion-summary-grid">
          <HistoryMetric variant="promotion" label={applied.mode === 'bus' ? 'Final-service cancellation changes (by boarding stop)' : 'Total confirmed Ultimate Promotions'} value={summary.totalPromotions.toLocaleString()} />
          <HistoryMetric variant="promotion" label="By level" value={
            <>
              <span className="promotion-level-badge route">{summary.routeLevel} route</span>
              <span className="promotion-level-badge station">{summary.stationLevel} station</span>
              <span className="promotion-level-badge destination">{summary.destinationLevel} destination</span>
              <span className="promotion-level-badge journey">{summary.journeyLevel} journey</span>
            </>
          } />
          <HistoryMetric variant="promotion" label="Chained promotions" value={summary.chainedPromotions} />
          <HistoryMetric variant="promotion" label="Retroactive final-departure changes" value={summary.retroactiveDeathGates} />
          <HistoryMetric variant="promotion" label="Cascading transfer failures" value={summary.cascadingTransferFailures} />
          <HistoryMetric variant="promotion" label="final-departure change reversals" value={summary.deathGateReversals} />
          <HistoryMetric variant="promotion" label="Historical reconstructions" value={summary.historicalReconstructions} />
          <HistoryMetric variant="promotion" label="Observed in real time" value={summary.observedInRealTime} />
          <HistoryMetric variant="promotion" label="Average service window reduction" value={formatMs(summary.averageServiceWindowReductionMs)} />
          <HistoryMetric variant="promotion" label="Median service window reduction" value={formatMs(summary.medianServiceWindowReductionMs)} />
          <HistoryMetric variant="promotion" label="Largest confirmed service window reduction" value={formatMs(summary.maxServiceWindowReductionMs)} />
          <HistoryMetric variant="promotion" label="Scheduled departures in range" value={summary.scheduledDepartures.toLocaleString()} />
          <HistoryMetric variant="promotion" label="Days with final-service changes" value={observationCoverage.daysWithPromotions} />
          <HistoryMetric variant="promotion" label="Feed evidence availability" value={observationCoverage.daysWithObservations === undefined ? 'Unavailable in this cached report' :
            <>
              {observationCoverage.daysWithObservations} / {observationCoverage.totalServiceDays} days
              {' '}({Math.round(observationCoverage.completeness * 100)}% of days, {observationCoverage.sampleSize.toLocaleString()} {applied.mode === 'bus' ? 'archived trip updates' : 'evidence samples'})
            </>
          } />
        </div>
        <p className="panel-note">A day with feed evidence does not imply full-day collection or verified vehicle operation. Days with final-service changes are counted separately.</p>
      </HistorySection>

      <HistorySection className="promotion-section" title={<>By Route ({byRoute.length})</>}>
        {byRoute.length === 0 ? <p>No data.</p> : (
          <HistoryTable className="promotion-table">
            <thead>
              <tr>
                <th>Route</th>
                <th>Promotions</th>
                <th>Route</th>
                <th>Station</th>
                <th>Destination</th>
                <th>Journey</th>
                <th>Chained</th>
                <th>Retro. final-departure changes</th>
                <th>Cascade Failures</th>
                <th>Reversals</th>
                <th>Median Reduction</th>
                <th>Max Reduction</th>
              </tr>
            </thead>
            <tbody>
              {byRoute.map(g => (
                <tr key={g.label}>
                  <td>{g.label}</td>
                  <td>{g.promotions}</td>
                  <td>{g.routeLevel}</td>
                  <td>{g.stationLevel}</td>
                  <td>{g.destinationLevel}</td>
                  <td>{g.journeyLevel}</td>
                  <td>{g.chained}</td>
                  <td>{g.retroactiveDeathGates}</td>
                  <td>{g.cascadingTransferFailures}</td>
                  <td>{g.deathGateReversals}</td>
                  <td>{formatMs(g.medianServiceWindowReductionMs)}</td>
                  <td>{formatMs(g.maxServiceWindowReductionMs)}</td>
                </tr>
              ))}
            </tbody>
          </HistoryTable>
        )}
      </HistorySection>

      <HistorySection className="promotion-section" title={<>By Station ({byStation.length})</>}>
        {byStation.length === 0 ? <p>No data.</p> : (
          <HistoryTable className="promotion-table">
            <thead>
              <tr>
                <th>Station</th>
                <th>Promotions</th>
                <th>Route</th>
                <th>Station</th>
                <th>Destination</th>
                <th>Journey</th>
                <th>Chained</th>
                <th>Retro. final-departure changes</th>
                <th>Cascade Failures</th>
                <th>Reversals</th>
                <th>Median Reduction</th>
                <th>Max Reduction</th>
              </tr>
            </thead>
            <tbody>
              {byStation.map(g => (
                <tr key={g.label}>
                  <td>{g.label}</td>
                  <td>{g.promotions}</td>
                  <td>{g.routeLevel}</td>
                  <td>{g.stationLevel}</td>
                  <td>{g.destinationLevel}</td>
                  <td>{g.journeyLevel}</td>
                  <td>{g.chained}</td>
                  <td>{g.retroactiveDeathGates}</td>
                  <td>{g.cascadingTransferFailures}</td>
                  <td>{g.deathGateReversals}</td>
                  <td>{formatMs(g.medianServiceWindowReductionMs)}</td>
                  <td>{formatMs(g.maxServiceWindowReductionMs)}</td>
                </tr>
              ))}
            </tbody>
          </HistoryTable>
        )}
      </HistorySection>

      <HistorySection className="promotion-section" title={<>By Direction ({byDirection.length})</>}>
        {byDirection.length === 0 ? <p>No data.</p> : (
          <HistoryTable className="promotion-table">
            <thead>
              <tr>
                <th>Direction</th>
                <th>Promotions</th>
                <th>Route</th>
                <th>Station</th>
                <th>Destination</th>
                <th>Journey</th>
                <th>Chained</th>
                <th>Retro. final-departure changes</th>
                <th>Cascade Failures</th>
                <th>Reversals</th>
                <th>Median Reduction</th>
                <th>Max Reduction</th>
              </tr>
            </thead>
            <tbody>
              {byDirection.map(g => (
                <tr key={g.label}>
                  <td>{g.label}</td>
                  <td>{g.promotions}</td>
                  <td>{g.routeLevel}</td>
                  <td>{g.stationLevel}</td>
                  <td>{g.destinationLevel}</td>
                  <td>{g.journeyLevel}</td>
                  <td>{g.chained}</td>
                  <td>{g.retroactiveDeathGates}</td>
                  <td>{g.cascadingTransferFailures}</td>
                  <td>{g.deathGateReversals}</td>
                  <td>{formatMs(g.medianServiceWindowReductionMs)}</td>
                  <td>{formatMs(g.maxServiceWindowReductionMs)}</td>
                </tr>
              ))}
            </tbody>
          </HistoryTable>
        )}
      </HistorySection>

      <HistorySection className="promotion-section" title={<>By Destination ({byDestination.length})</>}>
        {byDestination.length === 0 ? <p>No data.</p> : (
          <HistoryTable className="promotion-table">
            <thead>
              <tr>
                <th>Destination</th>
                <th>Promotions</th>
                <th>Route</th>
                <th>Station</th>
                <th>Destination</th>
                <th>Journey</th>
                <th>Chained</th>
                <th>Retro. final-departure changes</th>
                <th>Cascade Failures</th>
                <th>Reversals</th>
                <th>Median Reduction</th>
                <th>Max Reduction</th>
              </tr>
            </thead>
            <tbody>
              {byDestination.map(g => (
                <tr key={g.label}>
                  <td>{g.label}</td>
                  <td>{g.promotions}</td>
                  <td>{g.routeLevel}</td>
                  <td>{g.stationLevel}</td>
                  <td>{g.destinationLevel}</td>
                  <td>{g.journeyLevel}</td>
                  <td>{g.chained}</td>
                  <td>{g.retroactiveDeathGates}</td>
                  <td>{g.cascadingTransferFailures}</td>
                  <td>{g.deathGateReversals}</td>
                  <td>{formatMs(g.medianServiceWindowReductionMs)}</td>
                  <td>{formatMs(g.maxServiceWindowReductionMs)}</td>
                </tr>
              ))}
            </tbody>
          </HistoryTable>
        )}
      </HistorySection>

      <HistorySection className="promotion-section" title={<>By Hour ({byHour.length})</>}>
        {byHour.length === 0 ? <p>No data.</p> : (
          <HistoryTable className="promotion-table">
            <thead>
              <tr>
                <th>Hour</th>
                <th>Promotions</th>
                <th>Route</th>
                <th>Station</th>
                <th>Destination</th>
                <th>Journey</th>
                <th>Chained</th>
                <th>Retro. final-departure changes</th>
                <th>Cascade Failures</th>
                <th>Reversals</th>
                <th>Median Reduction</th>
                <th>Max Reduction</th>
              </tr>
            </thead>
            <tbody>
              {byHour.map(g => (
                <tr key={g.label}>
                  <td>{g.label}</td>
                  <td>{g.promotions}</td>
                  <td>{g.routeLevel}</td>
                  <td>{g.stationLevel}</td>
                  <td>{g.destinationLevel}</td>
                  <td>{g.journeyLevel}</td>
                  <td>{g.chained}</td>
                  <td>{g.retroactiveDeathGates}</td>
                  <td>{g.cascadingTransferFailures}</td>
                  <td>{g.deathGateReversals}</td>
                  <td>{formatMs(g.medianServiceWindowReductionMs)}</td>
                  <td>{formatMs(g.maxServiceWindowReductionMs)}</td>
                </tr>
              ))}
            </tbody>
          </HistoryTable>
        )}
      </HistorySection>

      <HistorySection className="promotion-section" title={<>By Day of Week ({byDayOfWeek.length})</>}>
        {byDayOfWeek.length === 0 ? <p>No data.</p> : (
          <HistoryTable className="promotion-table">
            <thead>
              <tr>
                <th>Day</th>
                <th>Promotions</th>
                <th>Route</th>
                <th>Station</th>
                <th>Destination</th>
                <th>Journey</th>
                <th>Chained</th>
                <th>Retro. final-departure changes</th>
                <th>Cascade Failures</th>
                <th>Reversals</th>
                <th>Median Reduction</th>
                <th>Max Reduction</th>
              </tr>
            </thead>
            <tbody>
              {byDayOfWeek.map(g => (
                <tr key={g.label}>
                  <td>{g.label}</td>
                  <td>{g.promotions}</td>
                  <td>{g.routeLevel}</td>
                  <td>{g.stationLevel}</td>
                  <td>{g.destinationLevel}</td>
                  <td>{g.journeyLevel}</td>
                  <td>{g.chained}</td>
                  <td>{g.retroactiveDeathGates}</td>
                  <td>{g.cascadingTransferFailures}</td>
                  <td>{g.deathGateReversals}</td>
                  <td>{formatMs(g.medianServiceWindowReductionMs)}</td>
                  <td>{formatMs(g.maxServiceWindowReductionMs)}</td>
                </tr>
              ))}
            </tbody>
          </HistoryTable>
        )}
      </HistorySection>

      {chainedSequences.length > 0 && (
        <HistorySection className="promotion-section" title={<>Chained Promotion Sequences ({chainedSequences.length})</>}>
          <HistoryTable className="promotion-table">
            <thead>
              <tr>
                <th>Line</th>
                <th>Direction</th>
                <th>Station</th>
                <th>Destination</th>
                <th>From</th>
                <th>To</th>
                <th>Promotions</th>
                <th>Chained</th>
                <th>Max Reduction</th>
              </tr>
            </thead>
            <tbody>
              {chainedSequences.map(seq => (
                <tr key={seq.from + '-' + seq.to}>
                  <td>{seq.line}</td>
                  <td>{seq.direction}</td>
                  <td>{seq.station ?? '—'}</td>
                  <td>{seq.destination ?? '—'}</td>
                  <td><Time at={seq.from} /></td>
                  <td><Time at={seq.to} /></td>
                  <td>{seq.promotions}</td>
                  <td>{seq.chained ? 'Yes' : 'No'}</td>
                  <td>{formatMs(seq.maxReductionMs)}</td>
                </tr>
              ))}
            </tbody>
          </HistoryTable>
        </HistorySection>
      )}

      {retroactiveDeathGates.length > 0 && (
        <HistorySection className="promotion-section" title={<>Retroactive final-departure changes ({retroactiveDeathGates.length})</>}>
          <HistoryTable className="promotion-table">
            <thead>
              <tr>
                <th>Line</th>
                <th>Direction</th>
                <th>Station</th>
                <th>Destination</th>
                <th>Service Date</th>
                <th>{applied.mode === 'bus' ? 'Original last scheduled boarding' : 'Original Final Departure'}</th>
                <th>Promoted Final Departure</th>
                <th>Reduction</th>
                <th>Detected At</th>
              </tr>
            </thead>
            <tbody>
              {retroactiveDeathGates.map(r => (
                <tr key={r.id}>
                  <td>{r.line}</td>
                  <td>{r.direction}</td>
                  <td>{r.station ?? '—'}</td>
                  <td>{r.destination}</td>
                  <td>{r.serviceDate}</td>
                  <td><Time at={r.originalScheduledDeparture} /></td>
                  <td><Time at={r.revisedFinalDeparture} /></td>
                  <td>{formatMs(r.departureDeadlineChangeMs)}</td>
                  <td><Time at={r.at} /></td>
                </tr>
              ))}
            </tbody>
          </HistoryTable>
        </HistorySection>
      )}

      {cascadingTransferFailures.length > 0 && (
        <HistorySection className="promotion-section" title={<>Cascading Transfer Failures ({cascadingTransferFailures.length})</>}>
          <HistoryTable className="promotion-table">
            <thead>
              <tr>
                <th>Origin Line</th>
                <th>Origin Direction</th>
                <th>Origin Station</th>
                <th>Destination Line</th>
                <th>Destination Direction</th>
                <th>Destination Station</th>
                <th>Failed Connection</th>
                <th>Mode</th>
                <th>Service Date</th>
                <th>Detected At</th>
              </tr>
            </thead>
            <tbody>
              {cascadingTransferFailures.map(f => (
                <tr key={f.promotionId + '-' + f.at}>
                  <td>{f.originLine}</td>
                  <td>{f.originDirection}</td>
                  <td>{f.originStation}</td>
                  <td>{f.destinationLine}</td>
                  <td>{f.destinationDirection}</td>
                  <td>{f.destinationStation}</td>
                  <td>{f.failedConnection}</td>
                  <td>{f.mode}</td>
                  <td>{f.serviceDate}</td>
                  <td><Time at={f.at} /></td>
                </tr>
              ))}
            </tbody>
          </HistoryTable>
        </HistorySection>
      )}

      {deathGateReversals.length > 0 && (
        <HistorySection className="promotion-section" title={<>final-departure change Reversals ({deathGateReversals.length})</>}>
          <HistoryTable className="promotion-table">
            <thead>
              <tr>
                <th>Line</th>
                <th>Direction</th>
                <th>Station</th>
                <th>Destination</th>
                <th>Service Date</th>
                <th>Original Deadline</th>
                <th>Promoted Deadline</th>
                <th>Restored Deadline</th>
                <th>Reversed At</th>
              </tr>
            </thead>
            <tbody>
              {deathGateReversals.map(r => (
                <tr key={r.promotionId + '-' + r.reversedAt}>
                  <td>{r.line}</td>
                  <td>{r.direction}</td>
                  <td>{r.station ?? '—'}</td>
                  <td>{r.destination}</td>
                  <td>{r.serviceDate}</td>
                  <td><Time at={r.originalDeadline} /></td>
                  <td><Time at={r.promotedDeadline} /></td>
                  <td><Time at={r.restoredDeadline} /></td>
                  <td><Time at={r.reversedAt} /></td>
                </tr>
              ))}
            </tbody>
          </HistoryTable>
        </HistorySection>
      )}

      <HistorySection className="promotion-section" title={<>Individual Promotions ({records.length})</>}>
        {records.length === 0 ? <p>No data.</p> : (
          <HistoryTable className="promotion-table">
            <thead>
              <tr>
                <th>Line</th>
                <th>Direction</th>
                <th>Station</th>
                <th>Destination</th>
                <th>Service Date</th>
                <th>Level</th>
                <th>{applied.mode === 'bus' ? 'Original last scheduled boarding' : 'Original Final Departure'}</th>
                <th>{applied.mode === 'bus' ? 'Remaining last scheduled boarding' : 'Revised Final Departure'}</th>
                <th>Reduction</th>
                <th>Cancellations</th>
                <th>Short-Turn</th>
                <th>Retro. final-departure change</th>
                <th>Cascade Failure</th>
                <th>final-departure change Reversal</th>
                <th>Historical</th>
                <th>Reason</th>
                <th>Detected At</th>
              </tr>
            </thead>
            <tbody>
              {records.map(r => (
                <tr key={r.id}>
                  <td>{r.line}</td>
                  <td>{r.direction}</td>
                  <td>{r.station ?? '—'}</td>
                  <td>{r.destination}</td>
                  <td>{r.serviceDate}</td>
                  <td><span className={`promotion-level-badge ${r.level}`}>{r.level}</span></td>
                  <td><Time at={r.originalScheduledDeparture} /></td>
                  <td><Time at={r.revisedFinalDeparture} /></td>
                  <td>{formatMs(r.departureDeadlineChangeMs)}</td>
                  <td>{r.cancellationCount}</td>
                  <td>{r.shortTurn ? 'Yes' : 'No'}</td>
                  <td>{r.retroactiveDeathGate ? 'Yes' : 'No'}</td>
                  <td>{r.cascadingTransferFailure ? 'Yes' : 'No'}</td>
                  <td>{r.deathGateReversal ? 'Yes' : 'No'}</td>
                  <td>{r.historicalReconstruction ? 'Reconstruction' : 'Real-time'}</td>
                  <td>{r.promotionReason}</td>
                  <td><Time at={r.at} /></td>
                </tr>
              ))}
            </tbody>
          </HistoryTable>
        )}
      </HistorySection>

      <HistorySection className="promotion-section" title={<>Metric Support</>}>
        <ul className="promotion-metric-list">
          {metricSupport.map(m => (
            <li key={m.metric} className={m.supported ? 'supported' : 'unsupported'}>
              <strong>{m.metric}</strong>
              <span className={`metric-badge ${m.supported ? 'yes' : 'no'}`}>
                {m.supported ? 'Supported' : 'Not supported'}
              </span>
              {m.basis && <p className="metric-basis">{m.basis}</p>}
              {m.limitation && <p className="metric-limitation">{m.limitation}</p>}
            </li>
          ))}
        </ul>
      </HistorySection>
    </section>
  )
})
