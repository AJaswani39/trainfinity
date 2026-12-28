import type { RailAlert } from '../../shared/alerts.ts'
import { minuteMs } from './journeyTimetable.ts'
import type { JourneyCall, JourneyEvidence, JourneyTimetable, JourneyTrip, TimeBasis } from './journeyTimetable.ts'

export interface JourneyLeg {
  trip: JourneyTrip
  from: JourneyCall
  to: JourneyCall
  depart: number
  arrive: number
  departureBasis: TimeBasis
  arrivalBasis: TimeBasis
}
export interface PlannedJourney {
  legs: JourneyLeg[]
  depart: number
  arrive: number
}
export interface JourneyFailure {
  trip: JourneyTrip
  boarding: JourneyCall
  depart: number
  station: string
  kind: 'canceled' | 'skipped' | 'missed' | 'no-onward'
  alert?: RailAlert
  connection?: JourneyLeg
  margin?: number
}
export interface JourneyResult {
  journeys: PlannedJourney[]
  departures: { trip: JourneyTrip; depart: number }[]
  failures: JourneyFailure[]
  scheduledFinalDepart?: number
}

interface Boarding {
  trip: JourneyTrip
  from: JourneyCall
  index: number
  depart: number
}
interface Path {
  leg: JourneyLeg
  next?: Path
  arrive: number
  length: number
}
interface ProfileEntry {
  path: Path
  best: Path[]
}

function timing(call: JourneyCall, evidence?: JourneyEvidence) {
  return evidence?.timing.get(call.id) ?? call
}

function departure(call: JourneyCall, evidence?: JourneyEvidence) {
  const time = timing(call, evidence)
  // A delay carried from another stop can threaten an arrival, but cannot prove extra boarding time here.
  return time.basis === 'delay estimate' ? call.departure : time.departure
}

function compare(a: Path, b: Path) {
  return a.arrive - b.arrive || a.length - b.length || b.leg.depart - a.leg.depart
}

function bestAfter(profile: ProfileEntry[] | undefined, at: number, trip: string) {
  if (!profile?.length) return undefined
  let low = 0
  let high = profile.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (profile[mid].path.leg.depart >= at) low = mid + 1
    else high = mid
  }
  return profile[low - 1]?.best.find(path => path.leg.trip.id !== trip)
}

function save(profile: ProfileEntry[], path: Path) {
  const choices = [path, ...(profile.at(-1)?.best ?? [])].sort(compare)
  profile.push({ path, best: [choices[0], ...choices.filter(choice => choice.leg.trip.id !== choices[0].leg.trip.id).slice(0, 1)] })
}

function unpack(path: Path): PlannedJourney {
  const legs: JourneyLeg[] = []
  for (let part: Path | undefined = path; part; part = part.next) legs.push(part.leg)
  return { legs, depart: path.leg.depart, arrive: path.arrive }
}

function solves(timetable: JourneyTimetable, origin: string, destination: string, buffer: number, evidence?: JourneyEvidence) {
  const boardings: Boarding[] = []
  for (const trip of timetable.trips) {
    if (evidence?.canceled.has(trip.id)) continue
    for (const [index, from] of trip.calls.entries()) {
      if (index === trip.calls.length - 1 || !from.pickup || from.station === destination
        || evidence?.blocked.has(from.id) || evidence?.departureBlocked.has(from.id)) continue
      const depart = departure(from, evidence)
      if (depart === null || depart < timetable.start || depart >= timetable.cutoff) continue
      boardings.push({ trip, from, depart, index })
    }
  }
  boardings.sort((a, b) => b.depart - a.depart)
  const profiles = new Map<string, ProfileEntry[]>()
  const origins = new Map<string, Boarding>()
  const paths = new Map<string, PlannedJourney>()
  const missed = new Map<string, JourneyFailure>()
  for (const boarding of boardings) {
    const { trip, from, depart, index } = boarding
    let best: Path | undefined
    let closest: JourneyFailure | undefined
    let lastStop = from.station
    const atOrigin = from.station === origin
    if (atOrigin) origins.set(from.id, boarding)
    for (let nextIndex = index + 1; nextIndex < trip.calls.length; nextIndex++) {
      if (evidence?.departureBlocked.has(trip.calls[nextIndex - 1].id)) break
      const to = trip.calls[nextIndex]
      // Any itinerary returning to its origin can instead start there on that later train.
      if (to.station === origin) break
      if (!to.dropOff || to.station === from.station || evidence?.blocked.has(to.id)) continue
      const arrival = timing(to, evidence)
      if (arrival.arrival === null || arrival.arrival <= depart) continue
      lastStop = to.station
      const profile = profiles.get(to.station)
      const next = to.station === destination ? undefined : bestAfter(profile, arrival.arrival + buffer, trip.id)
      if (to.station !== destination && !next) {
        if (atOrigin) {
          const onward = profile?.find(entry => entry.path.leg.trip.id !== trip.id)?.path.leg
          if (onward) {
            const margin = onward.depart - arrival.arrival - buffer
            if (!closest || closest.margin === undefined || margin > closest.margin) closest = {
              trip, boarding: from, depart, station: to.station, kind: 'missed', connection: onward, margin,
            }
          }
        }
        continue
      }
      const leg = { trip, from, to, depart, arrive: arrival.arrival,
        departureBasis: timing(from, evidence).basis, arrivalBasis: arrival.basis }
      const candidate = { leg, next, arrive: next?.arrive ?? leg.arrive, length: (next?.length ?? 0) + 1 }
      if (!best || compare(candidate, best) < 0) best = candidate
      if (to.station === destination) break
    }
    if (atOrigin) {
      if (best) paths.set(from.id, unpack(best))
      else missed.set(from.id, closest ?? { trip, boarding: from, depart, station: lastStop, kind: 'no-onward' })
    } else if (best) {
      const profile = profiles.get(from.station) ?? []
      save(profile, best)
      profiles.set(from.station, profile)
    }
  }
  return { origins, paths, missed }
}

