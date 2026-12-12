import type { TransitFailure, TransitJourney, TransitLeg } from '../shared/bus.ts'
import type { TransitCall, TransitTrip } from './busTimetable.ts'

export type Walk = { stop: string; ms: number }
type Location = readonly [latitude: number, longitude: number]
const walksRadius = 300
const metresPerLatitude = 111_320
const metresPerLongitude = 92_650

export function stopWalks(locations: ReadonlyMap<string, Location>) {
  const cells = new Map<string, [string, Location][]>()
  const grid = (point: Location) => [Math.floor(point[0] * metresPerLatitude / walksRadius),
    Math.floor(point[1] * metresPerLongitude / walksRadius)]
  for (const entry of locations) {
    const key = grid(entry[1]).join('/')
    const cell = cells.get(key) ?? []
    cell.push(entry)
    cells.set(key, cell)
  }
  const cache = new Map<string, Walk[]>()
  return (stop: string) => {
    const cached = cache.get(stop)
    if (cached) return cached
    const neighbors = [{ stop, ms: 0 }]
    const position = locations.get(stop)
    if (!position) return neighbors
    const [row, col] = grid(position)
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (const [id, point] of cells.get((row + dx) + '/' + (col + dy)) ?? []) {
          if (id === stop) continue
          const metres = Math.hypot((point[0] - position[0]) * metresPerLatitude, (point[1] - position[1]) * metresPerLongitude)
          if (metres <= walksRadius) neighbors.push({ stop: id, ms: Math.max(60_000, Math.ceil(metres * 1.5 / 1.2 / 30) * 30_000) })
        }
      }
    }
    cache.set(stop, neighbors)
    return neighbors
  }
}

type Walks = ReturnType<typeof stopWalks>
interface Tail {
  index: number
  alight: TransitCall
  next?: Path
  walkMs: number
  arrival: number
  legs: number
}
interface Path {
  leg: TransitLeg
  tail: Tail
}
interface Boarding {
  trip: TransitTrip
  index: number
  depart: number
}
interface Profile {
  paths: Path[]
  first: Path[]
  second: (Path | undefined)[]
}
interface Scan {
  journeys: Map<string, TransitJourney>
  boardings: Map<string, Boarding>
  profiles: Map<string, Profile>
}

function boardTime(call: TransitCall) {
  // Without a report at this departure, wait by the scheduled time even if an earlier call ran late.
  return call.departureBasis === 'delay estimate' ? call.scheduledDeparture : call.departure
}

function compare(a: Path, b: Path) {
  return a.tail.arrival - b.tail.arrival || a.tail.legs - b.tail.legs || b.leg.depart - a.leg.depart
}

function add(profile: Profile, path: Path) {
  const first = profile.first.at(-1)
  const second = profile.second.at(-1)
  const best = !first || compare(path, first) < 0 ? path : first
  const alternate = best === first ? path.leg.tripKey === first.leg.tripKey ? second
    : !second || compare(path, second) < 0 ? path : second
    : first?.leg.tripKey === path.leg.tripKey ? second : first
  profile.paths.push(path)
  profile.first.push(best)
  profile.second.push(alternate)
}

function onward(profile: Profile | undefined, earliest: number, excludedTrip: string) {
  if (!profile) return undefined
  let low = 0
  let high = profile.paths.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (profile.paths[mid].leg.depart >= earliest) low = mid + 1
    else high = mid
  }
  const best = profile.first[low - 1]
  return best?.leg.tripKey === excludedTrip ? profile.second[low - 1] : best
}

function leg(trip: TransitTrip, from: TransitCall, to: TransitCall, depart: number): TransitLeg {
  return { tripKey: trip.key, mode: trip.mode, route: trip.route, destination: trip.destination,
    from: from.stop, to: to.stop, depart, arrive: to.arrival!, scheduledDepart: from.scheduledDeparture!,
    scheduledArrive: to.scheduledArrival!, departureBasis: from.departureBasis, arrivalBasis: to.arrivalBasis, walkMs: 0 }
}

