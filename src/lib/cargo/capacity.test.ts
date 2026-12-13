import assert from "node:assert/strict";
import { test } from "node:test";
import { cargoSplitProblem, flightCargo, flightSeatsLeft, seatsForWeight } from "./capacity";

/** The client's example: 800 kg total, 300 kg cargo, 500 kg seats (5 × 100 kg). */
const flight = {
  totalSeats: 5,
  remainingSeats: 5,
  cargoPayloadKg: 800,
  cargoAllowanceKg: 300,
  cargoBookedKg: 0,
  cargoBlockedKg: 0,
};

test("taking 200 kg of cargo leaves 100 kg of cargo and every seat", () => {
  for (const taken of [{ cargoBookedKg: 200 }, { cargoBlockedKg: 200 }, { cargoBookedKg: 150, cargoBlockedKg: 50 }]) {
    const f = { ...flight, ...taken };
    assert.equal(flightCargo(f).availableKg, 100);
    assert.deepEqual(flightSeatsLeft(f, 100), { seats: 5, weightLimited: false });
  }
});

test("selling seats leaves the cargo allowance alone", () => {
  const f = { ...flight, remainingSeats: 1 };
  assert.equal(flightCargo(f).availableKg, 300);
  assert.equal(flightSeatsLeft(f, 100).seats, 1);
});

test("seats still stop at the seat share of the payload", () => {
  const f = { ...flight, totalSeats: 8, remainingSeats: 6 };
  assert.deepEqual(flightSeatsLeft(f, 100), { seats: 3, weightLimited: true });
  assert.equal(seatsForWeight(13_000, 0, 100), 130);
});

test("no allowance means no cargo, and over-committed cargo never goes negative", () => {
  assert.deepEqual(flightCargo({ ...flight, cargoAllowanceKg: 0 }), { allowanceKg: 0, availableKg: 0, usedPct: 100 });
  assert.equal(flightCargo({ ...flight, cargoBookedKg: 400 }).availableKg, 0);
});

test("staff can't save a split that doesn't add up", () => {
  const ok = { payloadKg: 800, allowanceKg: 300, blockedKg: 100, bookedKg: 200 };
  assert.equal(cargoSplitProblem(ok), null);
  assert.equal(cargoSplitProblem({ ...ok, allowanceKg: 900 })?.field, "cargoAllowanceKg");
  assert.equal(cargoSplitProblem({ ...ok, allowanceKg: 150 })?.field, "cargoAllowanceKg");
  assert.match(cargoSplitProblem({ ...ok, blockedKg: 101 })?.message ?? "", /Only 100 kg/);
});
