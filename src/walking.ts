export const walkingSpeedOptions = [
  { label: 'Relaxed', kmh: 3 },
  { label: 'Normal', kmh: 4.5 },
  { label: 'Brisk', kmh: 5.5 },
] as const
export type WalkingSpeedKmh = (typeof walkingSpeedOptions)[number]['kmh']

export const walkFactorOptions = [1, 1.3, 1.6, 2] as const
export type WalkFactor = (typeof walkFactorOptions)[number]

export const defaultWalkFactor: WalkFactor = 1.3
export const tightArrivalWindowMs = 5 * 60_000

export const isWalkingSpeedKmh = (value: unknown): value is WalkingSpeedKmh =>
  walkingSpeedOptions.some(option => option.kmh === value)

export const isWalkFactor = (value: unknown): value is WalkFactor =>
  (walkFactorOptions as readonly number[]).includes(value as number)

export interface WalkEstimate {
  distanceMeters: number
  durationMs: number
}

export interface BoardingWalkEstimate extends WalkEstimate {
  bufferMinutes: number
}

export function estimateWalk(straightLineMeters: number, accuracyMeters: number,
  speedKmh: WalkingSpeedKmh, factor: WalkFactor): WalkEstimate {
  const distanceMeters = Math.max(0, straightLineMeters) * factor
  const durationMs = Math.round((distanceMeters + Math.max(0, accuracyMeters)) / (speedKmh * 1000 / 3600) * 1000)
  return { distanceMeters, durationMs }
}

export type ReachabilityStatus = 'Likely reachable' | 'Tight' | 'Unlikely to reach' | 'Unverified'

export const reachabilityClassNames: Record<ReachabilityStatus, string> = {
  'Likely reachable': 'reach-likely',
  Tight: 'reach-tight',
  'Unlikely to reach': 'reach-unlikely',
  Unverified: 'reach-unverified',
}

export function classifyDeparture(walkDurationMs: number, bufferMs: number, now: number, departureMs: number): ReachabilityStatus {
  const slackMs = departureMs - (now + walkDurationMs + bufferMs)
  if (slackMs < 0) return 'Unlikely to reach'
  return slackMs <= tightArrivalWindowMs ? 'Tight' : 'Likely reachable'
}

export interface ArrivalAssessment {
  status: ReachabilityStatus
  departureMs?: number
}

export function assessArrivals(walkDurationMs: number, bufferMs: number, now: number,
  departuresMs: readonly number[]): ArrivalAssessment {
  const upcoming = departuresMs.filter(departure => departure >= now).sort((a, b) => a - b)
  if (!upcoming.length) return { status: 'Unverified' }
  for (const departureMs of upcoming) {
    const status = classifyDeparture(walkDurationMs, bufferMs, now, departureMs)
    if (status !== 'Unlikely to reach') return { status, departureMs }
  }
  return { status: 'Unlikely to reach', departureMs: upcoming[0] }
}
