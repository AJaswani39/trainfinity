// Passenger-facing return evaluation over the existing rail and multimodal planners.
import { planJourneys } from './journeyPlanner.ts'
import { minuteMs } from './journeyTimetable.ts'
import type { JourneyTimetable, JourneyEvidence } from './journeyTimetable.ts'
import type { MultimodalResult, TransitJourney, TransitLeg } from '../../shared/bus.ts'
import { historyServiceDate } from '../../shared/historyDate.ts'
import { ultimatePromotion } from './watchfinity.ts'
import type { UltimatePromotion } from './watchfinity.ts'
import type { HistoricalReliability } from '../../shared/history.ts'

export const returnJourneyVersion = 2;

/* ------------------------------------------------------------------ */
/* Request model                                                      */
/* ------------------------------------------------------------------ */

export type ReturnJourneyType =
  "PARKED_CAR" | "PICKUP" | "WALKING" | "CONNECTING_BUS" | "BUS_ONLY";

export const RETURN_JOURNEY_TYPES: ReturnJourneyType[] = [
  "PARKED_CAR",
  "PICKUP",
  "WALKING",
  "CONNECTING_BUS",
  "BUS_ONLY",
];

export type JourneySegmentMode = "rail" | "bus";

export interface JourneySegmentIntent {
  originId: string;
  originName: string;
  destinationId: string;
  destinationName: string;
  mode: JourneySegmentMode;
  required: boolean;
}

export interface BusConnectionSelection {
  routeId: string;
  direction?: string;
  stopId: string; // transfer/boarding stop for the connecting bus
  stopName: string;
  destinationStopId: string;
  destinationStopName: string;
  variant?: string;
}

export interface TransferPreferences {
  minimumTransferMinutes?: number;
  preferEarlierDeparture?: boolean;
  maxWalkingMinutes?: number;
}

export interface ReturnJourneyRequest {
  originId: string;
  originName: string;
  originMode: JourneySegmentMode;
  endpointId: string;
  endpointName: string;
  endpointMode: JourneySegmentMode;
  journeyType: ReturnJourneyType;
  segments: JourneySegmentIntent[];
  busConnection?: BusConnectionSelection;
  requestedDeparture?: number; // epoch ms; undefined => now
  transferPreferences?: TransferPreferences;
  walkingDurationMs?: number; // user-provided walk time (WALKING)
}

export interface ReturnJourneyValidationError {
  field: string;
  message: string;
}

export function validateReturnJourneyRequest(
  request: ReturnJourneyRequest,
): ReturnJourneyValidationError[] {
  const errors: ReturnJourneyValidationError[] = [];
  if (!request.originId)
    errors.push({ field: "originId", message: "An origin is required." });
  if (!request.endpointId)
    errors.push({ field: "endpointId", message: "A destination is required." });
  if (request.originId === request.endpointId && request.originMode === request.endpointMode) {
    errors.push({
      field: "endpointId",
      message: "Origin and destination must differ.",
    });
  }
  if (!RETURN_JOURNEY_TYPES.includes(request.journeyType)) {
    errors.push({
      field: "journeyType",
      message: "Select a valid return journey type.",
    });
  }
  if (request.journeyType === 'BUS_ONLY' && (request.originMode !== 'bus' || request.endpointMode !== 'bus')
    || request.journeyType === 'CONNECTING_BUS' && (request.originMode !== 'rail' || request.endpointMode !== 'bus')) {
    errors.push({ field: 'journeyType', message: 'Choose endpoints matching the selected journey type.' });
  }
  const requested = request.requestedDeparture ?? 0;
  if (!Number.isFinite(requested) || requested < 0) {
    errors.push({
      field: "requestedDeparture",
      message: "Requested departure must be a valid time.",
    });
  }
  if (request.journeyType === "WALKING") {
    const walk =
      request.transferPreferences?.maxWalkingMinutes ??
      (request.walkingDurationMs != null
        ? request.walkingDurationMs / minuteMs
        : null);
    if (walk == null || !Number.isFinite(walk) || walk < 0)
      errors.push({
        field: "transferPreferences.maxWalkingMinutes",
        message: "Provide a walking duration.",
      });
  }
  for (const segment of request.segments) {
    if (!segment.originId || !segment.destinationId) {
      errors.push({
        field: "segments",
        message:
          "Every required journey segment needs an origin and destination.",
      });
    }
    if (segment.required && segment.originId === segment.destinationId) {
      errors.push({
        field: "segments",
        message: "A required segment cannot start and end at the same stop.",
      });
    }
  }
  return errors;
}

