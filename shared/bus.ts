export type BusRoute = [number: string, name: string]
export type BusStop = [name: string, latitude: number, longitude: number, routes: string[], parent: string | null,
  wheelchair?: number]
export interface BusCatalog {
  routes: Record<string, BusRoute>
  stops: Record<string, BusStop>
}
export type BusShape = [number, number][]
export interface BusGeometry {
  shapes: BusShape[]
  stops: string[]
}
export interface BusVehicle {
  id: string
  label: string
  routeId: string | null
  tripId: string | null
  serviceDate: string | null
  observedAt: number
  latitude: number
  longitude: number
  bearing: number | null
  destination: string | null
}
export interface BusStatus {
  at: number | null
  fresh: boolean
}
export interface BusAlert {
  id: string
  routes: string[]
  stops: string[]
  text: string
  url: string
  startsAt: number | null
  endsAt: number | null
}
export interface BusTripUpdate {
  tripId: string
  routeId: string | null
  serviceDate: string
  observedAt: number
  canceled: boolean
  calls: BusCallUpdate[]
  consecutiveCount?: number
}
export interface BusCallUpdate {
  sequence: number | null
  stopId: string | null
  skipped: boolean
  noData: boolean
  arrival: number | null
  departure: number | null
  arrivalDelay: number | null
  departureDelay: number | null
}
export interface BusHistoryUpdate extends BusTripUpdate {
  scheduledCalls: {
    sequence: number
    stopId: string
    arrival: number | null
    departure: number | null
  }[]
}
export interface BusSnapshot {
  vehicles: BusVehicle[]
  alerts: BusAlert[]
  positions: BusStatus
  predictions: BusStatus
  websiteAlerts: BusStatus
  gtfsAlerts: BusStatus
}
export interface BusBoard {
  covered: boolean
  predictions: BusStatus
  alerts: BusAlert[]
  departures: {
    id: string
    route: string
    destination: string
    scheduled: number
    expected: number
    basis: TransitBasis
    status?: 'canceled' | 'skipped'
  }[]
}
export type TransitBasis = 'scheduled' | 'prediction' | 'delay estimate'
export interface TransitLeg {
  tripKey: string
  mode: 'rail' | 'bus'
  route: string
  destination: string
  from: string
  to: string
  depart: number
  arrive: number
  scheduledDepart: number
  scheduledArrive: number
  departureBasis: TransitBasis
  arrivalBasis: TransitBasis
  walkMs: number
}
export interface TransitJourney {
  legs: TransitLeg[]
  depart: number
  arrive: number
  origin?: string
  originWalkMs?: number
}
export interface TransitFailure {
  tripKey: string
  mode: 'rail' | 'bus'
  route: string
  depart: number
  reason: 'missed' | 'canceled' | 'skipped' | 'no-onward'
  connection?: TransitLeg
  station?: string
  deficitMs?: number
}
export interface MultimodalResult {
  covered: boolean
  serviceDate: string
  cutoff: number
  calculatedAt: number
  predictionsFresh: boolean
  railPredictionsFresh: boolean
  alertsFresh: boolean
  journeys: TransitJourney[]
  laterBoardings: { depart: number; route: string; mode: 'rail' | 'bus' }[]
  failures: TransitFailure[]
  alerts: BusAlert[]
  originalScheduledDepart: number
  revisedFinalDepart: number
  promotionReason: string
  activeScheduledTrips: number
}
