import { atlantaDay, atlantaInstant, dayMs, serviceDayStart } from '../../shared/atlantaTime.ts'
import { stationKey } from '../../shared/stationNames.ts'
import type { AlertSnapshot, RailAlert } from '../../shared/alerts.ts'
import { alertSources, alertStatus } from '../../shared/alerts.ts'
import type { RailSnapshot } from '../../shared/rail.ts'
import type { RailTripIndex } from '../../shared/railTrips.ts'
import { reconcileDepartures, serviceOnDay } from '../departures.ts'
import type { Departure, RailSchedule } from '../departures.ts'

export const minuteMs = 60_000
const freshnessMs = 2 * minuteMs
export type TimeBasis = 'scheduled' | 'prediction' | 'delay estimate'
export interface CallTiming {
  arrival: number | null
  departure: number | null
  basis: TimeBasis
}
export interface JourneyCall extends CallTiming {
  id: string
  station: string
  platform: string
  sequence: number
  pickup: boolean
  dropOff: boolean
}
export interface JourneyTrip {
  id: string
  tripId: string
  serviceDate: string
  line: string
  direction: string
  destination: string
  calls: JourneyCall[]
}
export interface JourneyTimetable {
  trips: JourneyTrip[]
  start: number
  cutoff: number
  serviceDate: string
  covered: boolean
}
export interface JourneyEvidence {
  timing: Map<string, CallTiming>
  blocked: Map<string, RailAlert>
  departureBlocked: Map<string, RailAlert>
  canceled: Map<string, RailAlert>
  warnings: RailAlert[]
  railFresh: boolean
  alertsFresh: boolean
}

const dateCode = (day: number) => new Date(day).toISOString().slice(0, 10)
const shortCode = (day: number) => dateCode(day).replaceAll('-', '')

export function operatingDay(at: number) {
  const today = atlantaDay(at)
  return at < atlantaInstant(today, 3 * 3600)! ? today - dayMs : today
}

export function materializeJourneys(index: RailTripIndex, schedule: RailSchedule, stations: ReadonlyMap<string, string>,
  day: number): JourneyTimetable {
  const code = shortCode(day)
  const start = atlantaInstant(day, 3 * 3600)!
  const cutoff = atlantaInstant(day + dayMs, 3 * 3600)!
  const covered = Object.entries(schedule.calendar).some(([service, [from, until]]) => from <= code && code <= until
    && (schedule.calendar[service][2].length > 0 || Object.hasOwn(schedule.exceptions, code + '/' + service)))
    || Object.entries(schedule.exceptions).some(([key, active]) => active && key.startsWith(code + '/'))
  const timetable: JourneyTimetable = { trips: [], start, cutoff, covered, serviceDate: dateCode(day) }

  const trips = Object.entries(index.trips)
  const first = trips.reduce((earliest, [, trip]) => Math.min(earliest, ...trip[5].map(stop => stop[4] ?? Infinity)), Infinity)
  const last = trips.reduce((latest, [, trip]) => Math.max(latest, ...trip[5].map(stop => stop[4] ?? 0)), 0)
  // A published trip can use 24+ hour times or a next-calendar-day trip can depart before 03:00.
  const lookback = Math.max(1, Math.ceil(last / 86_400))
  for (let date = day - lookback * dayMs; date <= day + dayMs; date += dayMs) {
    const anchor = serviceDayStart(date)
    if (anchor + last * 1000 < start || anchor + first * 1000 >= cutoff) continue
    const active = new Set([...new Set(trips.map(([, trip]) => trip[2]))].filter(service => serviceOnDay(schedule, service, date)))
    for (const [tripId, [line, direction, service, destinationId, , stops]] of trips) {
      const destination = stations.get(destinationId)
      if (!active.has(service) || !destination || !stops.some(stop =>
        stop[4] !== null && anchor + stop[4] * 1000 >= start && anchor + stop[4] * 1000 < cutoff)) continue
      const serviceDate = dateCode(date)
      const id = serviceDate + '/' + tripId
      timetable.trips.push({ id, tripId, serviceDate, line, direction, destination,
        calls: stops.map(([sequence, platform, station, arrival, departure, pickup, dropOff]) => ({
          id: id + '/' + sequence, sequence, station, platform, pickup, dropOff: dropOff ?? true,
          arrival: arrival === null ? null : anchor + arrival * 1000,
          departure: departure === null ? null : anchor + departure * 1000, basis: 'scheduled',
        })),
      })
    }
  }
  return timetable
}

