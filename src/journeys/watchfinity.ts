import type { ReturnJourneyRequest } from './returnJourney.ts'

export type WatchState = 'VIABLE' | 'IDM' | 'DEATH GATE' | 'STRANDFINITY' | 'COSMIC SILENCE' | 'UNVERIFIED'

export interface WatchedTransfer {
  station: string
  windowMs: number
  marginMs: number
  threatened: boolean
}

export interface WatchedLeg {
  walkMs?: number
  tripKey: string
  mode: 'rail' | 'bus'
  route: string
  from: string
  to: string
  fromId?: string
  toId?: string
  depart: number
  arrive: number
  departureBasis: 'scheduled' | 'prediction' | 'delay estimate'
  arrivalBasis: 'scheduled' | 'prediction' | 'delay estimate'
}

export interface WatchedJourney {
  request?: ReturnJourneyRequest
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
  originalScheduledDepart: number
  revisedFinalDepart: number
  departureDeadlineChangeMs: number
  promotionReason: string
  affectedDestination: string
  threateningLeg?: string
  latestJourneyStart: number
  previousLatestJourneyStart: number
  limitingConnection: string
  previousDeadlineReason: string
}

export interface DeathGateThresholds {
  cautionMinutes: number
  idmMinutes: number
  criticalMinutes: number
}

export const defaultDeathGateThresholds: DeathGateThresholds = {
  cautionMinutes: 30,
  idmMinutes: 15,
  criticalMinutes: 5,
}

export type DeathGateCountdownState =
  | 'NORMAL' | 'CAUTION' | 'IDM' | 'CRITICAL'
  | 'DEATH GATE CLOSED' | 'UNVERIFIED'

/**
 * @param milliseconds the countdown duration in milliseconds
 * @returns a formatted string representing the countdown in "HH:MM:SS" format, with leading zeros for single-digit values
 */
export function formatCountdown(milliseconds: number) {
  const seconds = Math.max(0, Math.ceil(milliseconds / 1000))
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const remainingSeconds = seconds % 60
  return [hours, minutes, remainingSeconds].map(value => String(value).padStart(2, '0')).join(':')
}

export function latestViableJourneyStart(journey: WatchedJourney) {
  return journey.revisedFinalDepart - Math.max(0, journey.originWalkMs)
}

export function minimumTransferMargin(journey: WatchedJourney) {
  return journey.transfers.length
    ? Math.min(...journey.transfers.map(transfer => transfer.marginMs))
    : undefined
}

/**
 * @param journey the watched journey object containing details about the journey, including departure time and origin walk time
 * @param now the current epoch timestamp in milliseconds
 * @returns an object representing the next required action for the journey, including the kind of action ('walk', 'board', or 'none'), the time at which the action is required, and a label describing the action
 */
export function nextRequiredAction(journey: WatchedJourney, now: number) {
  const walkingDeadline = journey.depart - journey.originWalkMs
  if (walkingDeadline > now) return { kind: 'walk', at: walkingDeadline,
    label: 'Latest estimated walking start' }
  const nextDeparture = nextWatchedDeparture(journey, now)
  if (nextDeparture !== undefined) return { kind: 'board', at: nextDeparture,
    label: 'Next required departure' }
  return { kind: 'none', at: undefined, label: 'No remaining departure' }
}

export function limitingConnection(journey: WatchedJourney) {
  if (!journey.transfers.length) return 'No downstream transfer'
  return journey.transfers.slice().sort((a, b) => a.marginMs - b.marginMs)[0].station
}

/**
 * @param journey the watched journey object containing details about the journey, including feasibility, live freshness, alerts freshness, and revised final departure time
 * @param now the current epoch timestamp in milliseconds
 * @param connected a boolean indicating whether the device is currently connected to the network
 * @param thresholds optional DeathGateThresholds object specifying caution, IDM, and critical minute thresholds (default: defaultDeathGateThresholds)
 * @param simulation an optional boolean indicating whether the assessment is being performed in a simulation environment (default: false)
 * @returns a DeathGateCountdownState value representing the current state of the death gate countdown for the watched journey, based on its feasibility, freshness, and timing relative to the current time and specified thresholds
 */
