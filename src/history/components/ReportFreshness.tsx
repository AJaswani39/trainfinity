/** @jsxRuntime automatic */
import type { HistoryReportCache } from '../../../shared/history.ts'

export function ReportFreshness({ cache }: { cache?: HistoryReportCache }) {
  if (!cache) return null
  return <p role="status" className="panel-note">{cache.status === 'refresh-failed'
    ? 'The last update failed. Showing the previously generated report.'
    : 'An update has been requested. Showing the previously generated report.'}</p>
}
