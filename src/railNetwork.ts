import feed from './data/martaRail.json' with { type: 'json' }

export type Coordinate = [latitude: number, longitude: number]
export const railLines = [
  { name: 'Red', code: 'RED', color: '#fa6675' },
  { name: 'Gold', code: 'GOLD', color: '#f6c25c' },
  { name: 'Blue', code: 'BLUE', color: '#63adff' },
  { name: 'Green', code: 'GREEN', color: '#48d8a1' },
] as const
export type RailLine = (typeof railLines)[number]['code']
export const lineColors: ReadonlyMap<string, string> = new Map(railLines.map(line => [line.code, line.color]))

const coordinate = ([latitude, longitude]: number[]): Coordinate => [latitude, longitude]
export const routeShapes = {
  RED: feed.lines.RED.map(shape => shape.points.map(coordinate)),
  GOLD: feed.lines.GOLD.map(shape => shape.points.map(coordinate)),
  BLUE: feed.lines.BLUE.map(shape => shape.points.map(coordinate)),
  GREEN: feed.lines.GREEN.map(shape => shape.points.map(coordinate)),
}
export const railStations = feed.stations.map(station => ({
  ...station,
  position: coordinate(station.position),
  lines: railLines.map(line => line.code).filter(line => station.lines.includes(line)),
}))
export type RailStation = (typeof railStations)[number]
