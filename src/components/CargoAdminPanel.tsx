"use client";

import { trackBusy, useBusyWhile } from "@/components/loading/busyStore";
import { useMemo, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  cancelCargoBookingAction,
  createCargoSubmissionAction,
  deleteCargoSubmissionAction,
  reopenCargoBookingAction,
  setCargoPaidAction,
  updateCargoSubmissionAction,
} from "@/lib/actions/cargo";
import {
  retryCargoNotificationsAction,
  sendCargoConfirmationEmailsAction,
  sendCargoInvoiceEmailsAction,
} from "@/lib/actions/cargoEmail";
import {
  bookingStatusLabel,
  paymentStatusLabel,
  notificationStatusLabel,
} from "@/lib/cargo/lifecycle";
import { CargoEmailNotices } from "@/components/CargoEmailNotices";
import { formatCargoAnswer } from "@/lib/cargo/submit";
import {
  BulkSelectBar,
  SelectAllCheckbox,
  useBulkSelection,
} from "@/components/BulkSelectBar";
import { SubmitButton } from "@/components/SubmitButton";
import { Spinner } from "@/components/Spinner";
import { ListFilterBar, NoMatches } from "@/components/admin/ListFilterBar";
import { SegmentedField } from "@/components/admin/SegmentedField";
import { FieldError, labeledControlClass } from "@/components/forms/FieldError";
import { CargoTypesAdmin } from "@/components/CargoTypesAdmin";
import type { CargoWeightOptionRow } from "@/lib/cargo/weightOptions";
import type { TicketTypeChoice } from "@/lib/fares/baggageAllowance";
import { formatAud, formatDualCargoPrice } from "@/lib/pricing";
import { useStickyAction } from "@/components/forms/useStickyAction";

export type AdminCargoRow = {
  id: string;
  parcelNumber: string;
  status: "new" | "reviewed" | "closed";
  bookingStatus: "pending_payment" | "confirmed" | "cancelled";
  paymentStatus: "unpaid" | "partially_paid" | "paid" | "refunded";
  paid: boolean;
  paidAt: string | null;
  submitterName: string | null;
  email: string | null;
  phone: string | null;
  answers: Record<string, string | number | boolean | string[]>;
  /** Chargeable weight held against the flight's payload. */
  weightKg: number;
  pieces: number;
  quotedCents: number;
  quotedBtnCents: number;
  freightCents: number;
  gstCents: number;
  paidAmountCents: number;
  paymentMethod: string;
  paymentReference: string;
  paidVerifiedBy: string;
  acknowledgementStatus: string | null;
  acknowledgementError: string | null;
  confirmationStatus: string | null;
  confirmationError: string | null;
  productName: string;
  /** Departure this cargo is booked onto, when it came from the website. */
  flightLabel: string | null;
  notes: string | null;
  googleResponseId: string | null;
  submittedAt: string | null;
  createdAt: string;
};

type AnswerPair = { key: string; value: string };
type Mode = "closed" | "view" | "edit" | "create" | "emails";
type CargoSection = "bookings" | "documents";
type CargoDocTab = "customs" | "declaration" | "invoice" | "confirmation";

function cargoDocUrl(
  id: string,
  tab: CargoDocTab,
  opts?: { preview?: number; download?: boolean },
) {
  const base =
    tab === "customs"
      ? `/documents/cargo/${id}/declaration`
      : tab === "invoice"
      ? `/documents/cargo/${id}/invoice`
      : tab === "confirmation"
        ? `/documents/cargo/${id}/confirmation`
        : `/documents/cargo/${id}`;
  const q = new URLSearchParams();
  if (opts?.preview) q.set("preview", String(opts.preview));
  if (opts?.download) q.set("download", "1");
  const qs = q.toString();
  return qs ? `${base}?${qs}` : base;
}

const fieldClass =
  "w-full min-w-0 border-0 border-b border-line bg-transparent py-2 text-sm text-foreground outline-none transition focus:border-accent";

const btnClass =
  "inline-flex items-center justify-center rounded-lg border border-line bg-white px-3 py-1.5 text-sm font-medium text-foreground transition hover:border-accent hover:text-accent";

const DEFAULT_FIELDS: AnswerPair[] = [
  { key: "Cargo description", value: "" },
  { key: "Origin", value: "" },
  { key: "Destination", value: "" },
  { key: "Weight (kg)", value: "" },
  { key: "Pieces", value: "" },
];

function statusLabel(status: AdminCargoRow["status"]) {
  if (status === "new") return "New";
  if (status === "reviewed") return "Reviewed";
  return "Closed";
}

function statusClass(status: AdminCargoRow["status"]) {
  if (status === "new") return "bg-amber-50 text-amber-900 border-amber-200";
  if (status === "reviewed") return "bg-sky-50 text-sky-900 border-sky-200";
  return "bg-slate-100 text-slate-700 border-slate-200";
}

function bookingClass(status: AdminCargoRow["bookingStatus"]) {
  if (status === "confirmed") {
    return "border-emerald-200 bg-emerald-50 text-emerald-900";
  }
  if (status === "cancelled") {
    return "border-red-200 bg-red-50 text-red-800";
  }
  return "border-amber-200 bg-amber-50 text-amber-900";
}

function paymentClass(status: AdminCargoRow["paymentStatus"]) {
  if (status === "paid") {
    return "border-emerald-200 bg-emerald-50 text-emerald-900";
  }
  if (status === "partially_paid") {
    return "border-amber-200 bg-amber-50 text-amber-900";
  }
  if (status === "refunded") {
    return "border-slate-200 bg-slate-100 text-slate-700";
  }
  return "border-amber-200 bg-amber-50 text-amber-900";
}

type CargoFilter =
  | "all"
  | "pending_payment"
  | "confirmed"
  | "cancelled"
  | "email_failed";

function answersToPairs(answers: AdminCargoRow["answers"]): AnswerPair[] {
  const pairs = Object.entries(answers).map(([key, value]) => ({
    key: key.replace(/\s+/g, " ").trim(),
    value: formatCargoAnswer(value) === "—" ? "" : formatCargoAnswer(value),
  }));
  return pairs.length > 0 ? pairs : [{ key: "", value: "" }];
}

