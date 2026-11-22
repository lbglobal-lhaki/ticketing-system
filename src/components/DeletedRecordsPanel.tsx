"use client";

import { trackBusy, useBusyWhile } from "@/components/loading/busyStore";
import { useMemo, useState, useTransition } from "react";
import {
  purgeFlightAction,
  restoreDeletedFlightAction,
} from "@/lib/actions/admin";
import {
  loadDeletedRecordSnapshotAction,
  purgeDeletedRecordAction,
} from "@/lib/actions/deletedRecords";
import {
  BulkSelectBar,
  SelectAllCheckbox,
  useBulkSelection,
} from "@/components/BulkSelectBar";
import { SubmitButton } from "@/components/SubmitButton";
import { ListFilterBar, NoMatches } from "@/components/admin/ListFilterBar";

export type DeletedEntityType = "flight" | "booking" | "invoice" | "cargo";

export type AdminDeletedRecordRow = {
  id: string;
  entityType: DeletedEntityType;
  entityId: string;
  label: string;
  summary: string;
  deletedAt: string;
  deletedBy: string;
  snapshot: unknown;
};

type MiniTab = "all" | DeletedEntityType;

const MINI_TABS: { id: MiniTab; label: string }[] = [
  { id: "all", label: "All" },
  { id: "flight", label: "Flights" },
  { id: "booking", label: "Bookings" },
  { id: "invoice", label: "Invoices" },
  { id: "cargo", label: "Cargo" },
];

const ENTITY_LABEL: Record<DeletedEntityType, string> = {
  flight: "Flight",
  booking: "Booking",
  invoice: "Invoice",
  cargo: "Cargo",
};

const ENTITY_BADGE_CLASS: Record<DeletedEntityType, string> = {
  flight: "bg-sky-100 text-sky-800",
  booking: "bg-violet-100 text-violet-800",
  invoice: "bg-amber-100 text-amber-800",
  cargo: "bg-emerald-100 text-emerald-800",
};

function fmt(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-AU", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export type AdminDeletedFlightRow = {
  id: string;
  label: string;
  route: string;
  departureAt: string;
  deletedAt: string;
  /** Whether it was live (customer-visible) when deleted — Restore puts it back that way. */
  wasLive: boolean;
  bookingCount: number;
  cargoCount: number;
};

function purgeWarning(flights: AdminDeletedFlightRow[]) {
  const bookings = flights.reduce((s, f) => s + f.bookingCount, 0);
  const cargo = flights.reduce((s, f) => s + f.cargoCount, 0);
  const subject =
    flights.length === 1
      ? `${flights[0]!.label} (${flights[0]!.route})`
      : `${flights.length} flights`;
  const lines = [`Permanently delete ${subject}? This cannot be undone.`];
  if (bookings > 0) {
    lines.push(
      `${bookings} booking${bookings === 1 ? "" : "s"} on ${flights.length === 1 ? "this flight" : "these flights"} and ${bookings === 1 ? "its invoice" : "their invoices"} will be deleted too (a read-only copy is kept in the log below).`,
    );
  }
  if (cargo > 0) {
    lines.push(
      `${cargo} cargo booking${cargo === 1 ? "" : "s"} will be kept but no longer linked to a flight.`,
    );
  }
  return { message: lines.join("\n\n"), bookings };
}

/** Asks once, and a second time when bookings would be erased with the flight(s). */
function confirmPurge(flights: AdminDeletedFlightRow[]) {
  const { message, bookings } = purgeWarning(flights);
  if (!confirm(message)) return false;
  if (bookings === 0) return true;
  return confirm(
    `Last check: delete ${bookings} booking${bookings === 1 ? "" : "s"} and ${bookings === 1 ? "its invoice" : "their invoices"} along with the flight${flights.length === 1 ? "" : "s"}?`,
  );
}

