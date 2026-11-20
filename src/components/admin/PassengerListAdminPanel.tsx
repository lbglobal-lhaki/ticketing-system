"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useId, useMemo, useState, useTransition } from "react";
import { Badge } from "@/components/ui/Badge";
import { buttonClasses } from "@/components/ui/Button";
import { controlPadding, controlShell } from "@/components/ui/Input";
import { cn } from "@/components/ui/cn";
import { Table, TableWrap, TBody, Td, Th, THead, Tr } from "@/components/ui/Table";
import type {
  ManifestSector,
  PassengerManifest,
} from "@/lib/booking/passengerManifest.shared";
import { formatFlightDateTime } from "@/lib/datetime";

const selectClass = cn(controlShell, controlPadding);

function monthLabel(key: string) {
  const [y, m] = key.split("-").map(Number);
  return new Date(Date.UTC(y!, (m ?? 1) - 1, 1)).toLocaleDateString("en-AU", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

/**
 * Passenger lists tab: everyone booked on one sector in one month, grouped
 * by flight, with a CSV download for check-in, catering and immigration.
 */
export function PassengerListAdminPanel({
  manifest,
  months,
  sectors,
}: {
  manifest: PassengerManifest;
  months: string[];
  sectors: ManifestSector[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();
  const [flightFilter, setFlightFilter] = useState("all");
  const monthId = useId();
  const sectorId = useId();
  const flightId = useId();

  const monthOptions = months.includes(manifest.month) ? months : [manifest.month, ...months];

  function setParam(key: "month" | "sector", value: string) {
    const params = new URLSearchParams(searchParams.toString());
    params.set("tab", "passengers");
    params.set(key, value);
    params.delete("saved");
    params.delete("error");
    setFlightFilter("all");
    startTransition(() => {
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    });
  }

  const rows = useMemo(
    () =>
      flightFilter === "all"
        ? manifest.rows
        : manifest.rows.filter((r) => r.flightId === flightFilter),
    [manifest.rows, flightFilter],
  );

  const csvHref = manifest.sector
    ? `/admin/passenger-list?month=${encodeURIComponent(manifest.month)}&sector=${encodeURIComponent(manifest.sector.key)}`
    : null;
  const unpaid = rows.filter((r) => r.bookingStatus !== "confirmed").length;
  const sectorLabel = manifest.sector
    ? `${manifest.sector.origin} → ${manifest.sector.destination}`
    : "";

  return (
    <div className="space-y-6" aria-busy={pending || undefined}>
      <div className="flex flex-wrap items-end gap-4 rounded-card border border-line bg-surface p-4 shadow-ui-sm">
        <div className="min-w-44 space-y-1.5">
          <label htmlFor={monthId} className="block text-xs font-medium uppercase tracking-[0.08em] text-muted">
            Month
          </label>
          <select
            id={monthId}
            value={manifest.month}
            onChange={(e) => setParam("month", e.target.value)}
            className={selectClass}
          >
            {monthOptions.map((m) => (
              <option key={m} value={m}>
                {monthLabel(m)}
              </option>
            ))}
          </select>
        </div>
        <div className="min-w-44 space-y-1.5">
          <label htmlFor={sectorId} className="block text-xs font-medium uppercase tracking-[0.08em] text-muted">
            Sector
          </label>
          <select
            id={sectorId}
            value={manifest.sector?.key ?? ""}
            onChange={(e) => setParam("sector", e.target.value)}
            className={selectClass}
          >
            {manifest.sector ? null : <option value="">Choose a sector</option>}
            {sectors.map((s) => (
              <option key={s.key} value={s.key}>
                {s.origin} → {s.destination}
              </option>
            ))}
          </select>
        </div>
        {manifest.flights.length > 1 ? (
          <div className="min-w-44 space-y-1.5">
            <label htmlFor={flightId} className="block text-xs font-medium uppercase tracking-[0.08em] text-muted">
              Flight
            </label>
            <select
              id={flightId}
              value={flightFilter}
              onChange={(e) => setFlightFilter(e.target.value)}
              className={selectClass}
            >
              <option value="all">All {manifest.flights.length} flights</option>
              {manifest.flights.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.flightNumber} · {formatFlightDateTime(f.departureAt)}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <div className="ml-auto flex flex-wrap gap-2">
          {csvHref && manifest.rows.length > 0 ? (
            <a href={csvHref} download className={buttonClasses("primary", "md")}>
              Download CSV
            </a>
          ) : null}
        </div>
      </div>

      {!manifest.sector ? (
        <p className="rounded-card border border-dashed border-line bg-surface/70 px-6 py-10 text-center text-sm text-muted">
          Choose a sector to see its passenger list.
        </p>
      ) : manifest.flights.length === 0 ? (
        <p className="rounded-card border border-dashed border-line bg-surface/70 px-6 py-10 text-center text-sm text-muted">
          No {sectorLabel} flights in {monthLabel(manifest.month)}.
        </p>
      ) : (
        <>
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label="Flights this month">
            {manifest.flights.map((f) => (
              <li key={f.id} className="rounded-card border border-line bg-surface p-4 shadow-ui-sm">
                <p className="text-sm font-semibold text-foreground">
                  {f.flightNumber} · {sectorLabel}
                </p>
                <p className="mt-0.5 text-xs text-muted">{formatFlightDateTime(f.departureAt)}</p>
                <p className="mt-2 text-sm text-foreground">
                  <span className="font-semibold tabular-nums">{f.passengerCount}</span> passenger
                  {f.passengerCount === 1 ? "" : "s"}
                  <span className="text-muted">
                    {" "}· {f.seatedCount} of {f.totalSeats} seats
                  </span>
                </p>
              </li>
            ))}
          </ul>

          <p className="text-sm text-muted" aria-live="polite">
            {rows.length} passenger{rows.length === 1 ? "" : "s"}
            {unpaid > 0 ? ` · ${unpaid} on unpaid bank-transfer bookings (seats still held)` : ""}. Cancelled
            and expired bookings are not listed.
          </p>

          {rows.length === 0 ? (
            <p className="rounded-card border border-dashed border-line bg-surface/70 px-6 py-10 text-center text-sm text-muted">
              Nobody is booked on {flightFilter === "all" ? "these flights" : "this flight"} yet.
            </p>
          ) : (
            <TableWrap>
              <Table className="min-w-[1100px]">
                <caption className="sr-only">
                  Passengers on {sectorLabel}, {monthLabel(manifest.month)}
                </caption>
                <THead>
                  <Tr>
                    <Th>Flight</Th>
                    <Th>Passenger</Th>
                    <Th>Booking</Th>
                    <Th>Passport</Th>
                    <Th>Contact</Th>
                    <Th>Seat</Th>
                    <Th>Meal</Th>
                    <Th>Extra baggage</Th>
                  </Tr>
                </THead>
                <TBody>
                  {rows.map((r, i) => (
                    <Tr key={`${r.bookingId}-${r.leg}-${i}`}>
                      <Td>
                        <p className="font-medium">{r.flightNumber}</p>
                        <p className="text-xs text-muted">
                          {formatFlightDateTime(r.departureAt)}
                          {r.leg === "return" ? " · return leg" : ""}
                        </p>
                      </Td>
                      <Td>
                        <p className="font-medium">{r.passengerName}</p>
                        <p className="text-xs text-muted">
                          {r.passengerType}
                          {r.dateOfBirth ? ` · born ${r.dateOfBirth}` : ""}
                        </p>
                        {r.specialAssistance ? (
                          <p className="mt-1 text-xs text-foreground">Assistance: {r.specialAssistance}</p>
                        ) : null}
                      </Td>
                      <Td>
                        <p className="font-medium">{r.passengerRef}</p>
                        <p className="text-xs text-muted">{r.ticketNumber}</p>
                        <span className="mt-1 inline-block">
                          <Badge tone={r.bookingStatus === "confirmed" ? "success" : "info"}>
                            {r.bookingStatus === "confirmed" ? "Confirmed" : "Awaiting payment"}
                          </Badge>
                        </span>
                      </Td>
                      <Td muted>
                        {r.passportNumber || "—"}
                        {r.nationality ? <p className="text-xs">{r.nationality}</p> : null}
                      </Td>
                      <Td muted>
                        {r.phone || r.email ? (
                          <>
                            {r.phone ? <p>{r.phone}</p> : null}
                            {r.email ? <p className="break-all text-xs">{r.email}</p> : null}
                          </>
                        ) : (
                          "—"
                        )}
                      </Td>
                      <Td muted>{r.seat || "—"}</Td>
                      <Td muted>{r.meal || "—"}</Td>
                      <Td muted>{r.extraBaggage || "—"}</Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            </TableWrap>
          )}
        </>
      )}
    </div>
  );
}
