import type { DataQualityWarning } from '../../../shared/history.ts'

export function SeverityBadge({ severity }: { severity: DataQualityWarning['severity'] }) {
  const labels: Record<string, string> = { info: 'Info', warning: 'Warning', error: 'Error' }
  return <span className={`severity severity-${severity}`}>{labels[severity]}</span>
}