function AnswerFieldsEditor({
  pairs,
  onChange,
}: {
  pairs: AnswerPair[];
  onChange: (next: AnswerPair[]) => void;
}) {
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs font-medium uppercase tracking-[0.14em] text-muted">
          Form fields
        </p>
        <button
          type="button"
          onClick={() => onChange([...pairs, { key: "", value: "" }])}
          className="text-xs font-medium text-accent underline-offset-2 hover:underline"
        >
          + Add field
        </button>
      </div>
      {pairs.map((pair, index) => (
        <div
          key={`pair-${index}`}
          className="grid gap-2 sm:grid-cols-[1fr_1.4fr_auto]"
        >
          <input
            name="answerKey"
            value={pair.key}
            onChange={(e) => {
              const next = [...pairs];
              next[index] = { ...next[index], key: e.target.value };
              onChange(next);
            }}
            placeholder="Question"
            className={fieldClass}
            required={index === 0}
          />
          <textarea
            name="answerValue"
            value={pair.value}
            onChange={(e) => {
              const next = [...pairs];
              next[index] = { ...next[index], value: e.target.value };
              onChange(next);
            }}
            placeholder="Answer"
            rows={2}
            className={`${fieldClass} resize-y`}
          />
          <button
            type="button"
            onClick={() => {
              if (
                (pair.key.trim() || pair.value.trim()) &&
                !confirm(
                  `Remove the "${pair.key.trim() || "untitled"}" answer? This takes effect when you save.`,
                )
              ) {
                return;
              }
              onChange(pairs.filter((_, i) => i !== index));
            }}
            className="text-xs text-muted hover:text-red-700"
            disabled={pairs.length <= 1}
          >
            Remove
          </button>
        </div>
      ))}
    </div>
  );
}

