import { atlantaDay, dayMs, serviceDayStart } from '../shared/atlantaTime.ts'
import { stationKey } from '../shared/stationNames.ts'
import type { RailArrival, Train } from '../shared/rail.ts'
import { railStations } from './railNetwork.ts'

type Call = [departure: number, arrival: number | null, line: string, direction: string, destinationId: string, services: string[]]
export interface RailSchedule {
  calendar: Record<string, [start: string, end: string, weekdays: number[]]>
  exceptions: Record<string, boolean>
  stations: Record<string, Call[]>
}

export interface Departure {
  id: string
  line: string
  direction: string
  destination: string
  when: number
  scheduledDeparture?: number
  scheduledArrival?: number
  prediction?: RailArrival
  scheduleMatchId?: string
}

const stationsById = new Map(railStations.map(station => [station.id, station]))
export const departureHorizonMs = 120 * 60_000
const matchWindowMs = 75_000

export function serviceOnDay(schedule: RailSchedule, service: string, day: number) {
  const date = new Date(day)
  const code = date.toISOString().slice(0, 10).replaceAll('-', '')
  const override = schedule.exceptions[code + '/' + service]
  if (override !== undefined) return override
  const calendar = schedule.calendar[service]
  return !!calendar && code >= calendar[0] && code <= calendar[1] && calendar[2].includes((date.getUTCDay() + 6) % 7)
}

export function scheduledDepartures(schedule: RailSchedule, stationId: string, now: number) {
  const calls = schedule.stations[stationId] ?? []
  const day = atlantaDay(now)
  const results: Departure[] = []
  const services = new Set(calls.flatMap(call => call[5]))
  const previousDays = Math.ceil((calls.at(-1)?.[0] ?? 0) / 86_400)
  for (let date = day - previousDays * dayMs; date <= day + dayMs; date += dayMs) {
    const active = new Set([...services].filter(service => serviceOnDay(schedule, service, date)))
    if (!active.size) continue
    const start = serviceDayStart(date)
    for (const [index, [departure, arrival, line, direction, destinationId, callServices]] of calls.entries()) {
      const when = start + departure * 1000
      if (when < now - 60 * 60_000 || when > now + departureHorizonMs + 60 * 60_000 || !callServices.some(id => active.has(id))) continue
      const destination = stationsById.get(destinationId)?.name
      if (destination) results.push({ id: 'schedule/' + date + '/' + index, line, direction,
        destination: destination.replace(/ STATION$/, ''), when, scheduledDeparture: when,
        scheduledArrival: arrival === null ? undefined : start + arrival * 1000,
      })
    }
  }
  return results
}

function sameService(a: Pick<Departure, 'line' | 'direction' | 'destination'>, b: Pick<Departure, 'line' | 'direction' | 'destination'>) {
  return a.line === b.line && a.direction === b.direction && stationKey(a.destination) === stationKey(b.destination)
}

function matchSchedules(rows: RailArrival[], scheduled: Departure[], expected: (row: RailArrival) => number) {
  // Group scheduled departures by the sameService signature first, so each row
  // only time-filters its own line/direction/destination pool. Match sets,
  // claim counting, and candidate selection are unchanged.
  const signature = (item: Pick<Departure, 'line' | 'direction' | 'destination'>) =>
    item.line + '\0' + item.direction + '\0' + stationKey(item.destination)
  const pools = new Map<string, Departure[]>()
  for (const item of scheduled) {
    const key = signature(item)
    const pool = pools.get(key) ?? []
    pool.push(item)
    pools.set(key, pool)
  }
  const candidates = new Map<string, Departure>()
  const claims = new Map<string, number>()
  for (const row of rows) {
    const time = expected(row)
    const tolerance = row.realtime && row.delaySeconds === undefined ? 30_000 : matchWindowMs
    const matches = (pools.get(signature(row)) ?? []).filter(item =>
      Math.abs((item.scheduledArrival ?? item.when) - time) <= tolerance)
    for (const match of matches) claims.set(match.id, (claims.get(match.id) ?? 0) + 1)
    if (matches.length === 1) candidates.set(row.id, matches[0])
  }
  return new Map([...candidates].filter(([, match]) => claims.get(match.id) === 1))
}

export function reconcileDepartures(scheduled: Departure[], arrivals: RailArrival[]): Departure[] {
  const feedSchedule = arrivals.filter(row => !row.realtime)
  const staticMatches = matchSchedules(feedSchedule, scheduled, row => row.arrivalAt)
  const combined = [...scheduled, ...feedSchedule.filter(row => !staticMatches.has(row.id)).map(row => ({
    id: row.id, line: row.line, direction: row.direction, destination: row.destination,
    when: row.arrivalAt, scheduledArrival: row.arrivalAt,
  }))]

  const realtime = arrivals.filter(row => row.realtime)
  const matches = matchSchedules(realtime, combined, row => row.arrivalAt - (row.delaySeconds ?? 0) * 1000)
  const replaced = new Set([...matches.values()].map(match => match.id))
  return [...combined.filter(item => !replaced.has(item.id)), ...realtime.map(row => {
    const match = matches.get(row.id)
    return { id: row.id, line: row.line, direction: row.direction, destination: row.destination,
      when: row.arrivalAt, prediction: row, scheduledDeparture: match?.scheduledDeparture,
      scheduledArrival: match?.scheduledArrival,
      scheduleMatchId: match?.id,
    }
  })].sort((a, b) => a.when - b.when)
}

export function locateDeparture(departure: Departure, trains: Train[]) {
  const id = departure.prediction?.trainId
  return id && trains.some(train => train.id === id && sameService(train, departure)) ? id : null
}
