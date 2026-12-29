import { atlantaDay, dayMs, serviceDayStart } from './atlantaTime.ts'

/** Validate service-date labels without converting them through the browser's timezone. */
export function validHistoryDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value + 'T00:00:00Z'))
    && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value
}

export function historyRangeError(from?: string, to?: string): string | undefined {
  if (from && !validHistoryDate(from) || to && !validHistoryDate(to)) return 'Date range must use valid YYYY-MM-DD calendar dates.'
  if (from && to && to < from) return 'The end date must be on or after the start date.'
}

export function historyServiceDate(time: number) {
  const day = atlantaDay(time)
  // The published late trains run past midnight, and the next schedule begins after 03:00.
  const serviceDay = time < serviceDayStart(day) + 3 * 3600_000 ? day - dayMs : day
  return new Date(serviceDay).toISOString().slice(0, 10)
}