function unpack(path: Path): TransitJourney {
  const legs: TransitLeg[] = []
  let walkMs = 0
  for (let step: Path | undefined = path; step; step = step.tail.next) {
    legs.push({ ...step.leg, walkMs })
    walkMs = step.tail.walkMs
  }
  return { legs, depart: path.leg.depart, arrive: path.tail.arrival }
}

function scan(trips: Iterable<TransitTrip>, origin: string, destination: string, buffer: number,
  from: number, cutoff: number, walks: Walks): Scan {
  const events: { when: number; trip: TransitTrip; index: number; boards: boolean }[] = []
  for (const trip of trips) {
    if (trip.canceled) continue
    for (const [index, call] of trip.calls.entries()) {
      const depart = boardTime(call)
      if (depart !== null && depart >= from && depart < cutoff &&
        (call.departureCanceled || (index < trip.calls.length - 1 && call.pickup && !call.skipped && call.stop !== destination))) {
        events.push({ when: depart, trip, index, boards: true })
      }
      // Processing a conservative boarding deadline before its call's alighting event prevents
      // boarding and immediately leaving the same vehicle when the live time is later.
      if (index > 0 && call.dropOff && !call.skipped && call.arrival !== null && call.arrival >= from) {
        events.push({ when: Math.min(call.arrival, depart ?? Infinity), trip, index, boards: false })
      }
    }
  }
  events.sort((a, b) => b.when - a.when || Number(b.boards) - Number(a.boards) || b.index - a.index)
  const tails = new Map<string, Tail>()
  const profiles = new Map<string, Profile>()
  const boardings = new Map<string, Boarding>()
  const journeys = new Map<string, TransitJourney>()
  for (const { trip, index, boards, when } of events) {
    const call = trip.calls[index]
    const tail = tails.get(trip.key)
    if (boards) {
      if (call.departureCanceled) {
        tails.delete(trip.key)
        continue
      }
      if (call.stop === origin && !boardings.has(trip.key)) boardings.set(trip.key, { trip, index, depart: when })
      if (!tail || tail.index <= index || tail.alight.arrival! <= when) continue
      const path = { leg: leg(trip, call, tail.alight, when), tail }
      if (call.stop === origin) {
        if (!journeys.has(trip.key)) journeys.set(trip.key, unpack(path))
        continue
      }
      const profile = profiles.get(call.stop) ?? { paths: [], first: [], second: [] }
      add(profile, path)
      profiles.set(call.stop, profile)
      continue
    }
    if (call.stop === destination) {
      if (!tail || call.arrival! <= tail.arrival) tails.set(trip.key, {
        index, alight: call, arrival: call.arrival!, legs: 1, walkMs: 0,
      })
      continue
    }
    if (call.stop === origin) {
      tails.delete(trip.key)
      continue
    }
    for (const walk of walks(call.stop)) {
      if (walk.stop === origin) continue
      const path = onward(profiles.get(walk.stop), call.arrival! + walk.ms + buffer, trip.key)
      const current = tails.get(trip.key)
      if (!path || current && (current.arrival < path.tail.arrival ||
        current.arrival === path.tail.arrival && current.legs <= path.tail.legs + 1)) continue
      tails.set(trip.key, { index, alight: call, next: path, walkMs: walk.ms, arrival: path.tail.arrival, legs: path.tail.legs + 1 })
    }
  }
  return { journeys, boardings, profiles }
}

function findCall(trip: TransitTrip, stop: string, scheduled: number, field: 'scheduledDeparture' | 'scheduledArrival') {
  return trip.calls.find(call => call.stop === stop && call[field] === scheduled)
}

