import { memo, useEffect, useMemo, useState } from 'react'
import { atlantaZone } from '../shared/atlantaTime.ts'
import { stationKey } from '../shared/stationNames.ts'
import type { RailArrival } from '../shared/rail.ts'
import { locationConfidenceLabel, shortDistance, wheelchairLabel, nearbyRadii } from './location.ts'
import type { NearbyStop, Point } from './location.ts'
import { railLines, railStations } from './railNetwork.ts'
import { departureHorizonMs, reconcileDepartures, scheduledDepartures } from './departures.ts'
import { loadRailSchedule } from './railSchedule.ts'
import type { RailSchedule } from './departures.ts'
import { assessArrivals, defaultWalkFactor, estimateWalk, reachabilityClassNames,
  walkFactorOptions, walkingSpeedOptions } from './walking.ts'
import type { ArrivalAssessment, WalkFactor, WalkingSpeedKmh } from './walking.ts'
import { recordWalkRecalculation } from './useDeviceLocation.ts'
import type { useDeviceLocation as useDeviceLocationType } from './useDeviceLocation.ts'
import { useSimulationClock } from './simulation.ts'
import { useNowTick } from './useNow.ts'

const clock = new Intl.DateTimeFormat('en-US', { timeZone: atlantaZone, hour: 'numeric', minute: '2-digit' })

