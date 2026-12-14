import { useEffect, useSyncExternalStore } from 'react'
import { getPollDiagnosticsSnapshot, refreshPollDiagnostics, subscribePollDiagnostics } from './pollfinity.ts'
import { getRenderDiagnostics, refreshRenderDiagnostics, subscribeRenderDiagnostics } from './renderDiagnostics.ts'
import { getMapDiagnosticsSnapshot, subscribeMapDiagnostics } from './mapDiagnostics.ts'

const clock = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
})

export default function PollfinityDiagnostics() {
  const diagnostics = useSyncExternalStore(subscribePollDiagnostics, getPollDiagnosticsSnapshot)
  const renders = useSyncExternalStore(subscribeRenderDiagnostics, getRenderDiagnostics)
  const mapMetrics = useSyncExternalStore(subscribeMapDiagnostics, getMapDiagnosticsSnapshot)
  useEffect(() => {
    const timer = window.setInterval(() => { refreshPollDiagnostics(); refreshRenderDiagnostics() }, 5_000)
    return () => window.clearInterval(timer)
  }, [])
  return (
    <section className="panel pollfinity-diagnostics" aria-label="Pollfinity diagnostics (development only)">
      <h2>Pollfinity diagnostics</h2>
      <p role="status">Development only. Polling rows count Pollfinity-managed polls; API rows count every fetchApi request including the health probe and retries.</p>
      <dl>
        <dt>Requests per minute</dt><dd>{diagnostics.requestsPerMinute}</dd>
        <dt>API requests per minute</dt><dd>{diagnostics.apiRequestsPerMinute}</dd>
        <dt>Active polling timers</dt><dd>{diagnostics.activeTimers} scheduled · {diagnostics.activePolls} active polls</dd>
        <dt>Failed requests</dt><dd>{diagnostics.failedRequests}</dd>
        <dt>API failed requests</dt><dd>{diagnostics.apiFailedRequests}</dd>
        <dt>Last successful refresh</dt><dd>{diagnostics.lastSuccessfulRefresh
          ? <time dateTime={new Date(diagnostics.lastSuccessfulRefresh).toISOString()}>{clock.format(diagnostics.lastSuccessfulRefresh)}</time>
          : 'None yet'}</dd>
        <dt>Average response latency</dt><dd>{diagnostics.averageLatencyMs === null ? '—' : diagnostics.averageLatencyMs + ' ms'}</dd>
        <dt>Average API latency</dt><dd>{diagnostics.apiAverageLatencyMs === null ? '—' : diagnostics.apiAverageLatencyMs + ' ms'}</dd>
        <dt>Duplicate requests prevented</dt><dd>{diagnostics.duplicatesPrevented}</dd>
        <dt>State</dt><dd>{diagnostics.paused ? 'Paused (hidden, backgrounded, or offline)' : 'Polling'}</dd>
      </dl>
      {!!diagnostics.entries.length && <ul className="pollfinity-entries">{diagnostics.entries.map(entry => (
        <li key={entry.key}>{entry.key} · {entry.inFlight ? 'in flight' : entry.timerActive ? 'scheduled' : 'idle'}
          {entry.failures ? ' · ' + entry.failures + ' consecutive failures' : ''}</li>
      ))}</ul>}
      <h3>Renderfinity diagnostics</h3>
      {!!renders.sections.length && <ul className="pollfinity-entries">{renders.sections.map(section => (
        <li key={section.id}>{section.id} · {section.renders} renders · {section.totalMs} ms total · {section.maxMs} ms max</li>
      ))}</ul>}
      {!!renders.calculations.length && <ul className="pollfinity-entries">{renders.calculations.map(item => (
        <li key={item.name}>{item.name} · {item.count} calculations</li>
      ))}</ul>}
      {!!renders.selectors.length && <ul className="pollfinity-entries">{renders.selectors.map(item => (
        <li key={item.name}>{item.name} · {item.recomputations} recomputations</li>
      ))}</ul>}
      <h3>Mapfinity diagnostics</h3>
      <dl>
        <dt>Total vehicles in enabled layers</dt><dd>{mapMetrics.totalTrains + mapMetrics.totalBuses}</dd>
        <dt>Rendered vehicle markers and clusters</dt><dd>{mapMetrics.renderedTrains + mapMetrics.renderedBuses + mapMetrics.renderedBusClusters}</dd>
        <dt>Offscreen vehicle positions</dt><dd>{mapMetrics.offscreenTrains + mapMetrics.offscreenBuses}</dd>
        <dt>Trains total / rendered / offscreen</dt><dd>{mapMetrics.totalTrains} / {mapMetrics.renderedTrains} / {mapMetrics.offscreenTrains}</dd>
        <dt>Buses total / rendered / offscreen</dt><dd>{mapMetrics.totalBuses} / {mapMetrics.renderedBuses} / {mapMetrics.offscreenBuses}</dd>
        <dt>Rendered bus stops/clusters</dt><dd>{mapMetrics.renderedStops}</dd>
        <dt>Active vehicle animations</dt><dd>{mapMetrics.activeAnimations}</dd>
        <dt>Active Leaflet layers / marker layers</dt><dd>{mapMetrics.activeLayers ?? '—'} / {mapMetrics.activeMarkers ?? '—'}</dd>
        <dt>Marker updates</dt><dd>{mapMetrics.markerUpdates} · last {mapMetrics.lastMarkerUpdateMs ?? '—'} ms · max {mapMetrics.maxMarkerUpdateMs ?? '—'} ms</dd>
        <dt>Last map movement frame timing</dt><dd>{mapMetrics.movementFrames
          ? mapMetrics.meanMovementFrameMs + ' ms mean · ' + mapMetrics.maxMovementFrameMs + ' ms max · ' + mapMetrics.movementFrames + ' samples'
          : '—'}</dd>
      </dl>
    </section>
  )
}
