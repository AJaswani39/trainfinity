import type { Departure } from './departures.ts'

export interface ExpiredDeparture {
  stationId: string
  departure: Departure
  expiredAt: number
}

const pending = new Map<string, Omit<ExpiredDeparture, 'expiredAt'>>()
const expired = new Map<string, ExpiredDeparture>()
const historyLimit = 2000

export function observeDepartures(stationId: string, departures: Departure[]) {
  for (const departure of departures) pending.set(stationId + '/' + departure.id, { stationId, departure })
}

export function expireDepartures(now: number) {
  for (const [id, entry] of pending) {
    if (entry.departure.when > now) continue
    pending.delete(id)
    const key = id + '/' + entry.departure.when
    if (!expired.has(key)) expired.set(key, { ...entry, expiredAt: entry.departure.when })
  }
  while (expired.size > historyLimit) {
    const oldest = expired.keys().next().value
    if (oldest === undefined) break
    expired.delete(oldest)
  }
}

export function getExpiredDepartures() {
  expireDepartures(Date.now())
  return [...expired.values()]
}