export type RailEvidenceInput = Pick<RailSnapshot, 'status' | 'lastSuccessfulRefresh' | 'arrivals'>

export function journeyEvidence(timetable: JourneyTimetable, stations: ReadonlyMap<string, string>, at: number,
  rail?: RailEvidenceInput, alerts?: AlertSnapshot): JourneyEvidence {
  const railFresh = rail?.status === 'connected' && Math.abs(at - Date.parse(rail.lastSuccessfulRefresh)) <= freshnessMs
  const alertsFresh = !!alerts && alertSources.every(source => alerts.sources[source].fresh &&
    alerts.sources[source].refreshedAt !== null && at - alerts.sources[source].refreshedAt! <= 5 * minuteMs)
  const observed = alerts?.observedAlertIds && new Set(alerts.observedAlertIds)
  const freshAlerts = alerts?.alerts.filter(alert => {
    const source = alerts.sources[alert.source]
    // The server marks its cached snapshot stale on a failed source refresh, and the client does the same on transport failure.
    return source.fresh && source.refreshedAt !== null && at - source.refreshedAt <= 5 * minuteMs
      && (!observed || observed.has(alert.id))
  }) ?? []
  const evidence: JourneyEvidence = { railFresh, alertsFresh, timing: new Map(), blocked: new Map(),
    departureBlocked: new Map(), canceled: new Map(), warnings: alerts?.alerts ?? [] }

  const trips = new Map(timetable.trips.map(trip => [trip.id, trip]))
  for (const alert of freshAlerts) {
    for (const impact of alert.tripImpacts ?? []) {
      const date = impact.serviceDate.replace(/^(\d{4})(\d{2})(\d{2})$/, '$1-$2-$3')
      const trip = trips.get(date + '/' + impact.tripId)
      if (!trip) continue
      const matches = trip.calls.filter(call => (impact.stopId || impact.sequence !== undefined)
        && (!impact.stopId || impact.stopId === call.platform || impact.stopId === call.station)
        && (impact.sequence === undefined || impact.sequence === call.sequence))
      if (impact.kind === 'skipped stop' && matches.length !== 1) continue
      const calls = impact.kind === 'cancellation' ? trip.calls : matches
      for (const call of calls) {
        const time = call.departure ?? call.arrival
        if (time !== null && (alert.source === 'GTFS trip updates' || alertStatus(alert, time) === 'active')) {
          if (impact.kind === 'cancellation') evidence.canceled.set(trip.id, alert)
          else evidence.blocked.set(call.id, alert)
        }
      }
    }
    for (const item of alert.calls) {
      const trip = trips.get(item.serviceDate + '/' + item.tripId)
      if (!trip || trip.line !== item.line || trip.direction !== item.direction || alertStatus(alert, item.scheduledDeparture) !== 'active') continue
      const matches = trip.calls.filter(call => stationKey(stations.get(call.station) ?? '') === item.station
        && (call.departure ?? call.arrival) === item.scheduledDeparture)
      if (matches.length === 1) {
        const target = item.kind === 'cancellation' ? evidence.departureBlocked : evidence.blocked
        target.set(matches[0].id, alert)
      }
    }
  }
  if (!railFresh || !rail) return evidence

  const predictions = new Map<string, typeof rail.arrivals>()
  for (const row of rail.arrivals) {
    if (!row.realtime || Math.abs(at - row.observedAt) > freshnessMs) continue
    const rows = predictions.get(row.station) ?? []
    rows.push(row)
    predictions.set(row.station, rows)
  }
  // With no usable predictions there is nothing to reconcile; the delay
  // propagation below still runs because it also guards out-of-order calls.
  if (predictions.size) {
    const scheduled = new Map<string, Departure[]>()
    const calls = new Map<string, JourneyCall>()
    const tripByCall = new Map<string, string>()
    for (const trip of timetable.trips) {
      for (const call of trip.calls) {
        const station = stationKey(stations.get(call.station) ?? '')
        const when = call.arrival ?? call.departure
        if (when === null || !predictions.has(station) || Math.abs(at - when) > 4 * 3600_000) continue
        calls.set(call.id, call)
        tripByCall.set(call.id, trip.id)
        const list = scheduled.get(station) ?? []
        list.push({ id: call.id, line: trip.line, direction: trip.direction, destination: trip.destination,
          when, scheduledArrival: call.arrival ?? undefined, scheduledDeparture: call.departure ?? undefined })
        scheduled.set(station, list)
      }
    }
    const matches = new Map<string, NonNullable<Departure['prediction']>>()
    const tripsByTrain = new Map<string, Set<string>>()
    const trainsByTrip = new Map<string, Set<string>>()
    for (const [station, rows] of scheduled) {
      const predictionRows = predictions.get(station)
      if (!predictionRows) continue
      for (const departure of reconcileDepartures(rows, predictionRows)) {
        const id = departure.scheduleMatchId
        const prediction = departure.prediction
        if (!id || !prediction || !calls.has(id)) continue
        matches.set(id, prediction)
        if (!prediction.trainId) continue
        const trip = tripByCall.get(id)
        if (!trip) continue
        const tripIds = tripsByTrain.get(prediction.trainId) ?? new Set()
        const trainIds = trainsByTrip.get(trip) ?? new Set()
        tripIds.add(trip)
        trainIds.add(prediction.trainId)
        tripsByTrain.set(prediction.trainId, tripIds)
        trainsByTrip.set(trip, trainIds)
      }
    }
    for (const [id, prediction] of matches) {
      const tripId = tripByCall.get(id)
      const trainId = prediction.trainId
      const tripCount = tripId !== undefined ? trainsByTrip.get(tripId)?.size : 0
      const trainCount = trainId !== null ? tripsByTrain.get(trainId)?.size : 0
      if ((tripCount ?? 0) > 1 || (trainCount ?? 0) > 1) continue
      const call = calls.get(id)
      if (!call) continue
      const arrival = prediction.arrivalAt
      const dwell = (call.departure ?? arrival) - (call.arrival ?? call.departure ?? arrival)
      evidence.timing.set(call.id, { basis: 'prediction', arrival, departure: call.departure === null ? null : arrival + dwell })
    }
  }

  for (const trip of timetable.trips) {
    let delay = 0
    let previous: number | null = null
    for (const call of trip.calls) {
      const prediction = evidence.timing.get(call.id)
      const scheduledAt = call.arrival ?? call.departure
      if (scheduledAt === null) continue
      // Reject out-of-order predictions rather than let a trip travel backward in time.
      if (prediction && previous !== null && prediction.arrival! <= previous) evidence.timing.delete(call.id)
      else if (prediction) {
        delay = Math.max(0, prediction.arrival! - scheduledAt)
        previous = prediction.departure ?? prediction.arrival
        continue
      }
      const offset = Math.max(delay, previous === null ? 0 : previous - scheduledAt)
      const timing = offset > 0 ? {
        arrival: call.arrival === null ? null : call.arrival + offset,
        departure: call.departure === null ? null : call.departure + offset,
        basis: 'delay estimate' as const,
      } : call
      if (offset > 0) evidence.timing.set(call.id, timing)
      previous = timing.departure ?? timing.arrival
    }
  }
  return evidence
}
