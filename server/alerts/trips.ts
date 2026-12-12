import { readFileSync } from 'node:fs'
import { atlantaDay, dayMs, serviceDayStart } from '../../shared/atlantaTime.ts'
import { stationKey } from '../../shared/stationNames.ts'
import type { AlertCall, AlertPeriod } from '../../shared/alerts.ts'
import { railStations } from '../../src/railNetwork.ts'
import { serviceOnDay } from '../../src/departures.ts'
import type { RailSchedule } from '../../src/departures.ts'

type Stop = [sequence: number, stopId: string, stationId: string, arrival: number | null, departure: number | null, pickup: boolean]
type Trip = [line: string, direction: string, service: string, destinationId: string, shapeId: string, stops: Stop[]]
interface Index { routes: Record<string, string>; stops: Record<string, string>; trips: Record<string, Trip> }

const load = <T>(name: string) => JSON.parse(readFileSync(new URL('../../src/data/' + name + '.json', import.meta.url), 'utf8')) as T
const index = load<Index>('martaAlertIndex')
export const schedule = load<RailSchedule>('martaSchedule')
const byId = new Map(railStations.map(station => [station.id, station]))
export const stationNames = new Map(railStations.map(station => [stationKey(station.name), station]))
const railPlatformIds = new Set(Object.values(index.trips).flatMap(trip => trip[5].map(stop => stop[1])))
const activeServices = new Map<number, Set<string>>()
const allServices = [...new Set(Object.values(index.trips).map(trip => trip[2]))]
function isActive(service: string, day: number) {
  let active = activeServices.get(day)
  if (!active) {
    active = new Set(allServices.filter(id => serviceOnDay(schedule, id, day)))
    if (activeServices.size >= 16) activeServices.clear()
    activeServices.set(day, active)
  }
  return active.has(service)
}
const tripsByPattern = new Map<string, [string, Trip][]>()
for (const entry of Object.entries(index.trips)) {
  const key = JSON.stringify([entry[1][0], entry[1][1], entry[1][3]])
  const group = tripsByPattern.get(key) ?? []
  group.push(entry)
  tripsByPattern.set(key, group)
}

export function routeLine(routeId?: string | null) {
  if (!routeId) return undefined
  return Object.hasOwn(index.routes, routeId) ? index.routes[routeId] : undefined
}

export function tripLine(tripId?: string | null) {
  return tripId && Object.hasOwn(index.trips, tripId) ? index.trips[tripId][0] : undefined
}

export function railStationFromStop(stopId?: string | null, knownRailRoute = false) {
  if (!stopId || (!knownRailRoute && !railPlatformIds.has(stopId) && !byId.has(stopId))) return undefined
  const station = byId.get(Object.hasOwn(index.stops, stopId) ? index.stops[stopId] : stopId)
  return station && stationKey(station.name)
}

function dayFromId(date: string) {
  if (!/^\d{8}$/.test(date)) return undefined
  const value = Date.parse(date.slice(0, 4) + '-' + date.slice(4, 6) + '-' + date.slice(6, 8) + 'T00:00:00Z')
  return Number.isFinite(value) && new Date(value).toISOString().slice(0, 10).replaceAll('-', '') === date ? value : undefined
}

function materialize(tripId: string, trip: Trip, day: number, kind: AlertCall['kind'], select?: Stop) {
  const [line, direction, , destinationId, , stops] = trip
  const destination = byId.get(destinationId)?.name
  if (!destination) return []
  const start = serviceDayStart(day)
  return (select ? [select] : stops.slice(0, -1)).flatMap(stop => {
    const station = byId.get(stop[2])
    if (!station || stop[4] === null || !stop[5] || stop === stops.at(-1)) return []
    const alternatives = tripsByPattern.get(JSON.stringify([line, direction, destinationId])) ?? []
    if (alternatives.some(([otherId, other]) => otherId !== tripId && isActive(other[2], day)
      && other[5].slice(0, -1).some(otherStop => otherStop[5] && otherStop[2] === stop[2]
        && otherStop[3] === stop[3] && otherStop[4] === stop[4]))) return []
    return [{ tripId, serviceDate: new Date(day).toISOString().slice(0, 10),
      station: stationKey(station.name), line, direction, destination,
      scheduledArrival: stop[3] === null ? null : start + stop[3] * 1000,
      scheduledDeparture: start + stop[4] * 1000, kind }]
  })
}

export function tripCalls(tripId: string, date: string, kind: AlertCall['kind'], selector?: { stopId?: string | null; sequence?: number | null }) {
  const trip = Object.hasOwn(index.trips, tripId) ? index.trips[tripId] : undefined
  const day = dayFromId(date)
  if (!trip || day === undefined || !isActive(trip[2], day)) return []
  if (!selector) return materialize(tripId, trip, day, kind)
  const stops = trip[5].filter(stop =>
    (selector.sequence != null || !!selector.stopId)
    && (selector.sequence == null || stop[0] === selector.sequence)
    && (!selector.stopId || stop[1] === selector.stopId || stop[2] === selector.stopId))
  return stops.length === 1 ? materialize(tripId, trip, day, kind, stops[0]) : []
}

export function tripCallsInPeriod(tripId: string, period: AlertPeriod, selector?: { stopId?: string }) {
  if (period.start === null || period.end === null || period.end - period.start > dayMs) return []
  const candidates: AlertCall[][] = []
  const first = atlantaDay(period.start) - dayMs
  for (let day = first; day <= atlantaDay(period.end); day += dayMs) {
    const date = new Date(day).toISOString().slice(0, 10).replaceAll('-', '')
    const calls = tripCalls(tripId, date, selector ? 'skipped stop' : 'cancellation', selector)
    const within = calls.filter(call => call.scheduledDeparture >= period.start! && call.scheduledDeparture < period.end!)
    if (within.length) candidates.push(within)
  }
  return candidates.length === 1 ? candidates[0] : []
}

export function websiteCancellation(station: string, line: string, direction: string, time: number) {
  const target = stationNames.get(station)
  if (!target) return []
  const dates = [atlantaDay(time) - dayMs, atlantaDay(time)]
  const candidates: AlertCall[][] = []
  for (const [tripId, trip] of Object.entries(index.trips)) {
    if (trip[0] !== line || trip[1] !== direction) continue
    for (const day of dates) {
      if (!isActive(trip[2], day)) continue
      const start = serviceDayStart(day)
      for (const stop of trip[5]) {
        if (stop[2] !== target.id || stop[4] === null || !stop[5] || stop === trip[5].at(-1)
          || Math.floor((start + stop[4] * 1000) / 60_000) !== Math.floor(time / 60_000)) continue
        candidates.push(materialize(tripId, trip, day, 'cancellation', stop === trip[5][0] ? undefined : stop))
      }
    }
  }
  return candidates.length === 1 ? candidates[0] : []
}

export const railAlertTripCount = Object.keys(index.trips).length