/** Drop selections that are irrelevant to the given journey type. */
export function resetSelectionsForType(
  request: ReturnJourneyRequest,
): ReturnJourneyRequest {
  const next: ReturnJourneyRequest = { ...request };
  switch (request.journeyType) {
    case "PARKED_CAR":
    case "PICKUP":
    case "WALKING":
      next.busConnection = undefined;
      break;
    case "CONNECTING_BUS":
    case "BUS_ONLY":
      break;
  }
  return next;
}

/* ------------------------------------------------------------------ */
/* Evaluation inputs / outputs                                        */
/* ------------------------------------------------------------------ */

export interface ReturnJourneyInputs {
  railTimetable: JourneyTimetable | null;
  railEvidence: JourneyEvidence | null;
  multimodal?: MultimodalResult;
  multimodalFailed?: boolean;
  stationNames: ReadonlyMap<string, string>;
  walkingDurationsMs: Map<string, number>; // stop/station id => estimated walk ms (optional)
  transferBufferMinutes: number;
  historicalReliability: HistoricalReliability | null;
}

export type TransferRisk =
  "comfortable" | "narrow" | "critical" | "infeasible" | "unknown";

export interface TransferAssessment {
  station: string;
  incoming: {
    mode: JourneySegmentMode;
    route: string;
    arrive: number;
    basis: string;
  };
  outgoing: {
    mode: JourneySegmentMode;
    route: string;
    depart: number;
    basis: string;
  };
  windowMs: number;
  marginMs: number;
  risk: TransferRisk;
  feasible: boolean;
  cancelled: boolean;
}

export interface JourneySegment {
  index: number;
  mode: JourneySegmentMode;
  originId: string;
  originName: string;
  destinationId: string;
  destinationName: string;
  route: string;
  direction?: string;
  depart: number;
  arrive: number;
  departureBasis: "scheduled" | "prediction" | "delay estimate";
  arrivalBasis: "scheduled" | "prediction" | "delay estimate";
  cancelled: boolean;
  cancellationConfirmed: boolean;
  required: boolean;
  walkMs: number;
  transfers: TransferAssessment[];
  limiting: boolean;
  evidenceLabel: string;
}

export type ReturnJourneyStatus =
  | "RETURN_JOURNEY_AVAILABLE"
  | "RETURN_JOURNEY_AT_RISK"
  | "FINAL_RETURN_OPPORTUNITY_APPROACHING"
  | "EARLIER_DEPARTURE_REQUIRED"
  | "NO_REMAINING_SCHEDULED_RETURN_JOURNEY"
  | "NO_SUPPORTED_VIABLE_RETURN_JOURNEY"
  | "RETURN_JOURNEY_STATUS_UNKNOWN"
  | "INSUFFICIENT_DATA";

export type DeathGateState =
  | "RETURN OPPORTUNITY REMAINING"
  | "FINAL RETURN OPPORTUNITY APPROACHING"
  | "SCHEDULED FINAL OPPORTUNITY PASSED"
  | "FINAL OPPORTUNITY CONFIRMED MISSED"
  | "REMAINING OPERATIONAL STATUS UNKNOWN";

export interface RescueOption {
  label: string;
  description: string;
  mode: JourneySegmentMode;
  earlierDeparture?: number;
  alternativeEndpoint?: string;
  valid: boolean;
  reason?: string;
}

export interface Freshness {
  railFresh: boolean;
  alertsFresh: boolean;
  busFresh: boolean;
  predictionsFresh: boolean;
  evidenceLabels: string[];
  limitations: string[];
}

