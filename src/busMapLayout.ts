export type BusClusterKind = 'stop' | 'bus'

export function busStopMinZoom(compact: boolean) {
  return compact ? 15 : 14
}

export function busStopClusterCell(zoom: number, compact: boolean) {
  if (zoom >= 17) return 0
  if (compact) return zoom <= 15 ? 76 : 48
  return zoom <= 14 ? 64 : zoom === 15 ? 48 : 31
}

export function busVehicleClusterCell(zoom: number, compact: boolean) {
  if (compact) return zoom < 12 ? 88 : zoom < 14 ? 72 : 0
  return zoom < 11 ? 80 : zoom < 13 ? 58 : 0
}

export function busClusterSize(compact: boolean, kind: BusClusterKind) {
  if (!compact) return 32
  return kind === 'stop' ? 24 : 26
}

export function latitudeBand<T>(sortedByLatitude: readonly T[],
  latitudeOf: (item: T) => number, south: number, north: number): T[] {
  let low = 0
  let high = sortedByLatitude.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (latitudeOf(sortedByLatitude[mid]) < south) low = mid + 1
    else high = mid
  }
  const start = low
  high = sortedByLatitude.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (latitudeOf(sortedByLatitude[mid]) <= north) low = mid + 1
    else high = mid
  }
  return sortedByLatitude.slice(start, low)
}

export function clusterPointsEqual<T extends readonly (number | undefined)[]>(first: readonly T[],
  second: readonly T[]): boolean {
  return first.length === second.length
    && first.every((point, index) => point[0] === second[index][0] && point[1] === second[index][1])
}
