export type DisruptionMode = 'rail' | 'bus'

export interface TripDisruption {
  id: string
  mode: DisruptionMode
  tripKey: string
  route: string
  canceled: boolean
  departureDelayMs: number
  arrivalDelayMs: number
  shortTurnStation?: string
  consecutiveCount?: number
}

export interface DisruptionEvent {
  id: string
  at: number
  text: string
}

export interface DisruptionState {
  trips: TripDisruption[]
  stalePredictions: boolean
  backendOffline: boolean
  alertExpired: boolean
  events: DisruptionEvent[]
}

export const initialDisruptionState: DisruptionState = {
  trips: [], stalePredictions: false, backendOffline: false, alertExpired: false, events: [],
}

export function cancelTripState(state: DisruptionState, trip: Omit<TripDisruption, 'canceled' | 'departureDelayMs' | 'arrivalDelayMs'>) {
  const existing = state.trips.find(item => item.id === trip.id)
  const next = existing
    ? state.trips.map(item => item.id === trip.id ? { ...item, canceled: true } : item)
    : [...state.trips, { ...trip, canceled: true, departureDelayMs: 0, arrivalDelayMs: 0 }]
  return next
}

export function reinstateTrip(state: DisruptionState, id: string) {
  return { ...state, trips: state.trips.map(trip => trip.id === id ? { ...trip, canceled: false } : trip) }
}

export function cancelConsecutive(state: DisruptionState, trip: TripDisruption, count: number) {
  const safeCount = Math.max(1, Math.min(10, Math.floor(count)))
  const trips = [...state.trips]
  for (let index = 0; index < safeCount; index++) {
    const id = trip.id + '/consecutive/' + index
    if (!trips.some(item => item.id === id)) trips.push({
      ...trip, id, tripKey: index === 0 ? trip.tripKey : trip.tripKey + '/next/' + index,
      canceled: true,
    })
  }
  return trips
}
