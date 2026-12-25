// LastBusFinity — final-bus departure intelligence for MARTA.
// Reuses existing bus timetable concepts; pure, deterministic helpers.

export type BusStatus =
  | "FINAL_DEPARTURE_SCHEDULED"
  | "FINAL_DEPARTURE_APPROACHING"
  | "FINAL_DEPARTURE_PROMOTED"
  | "FINAL_DEPARTURE_AT_RISK"
  | "FINAL_DEPARTURE_PASSED"
  | "NO_REMAINING_SCHEDULED_SERVICE"
  | "NO_REMAINING_KNOWN_VIABLE_SERVICE"
  | "SERVICE_STATUS_UNKNOWN"
  | "INSUFFICIENT_DATA";

export interface BusDeparture {
  tripId: string;
  routeId: string;
  stopId: string;
  direction: string;
  destination: string;
  serviceDate: string; // YYYY-MM-DD
  scheduledTime: number; // epoch ms (supports >24h via date offset)
  predictedTime?: number | null;
  cancelled?: boolean | null; // null/undefined = unknown
  realTimeKnown?: boolean;
  variant?: string;
  boardingStopIndex?: number;
  alightingStopIndex?: number;
}

export interface LastBusResult {
  routeId: string;
  stopId: string;
  direction: string;
  destination: string;
  serviceDate: string;
  scheduledFinal: BusDeparture | null;
  predictedFinal: BusDeparture | null;
  finalKnownNonCancelled: BusDeparture | null;
  remainingEligible: BusDeparture[];
  minutesToFinal: number | null;
  minutesToFinalViable: number | null;
  status: BusStatus;
  promotion: {
    originalFinal: string | null;
    replacementFinal: string | null;
    minutesLost: number | null;
    cascaded: boolean;
  } | null;
}

function viable(d: BusDeparture): boolean {
  // A bus is viable only if it serves boarding and alighting in correct order.
  if (d.boardingStopIndex == null || d.alightingStopIndex == null) return true;
  return d.boardingStopIndex < d.alightingStopIndex;
}

function isCancelled(d: BusDeparture): boolean {
  return d.cancelled === true;
}


export function filterEligible(departures: BusDeparture[]): BusDeparture[] {
  return departures
    .filter(viable)
    .filter((d) => d.cancelled !== true) // exclude confirmed cancelled
    .sort((a, b) => a.scheduledTime - b.scheduledTime);
}

export function computeLastBus(
  departures: BusDeparture[],
  now: number,
  routeId: string,
  stopId: string,
  direction: string,
  destination: string,
  serviceDate: string
): LastBusResult {
  const scoped = departures.filter(
    (d) =>
      d.routeId === routeId &&
      d.stopId === stopId &&
      (direction == null || direction === '' || d.direction === direction) &&
      d.destination === destination &&
      d.serviceDate === serviceDate
  );

  if (scoped.length === 0) {
    return {
      routeId,
      stopId,
      direction,
      destination,
      serviceDate,
      scheduledFinal: null,
      predictedFinal: null,
      finalKnownNonCancelled: null,
      remainingEligible: [],
      minutesToFinal: null,
      minutesToFinalViable: null,
      status: "INSUFFICIENT_DATA",
      promotion: null,
    };
  }

  const sorted = [...scoped].sort((a, b) => a.scheduledTime - b.scheduledTime);
  const scheduledFinal = sorted[sorted.length - 1];
  const eligible = filterEligible(sorted);
  const finalKnownNonCancelled = eligible.length ? eligible[eligible.length - 1] : null;

  // promotion detection
  let promotion: LastBusResult["promotion"] = null;
  if (scheduledFinal && finalKnownNonCancelled && scheduledFinal.tripId !== finalKnownNonCancelled.tripId) {
    // cascading: count how many trailing cancelled
    const trailingCancelled = sorted
      .slice(sorted.indexOf(finalKnownNonCancelled) + 1)
      .filter(isCancelled);
    promotion = {
      originalFinal: scheduledFinal.tripId,
      replacementFinal: finalKnownNonCancelled.tripId,
      minutesLost: Math.round((scheduledFinal.scheduledTime - finalKnownNonCancelled.scheduledTime) / 60000),
      cascaded: trailingCancelled.length > 1,
    };
  }

  const predictedCandidates = eligible.filter((d) => d.predictedTime != null);
  const predictedFinal = predictedCandidates.length
    ? predictedCandidates[predictedCandidates.length - 1]
    : null;

  const remainingEligible = eligible.filter((d) => d.scheduledTime >= now);

  let status: BusStatus;
  if (eligible.length === 0) {
    // all cancelled?
    if (sorted.every(isCancelled)) status = "NO_REMAINING_KNOWN_VIABLE_SERVICE";
    else status = "SERVICE_STATUS_UNKNOWN";
  } else if (remainingEligible.length === 0) {
    status = "FINAL_DEPARTURE_PASSED";
  } else {
    const finalViable = remainingEligible[remainingEligible.length - 1];
    const mins = (finalViable.scheduledTime - now) / 60000;
    if (promotion) status = "FINAL_DEPARTURE_PROMOTED";
    else if (mins <= 5) status = "FINAL_DEPARTURE_APPROACHING";
    else status = "FINAL_DEPARTURE_SCHEDULED";
  }

  // at risk if final viable predicted earlier than scheduled? Use prediction uncertainty handled by caller; mark at risk if cancelled unknown mass.
  const finalViable = remainingEligible.length ? remainingEligible[remainingEligible.length - 1] : finalKnownNonCancelled;
  const minsToFinal = scheduledFinal ? Math.round((scheduledFinal.scheduledTime - now) / 60000) : null;
  const minsToViable = finalViable ? Math.round((finalViable.scheduledTime - now) / 60000) : null;

  return {
    routeId,
    stopId,
    direction,
    destination,
    serviceDate,
    scheduledFinal,
    predictedFinal: predictedFinal ?? (finalViable ?? null),
    finalKnownNonCancelled,
    remainingEligible,
    minutesToFinal: minsToFinal,
    minutesToFinalViable: minsToViable,
    status,
    promotion,
  };
}

export function railToBusFeasible(
  trainArrival: number,
  busDeparture: number,
  requiredTransferMinutes: number
): { feasible: boolean; marginMinutes: number; risk: "feasible" | "at_risk" | "unavailable" } {
  const margin = (busDeparture - trainArrival) / 60000 - requiredTransferMinutes;
  if (margin < 0) return { feasible: false, marginMinutes: margin, risk: "unavailable" };
  if (margin < 3) return { feasible: true, marginMinutes: margin, risk: "at_risk" };
  return { feasible: true, marginMinutes: margin, risk: "feasible" };
}

export function rescueAlternatives(
  alternatives: BusDeparture[],
  intendedDestination: string,
  now: number
): BusDeparture[] {
  return alternatives.filter(
    (a) =>
      a.destination === intendedDestination &&
      a.scheduledTime >= now &&
      a.cancelled !== true &&
      viable(a)
  );
}
