"use client";

import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/Badge";
import { EmptyState } from "@/components/ui/Feedback";
import { cn } from "@/components/ui/cn";
import { Table, TableWrap, TBody, Td, Th, THead, Tr } from "@/components/ui/Table";
import {
  ALL_SECTORS,
  currentMonthKey,
  loadFactorPct,
  monthLabel,
  type ManifestOverview,
  type ManifestOverviewCell,
} from "@/lib/booking/passengerManifest.shared";

type Range = "all" | "upcoming" | "past";

const RANGES: Array<{ value: Range; label: string }> = [
  { value: "all", label: "All months" },
  { value: "upcoming", label: "This month onwards" },
  { value: "past", label: "Past months" },
];

export function LoadBar({ pct, className }: { pct: number; className?: string }) {
  return (
    <span
      aria-hidden
      className={cn("block h-1.5 w-full overflow-hidden rounded-full bg-line", className)}
    >
      <span
        className="block h-full rounded-full [background-image:var(--grad-card-accent)]"
        style={{ width: `${pct}%` }}
      />
    </span>
  );
}

function CellButton({
  cell,
  onOpen,
  label,
}: {
  cell: { flights: number; passengers: number; seated: number; capacity: number; awaiting?: number };
  onOpen: () => void;
  label: string;
}) {
  const pct = loadFactorPct(cell.seated, cell.capacity);
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={label}
      className="group block w-full min-w-36 rounded-control border border-transparent p-2 text-left transition hover:border-accent/40 hover:bg-accent/5 focus-visible:outline-2 focus-visible:outline-offset-2"
    >
      <span className="flex items-baseline justify-between gap-2">
        <span className="text-base font-semibold tabular-nums text-foreground">
          {cell.passengers}
          <span className="ml-1 text-xs font-normal text-muted">pax</span>
        </span>
        <span className="text-xs tabular-nums text-muted">{pct}% full</span>
      </span>
      <LoadBar pct={pct} className="mt-1.5" />
      <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
        <span>
          {cell.flights} flight{cell.flights === 1 ? "" : "s"} · {cell.seated}/{cell.capacity} seats
        </span>
        {cell.awaiting ? <Badge tone="warning">{cell.awaiting} unpaid</Badge> : null}
      </span>
      <span className="mt-1 block text-xs font-medium text-accent opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100">
        Open list →
      </span>
    </button>
  );
}

/**
 * "All lists": every month × sector at a glance. Each cell opens that list;
 * the month total opens the month across all sectors.
 */
export function PassengerListOverview({
  overview,
  onOpen,
}: {
  overview: ManifestOverview;
  onOpen: (month: string, sector: string) => void;
}) {
  const [range, setRange] = useState<Range>("all");
  const thisMonth = currentMonthKey();

  const months = useMemo(
    () =>
      overview.months.filter((m) =>
        range === "upcoming" ? m.month >= thisMonth : range === "past" ? m.month < thisMonth : true,
      ),
    [overview.months, range, thisMonth],
  );

  const totals = useMemo(
    () =>
      months.reduce(
        (t, m) => ({
          passengers: t.passengers + m.passengers,
          flights: t.flights + m.flights,
          seated: t.seated + m.seated,
          capacity: t.capacity + m.capacity,
        }),
        { passengers: 0, flights: 0, seated: 0, capacity: 0 },
      ),
    [months],
  );

  if (overview.months.length === 0) {
    return (
      <EmptyState
        title="No flights yet"
        hint="Passenger lists appear here as soon as a flight is added in the Flights tab."
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="group"
          aria-label="Which months to show"
          className="inline-flex flex-wrap gap-1 rounded-full border border-line bg-white p-1"
        >
          {RANGES.map((r) => (
            <button
              key={r.value}
              type="button"
              aria-pressed={range === r.value}
              onClick={() => setRange(r.value)}
              className={cn(
                "rounded-full px-3.5 py-1.5 text-sm font-medium transition",
                range === r.value ? "bg-accent-deep text-white" : "text-muted hover:text-foreground",
              )}
            >
              {r.label}
            </button>
          ))}
        </div>
        <p className="text-sm text-muted" aria-live="polite">
          <span className="font-semibold text-foreground tabular-nums">{totals.passengers}</span> passengers on{" "}
          <span className="font-semibold text-foreground tabular-nums">{totals.flights}</span> flights ·{" "}
          {loadFactorPct(totals.seated, totals.capacity)}% of seats sold
        </p>
      </div>

      {months.length === 0 ? (
        <EmptyState
          title={range === "upcoming" ? "No flights from this month onwards" : "No past flights"}
          hint="Choose “All months” to see every list."
        />
      ) : (
        <TableWrap>
          <Table className="min-w-[720px]">
            <caption className="sr-only">
              Passenger lists by month and sector. Choose a cell to open that list.
            </caption>
            <THead>
              <Tr>
                <Th>Month</Th>
                {overview.sectors.map((s) => (
                  <Th key={s.key}>
                    {s.origin} → {s.destination}
                  </Th>
                ))}
                <Th>All sectors</Th>
              </Tr>
            </THead>
            <TBody>
              {months.map((m) => {
                const byKey = new Map<string, ManifestOverviewCell>(m.cells.map((c) => [c.sector.key, c]));
                const isCurrent = m.month === thisMonth;
                return (
                  <Tr key={m.month} className={isCurrent ? "bg-accent/5" : undefined}>
                    <Td className="whitespace-nowrap">
                      <p className="font-semibold">{monthLabel(m.month)}</p>
                      {isCurrent ? (
                        <span className="mt-1 inline-block">
                          <Badge tone="info">This month</Badge>
                        </span>
                      ) : m.month < thisMonth ? (
                        <p className="text-xs text-muted">Flown</p>
                      ) : (
                        <p className="text-xs text-muted">Upcoming</p>
                      )}
                    </Td>
                    {overview.sectors.map((s) => {
                      const cell = byKey.get(s.key);
                      return (
                        <Td key={s.key} className="px-2 py-2">
                          {cell ? (
                            <CellButton
                              cell={cell}
                              onOpen={() => onOpen(m.month, s.key)}
                              label={`Open ${s.origin} to ${s.destination}, ${monthLabel(m.month)}: ${cell.passengers} passengers`}
                            />
                          ) : (
                            <span className="block px-2 text-xs text-muted">No flights</span>
                          )}
                        </Td>
                      );
                    })}
                    <Td className="bg-background/60 px-2 py-2">
                      <CellButton
                        cell={m}
                        onOpen={() => onOpen(m.month, ALL_SECTORS)}
                        label={`Open every sector, ${monthLabel(m.month)}: ${m.passengers} passengers`}
                      />
                    </Td>
                  </Tr>
                );
              })}
            </TBody>
          </Table>
        </TableWrap>
      )}
    </div>
  );
}
