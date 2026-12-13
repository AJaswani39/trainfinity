import { shortDistance, wheelchairLabel, nearbyRadii } from './location.ts'
import type { NearbyStop } from './location.ts'
import type { useDeviceLocation } from './useDeviceLocation.ts'

export function LocationPanel({ location, nearby, radius, setRadius, onBoard, busMissing }: {
  location: ReturnType<typeof useDeviceLocation>; nearby: NearbyStop[]; radius: number
  setRadius: (radius: number) => void; onBoard: (id: string, mode: 'bus' | 'rail') => void; busMissing: boolean
}) {
  return <section className="panel" data-panel="more stops" aria-label="Locationfinity">
    <h2>Locationfinity</h2>
    <div className="journey-controls">
      <button type="button" className="board-button" disabled={location.busy} onClick={() => void location.locate()}>
        {location.busy ? 'Getting location…' : location.fix ? 'Refresh location' : 'Use my location'}
      </button>
      <label><input type="checkbox" checked={location.following} disabled={!location.following && !location.fix}
        onChange={event => location.setFollowing(event.target.checked)} /> Follow my location</label>
      {(location.fix || location.following || location.busy) &&
        <button type="button" className="board-button" onClick={location.clear}>Clear location</button>}
      <label>Nearby search radius<select value={radius} onChange={event => setRadius(Number(event.target.value))}>
        {nearbyRadii.map(meters => <option key={meters} value={meters}>{shortDistance(meters)}</option>)}
      </select></label>
    </div>
    {location.message && <p role="status">{location.message}</p>}
    {location.fix && <>
      <p>Location accuracy ±{shortDistance(location.fix.accuracy)}. Distances are straight-line.</p>
      {busMissing && <p>Bus stop catalog is unavailable.</p>}
      {!nearby.length && <p>No stops found within this radius.</p>}
      {(['rail', 'bus'] as const).map(mode => {
        const stops = nearby.filter(stop => stop.mode === mode)
        if (!stops.length) return null
        return <details key={mode} open>
          <summary>{mode === 'rail' ? 'Nearby rail stations' : 'Nearby bus stops'} ({stops.length})</summary>
          <ul className="nearby-stops">{stops.slice(0, 5).map(stop => <li key={stop.id}>
            <div><strong>{stop.name}</strong><br />{shortDistance(stop.meters)} · {wheelchairLabel(stop.wheelchair)}</div>
            <button type="button" className="board-button" onClick={() => onBoard(stop.id, mode)}>Departures</button>
          </li>)}</ul>
        </details>
      })}
    </>}
  </section>
}