export interface ReturnJourneyEvaluation {
  request: ReturnJourneyRequest;
  now: number;
  serviceDate: string;
  status: ReturnJourneyStatus;
  deathGate: DeathGateState;
  segments: JourneySegment[];
  itineraries: TransitJourney[];
  viable: boolean;
  limitingSegment: JourneySegment | null;
  limitingFactor: string | null;
  latestViableScheduledDeparture: number | null;
  latestViablePredictedDeparture: number | null;
  recommendedEarlierDeparture: number | null;
  remainingEligibleDepartures: number[];
  requiredTransfers: number;
  transferMargins: TransferAssessment[];
  confirmedCancellations: string[];
  promotions: UltimatePromotion[];
  rescue: RescueOption[];
  reliability: {
    available: boolean;
    sampleSize: number | null;
    evidenceQuality: "sufficient" | "sparse" | "insufficient" | null;
    note: string | null;
  };
  freshness: Freshness;
  deathGateStart: number | null;
}

function riskForMargin(margin: number): TransferRisk {
  return margin < 0 ? 'infeasible' : margin < 3 * minuteMs ? 'critical'
    : margin < 5 * minuteMs ? 'narrow' : 'comfortable'
}

const stopName = (names: ReadonlyMap<string, string>, id: string) =>
  names.get(id) ?? names.get(id.replace(/^(rail|bus)\//, '')) ?? id

function railLegs(journey: ReturnType<typeof planJourneys>['journeys'][number]): TransitJourney {
  return { depart: journey.depart, arrive: journey.arrive, legs: journey.legs.map(leg => ({
    tripKey: leg.trip.id, mode: 'rail', route: leg.trip.line, destination: leg.trip.destination,
    from: 'rail/' + leg.from.station, to: 'rail/' + leg.to.station, depart: leg.depart, arrive: leg.arrive,
    scheduledDepart: leg.from.departure!, scheduledArrive: leg.to.arrival!,
    departureBasis: leg.departureBasis, arrivalBasis: leg.arrivalBasis, walkMs: 0,
  })) }
}

function transfer(inbound: TransitLeg, onward: TransitLeg, buffer: number,
  names: ReadonlyMap<string, string>): TransferAssessment {
  const windowMs = onward.depart - inbound.arrive
  const marginMs = windowMs - onward.walkMs - buffer * minuteMs
  return { station: stopName(names, onward.from),
    incoming: { mode: inbound.mode, route: inbound.route, arrive: inbound.arrive, basis: inbound.arrivalBasis },
    outgoing: { mode: onward.mode, route: onward.route, depart: onward.depart, basis: onward.departureBasis },
    windowMs, marginMs, risk: riskForMargin(marginMs), feasible: marginMs >= 0, cancelled: false }
}

/** Recheck cached itineraries against current time, required endpoints, and transfer preferences. */
function eligible(journey: TransitJourney, request: ReturnJourneyRequest, now: number, buffer: number) {
  const legs = journey.legs
  if (!legs.length || journey.depart < Math.max(now, request.requestedDeparture ?? now)) return false
  const id = (value: string) => value.replace(/^(rail|bus)\//, '')
  if (id(legs[0].from) !== request.originId || id(legs.at(-1)!.to) !== request.endpointId) return false
  if (request.journeyType === 'BUS_ONLY' && legs.some(leg => leg.mode !== 'bus')) return false
  if (request.journeyType === 'CONNECTING_BUS' &&
    (legs[0].mode !== 'rail' || legs.at(-1)!.mode !== 'bus')) return false
  return legs.every((leg, index) => Number.isFinite(leg.depart) && Number.isFinite(leg.arrive)
    && leg.arrive > leg.depart && (!index ||
      leg.depart - legs[index - 1].arrive - leg.walkMs >= buffer * minuteMs))
}

export function evaluateReturnJourney(request: ReturnJourneyRequest, inputs: ReturnJourneyInputs,
  now: number): ReturnJourneyEvaluation {
  const errors = validateReturnJourneyRequest(request)
  const busNeeded = request.journeyType === 'BUS_ONLY' || request.journeyType === 'CONNECTING_BUS'
  const buffer = Math.max(1, Math.min(30, inputs.transferBufferMinutes))
  const result = inputs.multimodal
  const serviceDate = (busNeeded ? result?.serviceDate : inputs.railTimetable?.serviceDate) ?? historyServiceDate(now)
  let covered = false
  let journeys: TransitJourney[] = []
  let scheduledFinal: number | null = null
  let cancellations: string[] = []
  let removedDepartures: number[] = []
  let railFresh = inputs.railEvidence?.railFresh ?? false
  let alertsFresh = inputs.railEvidence?.alertsFresh ?? false
  let busFresh = false
  if (busNeeded) {
    covered = result?.covered ?? false
    if (result) {
      const current = !inputs.multimodalFailed && now >= result.calculatedAt - minuteMs
        && now - result.calculatedAt <= 2 * minuteMs
      railFresh = current && result.railPredictionsFresh
      busFresh = current && result.predictionsFresh
      alertsFresh = current && result.alertsFresh
      journeys = result.journeys
      scheduledFinal = result.originalScheduledDepart || null
      removedDepartures = [...new Map(result.failures.filter(failure => failure.reason === 'canceled')
        .map(failure => [failure.connection?.tripKey ?? failure.tripKey, failure.depart])).values()]
      cancellations = [...new Map(result.failures.filter(failure => failure.reason === 'canceled')
        .map(failure => [failure.connection?.tripKey ?? failure.tripKey,
          failure.route + ' at ' + stopName(inputs.stationNames, failure.station ?? 'unknown stop')])).values()]
    }
  } else if (inputs.railTimetable?.covered && inputs.railEvidence) {
    covered = true
    const planned = planJourneys(inputs.railTimetable, request.originId, request.endpointId, buffer, inputs.railEvidence)
    journeys = planned.journeys.map(railLegs)
    scheduledFinal = planned.scheduledFinalDepart ?? null
    removedDepartures = [...new Map(planned.failures.filter(failure => failure.kind === 'canceled')
      .map(failure => [failure.connection?.trip.id ?? failure.trip.id, failure.depart])).values()]
    cancellations = [...new Map(planned.failures.filter(failure => failure.kind === 'canceled')
      .map(failure => [failure.connection?.trip.id ?? failure.trip.id,
        failure.trip.line + ' toward ' + failure.trip.destination])).values()]
  }
  const choices = errors.length ? [] : journeys.filter(journey => eligible(journey, request, now, buffer))
    .sort((a, b) => a.depart - b.depart || a.arrive - b.arrive)
  const selected = choices.at(-1)
  const segments: JourneySegment[] = selected?.legs.map((leg, index, legs) => ({
    index, mode: leg.mode, originId: leg.from.replace(/^(rail|bus)\//, ''),
    originName: stopName(inputs.stationNames, leg.from), destinationId: leg.to.replace(/^(rail|bus)\//, ''),
    destinationName: stopName(inputs.stationNames, leg.to), route: leg.route,
    depart: leg.depart, arrive: leg.arrive, departureBasis: leg.departureBasis, arrivalBasis: leg.arrivalBasis,
    cancelled: false, cancellationConfirmed: false, required: true, walkMs: leg.walkMs,
    transfers: index ? [transfer(legs[index - 1], leg, buffer, inputs.stationNames)] : [],
    limiting: index === 0, evidenceLabel: leg.departureBasis === 'prediction' ? 'Predicted departure'
      : leg.departureBasis === 'delay estimate' ? 'Delay estimate; boarding by published departure' : 'Scheduled departure',
  })) ?? []
  const transfers = segments.flatMap(segment => segment.transfers)
  const usesRail = request.journeyType !== 'BUS_ONLY' || !!selected?.legs.some(leg => leg.mode === 'rail')
  const operationalFresh = alertsFresh && (!usesRail || railFresh) && (!busNeeded || busFresh)
  // Viability means a complete remaining itinerary, independently of failures on other alternatives.
  const viable = !!selected && covered && !errors.length
  const departure = selected?.depart ?? null
  const deadline = departure === null ? null : departure - (selected?.originWalkMs ?? 0)
  const earlier = choices.length > 1 ? choices[choices.length - 2] : undefined
  const recommended = transfers.some(item => item.risk === 'critical' || item.risk === 'narrow') ? earlier?.depart ?? null : null
  let status: ReturnJourneyStatus
  let deathGate: DeathGateState
  if (errors.length || !covered) {
    status = 'INSUFFICIENT_DATA'
    deathGate = 'REMAINING OPERATIONAL STATUS UNKNOWN'
  } else if (!operationalFresh) {
    status = 'RETURN_JOURNEY_STATUS_UNKNOWN'
    deathGate = 'REMAINING OPERATIONAL STATUS UNKNOWN'
  } else if (!viable) {
    status = scheduledFinal !== null && scheduledFinal < now
      ? 'NO_REMAINING_SCHEDULED_RETURN_JOURNEY' : 'NO_SUPPORTED_VIABLE_RETURN_JOURNEY'
    deathGate = scheduledFinal !== null && scheduledFinal < now
      ? 'SCHEDULED FINAL OPPORTUNITY PASSED' : cancellations.length
        ? 'FINAL OPPORTUNITY CONFIRMED MISSED' : 'REMAINING OPERATIONAL STATUS UNKNOWN'
  } else {
    deathGate = deadline !== null && deadline - now <= 5 * minuteMs
      ? 'FINAL RETURN OPPORTUNITY APPROACHING' : 'RETURN OPPORTUNITY REMAINING'
    status = recommended !== null ? 'EARLIER_DEPARTURE_REQUIRED'
      : transfers.some(item => item.risk === 'critical') ? 'RETURN_JOURNEY_AT_RISK'
        : deathGate === 'FINAL RETURN OPPORTUNITY APPROACHING' ? 'FINAL_RETURN_OPPORTUNITY_APPROACHING'
          : 'RETURN_JOURNEY_AVAILABLE'
  }
  const evidenceLabels = [operationalFresh ? "Based on today's schedule with fresh feed evidence" : "Based on today's schedule; operational status unverified"]
  const limitations = [...errors.map(error => error.message)]
  if (usesRail && !railFresh) limitations.push('Live rail predictions unavailable')
  if (busNeeded && !busFresh) limitations.push('Bus predictions unavailable or stale')
  if (!alertsFresh) limitations.push('Alert coverage incomplete or stale')
  const reliability = inputs.historicalReliability
  if (!reliability) limitations.push('Historical reliability not evaluated for this journey')
  const removedLater = departure === null ? 0 : removedDepartures.filter(at => at > departure).length
  const promotions = operationalFresh && scheduledFinal !== null && departure !== null
    && departure < scheduledFinal && removedLater > 0
    ? [ultimatePromotion(scheduledFinal, departure, now, request.endpointName, removedLater)] : []
  return { request, now, serviceDate, status, deathGate, segments, itineraries: choices, viable,
    limitingSegment: segments[0] ?? null,
    limitingFactor: errors.length ? errors.map(error => error.message).join(' ')
      : selected ? 'Final ' + (selected.legs[0].mode === 'rail' ? 'rail' : 'bus') + ' departure to ' + request.endpointName + '.'
        : covered ? 'No complete remaining itinerary satisfies the required transfers.' : 'Published timetable unavailable.',
    latestViableScheduledDeparture: scheduledFinal, latestViablePredictedDeparture: departure,
    recommendedEarlierDeparture: recommended, remainingEligibleDepartures: choices.map(journey => journey.depart),
    requiredTransfers: transfers.length, transferMargins: transfers, confirmedCancellations: cancellations, promotions,
    rescue: earlier ? [{ label: 'Depart earlier', description: 'An earlier complete itinerary serves your selected destination.',
      mode: earlier.legs[0].mode, earlierDeparture: earlier.depart, valid: true }] : [],
    reliability: { available: !!reliability, sampleSize: reliability?.sampleSize ?? null,
      evidenceQuality: reliability?.evidenceQuality ?? null,
      note: reliability ? reliability.evidenceQuality === 'insufficient' ? 'Historical coverage insufficient for this journey.'
        : 'Historical reliability: ' + reliability.sampleSize + ' observed connections.'
        : 'Historical reliability not evaluated for this journey.' },
    freshness: { railFresh, alertsFresh, busFresh, predictionsFresh: operationalFresh, evidenceLabels, limitations },
    deathGateStart: deadline }
}
