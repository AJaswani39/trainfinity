import { useState } from 'react'
import { downloadReport } from '../../transitApi.ts'

export function ExportButton({ kind, params }: { kind: string; params?: Record<string, string> }) {
  const [busy, setBusy] = useState<'json' | 'csv' | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function handleExport(format: 'json' | 'csv') {
    setBusy(format)
    setError(null)
    try { await downloadReport(kind, format, params ?? {}) }
    catch (error) { setError(error instanceof Error ? error.message : 'Export failed') }
    finally { setBusy(null) }
  }

  return (
    <div className="export-buttons">
      <button type="button" disabled={busy !== null} onClick={() => void handleExport('json')}>
        {busy === 'json' ? 'Exporting…' : 'Export JSON'}
      </button>
      <button type="button" disabled={busy !== null} onClick={() => void handleExport('csv')}>
        {busy === 'csv' ? 'Exporting…' : 'Export CSV'}
      </button>
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