export const LocationPanel = memo(function LocationPanel({ location, nearby, radius, setRadius, onBoard, onCenter, busMissing, railArrivals, railVerified,
  walkingSpeed, setWalkingSpeed, walkFactor, setWalkFactor, boardingBuffer, setBoardingBuffer }: {
  location: ReturnType<typeof useDeviceLocationType>; nearby: NearbyStop[]; radius: number
  setRadius: (radius: number) => void; onBoard: (id: string, mode: 'rail' | 'bus') => void
  onCenter: (point: Point) => void; busMissing: boolean; railArrivals?: RailArrival[]; railVerified: boolean
  walkingSpeed: WalkingSpeedKmh; setWalkingSpeed: (value: WalkingSpeedKmh) => void
  walkFactor: WalkFactor; setWalkFactor: (value: WalkFactor) => void
  boardingBuffer: number; setBoardingBuffer: (value: number) => void
}) {
  useSimulationClock()
  const [expanded, setExpanded] = useState<Partial<Record<'rail' | 'bus', boolean>>>({})
  const now = useNowTick(30_000)
  const [schedule, setSchedule] = useState<RailSchedule | null>(null)
  const hasFix = !!location.fix || !!location.lastKnownFix
  const displayFix = location.fix ?? location.lastKnownFix
  useEffect(() => {
    if (!hasFix) return
    let mounted = true
    void loadRailSchedule().then(data => { if (mounted) setSchedule(data) }, () => {})
    return () => { mounted = false }
  }, [hasFix])
  const railTimes = useMemo(() => {
    const times = new Map<string, number[]>()
    if (!schedule && !railArrivals) return times
    for (const stop of nearby.filter(item => item.mode === 'rail')) {
      const station = railStations.find(item => item.id === stop.id)
      if (!station) continue
      const key = stationKey(station.name)
      const rows = reconcileDepartures(schedule ? scheduledDepartures(schedule, station.id, now) : [],
        (railArrivals ?? []).filter(row => stationKey(row.station) === key && stationKey(row.destination) !== key))
      times.set(stop.id, rows.filter(row => row.when >= now && row.when <= now + departureHorizonMs).map(row => row.when))
    }
    return times
  }, [nearby, now, railArrivals, schedule])
  const walkEstimates = useMemo(() => {
    const estimates = new Map<string, { distanceMeters: number; durationMs: number }>()
    if (!displayFix) return estimates
    recordWalkRecalculation()
    for (const stop of nearby) {
      estimates.set(stop.id, estimateWalk(stop.meters, displayFix.accuracy, walkingSpeed, walkFactor))
    }
    return estimates
  }, [nearby, displayFix, walkingSpeed, walkFactor])
  const reachability = useMemo(() => {
    const assessments = new Map<string, ArrivalAssessment>()
    if (!displayFix) return assessments
    for (const stop of nearby.filter(item => item.mode === 'rail')) {
      const walk = walkEstimates.get(stop.id)
      if (!walk) continue
      assessments.set(stop.id, assessArrivals(walk.durationMs, boardingBuffer * 60_000, now, railTimes.get(stop.id) ?? []))
    }
    return assessments
  }, [nearby, walkEstimates, boardingBuffer, now, railTimes, displayFix])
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
      <fieldset className="motion-settings">
        <legend>Walkfinity</legend>
        <label>Walking pace<select value={walkingSpeed} onChange={event => setWalkingSpeed(Number(event.target.value) as WalkingSpeedKmh)}>
          {walkingSpeedOptions.map(option => <option key={option.kmh} value={option.kmh}>{option.label} · {option.kmh} km/h</option>)}
        </select></label>
        <label>Walking distance adjustment<select value={walkFactor} onChange={event => setWalkFactor(Number(event.target.value) as WalkFactor)}>
          {walkFactorOptions.map(factor => <option key={factor} value={factor}>{factor}×{factor === defaultWalkFactor ? ' (default)' : ''}</option>)}
        </select></label>
        <label>Boarding safety buffer<select value={boardingBuffer} onChange={event => setBoardingBuffer(Number(event.target.value))}>
          {Array.from({ length: 30 }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1} min</option>)}
        </select></label>
        <p>Estimates only — not pedestrian navigation and not a guarantee of reaching a departure.
          Walk times include a location-accuracy allowance.</p>
      </fieldset>
    </div>
    {location.message && <p role="status">{location.message}</p>}
    {import.meta.env.DEV && location.metrics && <details className="gps-metrics">
      <summary>GPS Diagnostics</summary>
      <dl>
        <dt>Active subscriptions</dt><dd>{location.metrics.activeSubscriptions}</dd>
        <dt>Updates received</dt><dd>{location.metrics.updatesReceived}</dd>
        <dt>Updates filtered</dt><dd>{location.metrics.updatesFiltered}</dd>
        <dt>Last accuracy</dt><dd>{location.metrics.lastAccuracy !== null ? location.metrics.lastAccuracy + ' m' : '—'}</dd>
        <dt>Nearby recalculations</dt><dd>{location.metrics.nearbyRecalculations}</dd>
        <dt>Walk recalculations</dt><dd>{location.metrics.walkRecalculations}</dd>
        <dt>Last fix age</dt><dd>{location.metrics.lastFixAgeMs !== null ? Math.round(location.metrics.lastFixAgeMs / 1000) + ' s' : '—'}</dd>
      </dl>
    </details>}
    {displayFix && <>
      <p>{locationConfidenceLabel(displayFix.accuracy)} · accuracy ±{shortDistance(displayFix.accuracy)}.
        {' '}Distances are straight-line distances from your location.</p>
      {!location.fix && location.lastKnownFix && <p className="last-known">Showing last known location. <button type="button" className="board-button" onClick={() => void location.locate(true)}>Refresh</button></p>}
      {busMissing && <p>Bus stop catalog is unavailable.</p>}
      {!nearby.length && <p>No stops found within this radius.</p>}
      {(['rail', 'bus'] as const).map(mode => {
        const stops = nearby.filter(stop => stop.mode === mode)
        if (!stops.length) return null
        const showAll = expanded[mode] === true
        return <details key={mode} open>
          <summary>{mode === 'rail' ? 'Nearby rail stations' : 'Nearby bus stops'} ({stops.length})</summary>
          <ul className="nearby-stops">{(showAll ? stops : stops.slice(0, 5)).map(stop => {
            const walk = walkEstimates.get(stop.id) ?? { distanceMeters: 0, durationMs: 0 }
            const assessment: ArrivalAssessment = mode === 'rail'
              ? reachability.get(stop.id) ?? { status: 'Unverified' }
              : { status: 'Unverified' }
            return <li key={stop.id}>
            <div>
              <strong>{stop.name}</strong><br />
              {shortDistance(stop.meters)} straight-line · {wheelchairLabel(stop.wheelchair)}
              {mode === 'rail' && stop.lines?.length &&
                <span className="nearby-lines">{railLines.filter(line => stop.lines?.includes(line.code))
                  .map(line => <span key={line.code}><span className="line-dot" style={{ background: line.color }} />{line.name} Line</span>)}
                </span>}
              {mode === 'bus' && stop.routes?.length && <span> · Routes {stop.routes.join(', ')}</span>}
              <span className="nearby-walk">
                Est. walk {shortDistance(walk.distanceMeters)} · ~{Math.ceil(walk.durationMs / 60_000)} min
                {' '}· arrive ~{clock.format(now + walk.durationMs)}<br />
                {assessment.departureMs !== undefined && <>Next departure {clock.format(assessment.departureMs)} · </>}
                <span className={reachabilityClassNames[assessment.status]}>{assessment.status}</span>
                {assessment.status === 'Unverified' && ' · open Departures for times'}
                {mode === 'rail' && assessment.departureMs !== undefined && !railVerified && ' · not live-verified'}
              </span>
            </div>
            <div className="nearby-actions">
              <button type="button" className="board-button" onClick={() => onCenter(stop.point)}>Center on map</button>
              <button type="button" className="board-button" onClick={() => onBoard(stop.id, mode)}>Departures</button>
            </div>
          </li>
          })}</ul>
          {stops.length > 5 && <button type="button" className="board-button"
            onClick={() => setExpanded(previous => ({ ...previous, [mode]: !showAll }))}>
            {showAll ? 'Show fewer' : 'Show all ' + stops.length + (mode === 'rail' ? ' stations' : ' stops')}
          </button>}
        </details>
      })}
    </>}
  </section>
})
