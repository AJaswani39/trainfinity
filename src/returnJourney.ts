// YOUR WAY BACK  unified return-journey intelligence orchestration.
// Pure, deterministic layer over existing Trainfinity intelligence services.
// No engine source code is physically combined here; each underlying capability
// is invoked through its existing, independently testable interface.

import {
  planJourneys,
  transferMargins,
  type JourneyFailure,
  type PlannedJourney,
} from "./journeyPlanner.ts";
import {
  minuteMs,
  type JourneyTimetable,
  type JourneyEvidence,
} from "./journeyTimetable.ts";
import type { BusDeparture, LastBusResult } from "../server/lastBusfinity.ts";
import { computeLastBus, railToBusFeasible } from "../server/lastBusfinity.ts";
import {
  ultimatePromotion,
  latestViableJourneyStart,
  type UltimatePromotion,
} from "./watchfinity.ts";
import type { HistoricalReliability } from "../shared/history.ts";

export const returnJourneyVersion = 1;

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
  if (request.originId === request.endpointId) {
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
  const requested = request.requestedDeparture ?? Date.now();
  if (!Number.isFinite(requested) || requested < 0) {
    errors.push({
      field: "requestedDeparture",
      message: "Requested departure must be a valid time.",
    });
  }
  if (request.journeyType === "CONNECTING_BUS") {
    if (!request.busConnection?.routeId)
      errors.push({
        field: "busConnection.routeId",
        message: "Select a connecting bus route.",
      });
    if (!request.busConnection?.direction)
      errors.push({
        field: "busConnection.direction",
        message: "Select a bus direction.",
      });
    if (!request.busConnection?.stopId)
      errors.push({
        field: "busConnection.stopId",
        message: "Select a transfer stop.",
      });
    if (!request.busConnection?.destinationStopId) {
      errors.push({
        field: "busConnection.destinationStopId",
        message: "Select a destination stop.",
      });
    }
  }
  if (request.journeyType === "WALKING") {
    const walk =
      request.transferPreferences?.maxWalkingMinutes ??
      (request.walkingDurationMs != null
        ? request.walkingDurationMs / minuteMs
        : null);
    if (walk == null || walk < 0)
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
  busDepartures: BusDeparture[];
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

const criticalMinutes = 5;
const narrowMarginMs = 3 * minuteMs;

function stationName(names: ReadonlyMap<string, string>, id: string) {
  return names.get(id) ?? id;
}

function basisLabel(basis: string) {
  return basis === "scheduled"
    ? "scheduled"
    : basis === "prediction"
      ? "prediction"
      : "delay estimate";
}

function riskForMargin(marginMs: number): TransferRisk {
  if (marginMs < 0) return "infeasible";
  if (marginMs < narrowMarginMs) return "critical";
  if (marginMs < 5 * minuteMs) return "narrow";
  return "comfortable";
}

function isCancelledDeparture(departure: { cancelled?: boolean | null }) {
  return departure.cancelled === true;
}

function busRisk(risk: "feasible" | "at_risk" | "unavailable"): TransferRisk {
  switch (risk) {
    case "feasible":
      return "comfortable";
    case "at_risk":
      return "narrow";
    default:
      return "infeasible";
  }
}

/* ------------------------------------------------------------------ */
/* Rail journey evaluation                                            */
/* ------------------------------------------------------------------ */

function railJourneysToEndpoint(
  timetable: JourneyTimetable,
  evidence: JourneyEvidence,
  origin: string,
  destination: string,
): {
  journeys: PlannedJourney[];
  failures: JourneyFailure[];
  scheduledFinal: number | null;
} {
  const maxDeparture = Math.max(
    ...timetable.trips.map((t) =>
      Math.max(...t.calls.map((c) => c.departure ?? 0)),
    ),
  );
  const wideTimetable: JourneyTimetable = {
    ...timetable,
    cutoff: Math.max(timetable.cutoff, maxDeparture + minuteMs),
  };
  const result = planJourneys(wideTimetable, origin, destination, 0, evidence);
  const scheduledFinal = result.scheduledFinalDepart ?? null;
  return {
    journeys: result.journeys,
    failures: result.failures,
    scheduledFinal,
  };
}

/* ------------------------------------------------------------------ */
/* Connecting bus evaluation                                          */
/* ------------------------------------------------------------------ */

function connectingBusEvaluation(
  railJourneys: PlannedJourney[],
  busDepartures: BusDeparture[],
  connection: BusConnectionSelection,
  bufferMinutes: number,
  now: number,
): {
  busResult: LastBusResult | null;
  feasibleConnections: {
    railArrive: number;
    busDepart: number;
    marginMs: number;
    risk: TransferRisk;
  }[];
  limitingBus: BusDeparture | null;
} {
  const scoped = busDepartures.filter(
    (d) =>
      d.routeId === connection.routeId &&
      d.direction === connection.direction &&
      d.stopId === connection.stopId &&
      d.destination === connection.destinationStopId,
  );
  const busResult = scoped.length
    ? computeLastBus(
        scoped,
        now,
        connection.routeId,
        scoped[0].stopId ?? "",
        connection.direction ?? '',
        connection.destinationStopId,
        scoped[0].serviceDate,
      )
    : null;

  const feasible: {
    railArrive: number;
    busDepart: number;
    marginMs: number;
    risk: TransferRisk;
  }[] = [];
  for (const journey of railJourneys) {
    const arrival = journey.legs[journey.legs.length - 1].arrive;
    for (const bus of scoped) {
      if (isCancelledDeparture(bus)) continue;
      const feasibility = railToBusFeasible(
        arrival,
        bus.scheduledTime,
        bufferMinutes,
      );
      if (feasibility.feasible) {
        feasible.push({
          railArrive: arrival,
          busDepart: bus.scheduledTime,
          marginMs: feasibility.marginMinutes * minuteMs,
          risk: busRisk(feasibility.risk),
        });
      }
    }
  }
  feasible.sort((a, b) => a.busDepart - b.busDepart);
  const limitingBus = scoped.length ? scoped[scoped.length - 1] : null;
  return { busResult, feasibleConnections: feasible, limitingBus };
}

/* ------------------------------------------------------------------ */
/* Main evaluation                                                    */
/* ------------------------------------------------------------------ */

export function evaluateReturnJourney(
  request: ReturnJourneyRequest,
  inputs: ReturnJourneyInputs,
  now: number,
): ReturnJourneyEvaluation {
  const validation = validateReturnJourneyRequest(request);
  if (validation.length) {
    return incompleteEvaluation(
      request,
      now,
      inputs,
      "INSUFFICIENT_DATA",
      validation.map((e) => e.message),
    );
  }

  const {
    railTimetable,
    railEvidence,
    busDepartures,
    stationNames,
    transferBufferMinutes,
    historicalReliability,
  } = inputs;
  const {
    originId,
    originName,
    endpointId,
    endpointName,
    journeyType,
    busConnection,
    requestedDeparture,
    walkingDurationMs,
  } = request;

  const serviceDate =
    railTimetable?.serviceDate ?? new Date(now).toISOString().slice(0, 10);
  const buffer = Math.max(1, Math.min(30, transferBufferMinutes));
  const errors: string[] = [];
  const evidenceLabels: string[] = [];
  const limitations: string[] = [];

  const railFresh = railEvidence?.railFresh ?? false;
  const alertsFresh = railEvidence?.alertsFresh ?? false;
  const busFresh = busDepartures.length > 0;
  const predictionsFresh = railFresh && alertsFresh;
  if (!railFresh) {
    evidenceLabels.push("Live rail predictions unavailable");
    limitations.push("rail predictions missing");
  }
  if (!alertsFresh) {
    evidenceLabels.push("Alert coverage incomplete");
    limitations.push("alerts stale");
  }
  if (journeyType === "CONNECTING_BUS" && !busFresh) {
    evidenceLabels.push("Bus real-time information unavailable");
    limitations.push("bus predictions missing");
  }
  evidenceLabels.push(
    railFresh
      ? "Based on today's schedule with live predictions"
      : "Based on today's schedule",
  );

  // A bus-dependent journey cannot be evaluated without bus data; missing real-time
  // information is not a cancellation and does not invalidate unrelated rail journeys.
  if (
    (journeyType === "CONNECTING_BUS" || journeyType === "BUS_ONLY") &&
    !busFresh
  ) {
    return incompleteEvaluation(request, now, inputs, "INSUFFICIENT_DATA", [
      "Bus real-time information unavailable",
    ]);
  }

  const railAvailable =
    !!railTimetable && railTimetable.covered && railTimetable.trips.length > 0;

  const railDestination =
    journeyType === "CONNECTING_BUS" && busConnection
      ? busConnection.stopId
      : endpointId;

  let railJourneys: PlannedJourney[] = [];
  let railFailures: JourneyFailure[] = [];
  let scheduledFinalDepart: number | null = null;

  if (
    journeyType !== "BUS_ONLY" &&
    railAvailable &&
    originId !== railDestination
  ) {
    const evaluated = railJourneysToEndpoint(
      railTimetable,
      railEvidence!,
      originId,
      railDestination,
    );
    railJourneys = evaluated.journeys;
    railFailures = evaluated.failures;
    scheduledFinalDepart = evaluated.scheduledFinal;
  } else if (journeyType !== "BUS_ONLY" && !railAvailable) {
    errors.push("Rail timetable is not available for this service night.");
  }

  let busResult: LastBusResult | null = null;
  let feasibleBusConnections: {
    railArrive: number;
    busDepart: number;
    marginMs: number;
    risk: TransferRisk;
  }[] = [];

  if (journeyType === "CONNECTING_BUS" && busConnection) {
    const conn = connectingBusEvaluation(
      railJourneys,
      busDepartures,
      busConnection,
      buffer,
      now,
    );
    busResult = conn.busResult;
    feasibleBusConnections = conn.feasibleConnections;
    if (!busResult) errors.push("No matching connecting bus departures found.");
  }

  if (journeyType === "BUS_ONLY") {
    if (busConnection && busConnection.routeId) {
      busResult = computeLastBus(
        busDepartures,
        now,
        busConnection.routeId,
        busConnection.stopId,
        busConnection.direction ?? '',
        busConnection.destinationStopId,
        serviceDate,
      );
    } else {
      const matching = busDepartures.filter(
        (d) =>
          d.destination === endpointId &&
          d.stopId === originId &&
          d.serviceDate === serviceDate,
      );
      if (matching.length) {
        const m = matching[0];
        busResult = computeLastBus(
          busDepartures,
          now,
          m.routeId,
          m.stopId,
          m.direction,
          m.destination,
          serviceDate,
        );
      }
    }
  }

  // Confirmed cancellations affecting only required segments.
  const confirmedCancellations: string[] = [];
  const canceledTripIds = new Set(
    railFailures.filter((f) => f.kind === "canceled").map((f) => f.trip.id),
  );
  for (const failure of railFailures) {
    if (failure.kind === "canceled") {
      confirmedCancellations.push(
        failure.trip.line + " toward " + failure.trip.destination,
      );
    }
  }
  // Parked-car / pickup / walking protection: bus cancellations unrelated to the
  // required segments never invalidate a rail-only return journey.

  // Build chronological segments for the timeline.
  const journeySegments: JourneySegment[] = [];
  let limitingSegment: JourneySegment | null = null;
  let limitingFactor: string | null = null;

  const viableRailJourneys = railJourneys.filter(
    (j) => j.depart >= (requestedDeparture ?? now),
  );
  const latestRailJourney = viableRailJourneys.length
    ? viableRailJourneys[viableRailJourneys.length - 1]
    : null;

  // Rail segments
  for (const journey of viableRailJourneys) {
    const margins = transferMargins(journey, buffer);
    const transfers: TransferAssessment[] = margins.map((m, i) => {
      const incoming = journey.legs[i];
      const outgoing = journey.legs[i + 1];
      return {
        station: stationName(stationNames, outgoing.from.station),
        incoming: {
          mode: "rail",
          route: incoming.trip.line,
          arrive: incoming.arrive,
          basis: basisLabel(incoming.arrivalBasis),
        },
        outgoing: {
          mode: "rail",
          route: outgoing.trip.line,
          depart: outgoing.depart,
          basis: basisLabel(outgoing.departureBasis),
        },
        windowMs: m.window,
        marginMs: m.margin,
        risk: riskForMargin(m.margin),
        feasible: m.margin >= 0,
        cancelled: canceledTripIds.has(outgoing.trip.id),
      };
    });
    const cancelled = railFailures.some(
      (f) => f.trip.id === journey.legs[0].trip.id && f.kind === "canceled",
    );
    journeySegments.push({
      index: journeySegments.length,
      mode: "rail",
      originId: journey.legs[0].from.station,
      originName: stationName(stationNames, journey.legs[0].from.station),
      destinationId: journey.legs[journey.legs.length - 1].to.station,
      destinationName: stationName(
        stationNames,
        journey.legs[journey.legs.length - 1].to.station,
      ),
      route: journey.legs.map((l) => l.trip.line).join(" + "),
      depart: journey.depart,
      arrive: journey.arrive,
      departureBasis: journey.legs[0].departureBasis,
      arrivalBasis: journey.legs[journey.legs.length - 1].arrivalBasis,
      cancelled,
      cancellationConfirmed: cancelled,
      required: true,
      walkMs: 0,
      transfers,
      limiting: false,
      evidenceLabel: railFresh ? "Live prediction available" : "Scheduled",
    });
  }

  // Connecting bus segment
  if (journeyType === "CONNECTING_BUS" && busResult) {
    const lastFeasible = feasibleBusConnections.length
      ? feasibleBusConnections[feasibleBusConnections.length - 1]
      : null;
    journeySegments.push({
      index: journeySegments.length,
      mode: "bus",
      originId: endpointId,
      originName: endpointName,
      destinationId: busConnection!.destinationStopId,
      destinationName: busConnection!.destinationStopName,
      route: "Bus " + busConnection!.routeId,
      direction: busConnection!.direction,
      depart: lastFeasible
        ? lastFeasible.busDepart
        : (busResult.finalKnownNonCancelled?.scheduledTime ?? now),
      arrive: now,
      departureBasis: "scheduled",
      arrivalBasis: "scheduled",
      cancelled: isCancelledDeparture(busResult.scheduledFinal ?? {}),
      cancellationConfirmed: isCancelledDeparture(
        busResult.scheduledFinal ?? {},
      ),
      required: true,
      walkMs: 0,
      transfers: [],
      limiting: false,
      evidenceLabel: busFresh ? "Live prediction available" : "Scheduled",
    });
  }

  // Bus-only journey segment
  if (journeyType === "BUS_ONLY" && busResult) {
    journeySegments.push({
      index: journeySegments.length,
      mode: "bus",
      originId: endpointId,
      originName: endpointName,
      destinationId: busConnection?.destinationStopId ?? endpointId,
      destinationName: busConnection?.destinationStopName ?? endpointName,
      route: "Bus " + (busConnection?.routeId ?? ""),
      direction: busConnection?.direction,
      depart: busResult.finalKnownNonCancelled?.scheduledTime ?? now,
      arrive: now,
      departureBasis: "scheduled",
      arrivalBasis: "scheduled",
      cancelled: isCancelledDeparture(busResult.scheduledFinal ?? {}),
      cancellationConfirmed: isCancelledDeparture(
        busResult.scheduledFinal ?? {},
      ),
      required: true,
      walkMs: 0,
      transfers: [],
      limiting: false,
      evidenceLabel: busFresh ? "Live prediction available" : "Scheduled",
    });
  }

  // Latest viable departure determination.
  const latestViableScheduled: number | null = scheduledFinalDepart;
  let latestViablePredicted: number | null = latestRailJourney?.depart ?? null;
  if (
    journeyType === "BUS_ONLY" &&
    busResult?.finalKnownNonCancelled &&
    latestViablePredicted == null
  ) {
    latestViablePredicted = busResult.finalKnownNonCancelled.scheduledTime;
  }
  const remainingEligible: number[] = railJourneys
    .filter((j) => j.depart >= now)
    .map((j) => j.depart)
    .sort((a, b) => a - b);

  // Limiting segment: the segment that determines the latest viable return.
  // A downstream connection that closes earliest limits the journey.
  let earliestLimit: number | null = null;
  if (
    journeyType === "CONNECTING_BUS" &&
    feasibleBusConnections.length === 0 &&
    railJourneys.length
  ) {
    limitingFactor = "Final connecting bus connection is no longer viable.";
    earliestLimit = now;
  }
  if (
    !earliestLimit &&
    railFailures.some((f) => f.kind === "canceled" && f.depart >= now)
  ) {
    const first = railFailures
      .filter((f) => f.kind === "canceled" && f.depart >= now)
      .sort((a, b) => a.depart - b.depart)[0];
    if (first) {
      limitingFactor = "Confirmed cancellation on a required segment.";
      earliestLimit = first.depart;
    }
  }
  if (!earliestLimit) {
    const tightTransfer = journeySegments
      .flatMap((s) => s.transfers)
      .filter((t) => t.risk === "infeasible" || t.risk === "critical")[0];
    if (tightTransfer) {
      limitingFactor =
        "Insufficient transfer margin at " + tightTransfer.station + ".";
      earliestLimit = tightTransfer.incoming.arrive;
    }
  }
  if (
    !earliestLimit &&
    journeyType === "CONNECTING_BUS" &&
    feasibleBusConnections.length > 0
  ) {
    const last = feasibleBusConnections[feasibleBusConnections.length - 1];
    limitingFactor = "Final connecting bus departure to " + endpointName + ".";
    earliestLimit = last.busDepart;
  }
  if (!earliestLimit && latestRailJourney) {
    limitingFactor = "Final rail departure to " + endpointName + ".";
    earliestLimit = latestRailJourney.depart;
  }

  // Mark limiting segment
  if (earliestLimit != null) {
    for (const seg of journeySegments) {
      if (
        seg.depart <= earliestLimit + minuteMs &&
        seg.depart >= earliestLimit - minuteMs
      ) {
        seg.limiting = true;
        limitingSegment = seg;
        break;
      }
    }
    if (!limitingSegment && journeySegments.length) {
      journeySegments[journeySegments.length - 1].limiting = true;
      limitingSegment = journeySegments[journeySegments.length - 1];
    }
  }

  // Viability
  const viable =
    journeySegments.length > 0 &&
    (!!latestRailJourney ||
      (journeyType === "BUS_ONLY" && !!busResult?.finalKnownNonCancelled)) &&
    confirmedCancellations.length === 0 &&
    !(
      journeyType === "CONNECTING_BUS" &&
      feasibleBusConnections.length === 0 &&
      railJourneys.length
    );

  // Death gate
  const deathGateStart = latestRailJourney
    ? latestViableJourneyStart({
        mode: "rail",
        signature: "",
        origin: originName,
        destination: endpointName,
        depart: latestRailJourney.depart,
        arrive: latestRailJourney.arrive,
        originWalkMs: walkingDurationMs ?? 0,
        bufferMinutes: buffer,
        legs: [],
        transfers: [],
        feasible: viable,
        cosmicSilence: false,
        liveFresh: railFresh,
        alertsFresh,
        calculatedAt: now,
        originalScheduledDepart:
          scheduledFinalDepart ?? latestRailJourney.depart,
        revisedFinalDepart: latestRailJourney.depart,
        departureDeadlineChangeMs: 0,
        promotionReason: "No confirmed schedule change",
        affectedDestination: endpointName,
        latestJourneyStart:
          latestRailJourney.depart - Math.max(0, walkingDurationMs ?? 0),
        previousLatestJourneyStart: latestRailJourney.depart,
        limitingConnection:
          limitingSegment?.originName ?? "No downstream transfer",
        previousDeadlineReason: "",
      })
    : null;

  let deathGate: DeathGateState;
  if (!viable) deathGate = "FINAL OPPORTUNITY CONFIRMED MISSED";
  else if (deathGateStart != null && deathGateStart <= now)
    deathGate = "SCHEDULED FINAL OPPORTUNITY PASSED";
  else if (
    deathGateStart != null &&
    deathGateStart - now <= criticalMinutes * minuteMs
  )
    deathGate = "FINAL RETURN OPPORTUNITY APPROACHING";
  else if (!railFresh || !alertsFresh)
    deathGate = "REMAINING OPERATIONAL STATUS UNKNOWN";
  else deathGate = "RETURN OPPORTUNITY REMAINING";

  // Promotions
  const promotions: UltimatePromotion[] = [];
  if (
    scheduledFinalDepart != null &&
    latestRailJourney &&
    latestRailJourney.depart !== scheduledFinalDepart
  ) {
    promotions.push(
      ultimatePromotion(
        scheduledFinalDepart,
        latestRailJourney.depart,
        now,
        endpointName,
        confirmedCancellations.length,
        false,
        false,
      ),
    );
  }

  // Recommended earlier departure: apply validated margin logic.
  let recommendedEarlierDeparture: number | null = null;
  if (latestViablePredicted != null) {
    const tight = journeySegments
      .flatMap((s) => s.transfers)
      .some((t) => t.risk === "critical" || t.risk === "narrow");
    if (tight && viableRailJourneys.length > 1) {
      const earlier = viableRailJourneys[viableRailJourneys.length - 2];
      recommendedEarlierDeparture = earlier.depart;
    }
  }

  // Status classification
  let status: ReturnJourneyStatus;
  if (!railAvailable && journeyType !== "BUS_ONLY")
    status = "INSUFFICIENT_DATA";
  else if (!viable) {
    status = remainingEligible.length
      ? "NO_REMAINING_SCHEDULED_RETURN_JOURNEY"
      : "NO_SUPPORTED_VIABLE_RETURN_JOURNEY";
  } else if (deathGate === "FINAL RETURN OPPORTUNITY APPROACHING")
    status = "FINAL_RETURN_OPPORTUNITY_APPROACHING";
  else if (recommendedEarlierDeparture != null)
    status = "EARLIER_DEPARTURE_REQUIRED";
  else if (
    journeySegments
      .flatMap((s) => s.transfers)
      .some((t) => t.risk === "critical")
  )
    status = "RETURN_JOURNEY_AT_RISK";
  else status = "RETURN_JOURNEY_AVAILABLE";

  // Rescue alternatives (earlier departure / earlier train), validated to serve the actual endpoint.
  const rescue: RescueOption[] = [];
  if (viableRailJourneys.length > 1) {
    const earlier = viableRailJourneys[viableRailJourneys.length - 2];
    rescue.push({
      label: "Take an earlier train",
      description:
        "Depart " +
        stationName(stationNames, earlier.legs[0].from.station) +
        " at " +
        new Intl.DateTimeFormat("en-US", {
          timeZone: "America/New_York",
          hour: "numeric",
          minute: "2-digit",
        }).format(earlier.depart) +
        ".",
      mode: "rail",
      earlierDeparture: earlier.depart,
      valid: true,
    });
  }
  if (
    recommendedEarlierDeparture != null &&
    !rescue.some((r) => r.earlierDeparture === recommendedEarlierDeparture)
  ) {
    rescue.push({
      label: "Depart earlier",
      description:
        "Leave before the final viable departure to rebuild transfer margin.",
      mode: "rail",
      earlierDeparture: recommendedEarlierDeparture,
      valid: true,
    });
  }
  rescue.push({
    label: "No supported alternative endpoint",
    description:
      "A different station cannot substitute for your parked-car or pickup destination.",
    mode: "rail",
    valid: false,
    reason: "Destination requirement not met.",
  });

  // Reliability integration
  let reliabilityAvailable = false;
  let reliabilitySample: number | null = null;
  let reliabilityQuality: "sufficient" | "sparse" | "insufficient" | null =
    null;
  let reliabilityNote: string | null;
  if (historicalReliability) {
    reliabilityAvailable = true;
    reliabilitySample = historicalReliability.sampleSize;
    reliabilityQuality = historicalReliability.evidenceQuality;
    reliabilityNote = historicalReliability.evidenceQuality === "insufficient"
      ? "Historical coverage insufficient for this journey."
      : "Historical connection reliability: " +
      historicalReliability.sampleSize +
      " observed connections.";
  } else {
    reliabilityNote = "Historical reliability not evaluated for this journey.";
    limitations.push("historical reliability unavailable");
  }

  const freshness: Freshness = {
    railFresh,
    alertsFresh,
    busFresh,
    predictionsFresh,
    evidenceLabels,
    limitations,
  };

  return {
    request,
    now,
    serviceDate,
    status,
    deathGate,
    segments: journeySegments,
    viable,
    limitingSegment,
    limitingFactor,
    latestViableScheduledDeparture: latestViableScheduled,
    latestViablePredictedDeparture: latestViablePredicted,
    recommendedEarlierDeparture,
    remainingEligibleDepartures: remainingEligible,
    requiredTransfers: journeySegments.flatMap((s) => s.transfers).length,
    transferMargins: journeySegments.flatMap((s) => s.transfers),
    confirmedCancellations,
    promotions,
    rescue,
    reliability: {
      available: reliabilityAvailable,
      sampleSize: reliabilitySample,
      evidenceQuality: reliabilityQuality,
      note: reliabilityNote,
    },
    freshness,
    deathGateStart,
  };
}

function incompleteEvaluation(
  request: ReturnJourneyRequest,
  now: number,
  inputs: ReturnJourneyInputs,
  status: ReturnJourneyStatus,
  messages: string[],
): ReturnJourneyEvaluation {
  return {
    request,
    now,
    serviceDate: new Date(now).toISOString().slice(0, 10),
    status,
    deathGate: "REMAINING OPERATIONAL STATUS UNKNOWN",
    segments: [],
    viable: false,
    limitingSegment: null,
    limitingFactor: messages.join(" ") || null,
    latestViableScheduledDeparture: null,
    latestViablePredictedDeparture: null,
    recommendedEarlierDeparture: null,
    remainingEligibleDepartures: [],
    requiredTransfers: 0,
    transferMargins: [],
    confirmedCancellations: [],
    promotions: [],
    rescue: [
      {
        label: "No supported alternative",
        description: messages.join(" ") || "Unable to evaluate.",
        mode: "rail",
        valid: false,
      },
    ],
    reliability: {
      available: false,
      sampleSize: null,
      evidenceQuality: null,
      note:
        "Unable to evaluate: " + (messages.join(" ") || "insufficient data"),
    },
    freshness: {
      railFresh: inputs.railEvidence?.railFresh ?? false,
      alertsFresh: inputs.railEvidence?.alertsFresh ?? false,
      busFresh: inputs.busDepartures.length > 0,
      predictionsFresh: false,
      evidenceLabels: messages,
      limitations: messages,
    },
    deathGateStart: null,
  };
}