function DeletedFlightsSection({ flights }: { flights: AdminDeletedFlightRow[] }) {
  const [pending, startTransition] = useTransition();
  useBusyWhile(pending, "Updating deleted records…");
  const ids = useMemo(() => flights.map((f) => f.id), [flights]);
  const bulk = useBulkSelection(ids);
  const selectedFlights = flights.filter((f) => bulk.selected.has(f.id));

  function submit(action: (fd: FormData) => Promise<void>, rows: string[]) {
    const fd = new FormData();
    for (const id of rows) fd.append("id", id);
    startTransition(() => {
      void trackBusy(action(fd), "Updating deleted flights…");
    });
  }

  function onBulkRestore() {
    if (selectedFlights.length === 0) return;
    if (
      !confirm(
        `Restore ${selectedFlights.length} flight${selectedFlights.length === 1 ? "" : "s"}? ${selectedFlights.length === 1 ? "It goes" : "They go"} back to the Flights tab, live or hidden as before.`,
      )
    ) {
      return;
    }
    submit(restoreDeletedFlightAction, [...bulk.selected]);
  }

  function onBulkPurge() {
    if (selectedFlights.length === 0 || !confirmPurge(selectedFlights)) return;
    submit(purgeFlightAction, [...bulk.selected]);
  }

  return (
    <div className="space-y-3">
      <div>
        <h2 className="font-[family-name:var(--font-syne)] text-lg font-semibold tracking-tight">
          Deleted flights
          <span className="ml-2 text-sm font-medium text-muted">{flights.length}</span>
        </h2>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          Hidden from customers, with their bookings and invoices untouched.
          Restore puts a flight back in the Flights tab; Delete permanently
          erases it for good.
        </p>
      </div>

      {flights.length === 0 ? (
        <div className="border border-dashed border-line bg-surface/70 px-6 py-8 text-center text-sm text-muted">
          No deleted flights.
        </div>
      ) : (
        <>
          <BulkSelectBar
            count={bulk.selected.size}
            itemLabel="flight"
            pending={pending}
            deleteLabel="Delete permanently"
            onDelete={onBulkPurge}
            onClear={bulk.clear}
            extraActions={
              <button
                type="button"
                onClick={onBulkRestore}
                disabled={pending}
                className="border border-accent/40 bg-white px-3 py-1.5 font-semibold text-accent-deep transition hover:border-accent disabled:opacity-60"
              >
                Restore selected
              </button>
            }
          />
          <label className="flex items-center gap-2 text-xs font-medium uppercase tracking-[0.14em] text-muted">
            <SelectAllCheckbox
              allSelected={bulk.allSelected}
              someSelected={bulk.someSelected}
              onToggle={bulk.toggleAll}
            />
            Select all ({flights.length})
          </label>
          <ul className="divide-y divide-line border-y border-line bg-surface/60">
            {flights.map((flight) => (
              <li key={flight.id} className="px-4 py-4 sm:px-5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="flex min-w-0 items-start gap-3">
                    <input
                      type="checkbox"
                      aria-label={`Select ${flight.label}`}
                      checked={bulk.selected.has(flight.id)}
                      onChange={() => bulk.toggle(flight.id)}
                      className="mt-1.5 size-4 shrink-0 accent-accent-deep"
                    />
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span
                          className={`px-2 py-0.5 text-xs font-semibold uppercase tracking-[0.08em] ${ENTITY_BADGE_CLASS.flight}`}
                        >
                          Flight
                        </span>
                        <p className="font-[family-name:var(--font-syne)] text-base font-semibold tracking-tight">
                          {flight.label}
                        </p>
                      </div>
                      <p className="text-sm text-muted">
                        {flight.route} · departs {fmt(flight.departureAt)}
                      </p>
                      <p className="text-sm text-muted">
                        {flight.bookingCount} booking
                        {flight.bookingCount === 1 ? "" : "s"}
                        {flight.cargoCount
                          ? ` · ${flight.cargoCount} cargo booking${flight.cargoCount === 1 ? "" : "s"}`
                          : ""}{" "}
                        · was {flight.wasLive ? "live" : "hidden"} before deletion
                      </p>
                      <p className="text-xs text-muted">
                        Deleted {fmt(flight.deletedAt)}
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-2 self-start">
                    <form action={restoreDeletedFlightAction}>
                      <input type="hidden" name="id" value={flight.id} />
                      <SubmitButton
                        pendingLabel="Restoring…"
                        onClick={(e) => {
                          if (
                            !confirm(
                              `Restore ${flight.label} (${flight.route})? It goes back to the Flights tab as ${flight.wasLive ? "live — customers can book it again" : "hidden"}.`,
                            )
                          ) {
                            e.preventDefault();
                          }
                        }}
                        className="tap-target rounded-control border border-accent/40 px-3 text-xs font-semibold text-accent-deep transition hover:border-accent disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        Restore
                      </SubmitButton>
                    </form>
                    <form action={purgeFlightAction}>
                      <input type="hidden" name="id" value={flight.id} />
                      <SubmitButton
                        pendingLabel="Deleting…"
                        onClick={(e) => {
                          if (!confirmPurge([flight])) e.preventDefault();
                        }}
                        className="tap-target rounded-control border border-line px-3 text-xs font-medium text-muted/70 transition hover:border-accent-red/40 hover:text-accent-red disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        Delete permanently
                      </SubmitButton>
                    </form>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export function DeletedRecordsPanel({
  deletedFlights,
  records,
}: {
  deletedFlights: AdminDeletedFlightRow[];
  records: AdminDeletedRecordRow[];
}) {
  const [miniTab, setMiniTab] = useState<MiniTab>("all");
  const [query, setQuery] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [snapshots, setSnapshots] = useState<Record<string, unknown>>({});
  const [snapshotError, setSnapshotError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  useBusyWhile(pending, "Updating deleted records…");
  const [snapshotPending, startSnapshotTransition] = useTransition();

  function toggleDetails(id: string) {
    if (expandedId === id) {
      setExpandedId(null);
      setSnapshotError(null);
      return;
    }
    setExpandedId(id);
    setSnapshotError(null);
    if (snapshots[id] !== undefined) return;
    startSnapshotTransition(async () => {
      const result = await loadDeletedRecordSnapshotAction(id);
      if (!result.ok) {
        setSnapshotError(result.error);
        return;
      }
      setSnapshots((prev) => ({ ...prev, [id]: result.snapshot }));
    });
  }

  const counts = useMemo(() => {
    const c: Record<MiniTab, number> = {
      all: records.length,
      flight: 0,
      booking: 0,
      invoice: 0,
      cargo: 0,
    };
    for (const r of records) c[r.entityType]++;
    return c;
  }, [records]);

  const visible = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return records.filter((r) => {
      if (miniTab !== "all" && r.entityType !== miniTab) return false;
      if (tokens.length === 0) return true;
      const hay =
        `${r.label} ${r.summary} ${r.deletedBy} ${ENTITY_LABEL[r.entityType]}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }, [records, miniTab, query]);

  const visibleIds = useMemo(() => visible.map((r) => r.id), [visible]);
  const bulk = useBulkSelection(visibleIds);

  function onBulkPurge() {
    const ids = [...bulk.selected];
    if (ids.length === 0) return;
    if (
      !confirm(
        `Permanently purge ${ids.length} entr${ids.length === 1 ? "y" : "ies"} from the Deleted log? This frees up database storage and cannot be undone — the audit trail for these will be gone for good.`,
      )
    ) {
      return;
    }
    const fd = new FormData();
    for (const id of ids) fd.append("id", id);
    startTransition(() => {
      void trackBusy(purgeDeletedRecordAction(fd), "Deleting permanently…");
    });
  }

  return (
    <section className="space-y-6">
      <DeletedFlightsSection flights={deletedFlights} />

      <div className="border-t border-line pt-6">
        <h2 className="font-[family-name:var(--font-syne)] text-lg font-semibold tracking-tight">
          Deletion log
        </h2>
        <p className="mt-1 max-w-2xl text-sm text-muted">
          Bookings, invoices and cargo enquiries deleted from the dashboard —
          and anything erased with a permanently deleted flight — are logged
          here with a read-only snapshot. Use &ldquo;Delete forever&rdquo; to
          purge an entry from this log too; that frees up database storage
          and can&apos;t be undone.
        </p>
      </div>

      <BulkSelectBar
        count={bulk.selected.size}
        itemLabel="entry"
        itemLabelPlural="entries"
        pending={pending}
        onDelete={onBulkPurge}
        onClear={bulk.clear}
      />

      <nav className="flex flex-wrap gap-1 border-b border-line">
        {MINI_TABS.map((item) => {
          const active = miniTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setMiniTab(item.id)}
              className={`relative px-3.5 py-2.5 text-sm font-medium transition ${
                active ? "text-foreground" : "text-muted hover:text-foreground"
              }`}
            >
              {item.label}
              <span className="ml-1.5 text-xs text-muted">
                {counts[item.id]}
              </span>
              {active && (
                <span className="absolute inset-x-2 bottom-0 h-0.5 bg-accent" />
              )}
            </button>
          );
        })}
      </nav>

      <ListFilterBar
        query={query}
        onQueryChange={setQuery}
        placeholder="Search ref, description, who deleted it…"
        resultCount={visible.length}
        totalCount={counts[miniTab]}
        itemLabel="entry"
        itemLabelPlural="entries"
      />

      {visible.length === 0 ? (
        query.trim() ? (
          <NoMatches
            label="No deleted entries match that search."
            onReset={() => setQuery("")}
          />
        ) : (
          <div className="border border-dashed border-line bg-surface/70 px-6 py-14 text-center text-sm text-muted">
            {miniTab === "all"
              ? "Nothing has been deleted yet."
              : `No deleted ${ENTITY_LABEL[miniTab as DeletedEntityType].toLowerCase()}s yet.`}
          </div>
        )
      ) : (
        <>
          <label className="flex items-center gap-2 text-xs font-medium uppercase tracking-[0.14em] text-muted">
            <SelectAllCheckbox
              allSelected={bulk.allSelected}
              someSelected={bulk.someSelected}
              onToggle={bulk.toggleAll}
            />
            Select all ({visible.length})
          </label>
          <ul className="divide-y divide-line border-y border-line bg-surface/60">
            {visible.map((record) => {
              const expanded = expandedId === record.id;
              return (
                <li key={record.id} className="px-4 py-4 sm:px-5">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                    <div className="flex min-w-0 items-start gap-3">
                      <input
                        type="checkbox"
                        aria-label={`Select ${record.label}`}
                        checked={bulk.selected.has(record.id)}
                        onChange={() => bulk.toggle(record.id)}
                        className="mt-1.5 size-4 shrink-0 accent-accent-deep"
                      />
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span
                            className={`px-2 py-0.5 text-xs font-semibold uppercase tracking-[0.08em] ${ENTITY_BADGE_CLASS[record.entityType]}`}
                          >
                            {ENTITY_LABEL[record.entityType]}
                          </span>
                          <p className="font-[family-name:var(--font-syne)] text-base font-semibold tracking-tight">
                            {record.label}
                          </p>
                        </div>
                        {record.summary && (
                          <p className="text-sm text-muted">{record.summary}</p>
                        )}
                        <p className="text-xs text-muted">
                          Deleted {fmt(record.deletedAt)} · by {record.deletedBy}
                        </p>
                      </div>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-2 self-start">
                      <button
                        type="button"
                        onClick={() => toggleDetails(record.id)}
                        className="tap-target rounded-control border border-line px-3 text-xs font-medium text-muted transition hover:border-accent hover:text-foreground"
                      >
                        {expanded ? "Hide details" : "View details"}
                      </button>
                      <form action={purgeDeletedRecordAction}>
                        <input type="hidden" name="id" value={record.id} />
                        <SubmitButton
                          pendingLabel="Purging…"
                          onClick={(e) => {
                            if (
                              !confirm(
                                `Permanently purge this ${ENTITY_LABEL[record.entityType].toLowerCase()} entry (${record.label}) from the Deleted log? This frees up database storage and cannot be undone.`,
                              )
                            ) {
                              e.preventDefault();
                            }
                          }}
                          className="tap-target rounded-control border border-line px-3 text-xs font-medium text-muted/70 transition hover:border-accent-red/40 hover:text-accent-red disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          Delete forever
                        </SubmitButton>
                      </form>
                    </div>
                  </div>

                  {expanded && (
                    <pre className="mt-3 max-h-80 overflow-auto border border-line bg-white p-3 text-xs leading-relaxed text-foreground/80">
                      {snapshotPending && snapshots[record.id] === undefined
                        ? "Loading snapshot…"
                        : snapshotError && snapshots[record.id] === undefined
                          ? snapshotError
                          : JSON.stringify(
                              snapshots[record.id] ?? record.snapshot ?? {},
                              null,
                              2,
                            )}
                    </pre>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
