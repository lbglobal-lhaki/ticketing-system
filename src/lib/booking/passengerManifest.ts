import { prisma } from "@/lib/db";
import { formatMeal } from "@/lib/booking/meals";
import { extraBaggageText } from "@/lib/booking/extraBaggage";
import { passengerTypeLabel } from "@/lib/booking/passengers";
import {
  formatSpecialAssistance,
  hasSpecialAssistance,
} from "@/lib/booking/specialAssistance";
import {
  buildManifestOverview,
  currentMonthKey,
  monthRange,
  parseSectorKey,
  sectorKey,
  type ManifestFlight,
  type ManifestOverview,
  type ManifestRow,
  type ManifestSector,
  type PassengerKind,
  type PassengerManifest,
} from "@/lib/booking/passengerManifest.shared";

export * from "@/lib/booking/passengerManifest.shared";

/**
 * Monthly passenger lists (Passenger lists tab + PDF export).
 *
 * A passenger is on a flight's list when their booking flies it, as the
 * outbound leg or as the return leg. Only live bookings count: confirmed,
 * plus unpaid bank transfers whose seats are still held (flagged). Cancelled
 * and expired bookings are left out.
 *
 * Flight times are stored as the airport's wall clock in UTC fields, so the
 * month is a plain UTC calendar month.
 */

const LIVE_STATUSES = ["confirmed", "pending_payment"] as const;

function passengerKind(type: string): PassengerKind {
  return type === "child" || type === "infant" ? type : "adult";
}

