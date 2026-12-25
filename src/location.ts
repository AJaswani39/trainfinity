export type Point = [latitude: number, longitude: number]

export interface LocationFix {
  point: Point
  accuracy: number
  timestamp: number
}

export interface DevicePosition {
  coords: { latitude: number; longitude: number; accuracy: number }
  timestamp: number
}

export interface BoardingStop {
  id: string
  name: string
  mode: 'rail' | 'bus'
  point: Point
  wheelchair?: number
  lines?: string[]
  routes?: string[]
}

export interface NearbyStop extends BoardingStop {
  meters: number
  walkMs: number
}

export type LocationConfidence = 'high' | 'medium' | 'low'

export function locationConfidence(accuracyMeters: number): LocationConfidence {
  if (!Number.isFinite(accuracyMeters) || accuracyMeters < 0) return 'low'
  if (accuracyMeters <= 50) return 'high'
  if (accuracyMeters <= 250) return 'medium'
  return 'low'
}

export function locationConfidenceLabel(accuracyMeters: number) {
  if (locationConfidence(accuracyMeters) === 'high') return 'GPS confidence: high'
  if (locationConfidence(accuracyMeters) === 'medium') return 'GPS confidence: medium'
  return 'GPS confidence: low — verify nearby boarding stops'
}

export const fixLifetime = 120_000
export const nearbyRadii = [250, 500, 1000, 2000] as const
export const nearbyRefreshMeters = 50
const radians = Math.PI / 180

export function readFix({ coords, timestamp }: DevicePosition, now: number): LocationFix | undefined {
  const { latitude, longitude, accuracy } = coords
  if (![latitude, longitude, accuracy, timestamp].every(Number.isFinite) ||
    Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || accuracy < 0 ||
    timestamp > now + 10_000 || timestamp + fixLifetime <= now) return undefined
  return { point: [latitude, longitude], accuracy, timestamp: Math.min(timestamp, now) }
}

export function straightLineMeters([lat, lon]: Point, [toLat, toLon]: Point) {
  const a = Math.sin((toLat - lat) * radians / 2) ** 2
    + Math.cos(lat * radians) * Math.cos(toLat * radians) * Math.sin((toLon - lon) * radians / 2) ** 2
  return 12_742_000 * Math.asin(Math.sqrt(Math.min(1, a)))
}

export function findNearby(fix: LocationFix, stops: BoardingStop[], radius: number,
  walkingSpeedKmh: number = 4.5, walkFactor: number = 1.3): NearbyStop[] {
  return stops.flatMap(stop => {
    const meters = straightLineMeters(fix.point, stop.point)
    if (meters > radius) return []
    // Allow for an indirect street route, the reported accuracy radius, and entering the stop.
    const speedMps = walkingSpeedKmh * 1000 / 3600
    const walkMs = Math.ceil(((meters * walkFactor + fix.accuracy) / speedMps + 60) / 60) * 60_000
    return [{ ...stop, meters, walkMs }]
  }).sort((a, b) => a.meters - b.meters || a.id.localeCompare(b.id))
}

export function shouldRefreshNearby(previous: LocationFix | undefined, next: LocationFix | undefined) {
  if (!next) return previous !== undefined
  if (!previous) return true
  return straightLineMeters(previous.point, next.point) >= nearbyRefreshMeters
    || Math.abs(next.accuracy - previous.accuracy) >= nearbyRefreshMeters
}

export function boardingCutoff(departure: number, stop?: NearbyStop) {
  return departure - (stop?.walkMs ?? 0)
}

export function boardingOptions(stops: NearbyStop[], destination: string, wheelchairOnly: boolean, mode?: BoardingStop['mode']) {
  return stops.filter(stop => (!mode || stop.mode === mode) && stop.mode + '/' + stop.id !== destination
    && (!wheelchairOnly || stop.wheelchair === 1))
}

export const wheelchairLabel = (value?: number) => value === 1 ? 'Wheelchair boarding listed'
  : value === 2 ? 'Wheelchair boarding unavailable in GTFS' : 'Wheelchair boarding unverified'

export const shortDistance = (meters: number) => meters < 1000 ? Math.round(meters) + ' m' : (meters / 1000).toFixed(1) + ' km'

export function locationError(error: unknown) {
  const code = (error as { code?: unknown } | undefined)?.code
  if (code === 1 || code === 'OS-PLUG-GLOC-0003' || code === 'OS-PLUG-GLOC-0008') {
    return 'Location access denied. Allow location for trainFinity in your device or browser settings and try again.'
  }
  if (code === 3 || code === 'OS-PLUG-GLOC-0010') return 'Location timed out. Move where GPS has a clearer signal and try again.'
  return 'Location unavailable. Check that Location Services are on and try again.'
}
