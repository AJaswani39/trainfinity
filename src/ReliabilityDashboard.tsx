import { memo, useEffect, useState } from 'react'
import { Clock, AlertTriangle, TrendingDown, TrendingUp, AlertCircle, CheckCircle, XCircle, MinusCircle, HelpCircle } from 'lucide-react'
import { stationKey } from '../shared/stationNames.ts'
import type { ReliabilityReport, TransferMode, RiskClassification } from '../shared/history.ts'
import { railLines, railStations } from './railNetwork.ts'
import { isDisconnected, useConnectivity } from './connectivity.ts'
import { fetchJson } from './transitApi.ts'
import { formatMs, time } from './format.ts'
import { HistoryWarnings } from './components/HistoryWarnings.tsx'
import { HistoryMetric } from './components/HistoryMetric.tsx'
import { HistoryFilters, type HistoryFilterField } from './components/HistoryFilters.tsx'

function Time({ at }: { at: number }) {
  return <time dateTime={new Date(at).toISOString()}>{time.format(at)}</time>
}

function RiskBadge({ classification }: { classification: RiskClassification }) {
  const icons = {
    comfortable: <CheckCircle size={14} aria-hidden="true" />,
    narrow: <AlertTriangle size={14} aria-hidden="true" />,
    critical: <AlertCircle size={14} aria-hidden="true" />,
    infeasible: <XCircle size={14} aria-hidden="true" />,
    unknown: <HelpCircle size={14} aria-hidden="true" />,
  }
  const labels = {
    comfortable: 'Comfortable',
    narrow: 'Narrow',
    critical: 'Critical',
    infeasible: 'Infeasible',
    unknown: 'Unknown',
  }
  return (
    <span className={`risk-badge risk-${classification}`}>
      {icons[classification]} {labels[classification]}
    </span>
  )
}

async function reliabilityJson<T>(query: string, signal?: AbortSignal): Promise<T> {
  return fetchJson<T>('/api/history/reliability' + query, { signal })
}

const initialFilters: Record<string, string> = {
  mode: 'rail', line: '', direction: '', station: '', destination: '', transferStation: '',
  incomingRoute: '', connectingRoute: '', transferMode: '', timeOfDay: '', dayOfWeek: '',
  finalConnectionsOnly: 'false', evidenceQuality: 'all', from: '', to: '',
}

const destinationOptions = ['DORAVILLE', 'NORTH SPRINGS', 'AIRPORT', 'HAMILTON E. HOLMES', 'INDIAN CREEK', 'EDGEWOOD/CANDLER PARK', 'BANKHEAD', 'KING MEMORIAL']
const transferModeOptions: { value: TransferMode; label: string }[] = [
  { value: 'rail-to-rail', label: 'Rail → Rail' },
  { value: 'rail-to-bus', label: 'Rail → Bus' },
  { value: 'bus-to-rail', label: 'Bus → Rail' },
  { value: 'bus-to-bus', label: 'Bus → Bus' },
]
const evidenceQualityOptions = [
  { value: 'all', label: 'All evidence' },
  { value: 'scheduled', label: 'Scheduled only' },
  { value: 'predicted', label: 'Predicted only' },
  { value: 'observed', label: 'Observed only' },
]
const dayOfWeekOptions = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

