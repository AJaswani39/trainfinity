import { atlantaDate } from '../../format.ts'

export function ReportStatus({ label, error, isLoading, generatedAt }: { label: string; error?: Error; isLoading?: boolean; generatedAt?: number }) {
  return <>
    {generatedAt !== undefined && <p className="panel-note">Report generated <time dateTime={new Date(generatedAt).toISOString()}>{atlantaDate.format(generatedAt)}</time> · Refreshes at most once per minute while active.</p>}
    {error && <p role="alert">{label} unavailable. {generatedAt !== undefined ? 'Showing the last successful report; it may be stale.' : error.message}</p>}
    {generatedAt === undefined && !error && <p role="status">{isLoading ? 'Loading ' + label.toLowerCase() + '…' : 'Waiting for an active connection…'}</p>}
  </>
}