/** Every sector that has (or had) a departure, e.g. PER-PBH and PBH-PER. */
export async function listManifestSectors(): Promise<ManifestSector[]> {
  const rows = await prisma.flight.groupBy({
    by: ["origin", "destination"],
    where: { deletedAt: null },
  });
  return rows
    .map((r) => ({ origin: r.origin, destination: r.destination, key: sectorKey(r.origin, r.destination) }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

/** Months that have at least one departure, newest first. */
export async function listManifestMonths(): Promise<string[]> {
  const [first, last] = await Promise.all([
    prisma.flight.findFirst({ where: { deletedAt: null }, orderBy: { departureAt: "asc" }, select: { departureAt: true } }),
    prisma.flight.findFirst({ where: { deletedAt: null }, orderBy: { departureAt: "desc" }, select: { departureAt: true } }),
  ]);
  if (!first || !last) return [currentMonthKey()];
  const out: string[] = [];
  const cursor = new Date(Date.UTC(first.departureAt.getUTCFullYear(), first.departureAt.getUTCMonth(), 1));
  const stop = Date.UTC(last.departureAt.getUTCFullYear(), last.departureAt.getUTCMonth(), 1);
  // Cap the range so a typo'd far-future flight can't build a huge list.
  while (cursor.getTime() <= stop && out.length < 120) {
    out.push(currentMonthKey(cursor));
    cursor.setUTCMonth(cursor.getUTCMonth() + 1);
  }
  return out.reverse();
}

/**
 * One month's list. `sector` is "PER-PBH"-style; anything else (including
 * "all" or nothing) means every sector.
 */
export async function loadPassengerManifest(input: {
  month: string | null | undefined;
  sector: string | null | undefined;
}): Promise<PassengerManifest> {
  const range = monthRange(input.month) ?? monthRange(currentMonthKey())!;
  const sector = parseSectorKey(input.sector);

  const flights = await prisma.flight.findMany({
    where: {
      deletedAt: null,
      ...(sector ? { origin: sector.origin, destination: sector.destination } : {}),
      departureAt: { gte: range.start, lt: range.end },
    },
    select: { id: true, flightNumber: true, origin: true, destination: true, departureAt: true, totalSeats: true },
    orderBy: [{ departureAt: "asc" }, { flightNumber: "asc" }],
  });
  if (flights.length === 0) return { month: range.month, sector, flights: [], rows: [] };

  const flightIds = flights.map((f) => f.id);
  const bookings = await prisma.booking.findMany({
    where: {
      status: { in: [...LIVE_STATUSES] },
      OR: [{ flightId: { in: flightIds } }, { returnFlightId: { in: flightIds } }],
    },
    select: {
      id: true,
      bookingRef: true,
      ticketNumber: true,
      status: true,
      paymentMethod: true,
      flightId: true,
      returnFlightId: true,
      passengerName: true,
      email: true,
      passengerPhone: true,
      passportNumber: true,
      nationality: true,
      specialAssistance: true,
      passengers: {
        orderBy: { sortOrder: "asc" },
        select: {
          bookingRef: true,
          ticketNumber: true,
          returnTicketNumber: true,
          fullName: true,
          passengerType: true,
          dateOfBirth: true,
          passportNumber: true,
          nationality: true,
          phone: true,
          email: true,
          seatOutbound: true,
          seatReturn: true,
          mealPreference: true,
          mealAllergies: true,
          mealNote: true,
          extraBaggageKg: true,
          extraBaggageLabel: true,
        },
      },
    },
    orderBy: { createdAt: "asc" },
  });

  const byId = new Map(flights.map((f) => [f.id, f]));
  const rows: ManifestRow[] = [];
  for (const b of bookings) {
    const legs: Array<{ leg: "outbound" | "return"; flightId: string }> = [];
    if (byId.has(b.flightId)) legs.push({ leg: "outbound", flightId: b.flightId });
    if (b.returnFlightId && byId.has(b.returnFlightId)) {
      legs.push({ leg: "return", flightId: b.returnFlightId });
    }
    const assistance = hasSpecialAssistance(b.specialAssistance)
      ? formatSpecialAssistance(b.specialAssistance)
      : "";

    for (const { leg, flightId } of legs) {
      const flight = byId.get(flightId)!;
      const base = {
        flightId,
        flightNumber: flight.flightNumber,
        origin: flight.origin,
        destination: flight.destination,
        departureAt: flight.departureAt.toISOString(),
        leg,
        bookingId: b.id,
        bookingRef: b.bookingRef,
        bookingStatus: b.status,
        paymentMethod: b.paymentMethod ?? "",
        specialAssistance: assistance,
      };
      if (b.passengers.length === 0) {
        // Legacy single-passenger bookings stored the traveller on the booking.
        rows.push({
          ...base,
          passengerRef: b.bookingRef,
          ticketNumber: b.ticketNumber,
          passengerName: b.passengerName,
          passengerKind: "adult",
          passengerType: "Adult",
          dateOfBirth: null,
          passportNumber: b.passportNumber,
          nationality: b.nationality,
          phone: b.passengerPhone,
          email: b.email,
          seat: "",
          meal: "",
          mealPreference: "",
          mealAllergies: "",
          mealNote: "",
          extraBaggage: "",
          extraBaggageKg: 0,
        });
        continue;
      }
      b.passengers.forEach((p, i) => {
        rows.push({
          ...base,
          passengerRef: p.bookingRef || b.bookingRef,
          ticketNumber:
            leg === "return" ? p.returnTicketNumber || p.ticketNumber : p.ticketNumber,
          passengerName: p.fullName,
          passengerKind: passengerKind(p.passengerType),
          passengerType: passengerTypeLabel(p.passengerType),
          dateOfBirth: p.dateOfBirth?.toISOString().slice(0, 10) ?? null,
          passportNumber: p.passportNumber,
          nationality: p.nationality,
          // Companions rarely give contact details; fall back to the booker's.
          phone: p.phone || (i === 0 ? b.passengerPhone : ""),
          email: p.email || (i === 0 ? b.email : ""),
          seat: (leg === "return" ? p.seatReturn : p.seatOutbound) ?? "",
          meal: formatMeal(p),
          mealPreference: p.mealPreference ?? "",
          mealAllergies: p.mealAllergies ?? "",
          mealNote: p.mealNote ?? "",
          extraBaggage: extraBaggageText(p),
          extraBaggageKg: Math.max(0, p.extraBaggageKg ?? 0),
        });
      });
    }
  }

  rows.sort(
    (a, b) =>
      a.departureAt.localeCompare(b.departureAt) ||
      a.flightNumber.localeCompare(b.flightNumber) ||
      a.bookingRef.localeCompare(b.bookingRef),
  );

  const flightSummaries: ManifestFlight[] = flights.map((f) => {
    const onFlight = rows.filter((r) => r.flightId === f.id);
    return {
      id: f.id,
      flightNumber: f.flightNumber,
      origin: f.origin,
      destination: f.destination,
      departureAt: f.departureAt.toISOString(),
      totalSeats: f.totalSeats,
      passengerCount: onFlight.length,
      seatedCount: onFlight.filter((r) => r.passengerKind !== "infant").length,
    };
  });

  return { month: range.month, sector, flights: flightSummaries, rows };
}

/**
 * "All lists" overview: every month × sector with counts. Two queries, and
 * only passenger types are read, so it stays light as history grows.
 */
export async function loadManifestOverview(): Promise<ManifestOverview> {
  const flights = await prisma.flight.findMany({
    where: { deletedAt: null },
    select: { id: true, origin: true, destination: true, departureAt: true, totalSeats: true },
  });
  if (flights.length === 0) return { sectors: [], months: [] };
  const bookings = await prisma.booking.findMany({
    where: { status: { in: [...LIVE_STATUSES] } },
    select: {
      status: true,
      flightId: true,
      returnFlightId: true,
      passengers: { select: { passengerType: true } },
    },
  });
  return buildManifestOverview(
    flights,
    bookings.map((b) => ({
      status: b.status,
      flightId: b.flightId,
      returnFlightId: b.returnFlightId,
      passengerTypes: b.passengers.map((p) => p.passengerType),
    })),
  );
}
