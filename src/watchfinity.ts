export type WatchState = 'VIABLE' | 'IDM' | 'DEATH GATE' | 'STRANDFINITY' | 'COSMIC SILENCE' | 'UNVERIFIED'

export interface WatchedTransfer {
  station: string
  windowMs: number
  marginMs: number
  threatened: boolean
}

export interface WatchedLeg {
  tripKey: string
  mode: 'rail' | 'bus'
  route: string
  from: string
  to: string
  depart: number
  arrive: number
  departureBasis: 'scheduled' | 'prediction' | 'delay estimate'
  arrivalBasis: 'scheduled' | 'prediction' | 'delay estimate'
}

export interface WatchedJourney {
  mode: 'rail' | 'multimodal'
  signature: string
  origin: string
  destination: string
  depart: number
  arrive: number
  originWalkMs: number
  bufferMinutes: number
  legs: WatchedLeg[]
  transfers: WatchedTransfer[]
  feasible: boolean
  cosmicSilence: boolean
  liveFresh: boolean
  alertsFresh: boolean
  calculatedAt: number
}

export function watchSignature(mode: WatchedJourney['mode'], legs: readonly WatchedLeg[]) {
  return mode + ':' + legs.map(leg => leg.tripKey + '@' + leg.depart).join('|')
}

export function nextWatchedDeparture(journey: WatchedJourney, now: number) {
  return journey.legs.find(leg => leg.depart >= now)?.depart
}

export function assessWatchState(journey: WatchedJourney, now: number,
  connected: boolean, simulation = false): WatchState {
  if (simulation) return 'UNVERIFIED'
  if (!connected) return 'UNVERIFIED'
  if (!journey.feasible) return journey.cosmicSilence ? 'COSMIC SILENCE' : 'STRANDFINITY'
  if (!journey.liveFresh || !journey.alertsFresh) return 'UNVERIFIED'
  if (journey.transfers.some(transfer => transfer.threatened || transfer.marginMs <= 2 * 60_000)) return 'IDM'
  const next = nextWatchedDeparture(journey, now)
  if (next !== undefined) {
    const walkDeadline = next - journey.originWalkMs
    if (walkDeadline - now <= 5 * 60_000) return 'DEATH GATE'
  }
  return 'VIABLE'
}
