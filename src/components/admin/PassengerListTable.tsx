"use client";

import Link from "next/link";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import { Table, TableWrap, TBody, Td, Th, THead, Tr } from "@/components/ui/Table";
import { LoadBar } from "@/components/admin/PassengerListOverview";
import { mealPreferenceLabel } from "@/lib/booking/meals";
import {
  isAwaitingPayment,
  loadFactorPct,
  summariseManifest,
  type ManifestFlight,
  type ManifestRow,
} from "@/lib/booking/passengerManifest.shared";
import { formatFlightDateTime } from "@/lib/datetime";

const TYPE_TONE: Record<ManifestRow["passengerKind"], BadgeTone> = {
  adult: "neutral",
  child: "info",
  infant: "warning",
};

const dash = <span className="text-muted">—</span>;

function MealCell({ r }: { r: ManifestRow }) {
  if (!r.mealPreference && !r.mealAllergies && !r.mealNote) return dash;
  return (
    <div className="space-y-0.5 text-xs">
      {r.mealPreference ? <p className="font-medium text-foreground">{mealPreferenceLabel(r.mealPreference)}</p> : null}
      {r.mealAllergies ? (
        <p className="font-medium text-accent-red">Allergies: {r.mealAllergies}</p>
      ) : null}
      {r.mealNote ? <p className="text-muted">Note: {r.mealNote}</p> : null}
    </div>
  );
}

function PassengerRow({ r, index, showFlight }: { r: ManifestRow; index: number; showFlight: boolean }) {
  return (
    <Tr>
      <Td muted numeric className="w-10">
        {index + 1}
      </Td>
      {showFlight ? (
        <Td className="whitespace-nowrap">
          <p className="font-medium">{r.flightNumber}</p>
          <p className="text-xs text-muted">
            {r.origin} → {r.destination}
          </p>
          <p className="text-xs text-muted">{formatFlightDateTime(r.departureAt)}</p>
        </Td>
      ) : null}
      <Td>
        <p className="font-semibold text-foreground">{r.passengerName}</p>
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          <Badge tone={TYPE_TONE[r.passengerKind]}>{r.passengerType}</Badge>
          {r.leg === "return" ? <Badge tone="neutral">Return leg</Badge> : null}
        </div>
        {r.dateOfBirth ? <p className="mt-1 text-xs text-muted">Born {r.dateOfBirth}</p> : null}
      </Td>
      <Td>
        <p className="font-mono text-sm font-medium">{r.passengerRef}</p>
        <p className="font-mono text-xs text-muted">{r.ticketNumber}</p>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <Badge tone={isAwaitingPayment(r) ? "warning" : "success"}>
            {isAwaitingPayment(r) ? "Awaiting payment" : "Confirmed"}
          </Badge>
          <Link
            href={`/admin?tab=bookings&q=${encodeURIComponent(r.bookingRef)}`}
            className="text-xs font-semibold text-accent underline-offset-2 hover:underline"
            aria-label={`Open booking ${r.bookingRef}`}
          >
            Open booking
          </Link>
        </div>
      </Td>
      <Td>
        {r.passportNumber ? (
          <p className="font-mono text-sm">{r.passportNumber}</p>
        ) : (
          <Badge tone="danger">Missing</Badge>
        )}
        {r.nationality ? <p className="mt-0.5 text-xs text-muted">{r.nationality}</p> : null}
      </Td>
      <Td className="min-w-52 text-xs">
        {r.phone || r.email ? (
          <div className="space-y-0.5">
            {r.phone ? (
              <a href={`tel:${r.phone.replace(/[^\d+]/g, "")}`} className="block whitespace-nowrap text-foreground hover:text-accent">
                {r.phone}
              </a>
            ) : null}
            {r.email ? (
              <a href={`mailto:${r.email}`} className="block text-muted [overflow-wrap:anywhere] hover:text-accent">
                {r.email}
              </a>
            ) : null}
          </div>
        ) : (
          dash
        )}
      </Td>
      <Td className="whitespace-nowrap font-semibold text-accent-deep">{r.seat || dash}</Td>
      <Td>
        <MealCell r={r} />
      </Td>
      <Td className="whitespace-nowrap text-xs">{r.extraBaggage || dash}</Td>
      <Td className="max-w-56 text-xs">{r.specialAssistance || dash}</Td>
    </Tr>
  );
}