function broken(journey: TransitJourney, trips: ReadonlyMap<string, TransitTrip>, buffer: number): TransitFailure | undefined {
  const first = journey.legs[0]
  const origin = trips.get(first.tripKey)
  const boarding = origin && findCall(origin, first.from, first.scheduledDepart, 'scheduledDeparture')
  const failure = { tripKey: first.tripKey, mode: first.mode, route: first.route, depart: boarding ? boardTime(boarding) ?? first.depart : first.depart }
  let arrives: number | undefined
  for (const connection of journey.legs) {
    const trip = trips.get(connection.tripKey)
    if (!trip) continue
    const from = findCall(trip, connection.from, connection.scheduledDepart, 'scheduledDeparture')
    const to = findCall(trip, connection.to, connection.scheduledArrive, 'scheduledArrival')
    if (!from || !to) continue
    const through = trip.calls.slice(trip.calls.indexOf(from), trip.calls.indexOf(to)).find(call => call.departureCanceled)
    if (trip.canceled || through) return { ...failure, reason: 'canceled', station: through?.stop ?? from.stop, connection }
    if (from.skipped || to.skipped) return { ...failure, reason: 'skipped', station: from.skipped ? from.stop : to.stop, connection }
    const leaves = boardTime(from) ?? connection.depart
    const deficit = arrives === undefined ? 0 : arrives + buffer + connection.walkMs - leaves
    if (deficit > 0) return { ...failure, reason: 'missed', station: from.stop, deficitMs: deficit,
      connection: { ...connection, depart: leaves } }
    arrives = to.arrival ?? connection.arrive
  }
}

function missed(boarding: Boarding, profiles: Scan['profiles'], buffer: number, walks: Walks): TransitFailure {
  const { trip, index, depart } = boarding
  let closest: TransitFailure | undefined
  let lastStop = trip.calls[index].stop
  const failure = { tripKey: trip.key, mode: trip.mode, route: trip.route, depart }
  for (const stop of trip.calls.slice(index + 1)) {
    if (stop.dropOff && !stop.skipped && stop.arrival !== null) {
      lastStop = stop.stop
      for (const walk of walks(stop.stop)) {
        const connection = profiles.get(walk.stop)?.paths.find(path => path.leg.tripKey !== trip.key)?.leg
        if (!connection) continue
        const deficitMs = stop.arrival + buffer + walk.ms - connection.depart
        if (deficitMs > 0 && (!closest || deficitMs < closest.deficitMs!)) {
          closest = { ...failure, reason: 'missed', station: stop.stop, deficitMs, connection: { ...connection, walkMs: walk.ms } }
        }
      }
    }
    if (stop.departureCanceled) break
  }
  return closest ?? { ...failure, reason: 'no-onward', station: lastStop }
}

export function scheduledReference(trips: Iterable<TransitTrip>, origin: string, destination: string,
  buffer: number, from: number, cutoff: number, walks: Walks) {
  return scan(trips, origin, destination, buffer, from, cutoff, walks).journeys
}

export function multimodalPlan(scheduled: Iterable<TransitTrip>, adjusted: TransitTrip[] | undefined,
  origin: string, destination: string, buffer: number, now: number, start: number, cutoff: number, walks: Walks,
  reference?: ReadonlyMap<string, TransitJourney>) {
  const from = Math.max(start, now - 90 * 60_000)
  const evaluated = scan(adjusted ?? scheduled, origin, destination, buffer, from, cutoff, walks)
  const journeys = [...evaluated.journeys.values()].filter(journey => journey.depart > now).sort((a, b) => a.depart - b.depart)
  const laterBoardings = [...evaluated.boardings.values()].filter(boarding => boarding.depart > now)
    .map(({ trip, depart }) => ({ route: trip.route, mode: trip.mode, depart })).sort((a, b) => a.depart - b.depart)
  const failures = new Map<string, TransitFailure>()
  if (adjusted) {
    const trips = new Map(adjusted.map(trip => [trip.key, trip]))
    const baseline = reference ?? scheduledReference(scheduled, origin, destination, buffer, from, cutoff, walks)
    for (const itinerary of baseline.values()) {
      if (itinerary.depart < from) continue
      const failure = broken(itinerary, trips, buffer)
      if (failure && failure.depart > now) failures.set(failure.tripKey, failure)
    }
  }
  for (const [id, boarding] of evaluated.boardings) {
    if (boarding.depart > now && !evaluated.journeys.has(id) && !failures.has(id)) {
      failures.set(id, missed(boarding, evaluated.profiles, buffer, walks))
    }
  }
  return { journeys, laterBoardings, failures: [...failures.values()].sort((a, b) => b.depart - a.depart).slice(0, 24) }
}
