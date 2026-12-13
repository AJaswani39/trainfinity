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
