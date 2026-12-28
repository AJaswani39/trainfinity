import { parentPort } from 'node:worker_threads'
import { readFileSync } from 'node:fs'
import { atlantaInstant, dayMs } from '../shared/atlantaTime.ts'
import type { AlertSnapshot } from '../shared/alerts.ts'
import { warnsAt } from '../shared/alerts.ts'
import type { BusAlert, BusStatus, BusTripUpdate, BusVehicle, MultimodalResult, TransitFailure, TransitJourney } from '../shared/bus.ts'
import type { RailSnapshot } from '../shared/rail.ts'
import type { RailAlert } from '../shared/alerts.ts'
import type { DisruptionState } from '../src/disruptionSimulator.ts'
import type { RailTripIndex } from '../shared/railTrips.ts'
import { journeyEvidence, materializeJourneys, operatingDay } from '../src/journeys/journeyTimetable.ts'
import type { JourneyEvidence, JourneyTimetable } from '../src/journeys/journeyTimetable.ts'
import { railStations } from '../src/railNetwork.ts'
import { stationKey } from '../shared/stationNames.ts'
import { schedule } from './alerts/trips.ts'
import { busKey, BusTimetable, railKey } from './busTimetable.ts'
import type { TransitTrip } from './busTimetable.ts'
import { multimodalPlan, scheduledReference, stopWalks } from './multimodal.ts'

interface DepartureEvidence {
  now: number
  updates: BusTripUpdate[]
  predictions: BusStatus
  alerts: BusAlert[]
}

export type BusCommand =
  | { kind: 'enrich'; vehicles: BusVehicle[] }
  | { kind: 'history-updates'; updates: BusTripUpdate[] }
  | { kind: 'geometry'; route: string }
  | { kind: 'board'; stop: string; evidence: DepartureEvidence }
  | { kind: 'journeys'; origin: string; destination: string; buffer: number; busOnly?: boolean; evidence: DepartureEvidence;
    origins?: { origin: string; walkMs: number }[];
    disruptions?: DisruptionState;
    rail?: RailSnapshot; railAlerts?: AlertSnapshot; busAlertsFresh: boolean }

const timetable = new BusTimetable()
const railNames = new Map(railStations.map(station => [station.id, station.name]))
const railIndex = JSON.parse(readFileSync(new URL('../src/data/martaAlertIndex.json', import.meta.url), 'utf8')) as RailTripIndex
const locations = new Map<string, readonly [number, number]>(railStations.map(station => [railKey(station.id), station.position]))
for (const [id, [, lat, lon]] of Object.entries(timetable.catalog.stops)) locations.set(busKey(id), [lat, lon])
const walks = stopWalks(locations)
let railDay: { day: number; value: JourneyTimetable } | undefined
let lastReference: { key: string; journeys: ReadonlyMap<string, TransitJourney> } | undefined

function* railTrips(rail: JourneyTimetable, evidence?: JourneyEvidence): Generator<TransitTrip> {
  for (const trip of rail.trips) {
    yield { key: 'rail/' + trip.id, mode: 'rail', route: trip.line, destination: trip.destination,
      canceled: evidence?.canceled.has(trip.id), calls: trip.calls.map(call => {
        const live = evidence?.timing.get(call.id)
        return { stop: railKey(call.station), pickup: call.pickup, dropOff: call.dropOff,
          arrival: live?.arrival ?? call.arrival, departure: live?.departure ?? call.departure,
          scheduledArrival: call.arrival, scheduledDeparture: call.departure,
          arrivalBasis: live?.basis ?? 'scheduled', departureBasis: live?.basis ?? 'scheduled',
          skipped: evidence?.blocked.has(call.id), departureCanceled: evidence?.departureBlocked.has(call.id) }
      }) }
  }
}

function activeBusAlerts(alerts: BusAlert[], now: number) {
  return alerts.filter(alert => (alert.startsAt ?? -Infinity) <= now && (alert.endsAt ?? Infinity) > now)
}

