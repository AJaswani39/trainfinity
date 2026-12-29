import { useState } from 'react'
import { testBackendConnection, useConnectivity } from './connectivity.ts'
import { getBackend, setBackend } from './transitApi.ts'

export function AndroidBackendPanel() {
  const [draft, setDraft] = useState(() => getBackend() ?? '')
  const [message, setMessage] = useState('')
  const connection = useConnectivity()
  const configured = getBackend()
  const status = {
    checking: 'Checking backend',
    connected: 'Backend reachable',
    offline: 'Device offline',
    'backend-unavailable': 'Backend unreachable. Retrying automatically.',
    'backend-unconfigured': 'Enter your private HTTPS backend URL.',
    paused: 'Connection checks paused',
  }[connection.status]

  return <section className="panel" data-panel="more" aria-label="Android backend">
    <h2>Backend connection</h2>
    <form className="journey-controls" onSubmit={event => {
      event.preventDefault()
      const saved = setBackend(draft)
      if (saved) setDraft(getBackend() ?? '')
      setMessage(saved ? 'Backend saved.' : 'Enter an HTTPS origin without a path, query, or credentials.')
    }}>
      <label>Backend URL<input type="url" value={draft} onChange={event => {
        setDraft(event.target.value)
        setMessage('')
      }}
        placeholder="https://your-pc.your-tailnet.ts.net" autoCapitalize="none" autoCorrect="off" spellCheck={false} required /></label>
      <button type="submit" className="board-button">Save backend</button>
      <button type="button" className="board-button" onClick={testBackendConnection}
        disabled={!configured || draft !== configured || connection.testing || connection.status === 'offline' || connection.status === 'paused'}>
        {connection.testing ? 'Checking…' : 'Test connection'}
      </button>
      <p role="status">{status}{connection.latencyMs !== undefined && ` · ${connection.latencyMs} ms`}</p>
      {message && <p role="status">{message}</p>}
    </form>
  </section>
}