export function assessDeathGate(journey: WatchedJourney, now: number,
  connected: boolean, thresholds: DeathGateThresholds = defaultDeathGateThresholds,
  simulation = false): DeathGateCountdownState {
  if (simulation || !connected || !journey.liveFresh || !journey.alertsFresh) return 'UNVERIFIED'
  if (!journey.feasible) return 'DEATH GATE CLOSED'
  const remainingMs = latestViableJourneyStart(journey) - now
  if (remainingMs <= 0) return 'DEATH GATE CLOSED'
  const remainingMinutes = remainingMs / 60_000
  if (remainingMinutes < thresholds.criticalMinutes) return 'CRITICAL'
  if (remainingMinutes < thresholds.idmMinutes) return 'IDM'
  if (remainingMinutes < thresholds.cautionMinutes) return 'CAUTION'
  return 'NORMAL'
}

export function watchSignature(mode: WatchedJourney['mode'], legs: readonly WatchedLeg[]) {
  return mode + ':' + legs.map(leg => leg.tripKey + '@' + leg.depart).join('|')
}

export function nextWatchedDeparture(journey: WatchedJourney, now: number) {
  return journey.legs.find(leg => leg.depart >= now)?.depart
}

export interface UltimatePromotion {
  originalScheduledDepart: number
  revisedFinalDepart: number
  departureDeadlineChangeMs: number
  promoted: boolean
  passed: boolean
  reason: string
  affectedDestination: string
}

/**
 * @param originalScheduledDepart the originally scheduled departure time in epoch milliseconds
 * @param revisedFinalDepart the revised final departure time in epoch milliseconds
 * @param now the current epoch timestamp in milliseconds
 * @param destination the affected destination of the journey
 * @param cancellationCount the number of confirmed consecutive cancellations affecting the journey (default: 0)
 * @param shortTurn a boolean indicating whether the journey is a short-turn before the affected destination (default: false)
 * @param missedDestination a boolean indicating whether an earlier final leg changes destination coverage (default: false)
 * @returns an UltimatePromotion object containing details about the promotion status, including original and revised departure times, departure deadline change, promotion status, pass status, reason for promotion, and affected destination
 */
export function ultimatePromotion(
  originalScheduledDepart: number,
  revisedFinalDepart: number,
  now: number,
  destination: string,
  cancellationCount = 0,
  shortTurn = false,
  missedDestination = false,
): UltimatePromotion {
  const promoted = revisedFinalDepart !== originalScheduledDepart
  let reason = 'No confirmed schedule change'
  if (shortTurn) reason = 'Short-turn before the affected destination'
  else if (missedDestination) reason = 'Earlier final leg changes destination coverage'
  else if (cancellationCount === 1) reason = '1 confirmed cancellation'
  else if (cancellationCount > 1) reason = `${cancellationCount} confirmed consecutive cancellations`
  return {
    originalScheduledDepart,
    revisedFinalDepart,
    departureDeadlineChangeMs: revisedFinalDepart - originalScheduledDepart,
    promoted,
    passed: revisedFinalDepart <= now,
    reason,
    affectedDestination: destination,
  }
}

/**
 * @param journey the watched journey object containing details about the journey, including feasibility, live freshness, alerts freshness, and revised final departure time
 * @param now the current epoch timestamp in milliseconds
 * @param connected a boolean indicating whether the device is currently connected to the network
 * @param simulation an optional boolean indicating whether the assessment is being performed in a simulation environment (default: false)
 * @returns a WatchState value representing the current state of the watched journey, based on its feasibility, freshness, and timing relative to the current time
 */
export function assessWatchState(journey: WatchedJourney, now: number,
  connected: boolean, simulation = false): WatchState {
  if (simulation) return 'UNVERIFIED'
  if (!connected) return 'UNVERIFIED'
  if (!journey.liveFresh || !journey.alertsFresh) return 'UNVERIFIED'
  if (!journey.feasible) return journey.cosmicSilence ? 'COSMIC SILENCE' : 'STRANDFINITY'
  if (journey.revisedFinalDepart <= now) return 'STRANDFINITY'
  if (journey.transfers.some(transfer => transfer.threatened || transfer.marginMs <= 2 * 60_000)) return 'IDM'
  const next = nextWatchedDeparture(journey, now)
  if (next !== undefined) {
    const walkDeadline = next - journey.originWalkMs
    if (walkDeadline - now <= 5 * 60_000) return 'DEATH GATE'
  }
  return 'VIABLE'
}
