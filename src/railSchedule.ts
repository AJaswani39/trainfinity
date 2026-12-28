import type { RailSchedule } from './departures.ts'
import type { RailTripIndex } from '../shared/railTrips.ts'
import scheduleUrl from './data/martaSchedule.json?url'
import tripsUrl from './data/martaAlertIndex.json?url'

let scheduleRequest: Promise<RailSchedule> | undefined
let tripsRequest: Promise<RailTripIndex> | undefined

async function read<T>(url: string): Promise<T> {
  const response = await fetch(url, { signal: AbortSignal.timeout(12_000) })
  if (!response.ok) throw new Error('Static timetable is unavailable')
  return response.json() as Promise<T>
}

export function loadRailSchedule(): Promise<RailSchedule> {
  scheduleRequest ??= read<RailSchedule>(scheduleUrl).catch((error: unknown) => {
    scheduleRequest = undefined
    throw error
  })
  return scheduleRequest
}

/** Share both immutable assets across panels; failed assets can be retried independently. */
export function loadJourneyData(): Promise<[RailSchedule, RailTripIndex]> {
  tripsRequest ??= read<RailTripIndex>(tripsUrl).catch((error: unknown) => {
    tripsRequest = undefined
    throw error
  })
  return Promise.all([loadRailSchedule(), tripsRequest])
}