const filterFields: HistoryFilterField[] = [
  { type: 'mode' },
  { type: 'line' },
  { type: 'direction' },
  { type: 'station' },
  {
    type: 'custom',
    render: ({ filters, setFilters }) => (
      <label>
        Transfer Station
        <select value={filters.transferStation ?? ''} onChange={event => setFilters({ ...filters, transferStation: event.target.value })}>
          <option value="">All stations</option>
          {railStations.map(station => <option key={station.id} value={stationKey(station.name)}>{station.name}</option>)}
        </select>
      </label>
    ),
  },
  {
    type: 'custom',
    render: ({ filters, setFilters }) => (
      <label>
        Incoming Route
        <select value={filters.incomingRoute ?? ''} onChange={event => setFilters({ ...filters, incomingRoute: event.target.value })}>
          <option value="">All routes</option>
          {railLines.map(line => <option key={line.code} value={line.code}>{line.name}</option>)}
        </select>
      </label>
    ),
  },
  {
    type: 'custom',
    render: ({ filters, setFilters }) => (
      <label>
        Connecting Route
        <select value={filters.connectingRoute ?? ''} onChange={event => setFilters({ ...filters, connectingRoute: event.target.value })}>
          <option value="">All routes</option>
          {railLines.map(line => <option key={line.code} value={line.code}>{line.name}</option>)}
        </select>
      </label>
    ),
  },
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
  {
    type: 'custom',
    render: ({ filters, setFilters }) => (
      <label>
        Transfer Mode
        <select value={filters.transferMode ?? ''} onChange={event => setFilters({ ...filters, transferMode: event.target.value })}>
          <option value="">All modes</option>
          {transferModeOptions.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
        </select>
      </label>
    ),
  },
  {
    type: 'custom',
    render: ({ filters, setFilters }) => (
      <label>
        Evidence Quality
        <select value={filters.evidenceQuality ?? ''} onChange={event => setFilters({ ...filters, evidenceQuality: event.target.value })}>
          {evidenceQualityOptions.map(opt => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
        </select>
      </label>
    ),
  },
  {
    type: 'custom',
    render: ({ filters, setFilters }) => (
      <label>
        Time of Day (0-23)
        <input type="number" min="0" max="23" value={filters.timeOfDay ?? ''} onChange={event => setFilters({ ...filters, timeOfDay: event.target.value })} />
      </label>
    ),
  },
  {
    type: 'custom',
    render: ({ filters, setFilters }) => (
      <label>
        Day of Week
        <select value={filters.dayOfWeek ?? ''} onChange={event => setFilters({ ...filters, dayOfWeek: event.target.value })}>
          <option value="">All days</option>
          {dayOfWeekOptions.map(day => <option key={day} value={day}>{day}</option>)}
        </select>
      </label>
    ),
  },
  {
    type: 'custom',
    render: ({ filters, setFilters }) => (
      <label className="checkbox-label">
        <input
          type="checkbox"
          checked={filters.finalConnectionsOnly === 'true'}
          onChange={event => setFilters({ ...filters, finalConnectionsOnly: String(event.target.checked) })}
        />
        Final connections only
      </label>
    ),
  },
  { type: 'from' },
  { type: 'to' },
]

export default memo(function ReliabilityDashboard() {
  const [applied, setApplied] = useState<Record<string, string>>({ ...initialFilters })
  const [report, setReport] = useState<ReliabilityReport>()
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
      transferStation: applied.transferStation,
      incomingRoute: applied.incomingRoute,
      connectingRoute: applied.connectingRoute,
      transferMode: applied.transferMode,
      timeOfDay: applied.timeOfDay,
      dayOfWeek: applied.dayOfWeek,
      finalConnectionsOnly: applied.finalConnectionsOnly,
      evidenceQuality: applied.evidenceQuality,
      from: applied.from,
      to: applied.to,
      latestServiceDay: '1',
    }).toString()
    void reliabilityJson<ReliabilityReport>('?' + query, abort.signal).then(data => {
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
    onApply={next => {
      setApplied(next)
      setReport(undefined)
      setFailed(false)
    }}
    className="reliability-filters"
  />
  if (!report) return <>{filters}<p role="status">{failed ? 'Reliability report unavailable.' : 'Loading reliability report…'}</p></>

  const {
    summary, connectionsByTransferStation, connectionsByIncomingRoute, connectionsByConnectingRoute,
    connectionsByTransferMode, connectionsByHour, connectionsByDayOfWeek, historicalReliability,
    cascadingStrandEvents, historicalRescues, serviceWindowReductions, riskClassificationCounts,
    transferMarginDistribution, warnings, metricSupport, observationCoverage, serviceRange,
  } = report

  return (
    <section className="reliability-dashboard" aria-label="Reliabilityfinity Dashboard">
      <h2>
        <Clock size={20} aria-hidden="true" /> Reliabilityfinity — Historical Connection Reliability
      </h2>
      <p className="reliability-generated">Report generated <Time at={report.generatedAt} /></p>
      {serviceRange.from && serviceRange.to && <p>Service dates {serviceRange.from} to {serviceRange.to}</p>}

      {filters}

      <HistoryWarnings warnings={warnings} />

      <section className="reliability-section">
        <h3>Summary</h3>
        <div className="reliability-summary-grid">
          <HistoryMetric variant="reliability" label="Total connections analyzed" value={summary.totalConnectionsAnalyzed.toLocaleString()} icon={<TrendingUp size={20} aria-hidden="true" />} />
          <HistoryMetric variant="reliability" label="Scheduled feasible" value={summary.scheduledFeasible.toLocaleString()} note={`${summary.negativeScheduledMargins} negative margins`} icon={<CheckCircle size={20} aria-hidden="true" />} />
          <HistoryMetric variant="reliability" label="Predicted feasible" value={summary.predictedFeasible.toLocaleString()} note={`${summary.negativePredictedMargins} negative margins`} icon={<TrendingUp size={20} aria-hidden="true" />} />
          <HistoryMetric variant="reliability" label="Observed feasible" value={summary.observedFeasible.toLocaleString()} note={`${summary.observedInfeasible} infeasible`} icon={<CheckCircle size={20} aria-hidden="true" />} />
          <HistoryMetric variant="reliability" label="Median scheduled margin" value={formatMs(summary.medianScheduledMarginMs)} icon={<Clock size={20} aria-hidden="true" />} />
          <HistoryMetric variant="reliability" label="Median predicted margin" value={formatMs(summary.medianPredictedMarginMs)} icon={<Clock size={20} aria-hidden="true" />} />
          <HistoryMetric variant="reliability" label="Median observed margin" value={formatMs(summary.medianObservedMarginMs)} icon={<Clock size={20} aria-hidden="true" />} />
          <HistoryMetric variant="reliability" label="P10 scheduled margin" value={formatMs(summary.p10ScheduledMarginMs)} note="10th percentile" icon={<TrendingDown size={20} aria-hidden="true" />} />
          <HistoryMetric variant="reliability" label="P10 predicted margin" value={formatMs(summary.p10PredictedMarginMs)} note="10th percentile" icon={<TrendingDown size={20} aria-hidden="true" />} />
          <HistoryMetric variant="reliability" label="P10 observed margin" value={formatMs(summary.p10ObservedMarginMs)} note="10th percentile" icon={<TrendingDown size={20} aria-hidden="true" />} />
          <HistoryMetric variant="reliability" label="Cancellation-related failures" value={summary.cancellationRelatedFailures.toLocaleString()} icon={<AlertCircle size={20} aria-hidden="true" />} />
          <HistoryMetric variant="reliability" label="Delay-related failures" value={summary.delayRelatedFailures.toLocaleString()} icon={<AlertTriangle size={20} aria-hidden="true" />} />
          <HistoryMetric variant="reliability" label="Final-connection vulnerabilities" value={summary.finalConnectionVulnerabilities.toLocaleString()} icon={<XCircle size={20} aria-hidden="true" />} />
          <HistoryMetric variant="reliability" label="Cascading journey failures" value={summary.cascadingJourneyFailures.toLocaleString()} icon={<MinusCircle size={20} aria-hidden="true" />} />
          <HistoryMetric variant="reliability" label="Historical rescues available" value={summary.historicalRescues.toLocaleString()} icon={<CheckCircle size={20} aria-hidden="true" />} />
          <HistoryMetric variant="reliability" label="Service window reductions" value={summary.serviceWindowReductions.toLocaleString()} icon={<TrendingDown size={20} aria-hidden="true" />} />
          <HistoryMetric variant="reliability" label="Observation coverage" value={`${(summary.observationCoverage * 100).toFixed(1)}%`} icon={<HelpCircle size={20} aria-hidden="true" />} />
          <HistoryMetric variant="reliability" label="Historical reliability" value={
            <>
              {historicalReliability.evidenceQuality === 'sufficient' ? <span className="quality-sufficient">Sufficient</span> :
               historicalReliability.evidenceQuality === 'sparse' ? <span className="quality-sparse">Sparse</span> :
                <span className="quality-insufficient">Insufficient</span>}
              {' '}({historicalReliability.sampleSize} observed, {historicalReliability.observationCoverage > 0 ? Math.round(historicalReliability.observationCoverage * 100) : 0}% coverage)
            </>
          } icon={<HelpCircle size={20} aria-hidden="true" />} note={
            historicalReliability.observedFeasibleRate !== null
              ? `Feasible: ${(historicalReliability.observedFeasibleRate * 100).toFixed(1)}%, Infeasible: ${(historicalReliability.observedInfeasibleRate! * 100).toFixed(1)}%`
              : 'No observed feasibility data available'
          } />
          <HistoryMetric variant="reliability" label="Median transfer margin (observed)" value={formatMs(historicalReliability.medianTransferMarginMs)} icon={<Clock size={20} aria-hidden="true" />} />
          <HistoryMetric variant="reliability" label="P10 transfer margin (observed)" value={formatMs(historicalReliability.p10TransferMarginMs)} icon={<TrendingDown size={20} aria-hidden="true" />} />
          <HistoryMetric variant="reliability" label="Coverage" value={
            <>
              {observationCoverage.daysWithConnections} / {observationCoverage.totalServiceDays} days
              ({Math.round(observationCoverage.completeness * 100)}% completeness, {observationCoverage.sampleSize} samples)
            </>
          } icon={<CheckCircle size={20} aria-hidden="true" />} />
        </div>
      </section>

      <section className="reliability-section">
        <h3>Risk Classification</h3>
        <div className="risk-classification-grid">
          {Object.entries(riskClassificationCounts).map(([classification, count]) => (
            <div key={classification} className={`risk-classification-card ${classification}`}>
              <RiskBadge classification={classification as RiskClassification} />
              <div className="risk-count">{count.toLocaleString()}</div>
            </div>
          ))}
        </div>
      </section>

      <section className="reliability-section">
        <h3>Transfer Margin Distribution</h3>
        <table className="reliability-table">
          <thead>
            <tr>
              <th>Margin bucket</th>
              <th>Scheduled</th>
              <th>Predicted</th>
              <th>Observed</th>
            </tr>
          </thead>
          <tbody>
            {transferMarginDistribution.map(bucket => (
              <tr key={bucket.bucket}>
                <td>{bucket.bucket}</td>
                <td>{bucket.scheduled.toLocaleString()}</td>
                <td>{bucket.predicted.toLocaleString()}</td>
                <td>{bucket.observed.toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="reliability-section">
        <h3>By Transfer Station ({connectionsByTransferStation.length})</h3>
        {connectionsByTransferStation.length === 0 ? <p>No data.</p> : (
          <table className="reliability-table">
            <thead>
              <tr>
                <th>Station</th>
                <th>Connections</th>
                <th>Scheduled feasible</th>
                <th>Predicted feasible</th>
                <th>Observed feasible</th>
                <th>Observed infeasible</th>
                <th>Median scheduled margin</th>
                <th>Median observed margin</th>
                <th>P10 observed margin</th>
                <th>Cancellations</th>
                <th>Delays</th>
                <th>Final vulnerabilities</th>
                <th>Cascading failures</th>
              </tr>
            </thead>
            <tbody>
              {connectionsByTransferStation.map(g => (
                <tr key={g.label}>
                  <td>{g.label}</td>
                  <td>{g.connections}</td>
                  <td>{g.scheduledFeasible}</td>
                  <td>{g.predictedFeasible}</td>
                  <td>{g.observedFeasible}</td>
                  <td>{g.observedInfeasible}</td>
                  <td>{formatMs(g.medianScheduledMarginMs)}</td>
                  <td>{formatMs(g.medianObservedMarginMs)}</td>
                  <td>{formatMs(g.p10ObservedMarginMs)}</td>
                  <td>{g.cancellations}</td>
                  <td>{g.delays}</td>
                  <td>{g.finalConnectionVulnerabilities}</td>
                  <td>{g.cascadingFailures}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="reliability-section">
        <h3>By Incoming Route ({connectionsByIncomingRoute.length})</h3>
        {connectionsByIncomingRoute.length === 0 ? <p>No data.</p> : (
          <table className="reliability-table">
            <thead>
              <tr>
                <th>Route</th>
                <th>Connections</th>
                <th>Scheduled feasible</th>
                <th>Predicted feasible</th>
                <th>Observed feasible</th>
                <th>Observed infeasible</th>
                <th>Median scheduled margin</th>
                <th>Median observed margin</th>
                <th>P10 observed margin</th>
                <th>Cancellations</th>
                <th>Delays</th>
                <th>Final vulnerabilities</th>
                <th>Cascading failures</th>
              </tr>
            </thead>
            <tbody>
              {connectionsByIncomingRoute.map(g => (
                <tr key={g.label}>
                  <td>{g.label}</td>
                  <td>{g.connections}</td>
                  <td>{g.scheduledFeasible}</td>
                  <td>{g.predictedFeasible}</td>
                  <td>{g.observedFeasible}</td>
                  <td>{g.observedInfeasible}</td>
                  <td>{formatMs(g.medianScheduledMarginMs)}</td>
                  <td>{formatMs(g.medianObservedMarginMs)}</td>
                  <td>{formatMs(g.p10ObservedMarginMs)}</td>
                  <td>{g.cancellations}</td>
                  <td>{g.delays}</td>
                  <td>{g.finalConnectionVulnerabilities}</td>
                  <td>{g.cascadingFailures}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="reliability-section">
        <h3>By Connecting Route ({connectionsByConnectingRoute.length})</h3>
        {connectionsByConnectingRoute.length === 0 ? <p>No data.</p> : (
          <table className="reliability-table">
            <thead>
              <tr>
                <th>Route</th>
                <th>Connections</th>
                <th>Scheduled feasible</th>
                <th>Predicted feasible</th>
                <th>Observed feasible</th>
                <th>Observed infeasible</th>
                <th>Median scheduled margin</th>
                <th>Median observed margin</th>
                <th>P10 observed margin</th>
                <th>Cancellations</th>
                <th>Delays</th>
                <th>Final vulnerabilities</th>
                <th>Cascading failures</th>
              </tr>
            </thead>
            <tbody>
              {connectionsByConnectingRoute.map(g => (
                <tr key={g.label}>
                  <td>{g.label}</td>
                  <td>{g.connections}</td>
                  <td>{g.scheduledFeasible}</td>
                  <td>{g.predictedFeasible}</td>
                  <td>{g.observedFeasible}</td>
                  <td>{g.observedInfeasible}</td>
                  <td>{formatMs(g.medianScheduledMarginMs)}</td>
                  <td>{formatMs(g.medianObservedMarginMs)}</td>
                  <td>{formatMs(g.p10ObservedMarginMs)}</td>
                  <td>{g.cancellations}</td>
                  <td>{g.delays}</td>
                  <td>{g.finalConnectionVulnerabilities}</td>
                  <td>{g.cascadingFailures}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="reliability-section">
        <h3>By Transfer Mode ({connectionsByTransferMode.length})</h3>
        {connectionsByTransferMode.length === 0 ? <p>No data.</p> : (
          <table className="reliability-table">
            <thead>
              <tr>
                <th>Mode</th>
                <th>Connections</th>
                <th>Scheduled feasible</th>
                <th>Predicted feasible</th>
                <th>Observed feasible</th>
                <th>Observed infeasible</th>
                <th>Median scheduled margin</th>
                <th>Median observed margin</th>
                <th>P10 observed margin</th>
                <th>Cancellations</th>
                <th>Delays</th>
                <th>Final vulnerabilities</th>
                <th>Cascading failures</th>
              </tr>
            </thead>
            <tbody>
              {connectionsByTransferMode.map(g => (
                <tr key={g.mode}>
                  <td>{g.label}</td>
                  <td>{g.connections}</td>
                  <td>{g.scheduledFeasible}</td>
                  <td>{g.predictedFeasible}</td>
                  <td>{g.observedFeasible}</td>
                  <td>{g.observedInfeasible}</td>
                  <td>{formatMs(g.medianScheduledMarginMs)}</td>
                  <td>{formatMs(g.medianObservedMarginMs)}</td>
                  <td>{formatMs(g.p10ObservedMarginMs)}</td>
                  <td>{g.cancellations}</td>
                  <td>{g.delays}</td>
                  <td>{g.finalConnectionVulnerabilities}</td>
                  <td>{g.cascadingFailures}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="reliability-section">
        <h3>By Hour ({connectionsByHour.length})</h3>
        {connectionsByHour.length === 0 ? <p>No data.</p> : (
          <table className="reliability-table">
            <thead>
              <tr>
                <th>Hour (Atlanta)</th>
                <th>Connections</th>
                <th>Scheduled feasible</th>
                <th>Predicted feasible</th>
                <th>Observed feasible</th>
                <th>Observed infeasible</th>
                <th>Median scheduled margin</th>
                <th>Median observed margin</th>
                <th>P10 observed margin</th>
                <th>Cancellations</th>
                <th>Delays</th>
              </tr>
            </thead>
            <tbody>
              {connectionsByHour.map(g => (
                <tr key={g.label}>
                  <td>{g.label}</td>
                  <td>{g.connections}</td>
                  <td>{g.scheduledFeasible}</td>
                  <td>{g.predictedFeasible}</td>
                  <td>{g.observedFeasible}</td>
                  <td>{g.observedInfeasible}</td>
                  <td>{formatMs(g.medianScheduledMarginMs)}</td>
                  <td>{formatMs(g.medianObservedMarginMs)}</td>
                  <td>{formatMs(g.p10ObservedMarginMs)}</td>
                  <td>{g.cancellations}</td>
                  <td>{g.delays}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="reliability-section">
        <h3>By Day of Week ({connectionsByDayOfWeek.length})</h3>
        {connectionsByDayOfWeek.length === 0 ? <p>No data.</p> : (
          <table className="reliability-table">
            <thead>
              <tr>
                <th>Day</th>
                <th>Connections</th>
                <th>Scheduled feasible</th>
                <th>Predicted feasible</th>
                <th>Observed feasible</th>
                <th>Observed infeasible</th>
                <th>Median scheduled margin</th>
                <th>Median observed margin</th>
                <th>P10 observed margin</th>
                <th>Cancellations</th>
                <th>Delays</th>
              </tr>
            </thead>
            <tbody>
              {connectionsByDayOfWeek.map(g => (
                <tr key={g.label}>
                  <td>{g.label}</td>
                  <td>{g.connections}</td>
                  <td>{g.scheduledFeasible}</td>
                  <td>{g.predictedFeasible}</td>
                  <td>{g.observedFeasible}</td>
                  <td>{g.observedInfeasible}</td>
                  <td>{formatMs(g.medianScheduledMarginMs)}</td>
                  <td>{formatMs(g.medianObservedMarginMs)}</td>
                  <td>{formatMs(g.p10ObservedMarginMs)}</td>
                  <td>{g.cancellations}</td>
                  <td>{g.delays}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {cascadingStrandEvents.length > 0 && (
        <section className="reliability-section">
          <h3>Cascading Strand Events ({cascadingStrandEvents.length})</h3>
          <table className="reliability-table">
            <thead>
              <tr>
                <th>Service Date</th>
                <th>Origin Station</th>
                <th>Destination</th>
                <th>Incoming Route</th>
                <th>Incoming Mode</th>
                <th>Connecting Route</th>
                <th>Connecting Mode</th>
                <th>Transfer Station</th>
                <th>Incoming Delay</th>
                <th>Incoming Cancelled</th>
                <th>Connecting Cancelled</th>
                <th>No Later Feasible</th>
                <th>No Alternative</th>
                <th>Scheduled Vulnerability</th>
                <th>Predicted Failure</th>
                <th>Observed Infeasible</th>
                <th>Confirmed Cancellation</th>
                <th>Unknown Outcome</th>
              </tr>
            </thead>
            <tbody>
              {cascadingStrandEvents.map(e => (
                <tr key={e.id}>
                  <td>{e.serviceDate}</td>
                  <td>{e.originStation}</td>
                  <td>{e.destinationStation}</td>
                  <td>{e.incomingRoute}</td>
                  <td>{e.incomingMode}</td>
                  <td>{e.connectingRoute}</td>
                  <td>{e.connectingMode}</td>
                  <td>{e.transferStation}</td>
                  <td>{e.incomingDelayMs !== null ? formatMs(e.incomingDelayMs) : '—'}</td>
                  <td>{e.incomingCancelled ? 'Yes' : 'No'}</td>
                  <td>{e.connectingCancelled ? 'Yes' : 'No'}</td>
                  <td>{e.noLaterFeasibleConnection ? 'Yes' : 'No'}</td>
                  <td>{e.noAlternativeJourney ? 'Yes' : 'No'}</td>
                  <td>{e.scheduledVulnerability ? 'Yes' : 'No'}</td>
                  <td>{e.predictedFailure ? 'Yes' : 'No'}</td>
                  <td>{e.observedInfeasibility ? 'Yes' : 'No'}</td>
                  <td>{e.confirmedCancellation ? 'Yes' : 'No'}</td>
                  <td>{e.unknownOutcome ? 'Yes' : 'No'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {historicalRescues.length > 0 && (
        <section className="reliability-section">
          <h3>Historical Rescues ({historicalRescues.length})</h3>
          <table className="reliability-table">
            <thead>
              <tr>
                <th>Service Date</th>
                <th>Original Journey</th>
                <th>Alternative Journey</th>
                <th>Alt Transfer Station</th>
                <th>Alt Route</th>
                <th>Additional Travel Time</th>
                <th>Additional Walk</th>
                <th>Remaining Opportunities</th>
                <th>Rescue Margin</th>
                <th>Reconstructed</th>
                <th>Real-time</th>
              </tr>
            </thead>
            <tbody>
              {historicalRescues.map(r => (
                <tr key={r.id}>
                  <td>{r.serviceDate}</td>
                  <td>{r.originalJourneySignature}</td>
                  <td>{r.alternativeJourneySignature}</td>
                  <td>{r.alternativeTransferStation ?? '—'}</td>
                  <td>{r.alternativeRoute ?? '—'}</td>
                  <td>{formatMs(r.additionalTravelTimeMs)}</td>
                  <td>{formatMs(r.additionalWalkMs)}</td>
                  <td>{r.remainingDepartureOpportunities}</td>
                  <td>{formatMs(r.rescueMarginMs)}</td>
                  <td>{r.reconstructedFromHistory ? 'Yes' : 'No'}</td>
                  <td>{r.identifiedInRealTime ? 'Yes' : 'No'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {serviceWindowReductions.length > 0 && (
        <section className="reliability-section">
          <h3>Service Window Reductions ({serviceWindowReductions.length})</h3>
          <table className="reliability-table">
            <thead>
              <tr>
                <th>Service Date</th>
                <th>Route</th>
                <th>Direction</th>
                <th>Station</th>
                <th>Destination</th>
                <th>Original Final</th>
                <th>Promoted Final</th>
                <th>Reduction</th>
                <th>Promotions</th>
                <th>Chained</th>
                <th>Retro. Death Gate</th>
                <th>Death Gate Reversal</th>
              </tr>
            </thead>
            <tbody>
              {serviceWindowReductions.map(r => (
                <tr key={r.serviceDate + '-' + r.route + '-' + r.station}>
                  <td>{r.serviceDate}</td>
                  <td>{r.route}</td>
                  <td>{r.direction}</td>
                  <td>{r.station ?? '—'}</td>
                  <td>{r.destination}</td>
                  <td><Time at={r.originalFinalDeparture} /></td>
                  <td><Time at={r.promotedFinalDeparture} /></td>
                  <td>{formatMs(r.reductionMs)}</td>
                  <td>{r.promotionCount}</td>
                  <td>{r.chained ? 'Yes' : 'No'}</td>
                  <td>{r.retroactiveDeathGate ? 'Yes' : 'No'}</td>
                  <td>{r.deathGateReversal ? 'Yes' : 'No'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="reliability-section">
        <h3>Metric Support</h3>
        <ul className="reliability-metric-list">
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

      <p className="reliability-note">
        Scheduled feasibility is derived from GTFS timetables. Predicted feasibility uses MARTA real-time predictions where available.
        Observed feasibility requires verified arrival/departure observations (Arrival inferred events). Missing observations are never
        treated as successful or failed transfers. Historical risk classifications (comfortable/narrow/critical/infeasible/unknown)
        are descriptive only and do not override live journey feasibility. No passenger stranding is claimed without explicit evidence.
      </p>
    </section>
  )
})
