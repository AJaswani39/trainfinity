import { readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { dayMs, serviceDayStart } from '../shared/atlantaTime.ts'
import type { BusBoard, BusCatalog, BusGeometry, BusHistoryUpdate, BusShape, BusStatus, BusTripUpdate, BusVehicle, TransitBasis } from '../shared/bus.ts'
import { serviceOnDay } from '../src/departures.ts'
import type { RailSchedule } from '../src/departures.ts'

type RelativeCall = [sequence: number, stop: string, arrival: number | null, departure: number | null, flags: number]
type Run = [tripId: string, service: string, start: number]
type Pattern = [route: string, destination: string, shape: string, calls: RelativeCall[], runs: Run[]]
interface BusIndex extends Pick<RailSchedule, 'calendar' | 'exceptions'> {
  patterns: Pattern[]
  shapes: Record<string, BusShape>
}

export interface TransitCall {
  stop: string
  pickup: boolean
  dropOff: boolean
  arrival: number | null
  departure: number | null
  scheduledArrival: number | null
  scheduledDeparture: number | null
  arrivalBasis: TransitBasis
  departureBasis: TransitBasis
  skipped?: boolean
  departureCanceled?: boolean
}
export interface TransitTrip {
  key: string
  mode: 'rail' | 'bus'
  route: string
  destination: string
  calls: TransitCall[]
  canceled?: boolean
}

export const busKey = (stop: string) => 'bus/' + stop
export const railKey = (stop: string) => 'rail/' + stop
export const dayCode = (day: number) => new Date(day).toISOString().slice(0, 10).replaceAll('-', '')
export function readBusCatalog() {
  return JSON.parse(readFileSync(new URL('../src/data/martaBusCatalog.json', import.meta.url), 'utf8')) as BusCatalog
}

export class BusTimetable {
  readonly catalog = readBusCatalog()
  private index = JSON.parse(gunzipSync(readFileSync(new URL('../src/data/martaBusSchedule.json.gz', import.meta.url))).toString()) as BusIndex
  private schedule: RailSchedule = { calendar: this.index.calendar, exceptions: this.index.exceptions, stations: {} }
  private tripMeta = new Map<string, Pattern>()
  private patternsByRoute = new Map<string, Pattern[]>()
  private patternsByStop = new Map<string, [Pattern, RelativeCall][]>()
  private serviceCache = new Map<number, Set<string>>()
  private firstOffset = Infinity
  private lastOffset = 0

  constructor() {
    for (const pattern of this.index.patterns) {
      const [route, , , calls, runs] = pattern
      if (!calls.length || !runs.length) continue
      const list = this.patternsByRoute.get(route) ?? []
      list.push(pattern)
      this.patternsByRoute.set(route, list)
      for (const call of calls) {
        if (!(call[4] & 1) || call[3] === null || call === calls.at(-1)) continue
        const matches = this.patternsByStop.get(call[1]) ?? []
        matches.push([pattern, call])
        this.patternsByStop.set(call[1], matches)
      }
      const lastCall = calls.at(-1)!
      for (const [id, , first] of runs) {
        this.tripMeta.set(id, pattern)
        this.firstOffset = Math.min(this.firstOffset, first)
        this.lastOffset = Math.max(this.lastOffset, first + (lastCall[3] ?? lastCall[2] ?? 0))
      }
    }
  }

  enrich(vehicles: BusVehicle[]) {
    return vehicles.flatMap(vehicle => {
      const pattern = vehicle.tripId ? this.tripMeta.get(vehicle.tripId) : undefined
      const consistent = pattern && (!vehicle.routeId || vehicle.routeId === pattern[0])
      return consistent ? [{ ...vehicle, routeId: pattern[0], destination: pattern[1] || null }] : vehicle.routeId ? [vehicle] : []
    })
  }

  historyUpdates(updates: BusTripUpdate[]): BusHistoryUpdate[] {
    return updates.map(update => {
      const pattern = this.tripMeta.get(update.tripId)
      const run = pattern?.[4].find(([id]) => id === update.tripId)
      const date = update.serviceDate.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3')
      const day = Date.parse(date + 'T00:00:00Z')
      const route = pattern?.[0]
      const routeMatches = route && (!update.routeId || update.routeId === route || update.routeId === this.catalog.routes[route]?.[0])
      if (!pattern || !run || !routeMatches || !Number.isFinite(day) || !serviceOnDay(this.schedule, run[1], day)) {
        return { ...update, scheduledCalls: [] }
      }
      const base = serviceDayStart(day) + run[2] * 1000
      const scheduledCalls = pattern[3].map(([sequence, stopId, arrival, departure]) => ({
        sequence, stopId, arrival: arrival === null ? null : base + arrival * 1000,
        departure: departure === null ? null : base + departure * 1000,
      }))
      return { ...update, routeId: route, scheduledCalls }
    })
  }

  describeHistoryTrip(trip: Pick<BusHistoryUpdate, 'tripId' | 'serviceDate' | 'routeId' | 'scheduledCalls'>): {
    direction: string; destination: string; basis: 'matched-timetable' | 'unavailable'; reason: string | null
    reasonCode?: 'service-date-inactive'
  } {
    const unknown = (reason: string, reasonCode?: 'service-date-inactive') => ({
      direction: 'Unknown', destination: 'Unknown', basis: 'unavailable' as const, reason,
      ...(reasonCode ? { reasonCode } : {}),
    })
    const pattern = this.tripMeta.get(trip.tripId)
    if (!pattern) return unknown('Trip ID is not present in the bundled timetable.')
    const route = pattern[0]
    if (trip.routeId && trip.routeId !== route && trip.routeId !== this.catalog.routes[route]?.[0]) {
      return unknown('Route does not match the bundled timetable.')
    }
    const run = pattern[4].find(([id]) => id === trip.tripId)
    const date = trip.serviceDate.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3')
    const day = Date.parse(date + 'T00:00:00Z')
    if (!run || !Number.isFinite(day) || !serviceOnDay(this.schedule, run[1], day)) {
      return unknown(`Trip is not scheduled to operate on ${date} in the bundled timetable.`, 'service-date-inactive')
    }
    const [expected] = this.historyUpdates([{ tripId: trip.tripId, serviceDate: trip.serviceDate, routeId: trip.routeId,
      observedAt: 0, canceled: false, calls: [] }])
    if (!expected.scheduledCalls.length) return unknown('Route or active service date does not match the bundled timetable.')
    const saved = new Set(trip.scheduledCalls.map(call => JSON.stringify([call.sequence, call.stopId, call.arrival, call.departure])))
    if (saved.size !== expected.scheduledCalls.length || !expected.scheduledCalls.every(call =>
      saved.has(JSON.stringify([call.sequence, call.stopId, call.arrival, call.departure])))) {
      return unknown('Archived stop times do not match the bundled timetable.')
    }
    const terminal = pattern[3].at(-1)?.[1]
    const terminalName = terminal ? this.catalog.stops[terminal]?.[0]?.trim() : undefined
    const destination = pattern[1].trim() || terminalName
    const toward = terminalName || destination
    if (!toward || !destination) return unknown('No named terminal or headsign is available for this trip.')
    return { direction: `Toward ${toward}`, destination, basis: 'matched-timetable', reason: null }
  }

  /** Full published boarding opportunities for one service day, including after midnight. */
  promotionSchedule(serviceDate: string) {
    const day = Date.parse(serviceDate + 'T00:00:00Z')
    const opportunities: { tripId: string; routeId: string; destination: string; direction: string; stopId: string; departure: number }[] = []
    for (const [routeId, destination, , calls, runs] of this.index.patterns) {
      if (!destination.trim()) continue
      const terminal = calls.at(-1)?.[1]
      if (!terminal) continue
      // The bundled index has no GTFS direction_id. Use an explicit terminal-bound label.
      const direction = `Toward ${this.catalog.stops[terminal]?.[0] ?? terminal}`
      for (const [tripId, service, start] of runs) {
        if (!serviceOnDay(this.schedule, service, day)) continue
        const base = serviceDayStart(day) + start * 1000
        for (const call of calls) {
          if (!(call[4] & 1) || call[3] === null || call === calls.at(-1)) continue
          opportunities.push({ tripId, routeId, destination, direction, stopId: call[1], departure: base + call[3] * 1000 })
        }
      }
    }
    return opportunities
  }

  geometry(route: string): BusGeometry | undefined {
    const patterns = this.patternsByRoute.get(route)
    if (!patterns) return undefined
    // Keep each published shape as its own polyline.
    const lines = [...new Set(patterns.map(pattern => pattern[2]))].map(id => this.index.shapes[id]).filter(Boolean)
    const stops = [...new Set(patterns.flatMap(pattern => pattern[3].map(call => call[1])))]
    return { shapes: lines, stops }
  }

  covered(day: number) {
    const date = dayCode(day)
    return Object.values(this.schedule.calendar).some(([start, end]) => date >= start && date <= end)
      || Object.entries(this.schedule.exceptions).some(([key, value]) => value && key.startsWith(date + '/'))
  }

  private dates(day: number, from: number, to: number) {
    const dates = []
    for (let date = day - Math.ceil(this.lastOffset / 86_400) * dayMs; date <= day + dayMs; date += dayMs) {
      const anchor = serviceDayStart(date)
      if (anchor + this.lastOffset * 1000 < from || anchor + this.firstOffset * 1000 >= to) continue
      let services = this.serviceCache.get(date)
      if (!services) {
        const ids = new Set([...Object.keys(this.schedule.calendar), ...Object.keys(this.schedule.exceptions)
          .filter(key => key.startsWith(dayCode(date) + '/')).map(key => key.split('/')[1])])
        services = new Set([...ids].filter(service => serviceOnDay(this.schedule, service, date)))
        if (this.serviceCache.size >= 12) this.serviceCache.clear()
        this.serviceCache.set(date, services)
      }
      dates.push({ anchor, services, code: dayCode(date) })
    }
    return dates
  }

  *trips(day: number, from: number, to: number, updates: BusTripUpdate[]): Generator<TransitTrip> {
    const byTrip = new Map(updates.map(update => [update.serviceDate + '/' + update.tripId, update]))
    for (const { anchor, services, code } of this.dates(day, from, to)) {
      for (const [route, destination, , calls, runs] of this.index.patterns) {
        const last = calls.at(-1)!
        for (const [id, service, start] of runs) {
          const base = anchor + start * 1000
          const end = base + (last[3] ?? last[2] ?? 0) * 1000
          if (!services.has(service)) continue
          const candidate = byTrip.get(code + '/' + id)
          const publicRoute = this.catalog.routes[route][0]
          const update = candidate && (!candidate.routeId
            || candidate.routeId === route || candidate.routeId === publicRoute) ? candidate : undefined
          const consecutive = [...byTrip.values()].find(item =>
            item.consecutiveCount && item.routeId === publicRoute)
          let effectiveUpdate = update
          if (consecutive) {
            const selectedIndex = runs.findIndex(run => run[0] === consecutive.tripId)
            const currentIndex = runs.findIndex(run => run[0] === id)
            if (selectedIndex >= 0 && currentIndex >= selectedIndex
              && currentIndex < selectedIndex + consecutive.consecutiveCount!) {
              effectiveUpdate = { ...consecutive, tripId: id, canceled: true, calls: [] }
            }
          }
          // Permit the same deviation here that the trip-update validator accepts for a stop call.
          const slack = effectiveUpdate ? 2 * 3600_000 : 0
          if (base >= to + slack || end < from - slack) continue
          yield { key: 'bus/' + code + '/' + id, mode: 'bus', route: this.catalog.routes[route][0], destination,
            calls: timedCalls(calls, base, effectiveUpdate), canceled: effectiveUpdate?.canceled }
        }
      }
    }
  }

  board(stop: string, day: number, now: number, updates: BusTripUpdate[], predictions: BusStatus, alerts: BusBoard['alerts']): BusBoard {
    const departures: BusBoard['departures'] = []
    const matches = this.patternsByStop.get(stop) ?? []
    const byTrip = new Map(updates.map(update => [update.serviceDate + '/' + update.tripId, update]))
    const future = now + 2 * 3600_000
    for (const { anchor, services, code } of this.dates(day, now - 30 * 60_000, future)) {
      for (const [[route, destination, , calls, runs], stopCall] of matches) {
        for (const [id, service, start] of runs) {
          const base = anchor + start * 1000
          const scheduled = base + stopCall[3]! * 1000
          if (!services.has(service)) continue
          const candidate = byTrip.get(code + '/' + id)
          const publicRoute = this.catalog.routes[route][0]
          const update = candidate && (!candidate.routeId
            || candidate.routeId === route || candidate.routeId === publicRoute) ? candidate : undefined
          const consecutive = [...byTrip.values()].find(item =>
            item.consecutiveCount && item.routeId === publicRoute)
          let effectiveUpdate = update
          if (consecutive) {
            const selectedIndex = runs.findIndex(run => run[0] === consecutive.tripId)
            const currentIndex = runs.findIndex(run => run[0] === id)
            if (selectedIndex >= 0 && currentIndex >= selectedIndex
              && currentIndex < selectedIndex + consecutive.consecutiveCount!) {
              effectiveUpdate = { ...consecutive, tripId: id, canceled: true, calls: [] }
            }
          }
          const slack = effectiveUpdate ? 2 * 3600_000 : 0
          if (scheduled < now - slack || scheduled >= future + slack) continue
          const timing = effectiveUpdate && timedCalls(calls, base, effectiveUpdate)[calls.indexOf(stopCall)]
          const expected = timing?.departure ?? scheduled
          if (expected < now || expected >= future) continue
          departures.push({ id: code + '/' + id + '/' + stopCall[0], destination, scheduled, expected,
            route: publicRoute, basis: timing?.departureBasis ?? 'scheduled',
            status: effectiveUpdate?.canceled ? 'canceled' : timing?.skipped ? 'skipped' : undefined })
        }
      }
    }
    return { covered: this.covered(day) || departures.length > 0, predictions, alerts,
      departures: departures.sort((a, b) => a.expected - b.expected).slice(0, 60) }
  }
}

function appliedTime(scheduled: number | null, time: number | null, delay: number | null) {
  if (scheduled === null) return null
  const expected = time ?? (delay === null ? null : scheduled + delay * 1000)
  return expected !== null && Math.abs(expected - scheduled) <= 2 * 3600_000 ? expected : null
}

export function timedCalls(calls: RelativeCall[], base: number, update?: BusTripUpdate): TransitCall[] {
  if (!update?.calls.length) return calls.map(([, stop, arr, dep, flags]) => {
    const arrival = arr === null ? null : base + arr * 1000
    const departure = dep === null ? null : base + dep * 1000
    return { stop: busKey(stop), pickup: Boolean(flags & 1), dropOff: Boolean(flags & 2), arrival, departure,
      scheduledArrival: arrival, scheduledDeparture: departure, arrivalBasis: 'scheduled', departureBasis: 'scheduled' }
  })
  const bySequence = new Map<number, BusTripUpdate['calls'][number] | null>()
  const byStop = new Map<string, BusTripUpdate['calls'][number] | null>()
  const repeated = new Set<string>()
  if (update.calls.some(call => call.sequence === null)) {
    const seen = new Set<string>()
    for (const [, stop] of calls) {
      if (seen.has(stop)) repeated.add(stop)
      seen.add(stop)
    }
  }
  for (const entry of update.calls) {
    if (entry.sequence !== null) bySequence.set(entry.sequence, bySequence.has(entry.sequence) ? null : entry)
    else if (entry.stopId && !repeated.has(entry.stopId)) byStop.set(entry.stopId, byStop.has(entry.stopId) ? null : entry)
  }
  const globalUpdate = update.calls.find(entry => entry.sequence === null && !entry.stopId)
  let previous = -Infinity
  let delay = 0
  return calls.map(([sequence, stop, arr, dep, flags]) => {
    const scheduledArrival = arr === null ? null : base + arr * 1000
    const scheduledDeparture = dep === null ? null : base + dep * 1000
    const candidate = bySequence.has(sequence) ? bySequence.get(sequence) : byStop.get(stop)
    const matched = candidate && (!candidate.stopId || candidate.stopId === stop) ? candidate : undefined
    if (matched?.noData) delay = 0
    let arrival = matched && !matched.noData && !matched.skipped ? appliedTime(scheduledArrival, matched.arrival, matched.arrivalDelay)
      : !matched && globalUpdate && globalUpdate.arrivalDelay != null
        ? appliedTime(scheduledArrival, null, globalUpdate.arrivalDelay) : null
    let departure = matched && !matched.noData && !matched.skipped ? appliedTime(scheduledDeparture, matched.departure, matched.departureDelay)
      : !matched && globalUpdate && globalUpdate.departureDelay != null
        ? appliedTime(scheduledDeparture, null, globalUpdate.departureDelay) : null
    if (arrival !== null && arrival < previous) arrival = null
    if (departure !== null && departure < Math.max(previous, arrival ?? -Infinity)) departure = null
    const arrivalBasis = arrival !== null ? 'prediction' : scheduledArrival !== null &&
      (delay > 0 || previous > scheduledArrival) ? 'delay estimate' : 'scheduled'
    if (arrival === null && scheduledArrival !== null) arrival = Math.max(previous, scheduledArrival + delay)
    const explicitArrival = arrivalBasis === 'prediction' && scheduledArrival !== null
    const departureDelay = explicitArrival ? Math.max(0, arrival! - scheduledArrival!) : delay
    const departureBasis = departure !== null ? 'prediction' : scheduledDeparture !== null &&
      (departureDelay > 0 || (arrival ?? previous) > scheduledDeparture) ? 'delay estimate' : 'scheduled'
    if (departure === null && scheduledDeparture !== null) departure = Math.max(arrival ?? previous, scheduledDeparture + departureDelay)
    previous = departure ?? arrival ?? previous
    if (departureBasis === 'prediction' && scheduledDeparture !== null) delay = Math.max(0, departure! - scheduledDeparture)
    else if (explicitArrival) delay = departureDelay
    return { stop: busKey(stop), pickup: Boolean(flags & 1), dropOff: Boolean(flags & 2),
      arrival, departure, scheduledArrival, scheduledDeparture, arrivalBasis, departureBasis, skipped: matched?.skipped }
  })
}
