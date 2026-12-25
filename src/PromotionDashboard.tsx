import { memo, useEffect, useState } from 'react'
import type { PromotionReport } from '../shared/history.ts'
import { isDisconnected, useConnectivity } from './connectivity.ts'
import { fetchJson } from './transitApi.ts'
import { formatMs, time } from './format.ts'
import { HistoryWarnings } from './components/HistoryWarnings.tsx'
import { HistoryMetric } from './components/HistoryMetric.tsx'
import { HistoryFilters, type HistoryFilterField } from './components/HistoryFilters.tsx'

function Time({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{time.format(at)}</time>
}

async function promotionJson<T>(query: string, signal?: AbortSignal): Promise<T> {
  return fetchJson<T>('/api/history/promotions' + query, { signal })
}

const initialFilters: Record<string, string> = { mode: 'rail', line: '', direction: '', station: '', destination: '', from: '', to: '' }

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
        <select value={filters.destination ?? ''} onChange={event => setFilters({ ...filters, destination: event.target.value })}>
          <option value="">All destinations</option>
          {destinationOptions.map(dest => <option key={dest} value={dest}>{dest}</option>)}
        </select>
      </label>
    ),
  },
  { type: 'from' },
  { type: 'to' },
]

export default memo(function PromotionDashboard() {
  const [applied, setApplied] = useState<Record<string, string>>({ ...initialFilters })
  const [report, setReport] = useState<PromotionReport>()
  const [failed, setFailed] = useState(false)
  const { status } = useConnectivity()
  const disconnected = isDisconnected(status)

  useEffect(() => {
    if (disconnected) return
    const abort = new AbortController()
    const query = new URLSearchParams({
      mode: applied.mode,
      line: applied.line,
      direction: applied.direction,
      station: applied.station,
      destination: applied.destination,
      from: applied.from,
      to: applied.to,
      latestServiceDay: '1',
    }).toString()
    void promotionJson<PromotionReport>('?' + query, abort.signal).then(data => {
      if (abort.signal.aborted) return
      setReport(data); setFailed(false)
    }, () => {
      if (abort.signal.aborted) return
      setFailed(true)
    })
    return () => abort.abort()
  }, [applied, disconnected])

  const filters = <HistoryFilters
    fields={filterFields}
    initialFilters={initialFilters}
    onApply={(next) => {
      setApplied(next)
      setReport(undefined)
      setFailed(false)
    }}
    showReset={false}
    className="promotion-filters"
  />
  if (!report) return <>{filters}<p role="status">{failed ? 'Promotion report unavailable.' : 'Loading promotion report…'}</p></>

  const { summary, byRoute, byStation, byDirection, byDestination, byHour, byDayOfWeek, chainedSequences, retroactiveDeathGates, cascadingTransferFailures, deathGateReversals, records, warnings, metricSupport, observationCoverage, serviceRange } = report

  return (
    <section className="promotion-dashboard" aria-label="Promotionfinity Dashboard">
      <h2>Promotionfinity</h2>
      {serviceRange.from && serviceRange.to && <p>Service dates {serviceRange.from} to {serviceRange.to}</p>}

      {filters}

      <HistoryWarnings warnings={warnings} />

      <section className="promotion-section">
        <h3>Summary</h3>
        <div className="promotion-summary-grid">
          <HistoryMetric variant="promotion" label="Total confirmed Ultimate Promotions" value={summary.totalPromotions.toLocaleString()} />
          <HistoryMetric variant="promotion" label="By level" value={
            <>
              <span className="promotion-level-badge route">{summary.routeLevel} route</span>
              <span className="promotion-level-badge station">{summary.stationLevel} station</span>
              <span className="promotion-level-badge destination">{summary.destinationLevel} destination</span>
              <span className="promotion-level-badge journey">{summary.journeyLevel} journey</span>
            </>
          } />
          <HistoryMetric variant="promotion" label="Chained promotions" value={summary.chainedPromotions} />
          <HistoryMetric variant="promotion" label="Retroactive Death Gates" value={summary.retroactiveDeathGates} />
          <HistoryMetric variant="promotion" label="Cascading transfer failures" value={summary.cascadingTransferFailures} />
          <HistoryMetric variant="promotion" label="Death Gate reversals" value={summary.deathGateReversals} />
          <HistoryMetric variant="promotion" label="Historical reconstructions" value={summary.historicalReconstructions} />
          <HistoryMetric variant="promotion" label="Observed in real time" value={summary.observedInRealTime} />
          <HistoryMetric variant="promotion" label="Average service window reduction" value={formatMs(summary.averageServiceWindowReductionMs)} />
          <HistoryMetric variant="promotion" label="Median service window reduction" value={formatMs(summary.medianServiceWindowReductionMs)} />
          <HistoryMetric variant="promotion" label="Largest confirmed service window reduction" value={formatMs(summary.maxServiceWindowReductionMs)} />
          <HistoryMetric variant="promotion" label="Scheduled departures in range" value={summary.scheduledDepartures.toLocaleString()} />
          <HistoryMetric variant="promotion" label="Observation coverage" value={
            <>
              {observationCoverage.daysWithPromotions} / {observationCoverage.totalServiceDays} days
              ({Math.round(observationCoverage.completeness * 100)}% completeness, {observationCoverage.sampleSize} samples)
            </>
          } />
        </div>
      </section>

      <section className="promotion-section">
        <h3>By Route ({byRoute.length})</h3>
        {byRoute.length === 0 ? <p>No data.</p> : (
          <table className="promotion-table">
            <thead>
              <tr>
                <th>Route</th>
                <th>Promotions</th>
                <th>Route</th>
                <th>Station</th>
                <th>Destination</th>
                <th>Journey</th>
                <th>Chained</th>
                <th>Retro. Death Gates</th>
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
          </table>
        )}
      </section>

      <section className="promotion-section">
        <h3>By Station ({byStation.length})</h3>
        {byStation.length === 0 ? <p>No data.</p> : (
          <table className="promotion-table">
            <thead>
              <tr>
                <th>Station</th>
                <th>Promotions</th>
                <th>Route</th>
                <th>Station</th>
                <th>Destination</th>
                <th>Journey</th>
                <th>Chained</th>
                <th>Retro. Death Gates</th>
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
          </table>
        )}
      </section>

      <section className="promotion-section">
        <h3>By Direction ({byDirection.length})</h3>
        {byDirection.length === 0 ? <p>No data.</p> : (
          <table className="promotion-table">
            <thead>
              <tr>
                <th>Direction</th>
                <th>Promotions</th>
                <th>Route</th>
                <th>Station</th>
                <th>Destination</th>
                <th>Journey</th>
                <th>Chained</th>
                <th>Retro. Death Gates</th>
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
          </table>
        )}
      </section>

      <section className="promotion-section">
        <h3>By Destination ({byDestination.length})</h3>
        {byDestination.length === 0 ? <p>No data.</p> : (
          <table className="promotion-table">
            <thead>
              <tr>
                <th>Destination</th>
                <th>Promotions</th>
                <th>Route</th>
                <th>Station</th>
                <th>Destination</th>
                <th>Journey</th>
                <th>Chained</th>
                <th>Retro. Death Gates</th>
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
          </table>
        )}
      </section>

      <section className="promotion-section">
        <h3>By Hour ({byHour.length})</h3>
        {byHour.length === 0 ? <p>No data.</p> : (
          <table className="promotion-table">
            <thead>
              <tr>
                <th>Hour</th>
                <th>Promotions</th>
                <th>Route</th>
                <th>Station</th>
                <th>Destination</th>
                <th>Journey</th>
                <th>Chained</th>
                <th>Retro. Death Gates</th>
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
          </table>
        )}
      </section>

      <section className="promotion-section">
        <h3>By Day of Week ({byDayOfWeek.length})</h3>
        {byDayOfWeek.length === 0 ? <p>No data.</p> : (
          <table className="promotion-table">
            <thead>
              <tr>
                <th>Day</th>
                <th>Promotions</th>
                <th>Route</th>
                <th>Station</th>
                <th>Destination</th>
                <th>Journey</th>
                <th>Chained</th>
                <th>Retro. Death Gates</th>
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
          </table>
        )}
      </section>

      {chainedSequences.length > 0 && (
        <section className="promotion-section">
          <h3>Chained Promotion Sequences ({chainedSequences.length})</h3>
          <table className="promotion-table">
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
          </table>
        </section>
      )}

      {retroactiveDeathGates.length > 0 && (
        <section className="promotion-section">
          <h3>Retroactive Death Gates ({retroactiveDeathGates.length})</h3>
          <table className="promotion-table">
            <thead>
              <tr>
                <th>Line</th>
                <th>Direction</th>
                <th>Station</th>
                <th>Destination</th>
                <th>Service Date</th>
                <th>Original Final Departure</th>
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
          </table>
        </section>
      )}

      {cascadingTransferFailures.length > 0 && (
        <section className="promotion-section">
          <h3>Cascading Transfer Failures ({cascadingTransferFailures.length})</h3>
          <table className="promotion-table">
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
          </table>
        </section>
      )}

      {deathGateReversals.length > 0 && (
        <section className="promotion-section">
          <h3>Death Gate Reversals ({deathGateReversals.length})</h3>
          <table className="promotion-table">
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
          </table>
        </section>
      )}

      <section className="promotion-section">
        <h3>Individual Promotions ({records.length})</h3>
        {records.length === 0 ? <p>No data.</p> : (
          <table className="promotion-table">
            <thead>
              <tr>
                <th>Line</th>
                <th>Direction</th>
                <th>Station</th>
                <th>Destination</th>
                <th>Service Date</th>
                <th>Level</th>
                <th>Original Final Departure</th>
                <th>Revised Final Departure</th>
                <th>Reduction</th>
                <th>Cancellations</th>
                <th>Short-Turn</th>
                <th>Retro. Death Gate</th>
                <th>Cascade Failure</th>
                <th>Death Gate Reversal</th>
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
          </table>
        )}
      </section>

      <section className="promotion-section">
        <h3>Metric Support</h3>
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
      </section>
    </section>
  )
})