export function CargoAdminPanel({
  submissions,
  weightOptions,
  ticketTypes,
  canEditCatalogue = true,
}: {
  submissions: AdminCargoRow[];
  weightOptions: CargoWeightOptionRow[];
  ticketTypes: TicketTypeChoice[];
  canEditCatalogue?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const section: CargoSection =
    searchParams.get("section") === "documents" ? "documents" : "bookings";

  const [pending, startTransition] = useTransition();
  useBusyWhile(pending, "Updating cargo…");
  const [mode, setMode] = useState<Mode>("closed");
  const [activeId, setActiveId] = useState<string | null>(null);
  const [filter, setFilter] = useState<CargoFilter>("all");
  const [pairs, setPairs] = useState<AnswerPair[]>(DEFAULT_FIELDS);
  const [localError, setLocalError] = useState<string | null>(null);
  const [docTab, setDocTab] = useState<CargoDocTab>("customs");
  const [previewBust, setPreviewBust] = useState(0);
  // Which row + action is in flight (e.g. "abc123:delete") — lets a specific
  // row's button show its own spinner instead of every row dimming the same way.
  const [pendingKey, setPendingKey] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const createSticky = useStickyAction(createCargoSubmissionAction);
  const updateSticky = useStickyAction(updateCargoSubmissionAction);
  const cargoSticky = mode === "create" ? createSticky : updateSticky;

  const filtered = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return submissions.filter((s) => {
      if (filter === "email_failed") {
        if (
          s.acknowledgementStatus !== "failed" &&
          s.confirmationStatus !== "failed"
        ) {
          return false;
        }
      } else if (filter !== "all" && s.bookingStatus !== filter) {
        return false;
      }
      if (tokens.length === 0) return true;
      // Answers are free-form Google Form fields, so search their values too —
      // that's where the route, weight, and description actually live.
      const hay = [
        s.parcelNumber,
        s.submitterName ?? "",
        s.email ?? "",
        s.phone ?? "",
        s.notes ?? "",
        s.productName,
        ...Object.entries(s.answers).map(
          ([key, value]) => `${key} ${formatCargoAnswer(value)}`,
        ),
      ]
        .join(" ")
        .toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }, [filter, query, submissions]);

  const filteredIds = useMemo(() => filtered.map((s) => s.id), [filtered]);
  const bulk = useBulkSelection(filteredIds);

  const active = useMemo(
    () => submissions.find((s) => s.id === activeId) ?? null,
    [activeId, submissions],
  );

  function openCreate() {
    setLocalError(null);
    setActiveId(null);
    setMode("create");
    setPairs(DEFAULT_FIELDS.map((p) => ({ ...p })));
  }

  function openView(id: string) {
    setLocalError(null);
    setActiveId(id);
    setMode("view");
  }

  function openEdit(row: AdminCargoRow) {
    setLocalError(null);
    setActiveId(row.id);
    setMode("edit");
    setPairs(answersToPairs(row.answers));
  }

  function openEmails(id: string) {
    setLocalError(null);
    setActiveId(id);
    setMode("emails");
  }

  function closeModal() {
    setMode("closed");
    setLocalError(null);
  }

  function setSection(next: CargoSection) {
    const params = new URLSearchParams(searchParams.toString());
    params.set("tab", "cargo");
    if (next === "documents") params.set("section", "documents");
    else params.delete("section");
    params.delete("saved");
    params.delete("error");
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  }

  function openDocuments(id: string, tab: CargoDocTab = "customs") {
    setLocalError(null);
    setActiveId(id);
    setDocTab(tab);
    setPreviewBust(Date.now());
    setMode("closed");
    setSection("documents");
  }

  function handleDelete(id: string) {
    if (!confirm("Delete this cargo enquiry permanently?")) return;
    setLocalError(null);
    setPendingKey(`${id}:delete`);
    const fd = new FormData();
    fd.set("id", id);
    startTransition(() => {
      // Server action redirects back to /admin?tab=cargo on success.
      void trackBusy(deleteCargoSubmissionAction(fd), "Deleting cargo bookings…");
    });
  }

  function handleSetPaid(id: string, paid: boolean, extra?: FormData) {
    if (
      paid &&
      !extra &&
      !confirm(
        "Verify that the full invoice amount has been received? This will confirm the booking and email the official confirmation.",
      )
    ) {
      return;
    }
    setLocalError(null);
    setPendingKey(`${id}:paid`);
    const fd = extra ?? new FormData();
    fd.set("id", id);
    fd.set("paid", paid ? "true" : "false");
    startTransition(() => {
      void trackBusy(setCargoPaidAction(fd), "Updating payment…");
    });
  }

  function handleCancel(id: string) {
    if (!confirm("Cancel this cargo booking? It cannot be confirmed until it is reopened.")) {
      return;
    }
    setLocalError(null);
    setPendingKey(`${id}:cancel`);
    const fd = new FormData();
    fd.set("id", id);
    startTransition(() => {
      void trackBusy(cancelCargoBookingAction(fd), "Cancelling cargo booking…");
    });
  }

  function handleReopen(id: string) {
    setLocalError(null);
    setPendingKey(`${id}:reopen`);
    const fd = new FormData();
    fd.set("id", id);
    startTransition(() => {
      void trackBusy(reopenCargoBookingAction(fd), "Reopening cargo booking…");
    });
  }

  function handleBulkDelete() {
    const ids = [...bulk.selected];
    if (ids.length === 0) return;
    if (
      !confirm(
        `Delete ${ids.length} cargo ${ids.length === 1 ? "enquiry" : "enquiries"} permanently?`,
      )
    ) {
      return;
    }
    setLocalError(null);
    const fd = new FormData();
    for (const id of ids) fd.append("id", id);
    startTransition(() => {
      void trackBusy(deleteCargoSubmissionAction(fd), "Deleting cargo bookings…");
    });
  }

  const selectedDoc =
    submissions.find((s) => s.id === activeId) ?? submissions[0] ?? null;

  return (
    <section className="space-y-8">
      <div className="inline-flex rounded-full border border-line bg-white p-1 text-sm font-medium">
        <button
          type="button"
          onClick={() => setSection("bookings")}
          className={`rounded-full px-4 py-1.5 transition ${
            section === "bookings"
              ? "bg-accent-deep text-white"
              : "text-muted hover:text-foreground"
          }`}
        >
          Bookings
        </button>
        <button
          type="button"
          onClick={() => {
            if (!activeId && submissions[0]) setActiveId(submissions[0].id);
            setSection("documents");
          }}
          className={`rounded-full px-4 py-1.5 transition ${
            section === "documents"
              ? "bg-accent-deep text-white"
              : "text-muted hover:text-foreground"
          }`}
        >
          Documents
        </button>
      </div>

      {section === "documents" ? (
        <CargoDocumentsWorkspace
          submissions={submissions}
          selected={selectedDoc}
          docTab={docTab}
          previewBust={previewBust}
          onSelect={(id) => {
            setActiveId(id);
            setPreviewBust(Date.now());
          }}
          onDocTab={(tab) => {
            setDocTab(tab);
            setPreviewBust(Date.now());
          }}
          onReload={() => setPreviewBust(Date.now())}
          onViewEnquiry={(id) => {
            setSection("bookings");
            openView(id);
          }}
        />
      ) : (
        <>
      {canEditCatalogue ? (
        <CargoTypesAdmin options={weightOptions} ticketTypes={ticketTypes} />
      ) : null}

      <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="max-w-2xl text-sm text-muted">
            Booking received → invoice issued → awaiting payment → payment
            verified → booking confirmed. Use Emails for sender/receiver
            notices. Official confirmation is never sent on unpaid bookings.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="btn-cta shrink-0 rounded-xl px-4 py-2.5 text-sm"
        >
          Add cargo form
        </button>
      </div>

      <ListFilterBar
        query={query}
        onQueryChange={setQuery}
        placeholder="Search parcel no., sender, email, route, description…"
        chips={[
          { value: "all", label: "All", count: submissions.length },
          {
            value: "pending_payment",
            label: "Pending payment",
            count: submissions.filter((s) => s.bookingStatus === "pending_payment")
              .length,
          },
          {
            value: "confirmed",
            label: "Confirmed",
            count: submissions.filter((s) => s.bookingStatus === "confirmed")
              .length,
          },
          {
            value: "cancelled",
            label: "Cancelled",
            count: submissions.filter((s) => s.bookingStatus === "cancelled")
              .length,
          },
          {
            value: "email_failed",
            label: "Email failed",
            count: submissions.filter(
              (s) =>
                s.acknowledgementStatus === "failed" ||
                s.confirmationStatus === "failed",
            ).length,
          },
        ]}
        activeChip={filter}
        onChipChange={(next) => setFilter(next as CargoFilter)}
        resultCount={filtered.length}
        totalCount={submissions.length}
        itemLabel="booking"
        itemLabelPlural="bookings"
      />

      {localError && (
        <p className="border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {localError}
        </p>
      )}

      <BulkSelectBar
        count={bulk.selected.size}
        itemLabel="booking"
        pending={pending}
        onDelete={handleBulkDelete}
        onClear={bulk.clear}
      />

      {submissions.length === 0 ? (
        <p className="border border-dashed border-line bg-white/60 px-4 py-8 text-center text-sm text-muted">
          No cargo bookings yet. Customers buy from the website, or add one here.
        </p>
      ) : filtered.length === 0 ? (
        <NoMatches
          label="No cargo bookings match that search."
          onReset={() => {
            setQuery("");
            setFilter("all");
          }}
        />
      ) : (
        <>
          <label className="flex items-center gap-2 text-xs font-medium uppercase tracking-[0.14em] text-muted">
            <SelectAllCheckbox
              allSelected={bulk.allSelected}
              someSelected={bulk.someSelected}
              onToggle={bulk.toggleAll}
            />
            Select all ({filtered.length})
          </label>
          <ul className="space-y-3">
          {filtered.map((row) => (
            <li
              key={row.id}
              className="border border-line bg-white px-4 py-4 shadow-sm"
            >
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="flex min-w-0 items-start gap-3">
                  <input
                    type="checkbox"
                    aria-label={`Select ${row.parcelNumber}`}
                    checked={bulk.selected.has(row.id)}
                    onChange={() => bulk.toggle(row.id)}
                    className="mt-1.5 size-4 shrink-0 accent-accent-deep"
                  />
                  <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-mono text-sm font-semibold tracking-wide text-accent-deep">
                      {row.parcelNumber}
                    </p>
                    <span
                      className={`inline-block border px-2 py-0.5 text-xs font-semibold uppercase tracking-wide ${bookingClass(row.bookingStatus)}`}
                    >
                      {bookingStatusLabel(row.bookingStatus)}
                    </span>
                    <span
                      className={`inline-block border px-2 py-0.5 text-xs font-semibold uppercase tracking-wide ${paymentClass(row.paymentStatus)}`}
                    >
                      {paymentStatusLabel(row.paymentStatus)}
                    </span>
                    {(row.acknowledgementStatus === "failed" ||
                      row.confirmationStatus === "failed") && (
                      <span className="inline-block border border-red-200 bg-red-50 px-2 py-0.5 text-xs font-semibold uppercase tracking-wide text-red-800">
                        Email failed
                      </span>
                    )}
                  </div>
                  <p className="font-semibold text-foreground">
                    {row.submitterName || row.email || "Untitled enquiry"}
                  </p>
                  <p className="text-sm text-muted">
                    {new Date(row.submittedAt || row.createdAt).toLocaleString(
                      "en-AU",
                      { dateStyle: "medium", timeStyle: "short" },
                    )}
                    {row.email ? ` · ${row.email}` : ""}
                    {row.phone ? ` · ${row.phone}` : ""}
                  </p>
                  {row.flightLabel ? (
                    <p className="text-sm font-medium text-foreground">
                      {row.flightLabel}
                      {row.productName ? ` · ${row.productName}` : ""}
                      {row.weightKg > 0 ? ` · ${row.weightKg} kg` : ""}
                      {row.pieces > 0
                        ? ` · ${row.pieces} package${row.pieces === 1 ? "" : "s"}`
                        : ""}
                    </p>
                  ) : null}
                  <p className="text-sm text-muted">
                    {Object.keys(row.answers).length} field
                    {Object.keys(row.answers).length === 1 ? "" : "s"}
                    {row.flightLabel
                      ? " · Website"
                      : row.googleResponseId
                        ? " · Google Form"
                        : " · Admin"}
                    {row.productName ? ` · ${row.productName}` : ""}
                    {row.quotedCents > 0
                      ? ` · ${formatDualCargoPrice(row.quotedCents, row.quotedBtnCents)}`
                      : ""}
                    {row.gstCents > 0 ? " incl. GST" : ""}
                    {row.paid && row.paidAt
                      ? ` · Paid ${new Date(row.paidAt).toLocaleDateString("en-AU")}`
                      : ""}
                  </p>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={btnClass}
                    onClick={() => openView(row.id)}
                  >
                    View
                  </button>
                  <button
                    type="button"
                    className={`${btnClass} border-accent/40 text-accent-deep`}
                    onClick={() => openEmails(row.id)}
                  >
                    Emails
                  </button>
                  <button
                    type="button"
                    className={btnClass}
                    onClick={() => openDocuments(row.id)}
                  >
                    Documents
                  </button>
                  <button
                    type="button"
                    className={btnClass}
                    onClick={() => openEdit(row)}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className={`${btnClass} disabled:cursor-not-allowed disabled:opacity-60`}
                    disabled={pending || row.bookingStatus === "cancelled"}
                    onClick={() => handleSetPaid(row.id, !row.paid)}
                  >
                    {pending && pendingKey === `${row.id}:paid` ? (
                      <span className="inline-flex items-center gap-1.5">
                        <Spinner className="size-3.5" />
                        Updating…
                      </span>
                    ) : row.bookingStatus === "cancelled" ? (
                      "Cancelled"
                    ) : row.paid ? (
                      "Mark unpaid"
                    ) : (
                      "Verify payment"
                    )}
                  </button>
                  <button
                    type="button"
                    className={`${btnClass} border-red-200 text-red-700 hover:border-red-400 hover:text-red-800 disabled:cursor-not-allowed disabled:opacity-60`}
                    disabled={pending}
                    onClick={() => handleDelete(row.id)}
                  >
                    {pending && pendingKey === `${row.id}:delete` ? (
                      <span className="inline-flex items-center gap-1.5">
                        <Spinner className="size-3.5" />
                        Deleting…
                      </span>
                    ) : (
                      "Delete"
                    )}
                  </button>
                </div>
              </div>
            </li>
          ))}
          </ul>
        </>
      )}
      </div>
        </>
      )}

      {mode === "emails" && active && (
        <div
          className="fixed inset-0 z-[80] flex items-end justify-center bg-black/50 p-3 sm:items-center sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cargo-email-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeModal();
          }}
        >
          <div className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-line bg-white shadow-xl">
            <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4 sm:px-6">
              <div className="min-w-0">
                <p className="text-xs font-semibold uppercase tracking-[0.16em] text-accent">
                  Cargo emails
                </p>
                <h3
                  id="cargo-email-title"
                  className="mt-1 font-[family-name:var(--font-syne)] text-xl font-semibold"
                >
                  {active.parcelNumber}
                </h3>
                <p className="mt-1 truncate text-sm text-muted">
                  {active.submitterName || active.email || "Untitled enquiry"}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                <button
                  type="button"
                  className={btnClass}
                  onClick={() => openView(active.id)}
                >
                  View enquiry
                </button>
                <button
                  type="button"
                  className={btnClass}
                  onClick={() => openDocuments(active.id)}
                >
                  Documents
                </button>
                <button
                  type="button"
                  onClick={closeModal}
                  className="text-sm text-muted hover:text-foreground"
                >
                  Close
                </button>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6">
              <CargoEmailNotices
                cargoId={active.id}
                parcelNumber={active.parcelNumber}
              />
            </div>
          </div>
        </div>
      )}

      {mode !== "closed" &&
        mode !== "emails" &&
        (mode === "create" || active) && (
        <div
          className="fixed inset-0 z-[80] flex items-end justify-center bg-black/50 p-4 sm:items-center"
          role="dialog"
          aria-modal="true"
          aria-labelledby="cargo-detail-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeModal();
          }}
        >
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-line bg-white p-5 shadow-xl sm:p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-xs font-semibold uppercase tracking-[0.16em] text-accent">
                  {mode === "create"
                    ? "New cargo form"
                    : mode === "edit"
                      ? "Edit cargo"
                      : "Cargo submission"}
                </p>
                <h3
                  id="cargo-detail-title"
                  className="mt-1 font-[family-name:var(--font-syne)] text-xl font-semibold"
                >
                  {mode === "create"
                    ? "Add enquiry"
                    : active?.parcelNumber ||
                      active?.submitterName ||
                      active?.email ||
                      "Untitled enquiry"}
                </h3>
                {mode !== "create" && active && (
                  <p className="mt-1 text-sm text-muted">
                    {active.submitterName || active.email || "Untitled enquiry"}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={closeModal}
                className="text-sm text-muted hover:text-foreground"
              >
                Close
              </button>
            </div>

            {mode === "view" && active && (
              <>
                <div className="mt-4 flex flex-wrap gap-2">
                  <button
                    type="button"
                    className="btn-cta rounded-xl px-4 py-2.5 text-sm"
                    onClick={() => openEmails(active.id)}
                  >
                    Emails
                  </button>
                  <button
                    type="button"
                    className={btnClass}
                    onClick={() => openDocuments(active.id)}
                  >
                    Documents
                  </button>
                  {active.bookingStatus === "cancelled" ? (
                    <button
                      type="button"
                      className={`${btnClass} disabled:cursor-not-allowed disabled:opacity-60`}
                      disabled={pending}
                      onClick={() => handleReopen(active.id)}
                    >
                      {pending && pendingKey === `${active.id}:reopen`
                        ? "Reopening…"
                        : "Reopen booking"}
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className={`${btnClass} disabled:cursor-not-allowed disabled:opacity-60`}
                        disabled={pending}
                        onClick={() => handleSetPaid(active.id, !active.paid)}
                      >
                        {pending && pendingKey === `${active.id}:paid` ? (
                          <span className="inline-flex items-center gap-1.5">
                            <Spinner className="size-3.5" />
                            Updating…
                          </span>
                        ) : active.paid ? (
                          "Mark unpaid"
                        ) : (
                          "Verify payment"
                        )}
                      </button>
                      <button
                        type="button"
                        className={`${btnClass} border-red-200 text-red-700 disabled:cursor-not-allowed disabled:opacity-60`}
                        disabled={pending}
                        onClick={() => handleCancel(active.id)}
                      >
                        Cancel booking
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className={btnClass}
                    onClick={() => openEdit(active)}
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    className={`${btnClass} border-red-200 text-red-700 disabled:cursor-not-allowed disabled:opacity-60`}
                    disabled={pending}
                    onClick={() => handleDelete(active.id)}
                  >
                    {pending && pendingKey === `${active.id}:delete` ? (
                      <span className="inline-flex items-center gap-1.5">
                        <Spinner className="size-3.5" />
                        Deleting…
                      </span>
                    ) : (
                      "Delete"
                    )}
                  </button>
                </div>
                <dl className="mt-5 space-y-3 border-t border-line pt-4">
                  <div className="grid gap-1 sm:grid-cols-[10rem_1fr]">
                    <dt className="text-xs font-semibold uppercase tracking-[0.1em] text-muted">
                      Parcel number
                    </dt>
                    <dd className="font-mono text-sm font-semibold tracking-wide">
                      {active.parcelNumber}
                    </dd>
                  </div>
                  <div className="grid gap-1 sm:grid-cols-[10rem_1fr]">
                    <dt className="text-xs font-semibold uppercase tracking-[0.1em] text-muted">
                      Booking
                    </dt>
                    <dd className="text-sm">
                      {bookingStatusLabel(active.bookingStatus)}
                      <span className="text-muted">
                        {" "}
                        · ops {statusLabel(active.status)}
                      </span>
                    </dd>
                  </div>
                  <div className="grid gap-1 sm:grid-cols-[10rem_1fr]">
                    <dt className="text-xs font-semibold uppercase tracking-[0.1em] text-muted">
                      Payment
                    </dt>
                    <dd className="text-sm">
                      {paymentStatusLabel(active.paymentStatus)}
                      {active.paidAt
                        ? ` · ${new Date(active.paidAt).toLocaleString("en-AU")}`
                        : ""}
                      {active.paidVerifiedBy
                        ? ` · verified by ${active.paidVerifiedBy}`
                        : ""}
                    </dd>
                  </div>
                  {active.quotedCents > 0 ? (
                    <div className="grid gap-1 sm:grid-cols-[10rem_1fr]">
                      <dt className="text-xs font-semibold uppercase tracking-[0.1em] text-muted">
                        Invoice
                      </dt>
                      <dd className="text-sm">
                        {active.gstCents > 0
                          ? `${formatDualCargoPrice(active.freightCents, 0)} + ${formatAud(active.gstCents)} GST = ${formatDualCargoPrice(active.quotedCents, active.quotedBtnCents)}`
                          : formatDualCargoPrice(active.quotedCents, active.quotedBtnCents)}
                        {active.paidAmountCents > 0
                          ? ` · received ${formatAud(active.paidAmountCents)}`
                          : ""}
                      </dd>
                    </div>
                  ) : null}
                  <div className="grid gap-1 sm:grid-cols-[10rem_1fr]">
                    <dt className="text-xs font-semibold uppercase tracking-[0.1em] text-muted">
                      Notifications
                    </dt>
                    <dd className="text-sm">
                      Invoice {notificationStatusLabel(active.acknowledgementStatus)}
                      {active.acknowledgementError
                        ? ` (${active.acknowledgementError})`
                        : ""}
                      <br />
                      Confirmation{" "}
                      {notificationStatusLabel(active.confirmationStatus)}
                      {active.confirmationError
                        ? ` (${active.confirmationError})`
                        : ""}
                    </dd>
                  </div>
                  <div className="grid gap-1 sm:grid-cols-[10rem_1fr]">
                    <dt className="text-xs font-semibold uppercase tracking-[0.1em] text-muted">
                      Name
                    </dt>
                    <dd className="text-sm">{active.submitterName || "—"}</dd>
                  </div>
                  <div className="grid gap-1 sm:grid-cols-[10rem_1fr]">
                    <dt className="text-xs font-semibold uppercase tracking-[0.1em] text-muted">
                      Email
                    </dt>
                    <dd className="text-sm">{active.email || "—"}</dd>
                  </div>
                  <div className="grid gap-1 sm:grid-cols-[10rem_1fr]">
                    <dt className="text-xs font-semibold uppercase tracking-[0.1em] text-muted">
                      Phone
                    </dt>
                    <dd className="text-sm">{active.phone || "—"}</dd>
                  </div>
                  {Object.entries(active.answers).map(([key, value]) => (
                    <div
                      key={key}
                      className="grid gap-1 sm:grid-cols-[10rem_1fr]"
                    >
                      <dt className="text-xs font-semibold uppercase tracking-[0.1em] text-muted">
                        {key}
                      </dt>
                      <dd className="whitespace-pre-wrap text-sm text-foreground">
                        {formatCargoAnswer(value)}
                      </dd>
                    </div>
                  ))}
                  {active.notes && (
                    <div className="grid gap-1 sm:grid-cols-[10rem_1fr]">
                      <dt className="text-xs font-semibold uppercase tracking-[0.1em] text-muted">
                        Admin notes
                      </dt>
                      <dd className="whitespace-pre-wrap text-sm">
                        {active.notes}
                      </dd>
                    </div>
                  )}
                </dl>
                {active.bookingStatus !== "cancelled" && !active.paid ? (
                  <form
                    className="mt-5 space-y-3 border-t border-line pt-4"
                    onSubmit={(event) => {
                      event.preventDefault();
                      handleSetPaid(active.id, true, new FormData(event.currentTarget));
                    }}
                  >
                    <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">
                      Verify manual payment
                    </p>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="block space-y-1 text-sm">
                        <span className="text-xs text-muted">Amount received (AUD)</span>
                        <input
                          name="paidAmount"
                          type="number"
                          min="0"
                          step="0.01"
                          defaultValue={(active.quotedCents / 100).toFixed(2)}
                          className={fieldClass}
                        />
                      </label>
                      <label className="block space-y-1 text-sm">
                        <span className="text-xs text-muted">Payment date</span>
                        <input
                          name="paidAt"
                          type="date"
                          defaultValue={new Date().toISOString().slice(0, 10)}
                          className={fieldClass}
                        />
                      </label>
                      <label className="block space-y-1 text-sm">
                        <span className="text-xs text-muted">Method</span>
                        <select
                          name="paymentMethod"
                          defaultValue="bank_transfer"
                          className={fieldClass}
                        >
                          <option value="bank_transfer">Bank transfer</option>
                          <option value="cash">Cash</option>
                          <option value="card">Card</option>
                          <option value="other">Other</option>
                        </select>
                      </label>
                      <label className="block space-y-1 text-sm">
                        <span className="text-xs text-muted">Transaction reference</span>
                        <input
                          name="paymentReference"
                          defaultValue={active.paymentReference}
                          className={fieldClass}
                          placeholder="Bank receipt / reference"
                        />
                      </label>
                    </div>
                    <button
                      type="submit"
                      className="btn-cta rounded-xl px-4 py-2.5 text-sm disabled:opacity-60"
                      disabled={pending}
                    >
                      Record verified payment
                    </button>
                    <p className="text-xs text-muted">
                      Partial amounts keep the booking awaiting payment. Full
                      payment issues the official confirmation.
                    </p>
                  </form>
                ) : null}
              </>
            )}

            {(mode === "edit" || mode === "create") && (
              <form
                onSubmit={cargoSticky.onSubmit}
                data-skip-busy
                className="mt-5 space-y-4 border-t border-line pt-4"
              >
                {mode === "edit" && active && (
                  <input type="hidden" name="id" value={active.id} />
                )}

                {mode === "edit" && active && (
                  <p className="rounded-lg border border-line bg-slate-50 px-3 py-2 text-sm">
                    <span className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">
                      Parcel number{" "}
                    </span>
                    <span className="font-mono font-semibold tracking-wide text-accent-deep">
                      {active.parcelNumber}
                    </span>
                    <span className="ml-2 text-xs text-muted">(auto-assigned)</span>
                  </p>
                )}
                {mode === "create" && (
                  <p className="text-sm text-muted">
                    A parcel number like{" "}
                    <span className="font-mono">CGO-YYYYMMDD-XXXXXX</span> will
                    be assigned automatically when you create this enquiry.
                  </p>
                )}

                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="block space-y-1 text-sm">
                    <span className="text-xs font-medium uppercase tracking-[0.14em] text-muted">
                      Name
                    </span>
                    <input
                      name="submitterName"
                      defaultValue={
                        mode === "edit" ? active?.submitterName || "" : ""
                      }
                      data-field-key="submitterName"
                      aria-invalid={
                        cargoSticky.fieldErrors.submitterName ? true : undefined
                      }
                      className={labeledControlClass(
                        fieldClass,
                        cargoSticky.fieldErrors.submitterName,
                      )}
                      placeholder="Shipper / contact name"
                    />
                    <FieldError error={cargoSticky.fieldErrors.submitterName} />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span className="text-xs font-medium uppercase tracking-[0.14em] text-muted">
                      Email
                    </span>
                    <input
                      type="email"
                      name="email"
                      defaultValue={mode === "edit" ? active?.email || "" : ""}
                      data-field-key="email"
                      aria-invalid={cargoSticky.fieldErrors.email ? true : undefined}
                      className={labeledControlClass(
                        fieldClass,
                        cargoSticky.fieldErrors.email,
                      )}
                      placeholder="name@example.com"
                    />
                    <FieldError error={cargoSticky.fieldErrors.email} />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span className="text-xs font-medium uppercase tracking-[0.14em] text-muted">
                      Phone
                    </span>
                    <input
                      name="phone"
                      defaultValue={mode === "edit" ? active?.phone || "" : ""}
                      className={fieldClass}
                      placeholder="+61 …"
                    />
                  </label>
                  <SegmentedField
                    name="status"
                    label="Status"
                    defaultValue={
                      mode === "edit" ? active?.status || "new" : "new"
                    }
                    options={[
                      { value: "new", label: "New" },
                      { value: "reviewed", label: "Reviewed" },
                      { value: "closed", label: "Closed" },
                    ]}
                  />
                </div>

                <AnswerFieldsEditor pairs={pairs} onChange={setPairs} />

                <label className="block space-y-1 text-sm">
                  <span className="text-xs font-medium uppercase tracking-[0.14em] text-muted">
                    Admin notes
                  </span>
                  <textarea
                    name="notes"
                    rows={3}
                    defaultValue={mode === "edit" ? active?.notes || "" : ""}
                    placeholder="Internal notes for the team…"
                    className={`${fieldClass} resize-y`}
                  />
                </label>

                <div className="flex flex-wrap gap-3">
                  {cargoSticky.formError ? (
                    <p className="w-full text-sm font-medium text-accent-red" role="alert">
                      {cargoSticky.formError}
                    </p>
                  ) : null}
                  <SubmitButton
                    pending={cargoSticky.pending}
                    pendingLabel={mode === "create" ? "Creating…" : "Saving…"}
                    className="btn-cta rounded-xl px-4 py-2.5 text-sm disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    {mode === "create" ? "Create" : "Save changes"}
                  </SubmitButton>
                  {mode === "edit" && active && (
                    <button
                      type="button"
                      className={btnClass}
                      onClick={() => openDocuments(active.id)}
                    >
                      Documents
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={closeModal}
                    className="border border-line px-4 py-2.5 text-sm text-muted"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

function CargoDocumentsWorkspace({
  submissions,
  selected,
  docTab,
  previewBust,
  onSelect,
  onDocTab,
  onReload,
  onViewEnquiry,
}: {
  submissions: AdminCargoRow[];
  selected: AdminCargoRow | null;
  docTab: CargoDocTab;
  previewBust: number;
  onSelect: (id: string) => void;
  onDocTab: (tab: CargoDocTab) => void;
  onReload: () => void;
  onViewEnquiry: (id: string) => void;
}) {
  const [query, setQuery] = useState("");
  const visible = useMemo(() => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return submissions;
    return submissions.filter((s) => {
      const hay = [
        s.parcelNumber,
        s.submitterName ?? "",
        s.email ?? "",
        s.flightLabel ?? "",
        s.productName,
      ]
        .join(" ")
        .toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }, [query, submissions]);

  if (submissions.length === 0) {
    return (
      <p className="border border-dashed border-line bg-white/60 px-4 py-10 text-center text-sm text-muted">
        No cargo bookings yet — documents and invoices appear here once a
        parcel is created.
      </p>
    );
  }

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(16rem,20rem)_1fr]">
      <div className="space-y-3">
        <ListFilterBar
          query={query}
          onQueryChange={setQuery}
          placeholder="Search parcel or sender…"
          resultCount={visible.length}
          totalCount={submissions.length}
          itemLabel="parcel"
        />
        {visible.length === 0 ? (
          <NoMatches
            label="No parcels match that search."
            onReset={() => setQuery("")}
          />
        ) : (
          <ul className="max-h-[70vh] space-y-2 overflow-y-auto pr-1">
            {visible.map((row) => {
              const on = selected?.id === row.id;
              return (
                <li key={row.id}>
                  <button
                    type="button"
                    onClick={() => onSelect(row.id)}
                    className={`w-full rounded-card border px-3.5 py-3 text-left transition ${
                      on
                        ? "border-accent bg-accent/5"
                        : "border-line bg-white hover:border-accent/40"
                    }`}
                  >
                    <p className="font-mono text-sm font-semibold tracking-wide">
                      {row.parcelNumber}
                    </p>
                    <p className="mt-0.5 truncate text-sm text-foreground">
                      {row.submitterName || row.email || "Untitled"}
                    </p>
                    <p className="mt-0.5 text-xs text-muted">
                      {row.quotedCents > 0
                        ? formatDualCargoPrice(row.quotedCents, row.quotedBtnCents)
                        : "No quote"}
                      {` · ${bookingStatusLabel(row.bookingStatus)}`}
                      {` · ${paymentStatusLabel(row.paymentStatus)}`}
                    </p>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {selected ? (
        <div className="overflow-hidden rounded-card border border-line bg-white shadow-ui-sm">
          <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line px-4 py-4 sm:px-5">
            <div className="min-w-0">
              <h2 className="font-[family-name:var(--font-syne)] text-lg font-semibold">
                {selected.parcelNumber}
              </h2>
              <p className="mt-0.5 truncate text-sm text-muted">
                {selected.submitterName || selected.email || "Untitled enquiry"}
                {selected.quotedCents > 0
                  ? ` · ${formatDualCargoPrice(selected.quotedCents, selected.quotedBtnCents)}`
                  : ""}
              </p>
            </div>
            <button
              type="button"
              className={btnClass}
              onClick={() => onViewEnquiry(selected.id)}
            >
              View enquiry
            </button>
          </div>

          <div className="flex gap-2 overflow-x-auto border-b border-line px-4 py-3 sm:px-5">
            <button
              type="button"
              onClick={() => onDocTab("customs")}
              className={`px-3 py-2 text-sm font-semibold transition ${
                docTab === "customs"
                  ? "bg-accent-deep text-white"
                  : "border border-line text-muted hover:border-accent hover:text-foreground"
              }`}
            >
              Customs declaration
            </button>
            <button
              type="button"
              onClick={() => onDocTab("declaration")}
              className={`px-3 py-2 text-sm font-semibold transition ${
                docTab === "declaration"
                  ? "bg-accent-deep text-white"
                  : "border border-line text-muted hover:border-accent hover:text-foreground"
              }`}
            >
              Booking form
            </button>
            <button
              type="button"
              onClick={() => onDocTab("invoice")}
              className={`px-3 py-2 text-sm font-semibold transition ${
                docTab === "invoice"
                  ? "bg-accent-deep text-white"
                  : "border border-line text-muted hover:border-accent hover:text-foreground"
              }`}
            >
              Invoice
            </button>
            <button
              type="button"
              onClick={() => onDocTab("confirmation")}
              className={`px-3 py-2 text-sm font-semibold transition ${
                docTab === "confirmation"
                  ? "bg-accent-deep text-white"
                  : "border border-line text-muted hover:border-accent hover:text-foreground"
              }`}
            >
              Confirmation
            </button>
          </div>

          <p className="px-4 pt-3 text-xs text-muted sm:px-5">
            {docTab === "invoice"
              ? "Tax invoice issued at booking. Customers receive this with the acknowledgement while payment is outstanding."
              : docTab === "confirmation"
                ? selected.paid && selected.bookingStatus === "confirmed"
                  ? "Official confirmation pack issued after payment verification: cover letter, invoice, and customer terms."
                  : "Official confirmation is available only after payment has been verified."
                : docTab === "customs"
                  ? "Bhutan Customs declaration: every item with quantity and value, the TPN, and the customer's signature."
                  : "Full booking form for drop-off: insurance, dangerous goods and office use."}
          </p>

          <div className="flex flex-wrap gap-2 px-4 py-3 sm:px-5">
            {docTab !== "confirmation" ||
            (selected.paid && selected.bookingStatus === "confirmed") ? (
              <>
            <a
              href={cargoDocUrl(selected.id, docTab, { preview: previewBust })}
              target="_blank"
              rel="noreferrer"
              className={btnClass}
            >
              Open full page
            </a>
            <a
              href={cargoDocUrl(selected.id, docTab, { download: true })}
              download
              className={btnClass}
            >
              Download PDF
            </a>
              </>
            ) : null}
            {docTab === "invoice" ? (
              <EmailCargoDocButton
                parcelNumber={selected.parcelNumber}
                hasEmail={Boolean(selected.email)}
                kind="invoice"
              />
            ) : null}
            {docTab === "confirmation" ? (
              selected.paid && selected.bookingStatus === "confirmed" ? (
                <EmailCargoDocButton
                  parcelNumber={selected.parcelNumber}
                  hasEmail={Boolean(selected.email)}
                  kind="confirmation"
                />
              ) : (
                <span className="text-xs text-muted">
                  Confirmation cannot be sent until payment is verified.
                </span>
              )
            ) : null}
            {selected.acknowledgementStatus === "failed" ||
            selected.confirmationStatus === "failed" ? (
              <RetryCargoEmailButton parcelNumber={selected.parcelNumber} />
            ) : null}
            <button
              type="button"
              onClick={onReload}
              className="text-sm font-medium text-accent-deep hover:underline"
            >
              Reload preview
            </button>
          </div>

          {docTab === "confirmation" &&
          !(selected.paid && selected.bookingStatus === "confirmed") ? (
            <p className="border-t border-line px-4 py-10 text-center text-sm text-muted sm:px-5">
              Official confirmation is generated after verified payment. Preview
              and download are blocked while this booking is{" "}
              {paymentStatusLabel(selected.paymentStatus).toLowerCase()}.
            </p>
          ) : (
          <iframe
            key={`${selected.id}-${docTab}-${previewBust}`}
            title={
              docTab === "invoice"
                ? "Cargo invoice preview"
                : docTab === "confirmation"
                  ? "Cargo confirmation preview"
                  : "Cargo document preview"
            }
            src={cargoDocUrl(selected.id, docTab, { preview: previewBust })}
            className="h-[70svh] w-full border-t border-line bg-white"
          />
          )}
        </div>
      ) : null}
    </div>
  );
}

function EmailCargoDocButton({
  parcelNumber,
  hasEmail,
  kind,
}: {
  parcelNumber: string;
  hasEmail: boolean;
  kind: "invoice" | "confirmation";
}) {
  const [pending, start] = useTransition();
  useBusyWhile(pending, "Sending cargo email…");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={pending}
        className={btnClass}
        onClick={() => {
          setMessage(null);
          setError(null);
          start(async () => {
            const result =
              kind === "confirmation"
                ? await sendCargoConfirmationEmailsAction(parcelNumber)
                : await sendCargoInvoiceEmailsAction(parcelNumber);
            if (result.ok) setMessage(result.message);
            else setError(result.error);
          });
        }}
      >
        {pending
          ? "Sending…"
          : kind === "confirmation"
            ? "Resend confirmation"
            : "Resend invoice"}
      </button>
      {message ? (
        <span className="text-xs text-emerald-800">{message}</span>
      ) : null}
      {error ? <span className="text-xs text-red-700">{error}</span> : null}
      {!hasEmail && !message && !error ? (
        <span className="text-xs text-muted">
          No sender email on file — staff still get a copy.
        </span>
      ) : null}
    </span>
  );
}

function RetryCargoEmailButton({ parcelNumber }: { parcelNumber: string }) {
  const [pending, start] = useTransition();
  useBusyWhile(pending, "Sending cargo email…");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={pending}
        className={btnClass}
        onClick={() => {
          setMessage(null);
          setError(null);
          start(async () => {
            const result = await retryCargoNotificationsAction(parcelNumber);
            if (result.ok) setMessage(result.message);
            else setError(result.error);
          });
        }}
      >
        {pending ? "Retrying…" : "Retry failed email"}
      </button>
      {message ? (
        <span className="text-xs text-emerald-800">{message}</span>
      ) : null}
      {error ? <span className="text-xs text-red-700">{error}</span> : null}
    </span>
  );
}