function explain(journey: PlannedJourney, buffer: number, evidence: JourneyEvidence): JourneyFailure | undefined {
  const first = journey.legs[0]
  const base = { trip: first.trip, boarding: first.from, depart: departure(first.from, evidence) ?? first.depart }
  for (const [index, leg] of journey.legs.entries()) {
    const canceled = evidence.canceled.get(leg.trip.id)
    if (canceled) return { ...base, station: leg.from.station, kind: 'canceled', alert: canceled, connection: leg }
    const through = leg.trip.calls.slice(leg.trip.calls.indexOf(leg.from), leg.trip.calls.indexOf(leg.to))
    for (const call of through) {
      const alert = evidence.departureBlocked.get(call.id)
      if (alert) return { ...base, station: call.station, kind: 'canceled', alert, connection: leg }
    }
    for (const call of [leg.from, leg.to]) {
      const alert = evidence.blocked.get(call.id)
      if (!alert) continue
      return { ...base, station: call.station, kind: 'skipped', alert, connection: leg }
    }
    const previous = journey.legs[index - 1]
    if (previous) {
      const arrives = timing(previous.to, evidence).arrival ?? previous.arrive
      const leaves = departure(leg.from, evidence) ?? leg.depart
      const margin = leaves - arrives - buffer
      if (margin < 0) return { ...base, station: leg.from.station, kind: 'missed',
        connection: { ...leg, depart: leaves }, margin }
    }
  }
}

export function planJourneys(timetable: JourneyTimetable, origin: string, destination: string, minutes: number,
  evidence: JourneyEvidence): JourneyResult {
  const buffer = minutes * minuteMs
  const scheduled = solves(timetable, origin, destination, buffer)
  const adjusted = evidence.timing.size || evidence.canceled.size || evidence.blocked.size || evidence.departureBlocked.size
  const evaluated = adjusted ? solves(timetable, origin, destination, buffer, evidence) : scheduled
  const failures: JourneyFailure[] = []
  for (const [id, journey] of scheduled.paths) {
    const failure = explain(journey, buffer, evidence)
    if (failure) failures.push(failure)
    else if (!evaluated.paths.has(id) && evaluated.missed.has(id)) {
      const missed = evaluated.missed.get(id)
      if (missed) failures.push(missed)
    }
  }
  for (const [id, failure] of evaluated.missed) {
    if (!scheduled.paths.has(id)) failures.push(failure)
  }

  const journeys = new Map<string, PlannedJourney>()
  for (const journey of evaluated.paths.values()) {
    const id = journey.legs[0].trip.id
    const current = journeys.get(id)
    if (!current || journey.depart > current.depart) journeys.set(id, journey)
  }
  return {
    journeys: [...journeys.values()].sort((a, b) => a.depart - b.depart || a.arrive - b.arrive),
    departures: [...evaluated.origins.values()].map(({ trip, depart }) => ({ trip, depart })),
    failures: failures.sort((a, b) => a.depart - b.depart),
    scheduledFinalDepart: [...scheduled.paths.values()].sort((a, b) => a.depart - b.depart).at(-1)?.depart,
  }
}

export function transferMargins(journey: PlannedJourney, bufferMinutes: number) {
  return journey.legs.slice(1).map((onward, index) => {
    const inbound = journey.legs[index]
    const window = onward.depart - inbound.arrive
    const margin = window - bufferMinutes * minuteMs
    const scheduledMargin = onward.from.departure! - inbound.to.arrival! - bufferMinutes * minuteMs
    return { station: onward.from.station, inbound, onward, window, margin, scheduledMargin,
      threatened: scheduledMargin < 0 || margin < scheduledMargin && margin <= 5 * minuteMs,
    }
  })
}
