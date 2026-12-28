import type { DataQualityWarning } from '../../../shared/history.ts'
import { SeverityBadge } from './SeverityBadge.tsx'

export function HistoryWarnings({ warnings, className }: { warnings: DataQualityWarning[]; className?: string }) {
  if (warnings.length === 0) return <p className={className}>No data quality warnings.</p>
  return (
    <ul className={className}>
      {warnings.map(warning => (
        <li key={`${warning.code}|${warning.message}`}>
          <SeverityBadge severity={warning.severity} /> {warning.message} <span className="warning-code">({warning.code})</span>
        </li>
      ))}
    </ul>
  )
}
