import { shortDistance, wheelchairLabel } from './location.ts'
import type { NearbyStop } from './location.ts'

export function LocationOrigin({ enabled, setEnabled, options, choice, setChoice, wheelchairOnly, setWheelchairOnly,
  locate, locating, hasFix, message }: {
  enabled: boolean; setEnabled: (value: boolean) => void; options: NearbyStop[]; choice?: NearbyStop
  setChoice: (value: string) => void; wheelchairOnly: boolean; setWheelchairOnly: (value: boolean) => void
  locate: () => void; locating: boolean; hasFix: boolean; message: string
}) {
  return <div className="location-origin">
    <label><input type="checkbox" checked={enabled} onChange={event => {
      setEnabled(event.target.checked)
      if (event.target.checked && !hasFix) locate()
    }} /> Use my location as origin</label>
    {enabled && <>
      <label><input type="checkbox" checked={wheelchairOnly} onChange={event => setWheelchairOnly(event.target.checked)} />
        {' '}GTFS wheelchair boarding listed only</label>
      {options.length > 0 && <label>Nearby boarding stop<select aria-label="Nearby boarding stop"
        value={choice ? choice.mode + '/' + choice.id : ''} onChange={event => setChoice(event.target.value)}>
        <option value="">Choose a nearby stop</option>
        {options.map(stop => <option key={stop.mode + '/' + stop.id} value={stop.mode + '/' + stop.id}>
          {stop.name} · {stop.mode} · {shortDistance(stop.meters)} · {wheelchairLabel(stop.wheelchair)}
        </option>)}
      </select></label>}
      {choice && <p>Estimated walk to boarding: {choice.walkMs / 60_000} min. Based on straight-line distance, location accuracy and a routing allowance. Check paths and station access separately.</p>}
      {hasFix && !options.length && <p>No eligible boarding stops in the nearby search radius.</p>}
      {!hasFix && <button type="button" className="board-button" disabled={locating} onClick={locate}>
        {locating ? 'Getting location…' : 'Refresh location'}
      </button>}
      {message && <p role="status">{message}</p>}
    </>}
  </div>
}

export interface PlannerLocation {
  nearby: NearbyStop[]
  locate: () => void
  locating: boolean
  hasFix: boolean
  message: string
}
