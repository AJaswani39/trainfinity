import type { TransitJourney } from '../../shared/bus.ts'
import type { ReturnJourneyEvaluation } from './returnJourney.ts'
import type { WatchedJourney } from './watchfinity.ts'
import { latestViableJourneyStart } from './watchfinity.ts'
import { rankRescueAlternatives, rescueState } from './rescuefinity.ts'
import type { RescueAlternative } from './rescuefinity.ts'

/** Predictions change times, not the identity of the selected trips and boarding/alighting stops. */
export function itineraryIdentity(journey: TransitJourney): string {
  return journey.legs.map(leg => [leg.tripKey, leg.from, leg.to].join('@')).join('|')
}

export function createWatchedJourney(evaluation: ReturnJourneyEvaluation, itinerary: TransitJourney,
  buffer: number): WatchedJourney {
  const name = (id: string) => {
    const segment = evaluation.segments.find(segment => segment.originId === id.replace(/^(rail|bus)\//, ''))
    const end = evaluation.segments.find(segment => segment.destinationId === id.replace(/^(rail|bus)\//, ''))
    return segment?.originName ?? end?.destinationName ?? id
  }
  const final = itinerary.depart
  const original = itinerary.legs[0].scheduledDepart
  const legs = itinerary.legs.map(leg => ({ ...leg, fromId: leg.from, toId: leg.to,
    from: name(leg.from), to: name(leg.to) }))
  const transfers = itinerary.legs.slice(1).map((leg, index) => ({ station: name(leg.from),
    windowMs: leg.depart - itinerary.legs[index].arrive,
    marginMs: leg.depart - itinerary.legs[index].arrive - leg.walkMs - buffer * 60_000,
    threatened: leg.depart - itinerary.legs[index].arrive - leg.walkMs - buffer * 60_000 <= 2 * 60_000 }))
  return { request: evaluation.request, mode: legs.some(leg => leg.mode === 'bus') ? 'multimodal' : 'rail',
    signature: itineraryIdentity(itinerary), origin: evaluation.request.originName, destination: evaluation.request.endpointName,
    depart: itinerary.depart, arrive: itinerary.arrive, originWalkMs: itinerary.originWalkMs ?? 0,
    bufferMinutes: buffer, legs, transfers, feasible: true, cosmicSilence: false,
    liveFresh: evaluation.freshness.predictionsFresh, alertsFresh: evaluation.freshness.alertsFresh,
    calculatedAt: evaluation.now, originalScheduledDepart: original, revisedFinalDepart: final,
    departureDeadlineChangeMs: final - original, promotionReason: evaluation.promotions[0]?.reason ?? 'No confirmed schedule change',
    affectedDestination: evaluation.request.endpointName, latestJourneyStart: final - (itinerary.originWalkMs ?? 0),
    previousLatestJourneyStart: final - (itinerary.originWalkMs ?? 0),
    limitingConnection: transfers.length ? transfers.slice().sort((a, b) => a.marginMs - b.marginMs)[0].station : 'No downstream transfer',
    previousDeadlineReason: 'No confirmed schedule change' }
}

export function updateJourneyWatch(current: WatchedJourney, evaluation: ReturnJourneyEvaluation) {
  const matching = evaluation.itineraries.find(itinerary => itineraryIdentity(itinerary) === current.signature)
  const journey = matching ? createWatchedJourney(evaluation, matching, current.bufferMinutes) : {
    ...current, feasible: false, liveFresh: evaluation.freshness.predictionsFresh,
    alertsFresh: evaluation.freshness.alertsFresh, calculatedAt: evaluation.now,
  }
  journey.previousLatestJourneyStart = current.previousLatestJourneyStart
  journey.previousDeadlineReason = current.previousDeadlineReason
  const alternatives: RescueAlternative[] = evaluation.itineraries.filter(itinerary =>
    itineraryIdentity(itinerary) !== current.signature).map(itinerary => {
    const alternative = createWatchedJourney(evaluation, itinerary, current.bufferMinutes)
    return { signature: alternative.signature, journey: alternative, complete: true,
      minimumMarginMs: alternative.transfers.length ? Math.min(...alternative.transfers.map(transfer => transfer.marginMs)) : Number.MAX_SAFE_INTEGER,
      walkMs: itinerary.legs.reduce((sum, leg) => sum + leg.walkMs, itinerary.originWalkMs ?? 0),
      liveFresh: alternative.liveFresh, alertsFresh: alternative.alertsFresh, deadGateStart: latestViableJourneyStart(alternative) }
  })
  const ranked = rankRescueAlternatives(alternatives)
  return { journey, alternatives: ranked,
    state: rescueState(ranked, false, journey.liveFresh, journey.alertsFresh, evaluation.now),
    reason: matching ? 'The selected itinerary is still supported.'
      : 'The selected boarding window passed or the itinerary is no longer supported. Boarding is not assumed; choose an alternative explicitly.' }
}
