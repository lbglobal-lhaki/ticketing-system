/**
 * Each departure's payload is split into two separate weight budgets.
 *
 *   payloadKg   = what the aircraft can lift on that sector (per flight)
 *   allowanceKg = the part of it set aside for cargo (per flight)
 *
 *   cargo left = allowanceKg − booked − blocked by staff
 *   seats left = (payloadKg − allowanceKg) ÷ perPassengerKg − seats sold
 *
 * The budgets never draw on each other: booking or blocking cargo leaves seats
 * alone, and selling seats leaves cargo alone. Only staff move the line
 * between them, by changing the allowance.
 */

/** A320neo charter default — Paro sector. Perth flights are set higher. */
export const DEFAULT_PAYLOAD_KG = 13_000;
/** Per seated passenger: body + checked baggage + cabin baggage. */
export const DEFAULT_PASSENGER_PAYLOAD_KG = 100;

export type FlightCapacityRow = {
  totalSeats: number;
  remainingSeats: number;
  cargoPayloadKg: number;
  cargoAllowanceKg: number;
  cargoBookedKg: number;
  cargoBlockedKg: number;
};

function toInt(value: number, fallback = 0) {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : fallback;
}

/** Cargo side of a flight. Seats are deliberately not an input. */
export function flightCargo(
  flight: Pick<FlightCapacityRow, "cargoAllowanceKg" | "cargoBookedKg" | "cargoBlockedKg">,
) {
  const allowanceKg = toInt(flight.cargoAllowanceKg);
  const takenKg = toInt(flight.cargoBookedKg) + toInt(flight.cargoBlockedKg);
  return {
    allowanceKg,
    availableKg: Math.max(0, allowanceKg - takenKg),
    /** 0–100, for capacity bars. */
    usedPct: allowanceKg > 0 ? Math.min(100, Math.round((takenKg / allowanceKg) * 100)) : 100,
  };
}

/**
 * Seats still sellable: the tighter of the fare pools and the seat share of
 * the payload. Cargo bookings are deliberately not an input.
 */
export function flightSeatsLeft(
  flight: Pick<
    FlightCapacityRow,
    "totalSeats" | "remainingSeats" | "cargoPayloadKg" | "cargoAllowanceKg"
  >,
  perPassengerKg: number,
) {
  const sold = Math.max(0, flight.totalSeats - flight.remainingSeats);
  const byWeight = Math.max(
    0,
    seatsForWeight(flight.cargoPayloadKg, flight.cargoAllowanceKg, perPassengerKg) - sold,
  );
  const remaining = toInt(flight.remainingSeats);
  return {
    seats: Math.min(remaining, byWeight),
    /** True when weight, not empty seats, is what stops the next sale. */
    weightLimited: byWeight < remaining,
  };
}

/** Passengers the payload can carry once the cargo allowance is set aside. */
export function seatsForWeight(payloadKg: number, allowanceKg: number, perPassengerKg: number) {
  const perPassenger = Math.max(1, toInt(perPassengerKg, DEFAULT_PASSENGER_PAYLOAD_KG));
  return Math.floor(Math.max(0, toInt(payloadKg) - toInt(allowanceKg)) / perPassenger);
}

/** Why a payload / allowance / blocked combination can't be saved, if it can't. */
export function cargoSplitProblem(input: {
  payloadKg: number;
  allowanceKg: number;
  blockedKg: number;
  bookedKg: number;
}): { field: "cargoAllowanceKg" | "cargoBlockedKg"; message: string } | null {
  const { payloadKg, allowanceKg, blockedKg, bookedKg } = input;
  if (allowanceKg > payloadKg) {
    return {
      field: "cargoAllowanceKg",
      message: `Cargo allowance can't be more than the ${formatKg(payloadKg)} payload`,
    };
  }
  if (allowanceKg < bookedKg) {
    return {
      field: "cargoAllowanceKg",
      message: `${formatKg(bookedKg)} of cargo is already booked on this flight, so the allowance can't be lower than that`,
    };
  }
  if (bookedKg + blockedKg > allowanceKg) {
    return {
      field: "cargoBlockedKg",
      message: `Only ${formatKg(allowanceKg - bookedKg)} of the cargo allowance is free to block`,
    };
  }
  return null;
}

/** Cargo charge for a weight, honouring the minimum. 0 rate = quote offline. */
export function cargoQuoteCents(
  weightKg: number,
  rates: { cargoRatePerKgCents: number; cargoMinChargeCents: number },
): number {
  const kg = toInt(weightKg);
  const perKg = toInt(rates.cargoRatePerKgCents);
  if (kg <= 0 || perKg <= 0) return 0;
  return Math.max(kg * perKg, toInt(rates.cargoMinChargeCents));
}

export function formatKg(kg: number): string {
  return `${toInt(kg).toLocaleString("en-AU")} kg`;
}
