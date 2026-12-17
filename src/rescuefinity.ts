import type { WatchedJourney } from './watchfinity.ts'
import { latestViableJourneyStart } from './watchfinity.ts'

export type RescueState =
  | 'RESCUE AVAILABLE' | 'RESCUE AT RISK' | 'SEARCHING FOR ALTERNATIVES'
  | 'NO VIABLE ALTERNATIVE FOUND' | 'UNVERIFIED'

export interface RescueAlternative {
  signature: string
  journey: WatchedJourney
  complete: boolean
  minimumMarginMs: number
  walkMs: number
  liveFresh: boolean
  alertsFresh: boolean
  deadGateStart: number
}

/**
 * @param journey the watched journey object containing details about the journey, including legs and transfers
 * @returns the minimum transfer margin in milliseconds for the journey, or undefined if there are no transfers
 */
export function hasBacktracking(journey: WatchedJourney) {
  const stops = journey.legs.flatMap((leg, index) => index === 0
    ? [leg.fromId ?? leg.from, leg.toId ?? leg.to]
    : [leg.toId ?? leg.to])
  return new Set(stops).size !== stops.length
}

export function rankRescueAlternatives(alternatives: readonly RescueAlternative[]) {
  return alternatives
    .filter(alternative => alternative.complete && !hasBacktracking(alternative.journey))
    .filter((alternative, index, all) =>
      all.findIndex(candidate => candidate.signature === alternative.signature) === index)
    .sort((a, b) =>
      Number(b.complete) - Number(a.complete)
      || b.minimumMarginMs - a.minimumMarginMs
      || Number(b.liveFresh && b.alertsFresh) - Number(a.liveFresh && a.alertsFresh)
      || a.journey.arrive - b.journey.arrive
      || (a.journey.legs.length - b.journey.legs.length)
      || a.walkMs - b.walkMs)
    .slice(0, 3)
}

export function rescueState(alternatives: readonly RescueAlternative[], searching: boolean,
  liveFresh: boolean, alertsFresh: boolean, now: number): RescueState {
  if (searching) return 'SEARCHING FOR ALTERNATIVES'
  if (!liveFresh || !alertsFresh) return 'UNVERIFIED'
  const ranked = rankRescueAlternatives(alternatives)
  if (!ranked.length) return 'NO VIABLE ALTERNATIVE FOUND'
  if (ranked.some(alternative =>
    alternative.minimumMarginMs <= 5 * 60_000
    ||     alternative.deadGateStart <= now)) return 'RESCUE AT RISK'
  return 'RESCUE AVAILABLE'
}

export function rescueDeadGateStart(alternative: RescueAlternative) {
  return latestViableJourneyStart(alternative.journey)
}
