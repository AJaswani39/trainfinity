import { test } from "node:test";
import assert from "node:assert/strict";
import { computeLastBus, filterEligible, railToBusFeasible, rescueAlternatives } from "./lastBusfinity.ts";

const base = (t: number, cancelled?: boolean | null, dest = "D") => ({
  tripId: `t${t}`,
  routeId: "R",
  stopId: "S",
  direction: "N",
  destination: dest,
  serviceDate: "2026-12-25",
  scheduledTime: t,
  cancelled: cancelled ?? null,
});

test("normal final bus", () => {
  const deps = [base(600000), base(1200000), base(1800000)];
  const r = computeLastBus(deps, 0, "R", "S", "N", "D", "2026-12-25");
  assert.equal(r.scheduledFinal?.tripId, "t1800000");
  assert.equal(r.finalKnownNonCancelled?.tripId, "t1800000");
  assert.equal(r.status, "FINAL_DEPARTURE_SCHEDULED");
});

test("cancellation promotes", () => {
  const deps = [base(1000), base(2000), base(3000, true)];
  const r = computeLastBus(deps, 0, "R", "S", "N", "D", "2026-12-25");
  assert.equal(r.finalKnownNonCancelled?.tripId, "t2000");
  assert.equal(r.promotion?.originalFinal, "t3000");
  assert.equal(r.promotion?.replacementFinal, "t2000");
  assert.equal(r.status, "FINAL_DEPARTURE_PROMOTED");
});

test("cascading promotion", () => {
  const deps = [base(1000), base(2000, true), base(3000, true)];
  const r = computeLastBus(deps, 0, "R", "S", "N", "D", "2026-12-25");
  assert.equal(r.finalKnownNonCancelled?.tripId, "t1000");
  assert.equal(r.promotion?.cascaded, true);
});

test("all cancelled", () => {
  const deps = [base(1000, true), base(2000, true)];
  const r = computeLastBus(deps, 0, "R", "S", "N", "D", "2026-12-25");
  assert.equal(r.status, "NO_REMAINING_KNOWN_VIABLE_SERVICE");
  assert.equal(r.finalKnownNonCancelled, null);
});

test("short-turn viability", () => {
  const d = { ...base(1000), boardingStopIndex: 5, alightingStopIndex: 3 };
  const r = filterEligible([d]);
  assert.equal(r.length, 0);
});

test("rail-to-bus", () => {
  const f = railToBusFeasible(0, 4 * 60000, 5);
  assert.equal(f.risk, "unavailable");
  const f2 = railToBusFeasible(0, 12 * 60000, 5);
  assert.equal(f2.risk, "feasible");
});

test("rescue", () => {
  const alts = [base(5000, false, "D"), base(6000, false, "X")];
  const r = rescueAlternatives(alts, "D", 0);
  assert.equal(r.length, 1);
});

test("passed", () => {
  const deps = [base(1000)];
  const r = computeLastBus(deps, 2000, "R", "S", "N", "D", "2026-12-25");
  assert.equal(r.status, "FINAL_DEPARTURE_PASSED");
});

test("insufficient data", () => {
  const r = computeLastBus([], 0, "R", "S", "N", "D", "2026-12-25");
  assert.equal(r.status, "INSUFFICIENT_DATA");
});
