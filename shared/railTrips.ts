export type RailTripStop = [
  sequence: number, stopId: string, stationId: string, arrival: number | null, departure: number | null,
  pickup: boolean, dropOff?: boolean,
]
export type RailTrip = [
  line: string, direction: string, service: string, destinationId: string, shapeId: string, stops: RailTripStop[],
]
export interface RailTripIndex {
  routes: Record<string, string>
  stops: Record<string, string>
  trips: Record<string, RailTrip>
}
