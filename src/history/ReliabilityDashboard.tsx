import { ReportStatus } from './components/ReportStatus.tsx'
import { useReportFilters } from './unifiedFilters.ts'
import { HistorySection, HistoryTable } from './components/HistorySection.tsx'
import { memo } from 'react'
import { Clock, AlertTriangle, TrendingDown, TrendingUp, AlertCircle, CheckCircle, XCircle, MinusCircle, HelpCircle } from 'lucide-react'
import { stationKey } from '../../shared/stationNames.ts'
import type { ReliabilityReport, TransferMode, RiskClassification } from '../../shared/history.ts'
import { railLines, railStations } from '../railNetwork.ts'
import { formatMs, time } from '../format.ts'
import { HistoryWarnings } from './components/HistoryWarnings.tsx'
import { HistoryMetric } from './components/HistoryMetric.tsx'
import { HistoryFilters, type HistoryFilterField } from './components/HistoryFilters.tsx'
import { ExportButton } from './components/ExportButton.tsx'
import { useHistoryReport } from './useHistory.ts'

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

const initialFilters: Record<string, string> = {
  mode: 'rail', line: '', direction: '', station: '', destination: '', transferStation: '',
  incomingRoute: '', connectingRoute: '', transferMode: '', timeOfDay: '', dayOfWeek: '',
  finalConnectionsOnly: 'false', evidenceQuality: 'all', from: '', to: '', latestServiceDay: '1',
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
        {filters.mode === 'bus' ? <input aria-label="Transfer Station" value={filters.transferStation ?? ''} onChange={event => setFilters({ ...filters, transferStation: event.target.value })} /> : <select value={filters.transferStation ?? ''} onChange={event => setFilters({ ...filters, transferStation: event.target.value })}>
          <option value="">All stations</option>
          {railStations.map(station => <option key={station.id} value={stationKey(station.name)}>{station.name}</option>)}
        </select>}
      </label>
    ),
  },
  {
    type: 'custom',
    render: ({ filters, setFilters }) => (
      <label>
        Incoming Route
        {filters.mode === 'bus' ? <input aria-label="Incoming Route" value={filters.incomingRoute ?? ''} onChange={event => setFilters({ ...filters, incomingRoute: event.target.value })} /> : <select value={filters.incomingRoute ?? ''} onChange={event => setFilters({ ...filters, incomingRoute: event.target.value })}>
          <option value="">All routes</option>
          {railLines.map(line => <option key={line.code} value={line.code}>{line.name}</option>)}
        </select>}
      </label>
    ),
  },
  {
    type: 'custom',
    render: ({ filters, setFilters }) => (
      <label>
        Connecting Route
        {filters.mode === 'bus' ? <input aria-label="Connecting Route" value={filters.connectingRoute ?? ''} onChange={event => setFilters({ ...filters, connectingRoute: event.target.value })} /> : <select value={filters.connectingRoute ?? ''} onChange={event => setFilters({ ...filters, connectingRoute: event.target.value })}>
          <option value="">All routes</option>
          {railLines.map(line => <option key={line.code} value={line.code}>{line.name}</option>)}
        </select>}
      </label>
    ),
  },
  {
    type: 'custom',
    render: ({ filters, setFilters }) => filters.mode === 'bus' ? null : (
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
          {transferModeOptions.map(opt => <option key={opt.value} value={opt.value} disabled={filters.mode === 'bus' && opt.value !== 'bus-to-bus'}>{opt.label}</option>)}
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
          {evidenceQualityOptions.map(opt => <option key={opt.value} value={opt.value} disabled={filters.mode === 'bus' && opt.value !== 'bus-to-bus'}>{opt.label}</option>)}
        </select>
      </label>
    ),
  },
  {
    type: 'custom', shared: true,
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
  const [applied, setApplied] = useReportFilters(initialFilters, 'reliability')
  const { data: report, error, isLoading } = useHistoryReport<ReliabilityReport>('/api/history/reliability', applied)

  const filters = <HistoryFilters
    fields={filterFields}
    initialFilters={initialFilters}
    appliedFilters={applied}
    onApply={next => setApplied(next)}
    className="reliability-filters"
  />
  if (!report) return <>{filters}<ReportStatus label="Reliability report" error={error} isLoading={isLoading} /></>

  const {
    summary, connectionsByTransferStation, connectionsByIncomingRoute, connectionsByConnectingRoute,
    connectionsByTransferMode, connectionsByHour, connectionsByDayOfWeek, historicalReliability,
    cascadingStrandEvents, historicalRescues, serviceWindowReductions, riskClassificationCounts,
    transferMarginDistribution, warnings, metricSupport, observationCoverage, serviceRange,
  } = report
  const busEvidence = report.scope.mode === 'bus'

  return (
    <section className="reliability-dashboard" aria-label="Connection reliability Dashboard">
      <h2>
        <Clock size={20} aria-hidden="true" /> Connection reliability — Historical Connection Reliability
      </h2>
      <ReportStatus label="Reliability report" error={error} generatedAt={report.generatedAt} />
      <ExportButton kind="reliability" params={applied} />
      {serviceRange.from && serviceRange.to && <p>Service dates {serviceRange.from} to {serviceRange.to}</p>}
      {busEvidence && <p className="panel-note">Bus reliability uses modeled bus-to-bus connections and prediction-based margins. Sample quality describes modeled samples; coverage describes service days with connections. These are not observed boarding outcomes or confidence scores.</p>}

      {filters}

      <HistoryWarnings warnings={warnings} />

      <HistorySection className="reliability-section" title={<>Summary</>}>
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
          <HistoryMetric variant="reliability" label={busEvidence ? 'Service-day coverage' : 'Observation coverage'} value={`${(summary.observationCoverage * 100).toFixed(1)}%`} icon={<HelpCircle size={20} aria-hidden="true" />} />
          <HistoryMetric variant="reliability" label={busEvidence ? 'Modeled connection sample quality' : 'Historical reliability'} value={
            <>
              {historicalReliability.evidenceQuality === 'sufficient' ? <span className="quality-sufficient">Sufficient</span> :
               historicalReliability.evidenceQuality === 'sparse' ? <span className="quality-sparse">Sparse</span> :
                <span className="quality-insufficient">Insufficient</span>}
              {' '}({historicalReliability.sampleSize} {busEvidence ? 'modeled connections' : 'observed'}, {historicalReliability.observationCoverage > 0 ? Math.round(historicalReliability.observationCoverage * 100) : 0}% {busEvidence ? 'service-day coverage' : 'coverage'})
            </>
          } icon={<HelpCircle size={20} aria-hidden="true" />} note={
            historicalReliability.observedFeasibleRate !== null
              ? `Feasible: ${(historicalReliability.observedFeasibleRate * 100).toFixed(1)}%, Infeasible: ${(historicalReliability.observedInfeasibleRate! * 100).toFixed(1)}%`
              : 'No observed feasibility data available'
          } />
          <HistoryMetric variant="reliability" label={`Median transfer margin (${busEvidence ? 'predicted' : 'observed'})`} value={formatMs(historicalReliability.medianTransferMarginMs)} icon={<Clock size={20} aria-hidden="true" />} />
          <HistoryMetric variant="reliability" label={`P10 transfer margin (${busEvidence ? 'predicted' : 'observed'})`} value={formatMs(historicalReliability.p10TransferMarginMs)} icon={<TrendingDown size={20} aria-hidden="true" />} />
          <HistoryMetric variant="reliability" label="Coverage" value={
            <>
              {observationCoverage.daysWithConnections} / {observationCoverage.totalServiceDays} days
              ({Math.round(observationCoverage.completeness * 100)}% completeness, {observationCoverage.sampleSize} samples)
            </>
          } icon={<CheckCircle size={20} aria-hidden="true" />} />
        </div>
      </HistorySection>

      <HistorySection className="reliability-section" title={<>Risk Classification</>}>
        <div className="risk-classification-grid">
          {Object.entries(riskClassificationCounts).map(([classification, count]) => (
            <div key={classification} className={`risk-classification-card ${classification}`}>
              <RiskBadge classification={classification as RiskClassification} />
              <div className="risk-count">{count.toLocaleString()}</div>
            </div>
          ))}
        </div>
      </HistorySection>

      <HistorySection className="reliability-section" title={<>Transfer Margin Distribution</>}>
        <HistoryTable className="reliability-table">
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
        </HistoryTable>
      </HistorySection>

      <HistorySection className="reliability-section" title={<>By Transfer Station ({connectionsByTransferStation.length})</>}>
        {connectionsByTransferStation.length === 0 ? <p>No data.</p> : (
          <HistoryTable className="reliability-table">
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
          </HistoryTable>
        )}
      </HistorySection>

      <HistorySection className="reliability-section" title={<>By Incoming Route ({connectionsByIncomingRoute.length})</>}>
        {connectionsByIncomingRoute.length === 0 ? <p>No data.</p> : (
          <HistoryTable className="reliability-table">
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
          </HistoryTable>
        )}
      </HistorySection>

      <HistorySection className="reliability-section" title={<>By Connecting Route ({connectionsByConnectingRoute.length})</>}>
        {connectionsByConnectingRoute.length === 0 ? <p>No data.</p> : (
          <HistoryTable className="reliability-table">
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
          </HistoryTable>
        )}
      </HistorySection>

      <HistorySection className="reliability-section" title={<>By Transfer Mode ({connectionsByTransferMode.length})</>}>
        {connectionsByTransferMode.length === 0 ? <p>No data.</p> : (
          <HistoryTable className="reliability-table">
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
          </HistoryTable>
        )}
      </HistorySection>

      <HistorySection className="reliability-section" title={<>By Hour ({connectionsByHour.length})</>}>
        {connectionsByHour.length === 0 ? <p>No data.</p> : (
          <HistoryTable className="reliability-table">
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
          </HistoryTable>
        )}
      </HistorySection>

      <HistorySection className="reliability-section" title={<>By Day of Week ({connectionsByDayOfWeek.length})</>}>
        {connectionsByDayOfWeek.length === 0 ? <p>No data.</p> : (
          <HistoryTable className="reliability-table">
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
          </HistoryTable>
        )}
      </HistorySection>

      {cascadingStrandEvents.length > 0 && (
        <HistorySection className="reliability-section" title={<>Cascading Strand Events ({cascadingStrandEvents.length})</>}>
          <HistoryTable className="reliability-table">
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
          </HistoryTable>
        </HistorySection>
      )}

      {historicalRescues.length > 0 && (
        <HistorySection className="reliability-section" title={<>Historical Rescues ({historicalRescues.length})</>}>
          <HistoryTable className="reliability-table">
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
          </HistoryTable>
        </HistorySection>
      )}

      {serviceWindowReductions.length > 0 && (
        <HistorySection className="reliability-section" title={<>Service Window Reductions ({serviceWindowReductions.length})</>}>
          <HistoryTable className="reliability-table">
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
                <th>Retro. final-departure change</th>
                <th>final-departure change Reversal</th>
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
          </HistoryTable>
        </HistorySection>
      )}

      <HistorySection className="reliability-section" title={<>Metric Support</>}>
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
      </HistorySection>

      <p className="reliability-note">
        Scheduled feasibility is derived from GTFS timetables. Predicted feasibility uses MARTA real-time predictions where available.
        Observed feasibility requires verified arrival/departure observations (Arrival inferred events). Missing observations are never
        treated as successful or failed transfers. Historical risk classifications (comfortable/narrow/critical/infeasible/unknown)
        are descriptive only and do not override live journey feasibility. No passenger stranding is claimed without explicit evidence.
      </p>
    </section>
  )
})