export function PassengerTable({
  rows,
  showFlight,
  caption,
}: {
  rows: ManifestRow[];
  showFlight: boolean;
  caption: string;
}) {
  return (
    <TableWrap>
      <Table className={showFlight ? "min-w-[1280px]" : "min-w-[1120px]"}>
        <caption className="sr-only">{caption}</caption>
        <THead>
          <Tr>
            <Th>#</Th>
            {showFlight ? <Th>Flight</Th> : null}
            <Th>Passenger</Th>
            <Th>Booking</Th>
            <Th>Passport</Th>
            <Th>Contact</Th>
            <Th>Seat</Th>
            <Th>Meal</Th>
            <Th>Extra bag</Th>
            <Th>Assistance</Th>
          </Tr>
        </THead>
        <TBody>
          {rows.map((r, i) => (
            <PassengerRow key={`${r.bookingId}-${r.leg}-${r.passengerRef}-${i}`} r={r} index={i} showFlight={showFlight} />
          ))}
        </TBody>
      </Table>
    </TableWrap>
  );
}

/** Flight heading above its passengers: when, how full, and catering counts. */
export function FlightGroupHeader({
  flight,
  rows,
  filtered,
}: {
  flight: ManifestFlight;
  rows: ManifestRow[];
  filtered: boolean;
}) {
  const s = summariseManifest(rows);
  const pct = loadFactorPct(flight.seatedCount, flight.totalSeats);
  return (
    <div className="flex flex-wrap items-stretch gap-x-6 gap-y-3 rounded-card border border-line border-l-4 border-l-accent-red bg-surface px-4 py-3 shadow-ui-sm">
      <div className="min-w-32">
        <p className="font-[family-name:var(--font-syne)] text-lg font-semibold tracking-tight text-accent-deep">
          {flight.flightNumber}
        </p>
        <p className="text-sm font-medium text-foreground">
          {flight.origin} <span className="text-accent-red">→</span> {flight.destination}
        </p>
      </div>
      <div>
        <p className="text-xs font-medium uppercase tracking-[0.08em] text-muted">Departure</p>
        <p className="mt-0.5 text-sm font-semibold">{formatFlightDateTime(flight.departureAt)}</p>
      </div>
      <div>
        <p className="text-xs font-medium uppercase tracking-[0.08em] text-muted">Passengers</p>
        <p className="mt-0.5 text-sm font-semibold tabular-nums">
          {filtered ? `${rows.length} of ${flight.passengerCount} shown` : flight.passengerCount}
        </p>
      </div>
      <div className="min-w-36">
        <p className="text-xs font-medium uppercase tracking-[0.08em] text-muted">Seats sold</p>
        <p className="mt-0.5 text-sm font-semibold tabular-nums">
          {flight.seatedCount} / {flight.totalSeats}
          <span className="ml-1.5 text-xs font-normal text-muted">{pct}% full</span>
        </p>
        <LoadBar pct={pct} className="mt-1" />
      </div>
      <div className="min-w-48 flex-1">
        <p className="text-xs font-medium uppercase tracking-[0.08em] text-muted">Catering{filtered ? " (shown)" : ""}</p>
        <p className="mt-0.5 text-sm">
          <span className="font-semibold tabular-nums">{s.vegMeals}</span> veg ·{" "}
          <span className="font-semibold tabular-nums">{s.nonVegMeals}</span> non-veg
          {s.noMealPreference ? <span className="text-muted"> · {s.noMealPreference} no preference</span> : null}
          {s.allergies ? <span className="font-medium text-accent-red"> · {s.allergies} allergies</span> : null}
        </p>
      </div>
    </div>
  );
}
