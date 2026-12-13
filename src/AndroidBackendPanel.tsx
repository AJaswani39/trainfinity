import { useState } from 'react'
import { getBackend, setBackend } from './transitApi.ts'

export function AndroidBackendPanel() {
  const [draft, setDraft] = useState(() => getBackend() ?? '')
  const [message, setMessage] = useState('')
  return <section className="panel" data-panel="more" aria-label="Android backend">
    <h2>Android backend</h2>
    <form className="journey-controls" onSubmit={event => {
      event.preventDefault()
      const saved = setBackend(draft)
      if (saved) setDraft(getBackend() ?? '')
      setMessage(saved ? 'Backend saved.' : 'Enter an HTTPS origin without a path, query, or credentials.')
    }}>
      <label>Backend URL<input type="url" value={draft} onChange={event => setDraft(event.target.value)}
        placeholder="https://transit.example.com" autoCapitalize="none" autoCorrect="off" spellCheck={false} required /></label>
      <button type="submit" className="board-button">Save backend</button>
      {message && <p role="status">{message}</p>}
    </form>
  </section>
}
