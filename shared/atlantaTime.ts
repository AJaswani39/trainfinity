export const atlantaZone = 'America/New_York'
export const dayMs = 86_400_000

const wallClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: atlantaZone, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
})

const atlantaHourClock = new Intl.DateTimeFormat('en-US', {
  timeZone: atlantaZone, hour: '2-digit', hourCycle: 'h23',
})

function wallEpoch(instant: number) {
  const fields = Object.fromEntries(wallClock.formatToParts(instant).map(part => [part.type, Number(part.value)]))
  return Date.UTC(fields.year, fields.month - 1, fields.day, fields.hour, fields.minute, fields.second)
}

export function atlantaDay(instant: number) {
  return Math.floor(wallEpoch(instant) / dayMs) * dayMs
}

export function atlantaHour(instant: number): number {
  const fields = Object.fromEntries(atlantaHourClock.formatToParts(instant).map(part => [part.type, Number(part.value)]))
  return fields.hour
}

const offsetsByDay = new Map<number, number[]>()
function possibleInstants(wall: number) {
  const day = Math.floor(wall / dayMs) * dayMs
  let offsets = offsetsByDay.get(day)
  if (!offsets) {
    offsets = [...new Set([day - dayMs, day, day + dayMs].map(time => wallEpoch(time) - time))]
    if (offsetsByDay.size >= 16) offsetsByDay.clear()
    offsetsByDay.set(day, offsets)
  }
  return offsets.map(offset => wall - offset).filter(instant => wallEpoch(instant) === wall)
}

export function serviceDayStart(day: number) {
  // GTFS measures time from local noon minus twelve elapsed hours.
  return possibleInstants(day + dayMs / 2)[0] - dayMs / 2
}

export function atlantaInstant(day: number, seconds: number) {
  const matches = possibleInstants(day + seconds * 1000)
  return matches.length === 1 ? matches[0] : undefined
}

function timeOfDay(value: string) {
  const match = /^(\d{1,2}):([0-5]\d):([0-5]\d)\s*(AM|PM)$/i.exec(value.trim())
  if (!match || +match[1] < 1 || +match[1] > 12) return undefined
  return ((+match[1] % 12 + (match[4].toUpperCase() === 'PM' ? 12 : 0)) * 3600
    + +match[2] * 60 + +match[3]) * 1000
}

function nearest(times: number[], reference: number) {
  return times.reduce<number | undefined>((best, time) => (
    best === undefined || Math.abs(time - reference) < Math.abs(best - reference) ? time : best
  ), undefined)
}

export function parseMartaEvent(event: string, receivedAt: number) {
  const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(.+)$/.exec(event.trim())
  const eventOffset = parts ? timeOfDay(parts[4]) : undefined
  if (!parts || eventOffset === undefined) return undefined
  const day = Date.UTC(+parts[3], +parts[1] - 1, +parts[2])
  const date = new Date(day)
  if (date.getUTCMonth() !== +parts[1] - 1 || date.getUTCDate() !== +parts[2]) return undefined
  return nearest(possibleInstants(day + eventOffset), receivedAt)
}

export function parseMartaArrival(event: string, next: string, waitSeconds: number, receivedAt: number) {
  const observedAt = parseMartaEvent(event, receivedAt)
  const arrivalOffset = timeOfDay(next)
  if (observedAt === undefined || arrivalOffset === undefined) return undefined
  const day = atlantaDay(observedAt)
  const reference = observedAt + (Number.isFinite(waitSeconds) ? waitSeconds * 1000 : 0)
  const arrivalAt = nearest([-dayMs, 0, dayMs].flatMap(delta => possibleInstants(day + delta + arrivalOffset)), reference)
  if (arrivalAt === undefined || Math.abs(arrivalAt - observedAt) > 6 * 3600_000) return undefined
  if (Number.isFinite(waitSeconds) && Math.abs(arrivalAt - reference) > 120_000) return undefined
  return { observedAt, arrivalAt }
}
