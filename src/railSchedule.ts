import type { RailSchedule } from './departures.ts'
import scheduleUrl from './data/martaSchedule.json?url'

let scheduleRequest: Promise<RailSchedule> | undefined

export function loadRailSchedule() {
  scheduleRequest ??= fetch(scheduleUrl).then(response => {
    if (!response.ok) throw new Error('Static schedule is unavailable')
    return response.json() as Promise<RailSchedule>
  }).catch((error: unknown) => {
    scheduleRequest = undefined
    throw error
  })
  return scheduleRequest
}
