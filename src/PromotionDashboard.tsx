import { memo, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { atlantaZone } from '../shared/atlantaTime.ts'
import { stationKey } from '../shared/stationNames.ts'
import type { PromotionReport, DataQualityWarning } from '../shared/history.ts'
import { railLines, railStations } from './railNetwork.ts'
import { isDisconnected, useConnectivity } from './connectivity.ts'
import { fetchApi } from './transitApi.ts'
import { formatMs } from './format.ts'

const clock = new Intl.DateTimeFormat('en-US', {
  timeZone: atlantaZone, weekday: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
})

function Time({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{clock.format(at)}</time>
}

function SeverityBadge({ severity }: { severity: DataQualityWarning['severity'] }) {
  const label = { info: 'Info', warning: 'Warning', error: 'Error' }[severity]
  return <span className={`severity severity-${severity}`}>{label}</span>
}

function Warnings({ warnings }: { warnings: DataQualityWarning[] }) {
  if (warnings.length === 0) return <p>No data quality warnings.</p>
  return (
    <ul>
      {warnings.map(warning => (
        <li key={warning.code}>
          <SeverityBadge severity={warning.severity} /> {warning.message} <span className="warning-code">({warning.code})</span>
        </li>
      ))}
    </ul>
  )
}

function PromotionMetric({ label, value, note }: { label: string; value: React.ReactNode; note?: string }) {
  return (
    <div className="promotion-metric">
      <div>
        <div className="promotion-metric-value">{value}</div>
        <div className="promotion-metric-label">{label}</div>
        {note && <div className="promotion-metric-note">{note}</div>}
      </div>
    </div>
  )
}

interface PromotionFilters {
  mode: string
  line: string
  direction: string
  station: string
  destination: string
  from: string
  to: string
}

async function promotionJson<T>(query: string, signal?: AbortSignal): Promise<T> {
  const response = await fetchApi('/api/history/promotions' + query, { signal })
  if (!response.ok) throw new Error('Promotion report is unavailable')
  return response.json() as Promise<T>
}

export default memo(function PromotionDashboard() {
  const initial: PromotionFilters = { mode: 'rail', line: '', direction: '', station: '', destination: '', from: '', to: '' }
  const [filters, setFilters] = useState<PromotionFilters>(initial)
  const [report, setReport] = useState<PromotionReport>()
  const [failed, setFailed] = useState(false)
  const { status } = useConnectivity()
  const disconnected = isDisconnected(status)
  const abort = useRef<AbortController | null>(null)
  const [applied, setApplied] = useState<PromotionFilters>(initial)

  useEffect(() => {
    if (disconnected) return
    abort.current = new AbortController()
    const query = new URLSearchParams({
      mode: applied.mode,
      line: applied.line,
      direction: applied.direction,
      station: applied.station,
      destination: applied.destination,
      from: applied.from,
      to: applied.to,
    }).toString()
    void promotionJson<PromotionReport>('?' + query, abort.current.signal).then(data => {
      if (abort.current?.signal.aborted) return
      setReport(data); setFailed(false)
    }, () => {
      if (abort.current?.signal.aborted) return
      setFailed(true)
    })
    return () => abort.current?.abort()
  }, [applied, disconnected])

  function apply(event: FormEvent) {
    event.preventDefault()
    setApplied(filters)
    setReport(undefined)
    setFailed(false)
  }

  const modeOptions = [
    { value: 'rail', label: 'Rail' },
    { value: 'bus', label: 'Bus' },
  ]
  const lineOptions = railLines.map(line => ({ value: line.code, label: line.name }))
  const stationOptions = [...railStations].sort((first, second) => first.name.localeCompare(second.name))
  const destinationOptions = ['DORAVILLE', 'NORTH SPRINGS', 'AIRPORT', 'HAMILTON E. HOLMES', 'INDIAN CREEK', 'EDGEWOOD/CANDLER PARK', 'BANKHEAD', 'KING MEMORIAL']

  if (failed && !report) return <p>Promotion report unavailable.</p>
  if (!report) return <p>Loading promotion report…</p>

  const { summary, byRoute, byStation, byDirection, byDestination, byHour, byDayOfWeek, chainedSequences, retroactiveDeathGates, cascadingTransferFailures, deathGateReversals, records, warnings, metricSupport, observationCoverage } = report

  return (
    <section className="promotion-dashboard" aria-label="Promotionfinity Dashboard">
      <h2>Promotionfinity</h2>
      <form onSubmit={apply} className="promotion-filters">
        <div className="filter-row">
          <label>
            Mode
            <select value={filters.mode} onChange={e => setFilters(f => ({ ...f, mode: e.target.value }))}>
              {modeOptions.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
            </select>
          </label>
          <label>
            Line
            <select value={filters.line} onChange={e => setFilters(f => ({ ...f, line: e.target.value }))}>
              <option value="">All lines</option>
              {lineOptions.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
            </select>
          </label>
          <label>
            Direction
            <select value={filters.direction} onChange={e => setFilters(f => ({ ...f, direction: e.target.value }))}>
              <option value="">All directions</option>
              <option value="N">Northbound</option>
              <option value="S">Southbound</option>
              <option value="E">Eastbound</option>
              <option value="W">Westbound</option>
            </select>
          </label>
        </div>
        <div className="filter-row">
          <label>
            Station
            <select value={filters.station} onChange={e => setFilters(f => ({ ...f, station: e.target.value }))}>
              <option value="">All stations</option>
              {stationOptions.map(opt => <option key={opt.id} value={stationKey(opt.name)}>{opt.name}</option>)}
            </select>
          </label>
          <label>
            Destination
            <select value={filters.destination} onChange={e => setFilters(f => ({ ...f, destination: e.target.value }))}>
              <option value="">All destinations</option>
              {destinationOptions.map(dest => <option key={dest} value={dest}>{dest}</option>)}
            </select>
          </label>
        </div>
        <div className="filter-row">
          <label>
            From (YYYY-MM-DD)
            <input type="date" value={filters.from} onChange={e => setFilters(f => ({ ...f, from: e.target.value }))} />
          </label>
          <label>
            To (YYYY-MM-DD)
            <input type="date" value={filters.to} onChange={e => setFilters(f => ({ ...f, to: e.target.value }))} />
          </label>
        </div>
        <button type="submit">Apply</button>
      </form>

      <Warnings warnings={warnings} />

      <section className="promotion-section">
        <h3>Summary</h3>
        <div className="promotion-summary-grid">
          <PromotionMetric label="Total confirmed Ultimate Promotions" value={summary.totalPromotions.toLocaleString()} />
          <PromotionMetric label="By level" value={
            <>
              <span className="promotion-level-badge route">{summary.routeLevel} route</span>
              <span className="promotion-level-badge station">{summary.stationLevel} station</span>
              <span className="promotion-level-badge destination">{summary.destinationLevel} destination</span>
              <span className="promotion-level-badge journey">{summary.journeyLevel} journey</span>
            </>
          } />
          <PromotionMetric label="Chained promotions" value={summary.chainedPromotions} />
          <PromotionMetric label="Retroactive Death Gates" value={summary.retroactiveDeathGates} />
          <PromotionMetric label="Cascading transfer failures" value={summary.cascadingTransferFailures} />
          <PromotionMetric label="Death Gate reversals" value={summary.deathGateReversals} />
          <PromotionMetric label="Historical reconstructions" value={summary.historicalReconstructions} />
          <PromotionMetric label="Observed in real time" value={summary.observedInRealTime} />
          <PromotionMetric label="Average service window reduction" value={formatMs(summary.averageServiceWindowReductionMs)} />
          <PromotionMetric label="Median service window reduction" value={formatMs(summary.medianServiceWindowReductionMs)} />
          <PromotionMetric label="Largest confirmed service window reduction" value={formatMs(summary.maxServiceWindowReductionMs)} />
          <PromotionMetric label="Scheduled departures in range" value={summary.scheduledDepartures.toLocaleString()} />
          <PromotionMetric label="Observation coverage" value={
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