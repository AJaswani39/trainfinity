import { atlantaDay, dayMs, serviceDayStart } from './atlantaTime.ts'

export function historyServiceDate(time: number) {
  const day = atlantaDay(time)
  // The published late trains run past midnight, and the next schedule begins after 03:00.
  const serviceDay = time < serviceDayStart(day) + 3 * 3600_000 ? day - dayMs : day
  return new Date(serviceDay).toISOString().slice(0, 10)
}
