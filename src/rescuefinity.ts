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
  const seen = new Set<string>()
  for (let index = 0; index < journey.legs.length; index++) {
    const leg = journey.legs[index]
    const first = index === 0 ? leg.fromId ?? leg.from : undefined
    const second = leg.toId ?? leg.to
    if (first !== undefined) {
      if (seen.has(first)) return true
      seen.add(first)
    }
    if (seen.has(second)) return true
    seen.add(second)
  }
  return false
}

export function rankRescueAlternatives(alternatives: readonly RescueAlternative[]) {
  const seen = new Set<string>()
  const ranked: RescueAlternative[] = []
  for (const alternative of alternatives) {
    if (!alternative.complete || hasBacktracking(alternative.journey)) continue
    if (seen.has(alternative.signature)) continue
    seen.add(alternative.signature)
    ranked.push(alternative)
  }
  return ranked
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