function route(command: Extract<BusCommand, { kind: 'journeys' }>): MultimodalResult {
  const { now, updates, predictions, alerts } = command.evidence
  const { origin, destination, rail, railAlerts } = command
  const day = operatingDay(now)
  const serviceDate = new Date(day).toISOString().slice(0, 10)
  const start = atlantaInstant(day, 3 * 3600)!
  const cutoff = atlantaInstant(day + dayMs, 3 * 3600)!
  if (!railDay || railDay.day !== day) railDay = { day, value: materializeJourneys(railIndex, schedule, railNames, day) }
  const covered = timetable.covered(day) && (command.busOnly || railDay.value.covered)
  const railTimetable = railDay.value
  const evidence = (() => {
    const base = journeyEvidence(railTimetable, railNames, now, rail, railAlerts)
    const adjusted = {
      ...base,
      timing: new Map(base.timing),
      blocked: new Map(base.blocked),
      departureBlocked: new Map(base.departureBlocked),
      canceled: new Map(base.canceled),
      railFresh: command.disruptions?.stalePredictions || command.disruptions?.backendOffline
        ? false : base.railFresh,
      alertsFresh: command.disruptions?.alertExpired || command.disruptions?.backendOffline
        ? false : base.alertsFresh,
    }
    for (const disruption of command.disruptions?.trips ?? []) {
      if (disruption.mode !== 'rail') continue
      const trip = railTimetable.trips.find(candidate => candidate.id === disruption.tripKey
        || candidate.tripId === disruption.tripKey)
      if (!trip) continue
      if (disruption.canceled) {
        adjusted.canceled.set(trip.id, {
          id: 'simulation/' + disruption.id, source: 'GTFS trip updates', sourceId: disruption.id,
          title: 'SIMULATED cancellation', text: 'Simulated cancellation', url: '',
          publishedAt: null, listingExpiresAt: null, periods: [], category: 'cancellation',
          severity: 'warning', stations: [], lines: [trip.line], tripIds: [trip.tripId],
          calls: [], segments: [], tripImpacts: [],
        } satisfies RailAlert)
      }
      for (const call of trip.calls) {
        const existing = adjusted.timing.get(call.id)
        const timing = existing ?? { arrival: call.arrival, departure: call.departure, basis: 'scheduled' as const }
        if (disruption.arrivalDelayMs || disruption.departureDelayMs) {
          adjusted.timing.set(call.id, {
            arrival: timing.arrival === null ? null : timing.arrival + disruption.arrivalDelayMs,
            departure: timing.departure === null ? null : timing.departure + disruption.departureDelayMs,
            basis: 'prediction',
          })
        }
        if (disruption.shortTurnStation
          && (call.station === disruption.shortTurnStation
            || railNames.get(call.station) === disruption.shortTurnStation)) {
          const index = trip.calls.indexOf(call)
          for (const later of trip.calls.slice(index + 1)) {
            adjusted.blocked.set(later.id, {
              id: 'simulation/short/' + later.id, source: 'GTFS trip updates', sourceId: disruption.id,
              title: 'SIMULATED short-turn', text: 'Simulated short-turn', url: '',
              publishedAt: null, listingExpiresAt: null, periods: [], category: 'disruption',
              severity: 'warning', stations: [], lines: [trip.line], tripIds: [trip.tripId],
              calls: [], segments: [], tripImpacts: [],
            } satisfies RailAlert)
          }
        }
      }
    }
    return adjusted
  })()
  const result = { covered, serviceDate, cutoff, calculatedAt: now,
    predictionsFresh: predictions.fresh, alertsFresh: command.busAlertsFresh && (command.busOnly || evidence.alertsFresh),
    railPredictionsFresh: evidence.railFresh,
    journeys: [], laterBoardings: [], failures: [], alerts: [],
    originalScheduledDepart: 0, revisedFinalDepart: 0, promotionReason: 'No confirmed schedule change',
    activeScheduledTrips: 0 } satisfies MultimodalResult
  if (!covered || !locations.has(origin) || !locations.has(destination) || origin === destination) return result

  const from = Math.max(start, Math.floor((now - 90 * 60_000) / 900_000) * 900_000)
  function* trips(busUpdates: BusTripUpdate[], useRail?: JourneyEvidence) {
    if (!command.busOnly) yield* railTrips(railTimetable, useRail)
    yield* timetable.trips(day, from, cutoff, busUpdates)
  }
  const activeScheduledTrips = [...trips([])].length
  const hasUpdates = updates.length || evidence.timing.size || evidence.canceled.size || evidence.blocked.size || evidence.departureBlocked.size
  const buffer = command.buffer * 60_000
  const candidates = command.origins?.length ? command.origins : [{ origin, walkMs: 0 }]
  const journeys: TransitJourney[] = []
  const laterBoardings: { depart: number; route: string; mode: 'rail' | 'bus' }[] = []
  const failures = new Map<string, TransitFailure>()
  let originalScheduledDepart = 0
  let cancellationCount = 0
  for (const candidate of candidates) {
    if (!locations.has(candidate.origin) || candidate.origin === destination) continue
    const key = JSON.stringify([from, cutoff, candidate.origin, destination, buffer, !!command.busOnly])
    if (hasUpdates && lastReference?.key !== key) {
      lastReference = { key, journeys: scheduledReference(trips([]), candidate.origin, destination, buffer, from, cutoff, walks) }
    }
    const plan = multimodalPlan(trips([]), hasUpdates ? [...trips(updates, evidence)] : undefined,
      candidate.origin, destination, buffer, now, start, cutoff, walks,
      lastReference?.key === key ? lastReference.journeys : undefined)
    const scheduledReferencePlan = scheduledReference(trips([]), candidate.origin, destination, buffer, from, cutoff, walks)
    const scheduledFinal = Math.max(0, ...[...scheduledReferencePlan.values()].map(journey => journey.depart))
    originalScheduledDepart = Math.max(originalScheduledDepart, scheduledFinal)
    for (const journey of plan.journeys) {
      if (journey.depart - candidate.walkMs < now) continue
      const tagged = { ...journey, origin: candidate.origin, originWalkMs: candidate.walkMs }
      const duplicate = journeys.some(existing => existing.origin === tagged.origin
        && existing.legs.map(leg => leg.tripKey).join('|') === tagged.legs.map(leg => leg.tripKey).join('|')
        && existing.depart === tagged.depart)
      if (!duplicate) journeys.push(tagged)
    }
    laterBoardings.push(...plan.laterBoardings)
    for (const failure of plan.failures) {
      failures.set(candidate.origin + '/' + failure.tripKey, failure)
      if (failure.reason === 'canceled') cancellationCount++
    }
  }
  journeys.sort((a, b) => a.depart - b.depart || a.arrive - b.arrive)
  const final = journeys.at(-1)
  const routeIds = new Set(Object.entries(timetable.catalog.routes).filter(([, [route]]) =>
    final?.legs.some(leg => leg.mode === 'bus' && leg.route === route)).map(([id]) => id))
  const possible = alerts.filter(alert => final?.legs.some(leg => leg.mode === 'bus'
    && (alert.startsAt ?? -Infinity) <= leg.arrive && (alert.endsAt ?? Infinity) > leg.depart)
    && (!alert.routes.length || alert.routes.some(id => routeIds.has(id)))
    && (!alert.stops.length || final.legs.some(leg => alert.stops.some(id => leg.from === busKey(id) || leg.to === busKey(id)))))
  for (const alert of railAlerts?.alerts ?? []) {
    const affected = final?.legs.some(leg => {
      if (leg.mode !== 'rail' || alert.tripIds.length && !alert.tripIds.some(id => leg.tripKey.endsWith('/' + id))) return false
      const applies = !alert.periods.length || alert.periods.some(period =>
        (period.start ?? -Infinity) <= leg.arrive && (period.end ?? Infinity) > leg.depart)
      return applies && [leg.from, leg.to].some(stop => warnsAt(alert, stationKey(railNames.get(stop.slice(5)) ?? ''), leg.route))
    })
    if (affected) possible.push({ id: 'rail/' + alert.id, text: alert.text || alert.title, url: alert.url,
      routes: [], stops: [], startsAt: null, endsAt: null })
  }
  const laterMap = new Map<string, { depart: number; route: string; mode: 'rail' | 'bus' }>()
  for (const boarding of laterBoardings) {
    laterMap.set(boarding.depart + '/' + boarding.mode + '/' + boarding.route, boarding)
  }
  const later = [...laterMap.values()]
    .filter(boarding => boarding.depart > now)
    .sort((a, b) => a.depart - b.depart)
  return { ...result, journeys, laterBoardings: later,
    failures: [...failures.values()].sort((a, b) => b.depart - a.depart).slice(0, 24),
    alerts: possible.slice(0, 20),
    originalScheduledDepart,
    revisedFinalDepart: final?.depart ?? 0,
    promotionReason: cancellationCount === 1 ? '1 confirmed cancellation'
      : cancellationCount > 1 ? `${cancellationCount} confirmed consecutive cancellations`
        : 'No confirmed schedule change',
    activeScheduledTrips }
}

function handle(command: BusCommand) {
  switch (command.kind) {
    case 'enrich': return timetable.enrich(command.vehicles)
    case 'history-updates': return timetable.historyUpdates(command.updates)
    case 'geometry': return timetable.geometry(command.route)
    case 'journeys': return route(command)
    case 'board': {
      const { now, updates, predictions, alerts } = command.evidence
      const routes = timetable.catalog.stops[command.stop]?.[3]
      const relevant = activeBusAlerts(alerts, now).filter(alert =>
        (!alert.stops.length || alert.stops.includes(command.stop)) && (!alert.routes.length || alert.routes.some(route => routes?.includes(route))))
      return timetable.board(command.stop, operatingDay(now), now, updates, predictions, relevant)
    }
  }
}

parentPort?.on('message', ({ id, command }: { id: number; command: BusCommand }) => {
  try {
    parentPort?.postMessage({ id, result: handle(command) })
  } catch (error) { console.error(error)
    parentPort?.postMessage({ id, failed: true })
  }
})
