import { useState } from 'react'
import { shortDistance, wheelchairLabel, nearbyRadii } from './location.ts'
import type { NearbyStop, Point } from './location.ts'
import { railLines } from './railNetwork.ts'
import type { useDeviceLocation } from './useDeviceLocation.ts'

export function LocationPanel({ location, nearby, radius, setRadius, onBoard, onCenter, busMissing }: {
  location: ReturnType<typeof useDeviceLocation>; nearby: NearbyStop[]; radius: number
  setRadius: (radius: number) => void; onBoard: (id: string, mode: 'bus' | 'rail') => void
  onCenter: (point: Point) => void; busMissing: boolean
}) {
  const [expanded, setExpanded] = useState<Partial<Record<'rail' | 'bus', boolean>>>({})
  return <section className="panel" data-panel="more stops" aria-label="Nearbyfinity">
    <h2>Nearbyfinity</h2>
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
      <p>Location accuracy ±{shortDistance(location.fix.accuracy)}. Distances are straight-line distances from your location.</p>
      {busMissing && <p>Bus stop catalog is unavailable.</p>}
      {!nearby.length && <p>No stops found within this radius.</p>}
      {(['rail', 'bus'] as const).map(mode => {
        const stops = nearby.filter(stop => stop.mode === mode)
        if (!stops.length) return null
        const showAll = expanded[mode] === true
        return <details key={mode} open>
          <summary>{mode === 'rail' ? 'Nearby rail stations' : 'Nearby bus stops'} ({stops.length})</summary>
          <ul className="nearby-stops">{(showAll ? stops : stops.slice(0, 5)).map(stop => <li key={stop.id}>
            <div>
              <strong>{stop.name}</strong><br />
              {shortDistance(stop.meters)} straight-line · {wheelchairLabel(stop.wheelchair)}
              {mode === 'rail' && stop.lines?.length &&
                <span className="nearby-lines">{railLines.filter(line => stop.lines?.includes(line.code))
                  .map(line => <span key={line.code}><span className="line-dot" style={{ background: line.color }} />{line.name} Line</span>)}
                </span>}
              {mode === 'bus' && stop.routes?.length && <span> · Routes {stop.routes.join(', ')}</span>}
            </div>
            <div className="nearby-actions">
              <button type="button" className="board-button" onClick={() => onCenter(stop.point)}>Center on map</button>
              <button type="button" className="board-button" onClick={() => onBoard(stop.id, mode)}>Departures</button>
            </div>
          </li>)}</ul>
          {stops.length > 5 && <button type="button" className="board-button"
            onClick={() => setExpanded(previous => ({ ...previous, [mode]: !showAll }))}>
            {showAll ? 'Show fewer' : 'Show all ' + stops.length + (mode === 'rail' ? ' stations' : ' stops')}
          </button>}
        </details>
      })}
    </>}
  </section>
}
