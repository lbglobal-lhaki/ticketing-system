"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  bulkUpdateFareTierPriceAction,
  createFlightAction,
  deleteFlightAction,
  removeFlightAction,
  restoreFlightAction,
  updateFarePriceAction,
  updateFlightAction,
} from "@/lib/actions/admin";
import {
  InvoiceAdminPanel,
  type AdminInvoiceRow,
} from "@/components/InvoiceAdminPanel";
import { GstModeFields, type GstMode } from "@/components/GstModeFields";
import {
  passengerDocsMissing,
  type PassengerTravelDoc,
} from "@/components/admin/BookingTravelDocsPanel";
import {
  PassengerDocsFields,
  visaDraftFromReason,
  type PassengerDocsState,
  type VisaExemptDraft,
} from "@/components/PassengerDocsFields";

/** Random token tying a walk-in form's uploads together until it is saved. */
function newStagingToken() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID().replace(/-/g, "")
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
}
import {
  computeStaffBookingTotals,
  gstModeLabel,
  staffGstRule,
} from "@/lib/pricing/staffGst";
import {
  createWalkInBookingAction,
  deleteBookingAction,
  markBookingPaidAction,
  markBookingUnpaidAction,
  reactivateBookingAction,
} from "@/lib/actions/walkIn";
import {
  BookingEditModal,
  type BookingEditFlight,
} from "@/components/BookingEditModal";
import { SpecialAssistanceFields } from "@/components/SpecialAssistanceFields";
import {
  DeletedRecordsPanel,
  type AdminDeletedFlightRow,
  type AdminDeletedRecordRow,
} from "@/components/DeletedRecordsPanel";
import type { SystemAnalytics } from "@/lib/analytics/systemAnalytics";
import {
  SettingsAdminPanel,
  type AdminSiteSettings,
} from "@/components/SettingsAdminPanel";
import {
  CargoAdminPanel,
  type AdminCargoRow,
} from "@/components/CargoAdminPanel";
import { SystemAnalyticsSection } from "@/components/SystemAnalyticsSection";
import { flightCargo, flightSeatsLeft, formatKg, seatsForWeight } from "@/lib/cargo/capacity";
import type { CargoWeightOptionRow } from "@/lib/cargo/weightOptions";
import {
  CARRY_ON_LABEL,
  INFANT_BAGGAGE_POLICY,
  infantBaggageSummaryLine,
  ticketTypeChoicesFromNames,
} from "@/lib/fares/baggageAllowance";
import { MoneyInput } from "@/components/MoneyInput";
import {
  PassengerGroupFields,
  StaffBaggageSelect,
  type CompanionDraft,
} from "@/components/PassengerGroupFields";
import { SubmitButton } from "@/components/SubmitButton";
import { CancelBookingDialog } from "@/components/admin/CancelBookingDialog";
import { CancellationsAdminPanel } from "@/components/admin/CancellationsAdminPanel";
import { ExtraBaggageOptionsAdmin } from "@/components/admin/ExtraBaggageOptionsAdmin";
import { PassengerListAdminPanel } from "@/components/admin/PassengerListAdminPanel";
import { AuditLogAdminPanel } from "@/components/admin/AuditLogAdminPanel";
import type { AuditRow } from "@/lib/audit/auditFormat";
import { sellableOptions, type ExtraBaggageOptionRow } from "@/lib/booking/extraBaggage";
import {
  MANIFEST_URL_PARAMS,
  type ManifestOverview,
  type ManifestSector,
  type PassengerManifest,
} from "@/lib/booking/passengerManifest.shared";
import type {
  OverbookedFlight,
  SeatReviewRow,
} from "@/lib/booking/cancelBooking";
import { sendBookingCancellationEmailAction } from "@/lib/actions/cancelBooking";
import {
  canCancelBooking,
  cancellationReasonLabel,
} from "@/lib/booking/cancellationPolicy";
import { trackBusy, useBusyWhile } from "@/components/loading/busyStore";
import {
  BulkSelectBar,
  SelectAllCheckbox,
  useBulkSelection,
} from "@/components/BulkSelectBar";
import { Combobox, type ComboboxOption } from "@/components/admin/Combobox";
import { SegmentedField } from "@/components/admin/SegmentedField";
import { ListFilterBar, NoMatches } from "@/components/admin/ListFilterBar";
import { bankHoldExpiresAt } from "@/lib/branding";
import { formatFlightDateTime, toDateTimeLocalValue, toFlightDateTimeLocalValue, toFlightYmd } from "@/lib/datetime";
import {
  BUSINESS_FARE_TEMPLATE,
  CABIN_CLASSES,
  ECONOMY_FARE_TEMPLATE,
  defaultFlightFareTemplate,
  fareTemplateForCabin,
} from "@/lib/fares/templates";
import {
  childFareCents,
  infantFareCents,
  companionRates,
  formatRateBps,
  partyFareCents,
} from "@/lib/booking/passengers";
import {
  formatSpecialAssistance,
  hasSpecialAssistance,
} from "@/lib/booking/specialAssistance";
import { formatAud } from "@/lib/pricing";
import { AdminShell, type NavGroup } from "@/components/ui/AdminShell";
import { Button } from "@/components/ui/Button";
import { DateTimePicker } from "@/components/ui/DateTimePicker";
import { Badge, type BadgeTone } from "@/components/ui/Badge";
import {
  buildPricingCoverage,
  type CoverageRow,
  type CoverageStatus,
} from "@/lib/fares/coverage";
import { Menu, MenuDivider, MenuItem } from "@/components/ui/Menu";
import {
  Table,
  TableWrap,
  TBody,
  Td,
  Th,
  THead,
  Tr,
} from "@/components/ui/Table";
import { Alert } from "@/components/ui/Feedback";
import { FieldError, labeledControlClass } from "@/components/forms/FieldError";
import { useStickyAction } from "@/components/forms/useStickyAction";
import {
  canAccessAdminTab,
  type AdminRole,
} from "@/lib/adminAccess";

const CUSTOM_FLIGHT_VALUE = "__custom__";

type CabinClass = "economy" | "business";
type TripType = "one_way" | "round_trip";

/** A fare bucket as the server sends it. */
type SavedFareRow = {
  id?: string;
  /** Cabin this bucket belongs to — one flight sells several. */
  cabinClass: CabinClass;
  name: string;
  sortOrder: number;
  totalSeats: number;
  remainingSeats: number;
  priceCents: number;
  roundTripPriceCents: number;
};

/**
 * A bucket while it is being edited. `uid` is a stable client-side key: the
 * price inputs are uncontrolled, so keying them by array index would hand a
 * removed row's typed price to its neighbour.
 */
type FareRow = SavedFareRow & { uid: string };

type FlightRow = {
  id: string;
  airline: string;
  flightNumber: string;
  origin: string;
  destination: string;
  departureAt: string;
  arrivalAt: string;
  departureTerminal: string;
  arrivalTerminal: string;
  totalSeats: number;
  remainingSeats: number;
  /** What the aircraft can lift on this sector (kg). */
  cargoPayloadKg: number;
  cargoBookedKg: number;
  /** Share of the payload set aside for cargo (kg). */
  cargoAllowanceKg: number;
  /** Cargo allowance held back by staff (kg). */
  cargoBlockedKg: number;
  active: boolean;
  returnLegFlightId: string | null;
  fareReleases: SavedFareRow[];
};

type BookingPassengerRow = {
  id?: string;
  /** "" when a visa copy is expected; otherwise why none is needed. */
  visaNotRequiredReason?: string;
  /** YYYY-MM-DD, or "" on bookings made before it was required. */
  passportExpiry?: string;
  /** Passport / visa copies on file (see lib/travelDocs). */
  documents?: PassengerTravelDoc[];
  fullName: string;
  email: string;
  phone: string;
  passportNumber: string;
  nationality: string;
  ticketNumber: string;
  returnTicketNumber?: string | null;
  bookingRef?: string | null;
  passengerType: "adult" | "child" | "infant";
  dateOfBirth: string | null;
  priceCents: number;
  allocatesSeat: boolean;
  /** Formatted meal preference, "" if none given. */
  meal?: string;
  /** Online extra baggage, e.g. "+10 kg". "" if none. */
  extraBaggage?: string;
};

type BookingRow = {
  id: string;
  bookingRef: string;
  ticketNumber: string;
  tripType: TripType;
  flightId: string;
  returnFlightId: string | null;
  passengerName: string;
  email: string;
  passengerPhone: string;
  passportNumber: string;
  nationality: string;
  seatsBooked: number;
  amountPaidCents: number;
  fareReleaseName: string;
  extraBaggageKg: number;
  includedBaggageLabel: string;
  specialAssistance?: unknown;
  status: "pending_payment" | "confirmed" | "cancelled" | "hold_expired";
  paymentMethod: "card" | "bank_transfer" | "cash" | null;
  source: "online" | "walk_in";
  holdExpiresAt: string | null;
  cancelledAt: string | null;
  cancelledBy: string;
  cancellationReason: string;
  cancellationNote: string;
  cancellationEmailSentAt: string | null;
  createdAt: string;
  invoiceId: string | null;
  invoiceStatus: "unpaid" | "paid" | "cancelled" | "failed" | null;
  passengers: BookingPassengerRow[];
  flight: {
    flightNumber: string;
    origin: string;
    destination: string;
    cabinClass: "economy" | "business";
    /** ISO departure (used to flag upcoming bookings missing documents). */
    departureAt?: string;
  };
  returnFlight: {
    flightNumber: string;
    origin: string;
    destination: string;
  } | null;
};

type InvoiceRow = AdminInvoiceRow;

type Tab =
  | "analytics"
  | "flights"
  | "form"
  | "bookings"
  | "cancellations"
  | "passengers"
  | "invoices"
  | "cargo"
  | "settings"
  | "deleted"
  | "audit";

const TABS: { id: Tab; label: string }[] = [
  { id: "analytics", label: "Analytics" },
  { id: "flights", label: "Flights" },
  { id: "form", label: "Add / Edit" },
  { id: "bookings", label: "Bookings" },
  { id: "cancellations", label: "Cancellations" },
  { id: "passengers", label: "Passenger lists" },
  { id: "invoices", label: "Invoices" },
  { id: "cargo", label: "Cargo" },
  { id: "settings", label: "Pricing & capacity" },
  { id: "deleted", label: "Deleted" },
  { id: "audit", label: "Audit log" },
];

/**
 * Sidebar grouping. Same destinations in the same order as the tab strip
 * they replace — only the presentation is grouped, so `?tab=` and every
 * redirect target are unaffected.
 */
const NAV_GROUPS: { label: string; ids: Tab[] }[] = [
  { label: "Overview", ids: ["analytics"] },
  { label: "Inventory", ids: ["flights", "form"] },
  { label: "Sales", ids: ["bookings", "cancellations", "passengers", "invoices"] },
  { label: "Operations", ids: ["cargo", "settings", "deleted", "audit"] },
];

/** Page heading + one-line explainer per section. */
const PAGE_META: Record<Tab, { title: string; description: string }> = {
  analytics: {
    title: "Overview",
    description:
      "How the charter is selling — seats booked and still open, by flight and cabin.",
  },
  flights: {
    title: "Flights",
    description:
      "Every departure and the seats it still has. Prices are set per cabin and ticket type.",
  },
  form: {
    title: "Flight",
    description: "Schedule, round-trip pairing, cabins and ticket types.",
  },
  bookings: {
    title: "Bookings",
    description:
      "Full booking history — confirm bank transfers, edit travellers, and book at the counter.",
  },
  cancellations: {
    title: "Cancellations",
    description:
      "Cancelled bookings and whether their seats go back on sale — plus any flight that is oversold.",
  },
  passengers: {
    title: "Passenger lists",
    description:
      "Who is flying, flight by flight — search, filter for catering, baggage or missing passports, and download a branded PDF.",
  },
  invoices: {
    title: "Invoices",
    description:
      "Full invoice history — search, generate, preview and email travel documents and tax invoices.",
  },
  cargo: {
    title: "Cargo",
    description:
      "Cargo rates, bookings, and the cargo document plus invoice for each parcel.",
  },
  settings: {
    title: "Pricing & capacity",
    description:
      "Seat surcharges, extra baggage prices, cargo rates, and the default payload for new flights.",
  },
  audit: {
    title: "Audit log",
    description:
      "Who changed what, when, and from which IP address. Read-only.",
  },
  deleted: {
    title: "Deleted",
    description:
      "Deleted flights wait here to be restored or deleted permanently. Other removed records are logged below.",
  },
};

const TAB_IDS = new Set<string>(TABS.map((t) => t.id));

function parseClientTab(value: string | null | undefined): Tab | undefined {
  if (value && TAB_IDS.has(value)) return value as Tab;
  return undefined;
}

const fieldClass =
  "w-full border-0 border-b border-line bg-transparent py-3 text-sm text-foreground outline-none transition focus:border-accent";

const CABIN_SEGMENTS = [
  { value: "business", label: "Business" },
  { value: "economy", label: "Economy" },
];

/**
 * Titled block inside a long admin form. Purely a container — the fields keep
 * their names, values and validation; this only groups them so the form reads
 * as three short steps instead of one wall.
 */
function FormSection({
  title,
  description,
  children,
  className,
}: {
  title: string;
  description?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      className={`rounded-card border border-line bg-surface p-5 shadow-ui-sm sm:col-span-2 ${className ?? ""}`}
    >
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      {description ? (
        <p className="mt-1 max-w-xl text-sm text-muted">{description}</p>
      ) : null}
      <div className="mt-4 grid gap-5 sm:grid-cols-2">{children}</div>
    </section>
  );
}

function cabinLabel(cabin: CabinClass) {
  return cabin === "business" ? "Business" : "Economy";
}

const COVERAGE_BADGE: Record<CoverageStatus, { tone: BadgeTone; label: string }> = {
  complete: { tone: "success", label: "Complete" },
  partial: { tone: "warning", label: "Partial" },
  unpriced: { tone: "danger", label: "Unpriced" },
  mixed: { tone: "info", label: "Mixed" },
  empty: { tone: "neutral", label: "None" },
};

/** Cabins a flight sells, derived from its fare releases. */
function cabinsOf(flight: { fareReleases: SavedFareRow[] }): CabinClass[] {
  const seen = new Set(flight.fareReleases.map((r) => r.cabinClass));
  return CABIN_CLASSES.filter((c) => seen.has(c as CabinClass)) as CabinClass[];
}

/** Per-cabin seat pools for a flight row. */
function cabinSeatsOf(flight: { fareReleases: SavedFareRow[] }) {
  return cabinsOf(flight).map((cabin) => {
    const rows = flight.fareReleases.filter((r) => r.cabinClass === cabin);
    return { cabin, ...seatTotals(rows) };
  });
}

/** Every free-text search on this page: all terms must appear somewhere. */
function matchesQuery(query: string, ...fields: (string | number | null | undefined)[]) {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const hay = fields.filter((f) => f != null).join(" ").toLowerCase();
  return tokens.every((t) => hay.includes(t));
}

/** Two-line picker row for a flight — the same shape everywhere it's chosen. */
function flightOption(
  flight: FlightRow,
  options?: { showSeats?: boolean },
): ComboboxOption {
  return {
    value: flight.id,
    label: `${flight.airline} ${flight.flightNumber} · ${flight.origin} → ${flight.destination}`,
    description: `${formatFlightDateTime(flight.departureAt)} · ${
      cabinsOf(flight)
        .map((c) => cabinLabel(c))
        .join(" + ") || "No cabins"
    }`,
    meta: options?.showSeats
      ? `${flight.remainingSeats} seat${flight.remainingSeats === 1 ? "" : "s"}`
      : undefined,
    keywords: `${flight.origin}${flight.destination} ${cabinsOf(flight).join(" ")}`,
  };
}

let fareRowSeq = 0;
function nextFareUid() {
  fareRowSeq += 1;
  return `fare-${fareRowSeq}`;
}

function templateToRows(cabin: CabinClass): FareRow[] {
  return fareTemplateForCabin(cabin).map((t) => ({
    uid: nextFareUid(),
    cabinClass: t.cabinClass as CabinClass,
    name: t.name,
    sortOrder: t.sortOrder,
    totalSeats: t.totalSeats,
    remainingSeats: t.totalSeats,
    priceCents: 0,
    roundTripPriceCents: 0,
  }));
}

/** A brand-new flight starts with every cabin's default buckets. */
function defaultFareRows(): FareRow[] {
  return defaultFlightFareTemplate().map((t) => ({
    uid: nextFareUid(),
    cabinClass: t.cabinClass as CabinClass,
    name: t.name,
    sortOrder: t.sortOrder,
    totalSeats: t.totalSeats,
    remainingSeats: t.totalSeats,
    priceCents: 0,
    roundTripPriceCents: 0,
  }));
}

/** Saved releases arriving from the server have no client uid yet. */
function withUids(rows: SavedFareRow[]): FareRow[] {
  return rows.map((r) => ({ ...r, uid: nextFareUid() }));
}

function seatTotals(rows: SavedFareRow[]) {
  return rows.reduce(
    (acc, r) => {
      acc.total += r.totalSeats;
      acc.remaining += r.remainingSeats;
      return acc;
    },
    { total: 0, remaining: 0 },
  );
}

/** Live check on the flight form: do the seats and the cargo fit the payload? */
function FlightWeightSummary({
  payloadKg,
  allowanceKg,
  blockedKg,
  bookedKg,
  seats,
  perPassengerKg,
}: {
  payloadKg: number;
  allowanceKg: number;
  blockedKg: number;
  bookedKg: number;
  seats: number;
  perPassengerKg: number;
}) {
  const overKg = seats * perPassengerKg + allowanceKg - payloadKg;
  const cargoLeftKg = flightCargo({
    cargoAllowanceKg: allowanceKg,
    cargoBlockedKg: blockedKg,
    cargoBookedKg: bookedKg,
  }).availableKg;
  return (
    <div className="space-y-3 sm:col-span-2" aria-live="polite">
      <div className="rounded-card border border-line bg-background p-4 text-sm text-muted">
        <p className="font-medium text-foreground">
          Cargo: {formatKg(cargoLeftKg)} of {formatKg(allowanceKg)} left to sell
        </p>
        <p className="mt-1">
          {formatKg(bookedKg)} booked, {formatKg(blockedKg)} blocked.
        </p>
        <p className="mt-3 font-medium text-foreground">
          Seats: {seats} × {perPassengerKg} kg = {formatKg(seats * perPassengerKg)}
        </p>
        <p className="mt-1">
          {formatKg(Math.max(0, payloadKg - allowanceKg))} of the payload is left
          for seats after the cargo allowance.
        </p>
      </div>
      {overKg > 0 ? (
        <Alert tone="danger">
          Seats and cargo together are {formatKg(overKg)} over the payload. You
          can still save, but website checkout will stop at{" "}
          {seatsForWeight(payloadKg, allowanceKg, perPassengerKg)} passengers. To
          sell every seat, raise the payload or lower the cargo allowance.
        </Alert>
      ) : null}
    </div>
  );
}

/** Inline fields for a walk-in leg that isn't in the Flight table at all. */
function CustomFlightFields({
  prefix,
  fieldErrors = {},
}: {
  prefix: "outbound" | "return";
  fieldErrors?: Record<string, string>;
}) {
  const err = (suffix: string) => fieldErrors[`${prefix}Custom${suffix}`];
  return (
    <div className="space-y-3 border-t border-line pt-4 sm:col-span-2">
      <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted">
        Custom {prefix} flight details
      </p>
      <div className="grid gap-3 sm:grid-cols-4">
        <label className="space-y-1 text-sm">
          <span className="text-xs uppercase tracking-[0.12em] text-muted">
            Airline
          </span>
          <input
            name={`${prefix}CustomAirline`}
            required
            placeholder="Qantas"
            data-field-key={`${prefix}CustomAirline`}
            aria-invalid={err("Airline") ? true : undefined}
            className={labeledControlClass(fieldClass, err("Airline"))}
          />
          <FieldError error={err("Airline")} />
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-xs uppercase tracking-[0.12em] text-muted">
            Flight number
          </span>
          <input
            name={`${prefix}CustomFlightNumber`}
            required
            placeholder="QF401"
            data-field-key={`${prefix}CustomFlightNumber`}
            aria-invalid={err("FlightNumber") ? true : undefined}
            className={labeledControlClass(fieldClass, err("FlightNumber"))}
          />
          <FieldError error={err("FlightNumber")} />
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-xs uppercase tracking-[0.12em] text-muted">
            From
          </span>
          <input
            name={`${prefix}CustomOrigin`}
            required
            maxLength={3}
            placeholder="PER"
            data-field-key={`${prefix}CustomOrigin`}
            aria-invalid={err("Origin") ? true : undefined}
            className={labeledControlClass(`${fieldClass} uppercase`, err("Origin"))}
          />
          <FieldError error={err("Origin")} />
        </label>
        <label className="space-y-1 text-sm">
          <span className="text-xs uppercase tracking-[0.12em] text-muted">
            To
          </span>
          <input
            name={`${prefix}CustomDestination`}
            required
            maxLength={3}
            placeholder="PBH"
            data-field-key={`${prefix}CustomDestination`}
            aria-invalid={err("Destination") ? true : undefined}
            className={labeledControlClass(
              `${fieldClass} uppercase`,
              err("Destination"),
            )}
          />
          <FieldError error={err("Destination")} />
        </label>
        <DateTimePicker
          name={`${prefix}CustomDepartureAt`}
          label="Departs at"
          required
          error={err("DepartureAt")}
          placeholder="Pick date and time"
        />
        <DateTimePicker
          name={`${prefix}CustomArrivalAt`}
          label="Arrives at"
          required
          error={err("ArrivalAt")}
          placeholder="Pick date and time"
        />
        <SegmentedField
          name={`${prefix}CustomCabinClass`}
          label="Cabin"
          defaultValue="business"
          options={CABIN_SEGMENTS}
        />
        <label className="space-y-1 text-sm">
          <span className="text-xs uppercase tracking-[0.12em] text-muted">
            Price per seat (AUD)
          </span>
          <MoneyInput
            name={`${prefix}CustomPriceAud`}
            defaultValue="0.00"
            className={labeledControlClass(fieldClass, err("PriceAud"))}
          />
          <FieldError error={err("PriceAud")} />
        </label>
      </div>
    </div>
  );
}

/**
 * One cabin + tier bucket. Rows built from a template are clickable and point
 * the bulk form at that bucket; custom tier names are not, because the form's
 * tier control only offers template names.
 */
function CoverageBoardRow({
  row,
  selected,
  onSelect,
}: {
  row: CoverageRow;
  selected?: boolean;
  onSelect?: () => void;
}) {
  const badge = COVERAGE_BADGE[row.status];
  const amount =
    row.total === 0
      ? "No releases"
      : row.distinctAmounts > 1
        ? `Mixed · ${row.distinctAmounts} amounts`
        : row.amountCents !== null
          ? formatAud(row.amountCents)
          // "$0" rather than repeating the word already on the badge, and it
          // matches the help line above the board.
          : "$0";

  const body = (
    <>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm text-foreground">
          <span className="text-muted">{cabinLabel(row.cabinClass)} · </span>
          {row.name}
        </span>
        <span className="mt-0.5 block text-xs text-muted">
          {row.total === 0
            ? "Not on any flight"
            : `${row.priced}/${row.total} priced`}
          {row.unpriced > 0 ? ` · ${row.unpriced} unpriced` : ""}
        </span>
      </span>
      <span className="shrink-0 text-right">
        <span className="block text-sm tabular-nums text-foreground">
          {amount}
        </span>
      </span>
      <Badge tone={badge.tone} className="shrink-0">
        {badge.label}
      </Badge>
    </>
  );

  const shell =
    "flex w-full min-h-10 items-center gap-3 px-3 py-2.5 text-left transition-colors";

  return (
    <li className={selected ? "bg-accent/5" : undefined}>
      {onSelect ? (
        <button
          type="button"
          onClick={onSelect}
          aria-pressed={selected}
          title="Point the bulk form at this bucket"
          className={`${shell} hover:bg-accent/8 focus-visible:outline-2 focus-visible:outline-offset-[-2px]`}
        >
          {body}
        </button>
      ) : (
        <div className={shell}>{body}</div>
      )}
    </li>
  );
}

export function AdminDashboard({
  flights,
  bookings,
  invoices,
  cargoSubmissions,
  cargoWeightOptions,
  deletedFlights,
  deletedRecords,
  seatReviewQueue,
  overbookedFlights,
  seatReviewCount,
  baggageOptions = [],
  passengerManifest = null,
  manifestOverview = null,
  manifestMonths = [],
  manifestSectors = [],
  auditRows = [],
  analytics,
  settings,
  adminRole = "admin",
  initialTab,
  staffGstActive = false,
  docStagingSeed,
  savedMessage,
  errorMessage,
}: {
  flights: FlightRow[];
  deletedFlights: AdminDeletedFlightRow[];
  bookings: BookingRow[];
  invoices: InvoiceRow[];
  cargoSubmissions: AdminCargoRow[];
  cargoWeightOptions: CargoWeightOptionRow[];
  deletedRecords: AdminDeletedRecordRow[];
  seatReviewQueue: SeatReviewRow[];
  overbookedFlights: OverbookedFlight[];
  /** Pending seat reviews, counted server-side on every tab. */
  seatReviewCount: number;
  /** Loaded on the Settings tab (editing) and Bookings tab (walk-in sales). */
  baggageOptions?: ExtraBaggageOptionRow[];
  /** Loaded only on the Passenger lists tab. */
  passengerManifest?: PassengerManifest | null;
  /** "All lists" view of the Passenger lists tab. */
  manifestOverview?: ManifestOverview | null;
  manifestMonths?: string[];
  manifestSectors?: ManifestSector[];
  /** Loaded only on the Audit log tab (full admin). */
  auditRows?: AuditRow[];
  analytics: SystemAnalytics;
  settings: AdminSiteSettings;
  adminRole?: AdminRole;
  initialTab?: Tab;
  /** Server clock: the 1 Jan 2027 staff GST rule is in force. */
  staffGstActive?: boolean;
  /** Server-made token for the walk-in form's passport / visa uploads. */
  docStagingSeed: string;
  savedMessage?: string | null;
  errorMessage?: string | null;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  // URL ?tab= is the source of truth so refresh / back always stays put.
  const requestedTab =
    parseClientTab(searchParams.get("tab")) ?? initialTab ?? "analytics";
  const tab = canAccessAdminTab(adminRole, requestedTab)
    ? requestedTab
    : adminRole === "admin"
      ? "analytics"
      : "bookings";

  const [editingId, setEditingId] = useState<string | null>(null);
  const walkInSticky = useStickyAction(createWalkInBookingAction);
  const createFlightSticky = useStickyAction(createFlightAction);
  const updateFlightSticky = useStickyAction(updateFlightAction);
  const [partnerFlightId, setPartnerFlightId] = useState("");
  const [payloadKg, setPayloadKg] = useState(String(settings.defaultPayloadKg));
  const [cargoAllowanceKg, setCargoAllowanceKg] = useState("0");
  const [cargoBlockedKg, setCargoBlockedKg] = useState("0");
  const [bulkPriceCabin, setBulkPriceCabin] = useState<CabinClass>("business");
  const [bulkTierName, setBulkTierName] = useState(
    () => BUSINESS_FARE_TEMPLATE[0]!.name,
  );
  const [fareTripMode, setFareTripMode] = useState<TripType>("one_way");
  const [fareRows, setFareRows] = useState<FareRow[]>(() => defaultFareRows());
  const [flightQuery, setFlightQuery] = useState("");
  const [flightFilter, setFlightFilter] = useState("all");
  // ?q= lets staff-alert emails deep-link straight to one booking.
  const [bookingQuery, setBookingQuery] = useState(
    () => searchParams.get("q") ?? "",
  );
  const [bookingFilter, setBookingFilter] = useState("all");
  const [walkInOutboundChoice, setWalkInOutboundChoice] = useState("");
  const [walkInReturnChoice, setWalkInReturnChoice] = useState("");
  const [walkInReturnDate, setWalkInReturnDate] = useState("");
  /** Lead passenger's extra baggage option id; companions keep theirs on the draft. */
  // "Upcoming" for the documents flag; read once, not on every render.
  const [mountedAt] = useState(() => Date.now());
  const [walkInLeadBag, setWalkInLeadBag] = useState("");
  // Passport / visa uploads for this walk-in form (one staging token per form).
  // First token comes from the server so the server-rendered and hydrated
  // forms agree; later ones are made here after each successful booking.
  const [walkInDocToken, setWalkInDocToken] = useState(docStagingSeed);
  const [walkInDocs, setWalkInDocs] = useState<Record<string, PassengerDocsState>>({});
  const [walkInLeadVisa, setWalkInLeadVisa] = useState<VisaExemptDraft>(() => visaDraftFromReason(""));
  const [walkInLeadExpiry, setWalkInLeadExpiry] = useState("");
  const [walkInCustomPrice, setWalkInCustomPrice] = useState("");
  const [walkInCustomGst, setWalkInCustomGst] = useState("");
  /** null = follow the automatic GST rule for the fare being sold. */
  const [walkInGstChoice, setWalkInGstChoice] = useState<GstMode | null>(null);
  const [walkInFareProductId, setWalkInFareProductId] = useState("");
  const [walkInCabin, setWalkInCabin] = useState<CabinClass>("economy");
  const [walkInTripType, setWalkInTripType] = useState<TripType>("one_way");
  const [walkInAdults, setWalkInAdults] = useState<CompanionDraft[]>([]);
  const [walkInChildren, setWalkInChildren] = useState<CompanionDraft[]>([]);
  const [walkInInfants, setWalkInInfants] = useState<CompanionDraft[]>([]);
  const [walkInPaymentMethod, setWalkInPaymentMethod] = useState<
    "cash" | "card" | "bank_transfer"
  >("cash");
  const [editingBookingId, setEditingBookingId] = useState<string | null>(null);
  const [cancellingBookingId, setCancellingBookingId] = useState<
    string | null
  >(null);
  // The row's "⋯" trigger, so focus lands back on it when the dialog closes.
  const cancelReturnFocusRef = useRef<HTMLElement | null>(null);
  const closeCancelDialog = useCallback(() => setCancellingBookingId(null), []);
  const cancellingBooking = useMemo(
    () => bookings.find((b) => b.id === cancellingBookingId) ?? null,
    [bookings, cancellingBookingId],
  );
  const [bulkPending, startBulkTransition] = useTransition();

  const editingBooking = useMemo(
    () => bookings.find((b) => b.id === editingBookingId) ?? null,
    [bookings, editingBookingId],
  );
  const ticketTypeChoices = useMemo(
    () =>
      ticketTypeChoicesFromNames(
        flights.flatMap((f) =>
          f.fareReleases.map((r) => ({
            cabinClass: r.cabinClass,
            name: r.name,
          })),
        ),
      ),
    [flights],
  );

  // Every save/delete/etc. here submits a form (or a bulk action) that
  // redirects back to /admin?tab=...&saved=... . Next keeps the *old*
  // dashboard on screen while that round trip is in flight (that's how
  // transitions avoid a jarring flash of loading.tsx on a route you're
  // already viewing) — which otherwise looks like the click did nothing.
  // This overlay makes that wait visible across the whole dashboard, not
  // just on the one button that was clicked.
  const [busy, setBusy] = useState(false);
  useBusyWhile(busy, "Updating dashboard…");
  const [tabPending, startTabTransition] = useTransition();
  const [pendingTab, setPendingTab] = useState<Tab | null>(null);
  useBusyWhile(
    tabPending,
    pendingTab ? `Opening ${TABS.find((t) => t.id === pendingTab)?.label ?? "page"}…` : "Loading…",
  );
  const busySafetyTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const walkInWasPending = useRef(false);
  const flightWasPending = useRef(false);

  function markBusy() {
    setBusy(true);
    if (busySafetyTimeout.current) clearTimeout(busySafetyTimeout.current);
    // Walk-in confirmations / invoice resends render a PDF via headless
    // Chromium and can legitimately take a while — never get stuck longer
    // than the route's own server timeout budget.
    busySafetyTimeout.current = setTimeout(() => setBusy(false), 55_000);
  }

  const flightPending = createFlightSticky.pending || updateFlightSticky.pending;
  useEffect(() => {
    if (walkInSticky.pending) {
      walkInWasPending.current = true;
      return;
    }
    if (walkInWasPending.current) {
      walkInWasPending.current = false;
      setBusy(false);
    }
  }, [walkInSticky.pending]);
  useEffect(() => {
    if (flightPending) {
      flightWasPending.current = true;
      return;
    }
    if (flightWasPending.current) {
      flightWasPending.current = false;
      setBusy(false);
    }
  }, [flightPending]);

  // The redirect target always carries a fresh (or cleared) query string —
  // that's the one reliable signal that the new dashboard has arrived. Clear
  // the overlay as soon as it changes (React's documented pattern for
  // resetting state in response to a value changing, done during render
  // rather than in an effect, so it can't cause a visible extra frame).
  const searchKey = searchParams.toString();
  const [settledSearchKey, setSettledSearchKey] = useState(searchKey);
  // Bumped after every successful walk-in booking to force the whole form
  // (including uncontrolled fields and GstModeFields' internal state) to
  // remount and clear. AdminDashboard itself is never unmounted across the
  // redirect, so without this, passenger/payment/GST/custom-price details
  // from the last walk-in booking would silently carry over into the next.
  const [walkInFormKey, setWalkInFormKey] = useState(0);
  if (searchKey !== settledSearchKey) {
    setSettledSearchKey(searchKey);
    // Don't touch the safety-timeout ref here — refs can't be read/written
    // during render. The stale timer firing later is harmless: it just
    // calls setBusy(false) again once busy is already false.
    if (busy) setBusy(false);
    if (searchParams.get("saved") === "walk-in") {
      setWalkInFormKey((k) => k + 1);
      setWalkInOutboundChoice("");
      setWalkInReturnChoice("");
      setWalkInReturnDate("");
      setWalkInLeadBag("");
      setWalkInDocToken(newStagingToken());
      setWalkInDocs({});
      setWalkInLeadVisa(visaDraftFromReason(""));
      setWalkInLeadExpiry("");
      setWalkInFareProductId("");
      setWalkInCabin("economy");
      setWalkInTripType("one_way");
      setWalkInAdults([]);
      setWalkInChildren([]);
      setWalkInInfants([]);
      setWalkInPaymentMethod("cash");
      setWalkInCustomPrice("");
      setWalkInCustomGst("");
      setWalkInGstChoice(null);
    }
    // After a successful flight add/edit, drop out of "edit" mode — otherwise
    // the redirect lands back on the Flights tab but the "Add / Edit" nav tab
    // silently stays pointed at the flight that was just edited, so clicking
    // it to add a *new* flight would instead reopen that same edit form.
    const saved = searchParams.get("saved");
    if (saved === "added" || saved === "updated") {
      setEditingId(null);
    }
  }

  const walkInOutboundFlight = useMemo(
    () => flights.find((f) => f.id === walkInOutboundChoice) ?? null,
    [flights, walkInOutboundChoice],
  );
  const walkInDocuments = {
    stagingToken: walkInDocToken,
    // Custom flights have no date here yet; the server still checks them.
    travelYmd: walkInOutboundFlight ? toFlightYmd(walkInOutboundFlight.departureAt) : undefined,
    docs: walkInDocs,
    onDocs: (docKey: string, next: PassengerDocsState) =>
      setWalkInDocs((all) => ({ ...all, [docKey]: next })),
  };

  /** Live seat position for a cabin on the chosen outbound flight. */
  function walkInCabinHint(cabin: CabinClass) {
    if (!walkInOutboundFlight) return "Pick a flight to see seats.";
    const seats = cabinSeatsOf(walkInOutboundFlight).find(
      (c) => c.cabin === cabin,
    );
    if (!seats) return "Not sold on this flight.";
    return `${seats.remaining} of ${seats.total} seats left.`;
  }

  // Fixed charter round-trip pairing — the return leg is already known for
  // this outbound flight, so the admin shouldn't have to search for it.
  const walkInPairedReturn = useMemo(() => {
    if (!walkInOutboundFlight?.returnLegFlightId) return null;
    return (
      flights.find((f) => f.id === walkInOutboundFlight.returnLegFlightId) ??
      null
    );
  }, [flights, walkInOutboundFlight]);
  const walkInCanAutoRoundTrip = Boolean(
    walkInPairedReturn &&
      walkInPairedReturn.active &&
      walkInPairedReturn.remainingSeats > 0,
  );

  useEffect(() => {
    if (walkInTripType !== "round_trip") {
      setWalkInReturnDate("");
      setWalkInReturnChoice("");
      return;
    }
    if (walkInPairedReturn) {
      setWalkInReturnDate(toFlightYmd(walkInPairedReturn.departureAt));
      setWalkInReturnChoice(walkInPairedReturn.id);
      return;
    }
    setWalkInReturnChoice("");
    setWalkInReturnDate("");
  }, [walkInOutboundChoice, walkInTripType, walkInPairedReturn?.id]);

  /**
   * Every return the server will accept: reverse route, after the outbound,
   * still on sale. The date picker only reorders this list — it never hides
   * flights, so the admin can always see how many returns exist.
   */
  const walkInReturnFlights = useMemo(() => {
    const out = walkInOutboundFlight;
    return flights.filter((f) => {
      if (!f.active || f.remainingSeats <= 0) return false;
      if (!out) return true;
      if (f.id === out.id) return false;
      if (f.origin !== out.destination || f.destination !== out.origin) {
        return false;
      }
      return new Date(f.departureAt) > new Date(out.departureAt);
    });
  }, [flights, walkInOutboundFlight]);

  const walkInReturnDateMatchCount = useMemo(() => {
    if (!walkInReturnDate) return 0;
    return walkInReturnFlights.filter(
      (f) => toFlightYmd(f.departureAt) === walkInReturnDate,
    ).length;
  }, [walkInReturnFlights, walkInReturnDate]);

  const walkInReturnDateSummary = useMemo(() => {
    const seen = new Set<string>();
    const labels: string[] = [];
    for (const f of walkInReturnFlights) {
      const ymd = toFlightYmd(f.departureAt);
      if (!ymd || seen.has(ymd)) continue;
      seen.add(ymd);
      labels.push(
        new Date(f.departureAt).toLocaleDateString("en-AU", {
          day: "numeric",
          month: "short",
          timeZone: "UTC",
        }),
      );
    }
    return labels;
  }, [walkInReturnFlights]);

  const walkInReturnOptions = useMemo<ComboboxOption[]>(() => {
    const matching: typeof walkInReturnFlights = [];
    const rest: typeof walkInReturnFlights = [];
    for (const f of walkInReturnFlights) {
      if (
        walkInReturnDate &&
        toFlightYmd(f.departureAt) === walkInReturnDate
      ) {
        matching.push(f);
      } else {
        rest.push(f);
      }
    }
    const ordered = walkInReturnDate ? [...matching, ...rest] : walkInReturnFlights;
    return [
      {
        value: CUSTOM_FLIGHT_VALUE,
        label: "+ Custom flight (not in system)",
        description: "Type the airline, route and times by hand",
        keywords: "custom manual new other adhoc",
      },
      ...ordered.map((f) => {
        const option = flightOption(f, { showSeats: true });
        const onSelectedDate =
          Boolean(walkInReturnDate) &&
          toFlightYmd(f.departureAt) === walkInReturnDate;
        return {
          ...option,
          description: onSelectedDate
            ? `${option.description} · matches date`
            : option.description,
        };
      }),
    ];
  }, [walkInReturnFlights, walkInReturnDate]);

  const editing = useMemo(
    () => flights.find((f) => f.id === editingId) ?? null,
    [flights, editingId],
  );
  const flightSticky = editing ? updateFlightSticky : createFlightSticky;

  const activeCount = flights.filter((f) => f.active).length;

  /*
   * The admin page loads every flight (no `take`), so these counts cover the
   * same releases a bulk apply would hit — not just a visible page of them.
   * Recomputed only when the flight data or the price-type toggle changes.
   */
  const pricingCoverage = useMemo(
    () => buildPricingCoverage(flights, fareTripMode),
    [flights, fareTripMode],
  );
  const unpaidInvoiceCount = invoices.filter((i) => i.status === "unpaid").length;

  const navGroups = useMemo<NavGroup[]>(() => {
    const labelFor = (id: Tab) => {
      if (id === "form") return editing ? "Edit flight" : "Add flight";
      return TABS.find((t) => t.id === id)?.label ?? id;
    };
    const countFor = (id: Tab) => {
      if (id === "invoices" && unpaidInvoiceCount > 0) return unpaidInvoiceCount;
      if (id === "cancellations" && seatReviewCount > 0) return seatReviewCount;
      return undefined;
    };
    return NAV_GROUPS.map((group) => ({
      label: group.label,
      items: group.ids
        .filter((id) => canAccessAdminTab(adminRole, id))
        .map((id) => ({
          id,
          label: labelFor(id),
          count: countFor(id),
        })),
    })).filter((group) => group.items.length > 0);
  }, [adminRole, editing, unpaidInvoiceCount, seatReviewCount]);

  const pageMeta = PAGE_META[tab];

  const visibleFlights = useMemo(
    () =>
      flights.filter((f) => {
        if (flightFilter === "live" && !f.active) return false;
        if (flightFilter === "hidden" && f.active) return false;
        return matchesQuery(
          flightQuery,
          f.airline,
          f.flightNumber,
          f.origin,
          f.destination,
          `${f.origin}${f.destination}`,
          cabinsOf(f).join(" "),
          formatFlightDateTime(f.departureAt),
        );
      }),
    [flights, flightFilter, flightQuery],
  );

  const visibleBookings = useMemo(
    () =>
      bookings.filter((b) => {
        if (bookingFilter === "unpaid_bank") {
          if (b.paymentMethod !== "bank_transfer") return false;
          if (b.status !== "pending_payment") return false;
        } else if (bookingFilter !== "all" && b.status !== bookingFilter) {
          return false;
        }
        return matchesQuery(
          bookingQuery,
          b.bookingRef,
          b.ticketNumber,
          b.passengerName,
          b.email,
          b.passengerPhone,
          b.passportNumber,
          b.flight.flightNumber,
          `${b.flight.origin}${b.flight.destination}`,
          b.returnFlight?.flightNumber,
          b.passengers?.map((p) => p.fullName).join(" "),
          hasSpecialAssistance(b.specialAssistance)
            ? formatSpecialAssistance(b.specialAssistance)
            : "",
        );
      }),
    [bookings, bookingFilter, bookingQuery],
  );

  // Selection follows what's on screen — "select all" after a search must
  // never sweep in rows the admin can't currently see.
  const flightIds = useMemo(
    () => visibleFlights.map((f) => f.id),
    [visibleFlights],
  );
  const flightBulk = useBulkSelection(flightIds);
  const bookingIds = useMemo(
    () => visibleBookings.map((b) => b.id),
    [visibleBookings],
  );
  const bookingBulk = useBulkSelection(bookingIds);

  const bookableFlightOptions = useMemo<ComboboxOption[]>(
    () => [
      {
        value: CUSTOM_FLIGHT_VALUE,
        label: "+ Custom flight (not in system)",
        description: "Type the airline, route and times by hand",
        keywords: "custom manual new other adhoc",
      },
      ...flights
        .filter((f) => f.active && f.remainingSeats > 0)
        .map((f) => flightOption(f, { showSeats: true })),
    ],
    [flights],
  );

  // Flights a booking can be moved onto; its current legs stay listed even
  // when they're full or hidden so the pickers can show them.
  const bookingEditFlightOptions = useMemo<BookingEditFlight[]>(
    () =>
      flights
        .filter(
          (f) =>
            (f.active && f.remainingSeats > 0) ||
            f.id === editingBooking?.flightId ||
            f.id === editingBooking?.returnFlightId,
        )
        .map((f) => ({
          id: f.id,
          origin: f.origin,
          destination: f.destination,
          departureAt: f.departureAt,
          option: flightOption(f, { showSeats: true }),
        })),
    [flights, editingBooking?.flightId, editingBooking?.returnFlightId],
  );

  const partnerFlightOptions = useMemo<ComboboxOption[]>(
    () => [
      {
        value: "",
        label: "No suggested pairing — customers can still pick any later return",
        keywords: "none no pairing one way suggested",
      },
      ...flights.filter((f) => f.id !== editingId).map((f) => flightOption(f)),
    ],
    [flights, editingId],
  );

  const fareProductOptions = useMemo<ComboboxOption[]>(
    () => [
      {
        value: "",
        label: "Auto — use the flight's current ticket type",
        keywords: "auto default none",
      },
      ...(walkInOutboundFlight?.fareReleases ?? [])
        .filter(
          (r): r is typeof r & { id: string } =>
            Boolean(r.id) && r.cabinClass === walkInCabin,
        )
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((r) => {
          const price =
            walkInTripType === "round_trip" ? r.roundTripPriceCents : r.priceCents;
          return {
            value: r.id,
            label: `${cabinLabel(r.cabinClass)} · ${r.name}`,
            description: `${
              price > 0
                ? walkInTripType === "round_trip"
                  ? `${formatAud(price)} round-trip total`
                  : `${formatAud(price)} one-way`
                : "Not priced"
            } · ${r.remainingSeats} seat${r.remainingSeats === 1 ? "" : "s"} left`,
            keywords: r.cabinClass,
          };
        }),
    ],
    [walkInOutboundFlight, walkInTripType, walkInCabin],
  );

  // The fare release this booking would sell (picked, or the current one) —
  // its name decides GST, its price the adult fare. Mirrors the server.
  const walkInSoldRelease = useMemo(() => {
    const flight = walkInOutboundFlight;
    if (!flight) return null;
    const priceOf = (r: SavedFareRow) =>
      walkInTripType === "round_trip" ? r.roundTripPriceCents : r.priceCents;
    const picked = flight.fareReleases.find((r) => r.id === walkInFareProductId);
    if (picked) return picked;
    const sorted = flight.fareReleases
      .filter((r) => r.cabinClass === walkInCabin)
      .sort((a, b) => a.sortOrder - b.sortOrder);
    return (
      sorted.find((r) => r.remainingSeats > 0 && priceOf(r) > 0) ??
      sorted.find((r) => r.remainingSeats > 0) ??
      null
    );
  }, [
    walkInFareProductId,
    walkInTripType,
    walkInOutboundFlight,
    walkInCabin,
  ]);
  const walkInAdultUnitCents = walkInSoldRelease
    ? walkInTripType === "round_trip"
      ? walkInSoldRelease.roundTripPriceCents
      : walkInSoldRelease.priceCents
    : 0;
  const companionFareRates = companionRates(settings);
  const walkInChildPriceAud = (
    childFareCents(walkInAdultUnitCents, companionFareRates) / 100
  ).toFixed(2);
  const walkInInfantPriceAud = (
    infantFareCents(walkInAdultUnitCents, companionFareRates) / 100
  ).toFixed(2);
  const walkInPartyTotalCents = partyFareCents({
    adultUnitFareCents: walkInAdultUnitCents,
    adults: 1 + walkInAdults.length,
    children: walkInChildren.length,
    infants: walkInInfants.length,
    rates: companionFareRates,
  });

  // Extra baggage: the online options, per passenger (not infants), per flight.
  const walkInBagOptions = useMemo(() => sellableOptions(baggageOptions), [baggageOptions]);
  const walkInFlights = walkInTripType === "round_trip" ? 2 : 1;
  const walkInBaggageCents = [
    walkInLeadBag,
    ...walkInAdults.map((p) => p.extraBaggageOptionId ?? ""),
    ...walkInChildren.map((p) => p.extraBaggageOptionId ?? ""),
  ].reduce((sum, id) => {
    const o = walkInBagOptions.find((b) => b.id === id);
    return sum + (o ? o.priceCents * walkInFlights : 0);
  }, 0);

  // Live payment summary, computed with the same function the server uses.
  const walkInCustomPriceCents = walkInCustomPrice.trim()
    ? Math.round(Number(walkInCustomPrice) * 100)
    : null;
  const walkInUsingCustomPrice =
    walkInCustomPriceCents !== null && Number.isFinite(walkInCustomPriceCents);
  const walkInGstRule = staffGstRule({
    inEffect: staffGstActive,
    usingCustomPrice: walkInUsingCustomPrice,
    fareName: walkInSoldRelease?.name ?? "",
  });
  const walkInGstMode: GstMode = walkInGstChoice ?? walkInGstRule.mode;
  const walkInCustomGstCents = walkInCustomGst.trim()
    ? Math.max(0, Math.round(Number(walkInCustomGst) * 100) || 0)
    : 0;
  const walkInCharge = computeStaffBookingTotals({
    fareCents: walkInUsingCustomPrice
      ? (walkInCustomPriceCents as number)
      : walkInPartyTotalCents,
    baggageCents: walkInBaggageCents,
    paymentMethod: walkInPaymentMethod,
    gstMode: walkInGstMode,
    customGstCents: walkInCustomGstCents,
  });
  const walkInGstOverridden =
    walkInCustomGstCents > 0 ||
    (walkInGstChoice !== null && walkInGstChoice !== walkInGstRule.mode);

  function bulkDeleteFlights() {
    const ids = [...flightBulk.selected];
    if (ids.length === 0) return;
    if (
      !confirm(
        `Delete ${ids.length} flight${ids.length === 1 ? "" : "s"}?\n\n${ids.length === 1 ? "It" : "They"} will be hidden from customers and moved to the Deleted tab. Bookings and invoices are kept, and you can restore ${ids.length === 1 ? "it" : "them"} from there at any time.`,
      )
    ) {
      return;
    }
    const fd = new FormData();
    for (const id of ids) fd.append("id", id);
    markBusy();
    startBulkTransition(() => {
      void trackBusy(deleteFlightAction(fd), "Moving flights to Deleted…");
    });
  }

  function bulkDeleteBookings() {
    const ids = [...bookingBulk.selected];
    if (ids.length === 0) return;
    if (
      !confirm(
        `Delete ${ids.length} booking${ids.length === 1 ? "" : "s"} permanently? Linked invoices will be deleted too and recorded in the Deleted tab.`,
      )
    ) {
      return;
    }
    const fd = new FormData();
    for (const id of ids) fd.append("id", id);
    markBusy();
    startBulkTransition(() => {
      void trackBusy(deleteBookingAction(fd), "Deleting bookings…");
    });
  }

  function selectTab(next: Tab) {
    const params = new URLSearchParams(searchParams.toString());
    params.set("tab", next);
    // Drop one-shot flash params so a refresh doesn't jump tabs / re-toast.
    params.delete("saved");
    params.delete("error");
    params.delete("ref");
    params.delete("focus");
    if (next !== "cargo") params.delete("section");
    if (next !== "passengers") {
      for (const key of MANIFEST_URL_PARAMS) params.delete(key);
    }
    const qs = params.toString();
    // The tab's data comes from the server; the transition keeps the old tab
    // on screen meanwhile, and the loading overlay says what is happening.
    setPendingTab(next);
    startTabTransition(() => {
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    });
  }

  // Ensure the address bar always has ?tab= (covers /admin with no query).
  useEffect(() => {
    if (searchParams.get("tab")) return;
    const params = new URLSearchParams(searchParams.toString());
    params.set("tab", tab);
    router.replace(`${pathname}?${params.toString()}`, { scroll: false });
  }, [pathname, router, searchParams, tab]);

  /*
   * There is deliberately no effect syncing form state from `editing`.
   * `editing` is a useMemo over the `flights` prop, so it took a new identity
   * on every dashboard data refresh and re-ran the sync — throwing away
   * whatever prices the admin had typed but not yet saved. openEdit() below
   * seeds cabin / pairing / fare rows synchronously before the form is shown,
   * which is the only path that ever selects a flight to edit.
   */

  /*
   * Fare-row editing. Rows live in one flat list (that is how the form posts
   * them) but are rendered grouped by cabin, so every mutation takes the index
   * into the flat list and re-numbers sortOrder within the affected cabin.
   */
  function renumber(rows: FareRow[]): FareRow[] {
    const perCabin = new Map<CabinClass, number>();
    return rows.map((row) => {
      const next = (perCabin.get(row.cabinClass) ?? 0) + 1;
      perCabin.set(row.cabinClass, next);
      return { ...row, sortOrder: next };
    });
  }

  function updateFareRow(index: number, patch: Partial<FareRow>) {
    setFareRows((rows) =>
      rows.map((row, i) => (i === index ? { ...row, ...patch } : row)),
    );
  }

  function addFareRow(cabin: CabinClass) {
    setFareRows((rows) => {
      const row: FareRow = {
        uid: nextFareUid(),
        cabinClass: cabin,
        name: "",
        sortOrder: 0,
        totalSeats: 0,
        remainingSeats: 0,
        priceCents: 0,
        roundTripPriceCents: 0,
      };
      // Insert after the cabin's last row so cabins stay contiguous.
      let insertAt = rows.length;
      for (let i = rows.length - 1; i >= 0; i--) {
        if (rows[i]!.cabinClass === cabin) {
          insertAt = i + 1;
          break;
        }
      }
      const next = [...rows];
      next.splice(insertAt, 0, row);
      return renumber(next);
    });
  }

  function removeFareRow(index: number) {
    const row = fareRows[index];
    if (!row) return;
    const sold = row.totalSeats - row.remainingSeats;
    const name = row.name.trim() || "this ticket type";
    if (
      !confirm(
        sold > 0
          ? `Remove ${name}? ${sold} seat${sold === 1 ? " is" : "s are"} already sold on it — those bookings keep their record, but it stops selling. This takes effect when you save the flight.`
          : `Remove ${name}? This takes effect when you save the flight.`,
      )
    ) {
      return;
    }
    setFareRows((rows) => renumber(rows.filter((_, i) => i !== index)));
  }

  function addCabin(cabin: CabinClass) {
    setFareRows((rows) => renumber([...rows, ...templateToRows(cabin)]));
  }

  function removeCabin(cabin: CabinClass) {
    const seated = fareRows.filter(
      (r) => r.cabinClass === cabin && r.totalSeats !== r.remainingSeats,
    );
    if (
      !confirm(
        seated.length > 0
          ? `${cabinLabel(cabin)} has seats already sold. Removing the cabin deletes its ticket types — bookings that used them keep their record but the cabin stops selling. Continue?`
          : `Remove ${cabinLabel(cabin)} and all its ticket types from this flight? This takes effect when you save the flight.`,
      )
    ) {
      return;
    }
    setFareRows((rows) =>
      renumber(rows.filter((r) => r.cabinClass !== cabin)),
    );
  }

  function openAdd() {
    setEditingId(null);
    setPartnerFlightId("");
    setPayloadKg(String(settings.defaultPayloadKg));
    setCargoAllowanceKg("0");
    setCargoBlockedKg("0");
    setFareRows(defaultFareRows());
    selectTab("form");
  }

  function openEdit(id: string) {
    const flight = flights.find((f) => f.id === id);
    if (flight) {
      // Sync fare rows before the form mounts so uncontrolled MoneyInputs
      // get the real saved prices (not stale zeros from the previous flight).
      setPartnerFlightId(flight.returnLegFlightId ?? "");
      setPayloadKg(String(flight.cargoPayloadKg));
      setCargoAllowanceKg(String(flight.cargoAllowanceKg));
      setCargoBlockedKg(String(flight.cargoBlockedKg));
      setFareRows(
        flight.fareReleases.length > 0
          ? withUids(
              flight.fareReleases.map((r) => ({
                ...r,
                roundTripPriceCents: r.roundTripPriceCents ?? 0,
              })),
            )
          : defaultFareRows(),
      );
    }
    setEditingId(id);
    selectTab("form");
  }

  return (
    <div
      className="relative space-y-8"
      onSubmitCapture={(e) => {
        const form = e.target as HTMLFormElement | null;
        if (form?.closest?.("[data-skip-busy]")) return;
        markBusy();
      }}
    >
      <AdminShell
        groups={navGroups}
        // Highlight the clicked tab at once; its data follows.
        activeId={tabPending && pendingTab ? pendingTab : tab}
        onSelect={(id) => {
          // Identical to the old tab buttons: "Add / Edit" with nothing being
          // edited resets the flight form first.
          if (id === "form" && !editingId) openAdd();
          else selectTab(id as Tab);
        }}
        title={
          tab === "form" ? (editing ? "Edit flight" : "Add a flight") : pageMeta.title
        }
        description={pageMeta.description}
        actions={
          tab === "flights" ? (
            <Button variant="primary" onClick={openAdd}>
              Add flight
            </Button>
          ) : undefined
        }
      >
      {savedMessage && <Alert tone="success">{savedMessage}</Alert>}
      {errorMessage && <Alert tone="danger">{errorMessage}</Alert>}

      {tab === "analytics" && canAccessAdminTab(adminRole, "analytics") && (
        <SystemAnalyticsSection analytics={analytics} />
      )}

      {tab === "flights" && canAccessAdminTab(adminRole, "flights") && (
        <section className="space-y-6">

          <div>
            <p className="mb-2 text-xs font-semibold uppercase tracking-[0.12em] text-muted">
              Price type
            </p>
            <div className="inline-flex rounded-full border border-line bg-white p-1 text-sm font-medium">
              <button
                type="button"
                onClick={() => setFareTripMode("one_way")}
                className={`!rounded-full px-4 py-2 transition ${
                  fareTripMode === "one_way"
                    ? "bg-accent-deep text-white"
                    : "text-muted hover:text-foreground"
                }`}
              >
                One way
              </button>
              <button
                type="button"
                onClick={() => setFareTripMode("round_trip")}
                className={`!rounded-full px-4 py-2 transition ${
                  fareTripMode === "round_trip"
                    ? "bg-accent-deep text-white"
                    : "text-muted hover:text-foreground"
                }`}
              >
                Round trip
              </button>
            </div>
          </div>

          {/*
            Bulk pricing is an occasional power tool, not the point of this
            page — collapsed by default so the flight list is what you land on.
            The form inside is unchanged.
          */}
          <details className="group rounded-card border border-line bg-surface shadow-ui-sm">
            <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between gap-3 px-5 py-4 [&::-webkit-details-marker]:hidden">
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-foreground">
                  Bulk pricing
                </span>
                <span className="mt-0.5 block text-sm text-muted">
                  Apply one {fareTripMode === "round_trip" ? "round-trip" : "one-way"}{" "}
                  price to a fare tier across every matching flight.
                </span>
              </span>
              <span
                aria-hidden
                className="shrink-0 text-muted transition-transform group-open:rotate-180"
              >
                ▾
              </span>
            </summary>
            <div className="border-t border-line px-5 pb-5 pt-4">
            {/*
              Coverage board. The bulk flash only says how many releases were
              touched, which stops answering "what is left" after the second
              run — this reads the releases already on the page instead.
            */}
            {flights.length === 0 ? (
              <p className="text-sm text-muted">
                No flights yet, so there is nothing to price.
              </p>
            ) : (
              <div className="space-y-2">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <p className="text-xs font-semibold uppercase tracking-[0.1em] text-muted">
                    Coverage ·{" "}
                    {fareTripMode === "round_trip" ? "Round trip" : "One way"}
                  </p>
                  <p className="text-xs text-muted">
                    $0 means not priced yet. Mixed means flights in that tier
                    don&apos;t all share one amount.
                  </p>
                </div>

                <ul className="divide-y divide-line/70 rounded-card border border-line bg-background/40">
                  {pricingCoverage.standard.map((row) => (
                    <CoverageBoardRow
                      key={row.key}
                      row={row}
                      selected={
                        row.cabinClass === bulkPriceCabin &&
                        row.name === bulkTierName
                      }
                      onSelect={() => {
                        setBulkPriceCabin(row.cabinClass as CabinClass);
                        setBulkTierName(row.name);
                      }}
                    />
                  ))}
                </ul>

                {pricingCoverage.other.length > 0 ? (
                  <>
                    <p className="pt-1 text-xs font-semibold uppercase tracking-[0.1em] text-muted">
                      Other tier names
                    </p>
                    <ul className="divide-y divide-line/70 rounded-card border border-line bg-background/40">
                      {pricingCoverage.other.map((row) => (
                        <CoverageBoardRow key={row.key} row={row} />
                      ))}
                    </ul>
                  </>
                ) : null}
              </div>
            )}

            <form
              key={`bulk-${fareTripMode}-${searchParams.get("saved")}-${searchParams.get("count")}`}
              action={bulkUpdateFareTierPriceAction}
              className="mt-4 grid gap-4 sm:grid-cols-2"
            >
              <input type="hidden" name="priceKind" value={fareTripMode} />
              <SegmentedField
                name="cabinClass"
                label="Cabin"
                value={bulkPriceCabin}
                options={CABIN_SEGMENTS}
                onChange={(next) => {
                  setBulkPriceCabin(next as CabinClass);
                  const template =
                    next === "economy"
                      ? ECONOMY_FARE_TEMPLATE
                      : BUSINESS_FARE_TEMPLATE;
                  setBulkTierName(template[0]!.name);
                }}
              />
              <SegmentedField
                name="tierName"
                label="Fare tier"
                value={bulkTierName}
                onChange={setBulkTierName}
                options={(bulkPriceCabin === "economy"
                  ? ECONOMY_FARE_TEMPLATE
                  : BUSINESS_FARE_TEMPLATE
                ).map((t) => ({ value: t.name, label: t.name }))}
              />
              <label className="space-y-1 text-sm">
                <span className="text-xs uppercase tracking-[0.12em] text-muted">
                  {fareTripMode === "round_trip"
                    ? "Round-trip package (AUD)"
                    : "One-way price (AUD)"}
                </span>
                <MoneyInput
                  name="priceAud"
                  required
                  defaultValue="0.00"
                  className={fieldClass}
                />
              </label>
              <label className="flex items-end gap-2 pb-3 text-sm text-muted">
                <input
                  type="checkbox"
                  name="onlyUnpriced"
                  value="true"
                  className="size-4 accent-accent-deep"
                />
                Only fill in unpriced releases
              </label>
              <div className="sm:col-span-2">
                <p className="mb-3 text-xs text-muted">
                  Leave the checkbox unchecked to overwrite every matching
                  flight with this price. Check it only when you want to fill
                  blanks without changing flights that already have a price.
                </p>
                <SubmitButton
                  pendingLabel="Applying…"
                  onClick={(e) => {
                    const form = e.currentTarget.form;
                    if (!form || !form.checkValidity()) return;
                    const raw = String(
                      new FormData(form).get("priceAud") ?? "",
                    ).replace(/[^0-9.]/g, "");
                    const amount = Number(raw) || 0;
                    const onlyUnpriced = Boolean(
                      (form.elements.namedItem("onlyUnpriced") as HTMLInputElement | null)
                        ?.checked,
                    );
                    const kind =
                      fareTripMode === "round_trip" ? "round-trip" : "one-way";
                    const tier = `${cabinLabel(bulkPriceCabin)} · ${bulkTierName}`;
                    const lines = [
                      `Set the ${kind} price of ${tier} to $${amount.toFixed(2)} on ${
                        onlyUnpriced
                          ? "every flight where it isn't priced yet"
                          : "every matching flight, replacing their current prices"
                      }?`,
                    ];
                    if (amount === 0) {
                      lines.push(
                        "$0 means \"not priced\" — on flights that sell ticket prices, customers won't be able to book this tier until it's priced again.",
                      );
                    }
                    if (!confirm(lines.join("\n\n"))) e.preventDefault();
                  }}
                  className="inline-flex min-h-10 items-center rounded-control border border-line bg-surface px-4 text-sm font-medium text-foreground transition-colors hover:border-accent/60 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  Apply to matching flights
                </SubmitButton>
              </div>
            </form>
            </div>
          </details>

          <BulkSelectBar
            count={flightBulk.selected.size}
            itemLabel="flight"
            pending={bulkPending}
            onDelete={bulkDeleteFlights}
            onClear={flightBulk.clear}
          />

          {flights.length === 0 ? (
            <div className="border border-dashed border-line bg-surface/70 px-6 py-14 text-center">
              <p className="font-[family-name:var(--font-syne)] text-xl font-semibold">
                No flights yet
              </p>
              <button
                type="button"
                onClick={openAdd}
                className="mt-6 border border-line px-4 py-2 text-sm font-medium transition hover:border-accent"
              >
                Create a flight
              </button>
            </div>
          ) : (
            <>
              <ListFilterBar
                query={flightQuery}
                onQueryChange={setFlightQuery}
                placeholder="Search flight number, airline, route, date…"
                chips={[
                  { value: "all", label: "All", count: flights.length },
                  { value: "live", label: "Live", count: activeCount },
                  {
                    value: "hidden",
                    label: "Hidden",
                    count: flights.length - activeCount,
                  },
                ]}
                activeChip={flightFilter}
                onChipChange={setFlightFilter}
                resultCount={visibleFlights.length}
                totalCount={flights.length}
                itemLabel="flight"
              />

              {visibleFlights.length === 0 ? (
                <NoMatches
                  label="No flights match that search."
                  onReset={() => {
                    setFlightQuery("");
                    setFlightFilter("all");
                  }}
                />
              ) : (
              <>
              <label className="flex items-center gap-2 text-xs font-medium uppercase tracking-[0.14em] text-muted">
                <SelectAllCheckbox
                  allSelected={flightBulk.allSelected}
                  someSelected={flightBulk.someSelected}
                  onToggle={flightBulk.toggleAll}
                />
                Select all ({visibleFlights.length})
              </label>
            <ul className="divide-y divide-line border-y border-line bg-surface/60">
              {visibleFlights.map((f) => (
                <li key={f.id} className="px-4 py-5 sm:px-5">
                  <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                    <div className="flex min-w-0 items-start gap-3">
                      <input
                        type="checkbox"
                        aria-label={`Select ${f.airline} ${f.flightNumber}`}
                        checked={flightBulk.selected.has(f.id)}
                        onChange={() => flightBulk.toggle(f.id)}
                        className="mt-1.5 size-4 shrink-0 accent-accent-deep"
                      />
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        <p className="font-[family-name:var(--font-syne)] text-lg font-semibold tracking-tight">
                          {f.airline} {f.flightNumber}
                        </p>
                        <span
                          className={`text-xs font-medium uppercase tracking-[0.12em] ${
                            f.active ? "text-accent" : "text-red-700"
                          }`}
                        >
                          {f.active ? "Live" : "Hidden"}
                        </span>
                        {cabinSeatsOf(f).map(({ cabin, total, remaining }) => (
                          <span
                            key={cabin}
                            className="border border-line px-2 py-0.5 text-xs font-medium text-muted"
                          >
                            {cabinLabel(cabin)} {remaining}/{total}
                          </span>
                        ))}
                      </div>
                      <p className="text-sm text-foreground">
                        {f.origin} → {f.destination}
                      </p>
                      <p className="text-sm text-muted">
                        Departs {formatFlightDateTime(f.departureAt)}
                      </p>
                      <p className="text-sm text-muted">
                        Arrives {formatFlightDateTime(f.arrivalAt)}
                      </p>
                      <p className="text-sm text-muted">
                        {f.remainingSeats}/{f.totalSeats} seats on the aircraft
                        {cabinSeatsOf(f).length > 1
                          ? " (all cabins combined)"
                          : ""}
                      </p>
                      {(() => {
                        const cargo = flightCargo(f);
                        const seats = flightSeatsLeft(
                          f,
                          settings.passengerPayloadKg,
                        );
                        return (
                          <p className="text-sm text-muted">
                            {cargo.allowanceKg > 0
                              ? `Cargo: ${formatKg(cargo.availableKg)} of ${formatKg(cargo.allowanceKg)} left`
                              : "Cargo: no allowance set, so none is on sale"}
                            {f.cargoBlockedKg > 0
                              ? ` (${formatKg(f.cargoBlockedKg)} blocked)`
                              : ""}
                            {seats.weightLimited
                              ? ` · weight limit allows ${seats.seats} more passenger${seats.seats === 1 ? "" : "s"}`
                              : ""}
                          </p>
                        );
                      })()}
                    </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
                      <button
                        type="button"
                        onClick={() => openEdit(f.id)}
                        className="tap-target font-medium text-accent transition hover:text-accent-deep"
                      >
                        Edit details
                      </button>
                      {f.active ? (
                        <form action={removeFlightAction}>
                          <input type="hidden" name="id" value={f.id} />
                          <SubmitButton
                            pendingLabel="Removing…"
                            onClick={(e) => {
                              if (
                                !confirm(
                                  `Remove ${f.airline} ${f.flightNumber} from the website?\n\nCustomers won't be able to see or book it. It stays in this list as Hidden — use Restore to show it again.`,
                                )
                              ) {
                                e.preventDefault();
                              }
                            }}
                            className="text-muted transition hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            Remove
                          </SubmitButton>
                        </form>
                      ) : (
                        <form action={restoreFlightAction}>
                          <input type="hidden" name="id" value={f.id} />
                          <SubmitButton
                            pendingLabel="Restoring…"
                            className="text-muted transition hover:text-accent disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            Restore
                          </SubmitButton>
                        </form>
                      )}
                      <form action={deleteFlightAction}>
                        <input type="hidden" name="id" value={f.id} />
                        <SubmitButton
                          pendingLabel="Deleting…"
                          onClick={(e) => {
                            if (
                              !confirm(
                                `Delete ${f.airline} ${f.flightNumber} (${f.origin} → ${f.destination})?\n\nIt will be hidden from customers and moved to the Deleted tab. Bookings and invoices are kept, and you can restore it from there at any time.`,
                              )
                            ) {
                              e.preventDefault();
                            }
                          }}
                          className="text-muted/70 transition hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          Delete
                        </SubmitButton>
                      </form>
                    </div>
                  </div>

                  {/*
                    Grouped by cabin. Both cabins ship tiers called "Early Bird"
                    and "Final Release", so a flat list showed each name twice
                    with nothing to tell them apart — the price boxes looked
                    duplicated. Each row now sits under a cabin heading and
                    names itself "Business · Early Bird".
                  */}
                  {/*
                    Collapsed by default: six priced tiers per flight across
                    thirty flights meant ~180 open input boxes on one page.
                    The list is now scannable and prices are one click away.
                  */}
                  <details className="group mt-4 border-t border-line/70 pt-3">
                    <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 text-xs font-semibold uppercase tracking-[0.1em] text-muted [&::-webkit-details-marker]:hidden">
                      <span
                        aria-hidden
                        className="transition-transform group-open:rotate-180"
                      >
                        ▾
                      </span>
                      Ticket prices ·{" "}
                      {fareTripMode === "round_trip"
                        ? "Round-trip package"
                        : "One way"}
                    </summary>
                    <div className="mt-3 space-y-4">
                    {cabinSeatsOf(f).map(({ cabin, total, remaining }) => (
                      <div key={cabin} className="space-y-2">
                        <div className="flex flex-wrap items-baseline gap-x-2">
                          <p className="text-sm font-semibold text-foreground">
                            {cabinLabel(cabin)}
                          </p>
                          <p className="text-xs text-muted">
                            {remaining}/{total} seats left
                          </p>
                        </div>
                        {f.fareReleases
                          .filter((r) => r.cabinClass === cabin)
                          .map((release) => {
                            const activeCents =
                              fareTripMode === "round_trip"
                                ? (release.roundTripPriceCents ?? 0)
                                : (release.priceCents ?? 0);
                            return (
                              <form
                                key={`${release.id}-${fareTripMode}-${activeCents}`}
                                action={updateFarePriceAction}
                                className="flex flex-wrap items-end gap-3 rounded-card border border-line bg-background/60 px-3 py-2.5"
                              >
                                <input
                                  type="hidden"
                                  name="id"
                                  value={release.id}
                                />
                                <input
                                  type="hidden"
                                  name="priceKind"
                                  value={fareTripMode}
                                />
                                <div className="min-w-[12rem] flex-1">
                                  <p className="text-sm font-medium text-foreground">
                                    <span className="text-muted">
                                      {cabinLabel(cabin)} ·{" "}
                                    </span>
                                    {release.name}
                                  </p>
                                  <p className="text-xs text-muted">
                                    {release.remainingSeats}/
                                    {release.totalSeats} seats · saved{" "}
                                    {formatAud(activeCents)}
                                    {release.remainingSeats <= 0
                                      ? " · closed for sale"
                                      : ""}
                                  </p>
                                </div>
                                <label className="space-y-1 text-sm">
                                  <span className="text-xs uppercase tracking-[0.1em] text-muted">
                                    {fareTripMode === "round_trip"
                                      ? "Round trip"
                                      : "One way"}
                                  </span>
                                  <MoneyInput
                                    name="priceAud"
                                    required
                                    defaultValue={(activeCents / 100).toFixed(2)}
                                    className="w-40 rounded-control border border-line bg-surface px-3 py-2 text-sm outline-none transition-colors focus:border-accent"
                                  />
                                </label>
                                <SubmitButton
                                  pendingLabel="Saving…"
                                  className="inline-flex min-h-10 items-center rounded-control border border-line bg-surface px-4 text-sm font-medium text-foreground transition-colors hover:border-accent/60 disabled:cursor-not-allowed disabled:opacity-60"
                                >
                                  Update
                                </SubmitButton>
                              </form>
                            );
                          })}
                      </div>
                    ))}
                    </div>
                  </details>
                </li>
              ))}
            </ul>
              </>
              )}
            </>
          )}
        </section>
      )}

      {tab === "form" && canAccessAdminTab(adminRole, "form") && (
        <section>
          {/* The shell already renders the page heading for this section. */}
          <p className="max-w-2xl text-sm text-muted">
            One flight, both cabins. Defaults to a 140-seat aircraft — Business
            20 and Economy 120 — but every cabin, ticket type, seat count and
            price below is yours to change.
          </p>

          <form
            key={editing?.id ?? "new"}
            onSubmit={flightSticky.onSubmit}
            data-skip-busy
            className="mt-8 grid max-w-4xl gap-6 sm:grid-cols-2"
          >
            {editing && <input type="hidden" name="id" value={editing.id} />}
            <input
              type="hidden"
              name="tzOffsetMinutes"
              value={new Date().getTimezoneOffset()}
            />

            <FormSection
              title="Schedule"
              description="Which aircraft flies where, and when."
            >
            <label className="space-y-1 text-sm">
              <span className="text-xs font-medium uppercase tracking-[0.14em] text-muted">
                Airline
              </span>
              <input
                name="airline"
                required
                defaultValue={editing?.airline ?? ""}
                placeholder="Qantas"
                data-field-key="airline"
                aria-invalid={flightSticky.fieldErrors.airline ? true : undefined}
                className={labeledControlClass(
                  fieldClass,
                  flightSticky.fieldErrors.airline,
                )}
              />
              <FieldError error={flightSticky.fieldErrors.airline} />
            </label>
            <label className="space-y-1 text-sm">
              <span className="text-xs font-medium uppercase tracking-[0.14em] text-muted">
                Flight number
              </span>
              <input
                name="flightNumber"
                required
                defaultValue={editing?.flightNumber ?? ""}
                placeholder="QF401"
                data-field-key="flightNumber"
                aria-invalid={
                  flightSticky.fieldErrors.flightNumber ? true : undefined
                }
                className={labeledControlClass(
                  fieldClass,
                  flightSticky.fieldErrors.flightNumber,
                )}
              />
              <FieldError error={flightSticky.fieldErrors.flightNumber} />
            </label>
            <label className="space-y-1 text-sm">
              <span className="text-xs font-medium uppercase tracking-[0.14em] text-muted">
                From
              </span>
              <input
                name="origin"
                required
                maxLength={3}
                defaultValue={editing?.origin ?? ""}
                placeholder="PER"
                data-field-key="origin"
                aria-invalid={flightSticky.fieldErrors.origin ? true : undefined}
                className={labeledControlClass(
                  `${fieldClass} uppercase`,
                  flightSticky.fieldErrors.origin,
                )}
              />
              <FieldError error={flightSticky.fieldErrors.origin} />
            </label>
            <label className="space-y-1 text-sm">
              <span className="text-xs font-medium uppercase tracking-[0.14em] text-muted">
                To
              </span>
              <input
                name="destination"
                required
                maxLength={3}
                defaultValue={editing?.destination ?? ""}
                placeholder="PBH"
                data-field-key="destination"
                aria-invalid={
                  flightSticky.fieldErrors.destination ? true : undefined
                }
                className={labeledControlClass(
                  `${fieldClass} uppercase`,
                  flightSticky.fieldErrors.destination,
                )}
              />
              <FieldError error={flightSticky.fieldErrors.destination} />
            </label>
            <DateTimePicker
              name="departureAt"
              label="Leaves at"
              required
              error={flightSticky.fieldErrors.departureAt}
              defaultValue={
                editing
                  ? toFlightDateTimeLocalValue(new Date(editing.departureAt))
                  : ""
              }
            />
            <DateTimePicker
              name="arrivalAt"
              label="Arrives at"
              required
              error={flightSticky.fieldErrors.arrivalAt}
              defaultValue={
                editing
                  ? toFlightDateTimeLocalValue(new Date(editing.arrivalAt))
                  : ""
              }
            />
            <label className="space-y-1 text-sm">
              <span className="text-xs font-medium uppercase tracking-[0.14em] text-muted">
                Departure terminal
              </span>
              <input
                name="departureTerminal"
                maxLength={20}
                defaultValue={editing ? editing.departureTerminal : "1"}
                placeholder="1"
                data-field-key="departureTerminal"
                aria-invalid={
                  flightSticky.fieldErrors.departureTerminal ? true : undefined
                }
                className={labeledControlClass(
                  fieldClass,
                  flightSticky.fieldErrors.departureTerminal,
                )}
              />
              <FieldError error={flightSticky.fieldErrors.departureTerminal} />
            </label>
            <label className="space-y-1 text-sm">
              <span className="text-xs font-medium uppercase tracking-[0.14em] text-muted">
                Arrival terminal
              </span>
              <input
                name="arrivalTerminal"
                maxLength={20}
                defaultValue={editing ? editing.arrivalTerminal : "1"}
                placeholder="1"
                data-field-key="arrivalTerminal"
                aria-invalid={
                  flightSticky.fieldErrors.arrivalTerminal ? true : undefined
                }
                className={labeledControlClass(
                  fieldClass,
                  flightSticky.fieldErrors.arrivalTerminal,
                )}
              />
              <FieldError error={flightSticky.fieldErrors.arrivalTerminal} />
            </label>
            </FormSection>

            <FormSection
              title="Payload and cargo"
              description="What the aircraft can lift, split between cargo and seats. Cargo bookings only use the cargo allowance, so they never take seats off sale."
            >
              <label className="space-y-1 text-sm">
                <span className="text-xs font-medium uppercase tracking-[0.14em] text-muted">
                  Payload (kg)
                </span>
                <input
                  name="cargoPayloadKg"
                  type="number"
                  min={0}
                  max={200000}
                  step={100}
                  required
                  value={payloadKg}
                  onChange={(e) => setPayloadKg(e.target.value)}
                  data-field-key="cargoPayloadKg"
                  aria-invalid={
                    flightSticky.fieldErrors.cargoPayloadKg ? true : undefined
                  }
                  className={labeledControlClass(
                    fieldClass,
                    flightSticky.fieldErrors.cargoPayloadKg,
                  )}
                />
                <FieldError error={flightSticky.fieldErrors.cargoPayloadKg} />
              </label>
              <label className="space-y-1 text-sm">
                <span className="text-xs font-medium uppercase tracking-[0.14em] text-muted">
                  Cargo allowance (kg)
                </span>
                <input
                  name="cargoAllowanceKg"
                  type="number"
                  min={0}
                  max={200000}
                  step={1}
                  required
                  value={cargoAllowanceKg}
                  onChange={(e) => setCargoAllowanceKg(e.target.value)}
                  data-field-key="cargoAllowanceKg"
                  aria-invalid={
                    flightSticky.fieldErrors.cargoAllowanceKg ? true : undefined
                  }
                  className={labeledControlClass(
                    fieldClass,
                    flightSticky.fieldErrors.cargoAllowanceKg,
                  )}
                />
                <span className="block text-xs text-muted">
                  Set aside for cargo. 0 means no cargo is sold on this flight.
                </span>
                <FieldError error={flightSticky.fieldErrors.cargoAllowanceKg} />
              </label>
              <label className="space-y-1 text-sm">
                <span className="text-xs font-medium uppercase tracking-[0.14em] text-muted">
                  Blocked cargo (kg)
                </span>
                <input
                  name="cargoBlockedKg"
                  type="number"
                  min={0}
                  max={200000}
                  step={1}
                  required
                  value={cargoBlockedKg}
                  onChange={(e) => setCargoBlockedKg(e.target.value)}
                  data-field-key="cargoBlockedKg"
                  aria-invalid={
                    flightSticky.fieldErrors.cargoBlockedKg ? true : undefined
                  }
                  className={labeledControlClass(
                    fieldClass,
                    flightSticky.fieldErrors.cargoBlockedKg,
                  )}
                />
                <span className="block text-xs text-muted">
                  Taken out of the cargo allowance, for freight not booked on the website. Seats are not affected.
                </span>
                <FieldError error={flightSticky.fieldErrors.cargoBlockedKg} />
              </label>
              <FlightWeightSummary
                payloadKg={Number(payloadKg) || 0}
                allowanceKg={Number(cargoAllowanceKg) || 0}
                blockedKg={Number(cargoBlockedKg) || 0}
                bookedKg={editing?.cargoBookedKg ?? 0}
                seats={seatTotals(fareRows).total}
                perPassengerKg={settings.passengerPayloadKg}
              />
            </FormSection>

            <FormSection
              title="Round-trip pairing"
              description="Optional. Pair this outbound leg with its return so customers can book both in one go."
            >
            <label className="space-y-1 text-sm sm:col-span-2">
              <span className="text-xs font-medium uppercase tracking-[0.14em] text-muted">
                Partner flight
              </span>
              <Combobox
                name="returnLegFlightId"
                value={partnerFlightId}
                onChange={setPartnerFlightId}
                placeholder="No suggested pairing — customers can still pick any later return"
                searchPlaceholder="Search the return leg…"
                options={partnerFlightOptions}
              />
              <span className="block text-xs text-muted">
                Optional suggested return. Customers can still pick any later
                reverse-route flight on the published schedule (November,
                December, January, …) — this pairing is only the typical
                month shown first. Set it on the earlier-departing (outbound)
                leg.
              </span>
            </label>

            </FormSection>

            <div className="sm:col-span-2 space-y-5 rounded-card border border-line bg-surface p-5 shadow-ui-sm">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <p className="font-[family-name:var(--font-syne)] text-lg font-semibold">
                    Cabins &amp; ticket types
                  </p>
                  <p className="mt-1 max-w-xl text-sm text-muted">
                    Each cabin sells its ticket types in order, top to bottom.
                    Leave a price at 0 to hold a ticket type back — it will not
                    sell until you price it. These are the prices customers
                    see and pay.
                  </p>
                </div>
                <p className="text-sm text-muted">
                  Aircraft total:{" "}
                  <span className="font-medium text-foreground">
                    {seatTotals(fareRows).total} seats
                  </span>
                </p>
              </div>

              {CABIN_CLASSES.map((cabinValue) => {
                const cabin = cabinValue as CabinClass;
                const rows = fareRows
                  .map((row, index) => ({ row, index }))
                  .filter((entry) => entry.row.cabinClass === cabin);

                if (rows.length === 0) {
                  return (
                    <div
                      key={cabin}
                      className="flex flex-wrap items-center justify-between gap-3 border border-dashed border-line px-4 py-3"
                    >
                      <p className="text-sm text-muted">
                        No {cabinLabel(cabin)} cabin on this flight.
                      </p>
                      <button
                        type="button"
                        onClick={() => addCabin(cabin)}
                        className="border border-line px-3 py-1.5 text-sm font-medium text-accent transition hover:border-accent"
                      >
                        + Add {cabinLabel(cabin)} cabin
                      </button>
                    </div>
                  );
                }

                const totals = seatTotals(rows.map((entry) => entry.row));
                return (
                  <div key={cabin} className="border border-line bg-white">
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line bg-surface/70 px-4 py-3">
                      <div>
                        <p className="text-sm font-semibold uppercase tracking-[0.12em] text-foreground">
                          {cabinLabel(cabin)}
                        </p>
                        <p className="text-xs text-muted">
                          {rows.length} ticket type
                          {rows.length === 1 ? "" : "s"} ·{" "}
                          {editing
                            ? totals.remaining + "/" + totals.total + " seats left"
                            : totals.total + " seats"}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => addFareRow(cabin)}
                          className="tap-target rounded-control border border-line px-3 text-xs font-medium text-accent transition hover:border-accent"
                        >
                          + Add ticket type
                        </button>
                        <button
                          type="button"
                          onClick={() => removeCabin(cabin)}
                          className="tap-target rounded-control px-2 text-xs font-medium text-muted/80 transition hover:text-accent-red"
                        >
                          Remove cabin
                        </button>
                      </div>
                    </div>

                    <div className="divide-y divide-line/70">
                      {rows.map((entry, position) => (
                        <div
                          key={entry.row.uid}
                          className="grid items-start gap-3 px-4 py-4 sm:grid-cols-6"
                        >
                          <input
                            type="hidden"
                            name="fareCabinClass"
                            value={entry.row.cabinClass}
                          />
                          <input
                            type="hidden"
                            name="fareSortOrder"
                            value={position + 1}
                          />
                          <input
                            type="hidden"
                            name="fareReleaseId"
                            value={entry.row.id ?? ""}
                          />
                          <label className="space-y-1 text-sm sm:col-span-2">
                            <span className="text-xs uppercase tracking-[0.12em] text-muted">
                              Ticket type
                            </span>
                            <input
                              name="fareName"
                              required
                              value={entry.row.name}
                              onChange={(e) =>
                                updateFareRow(entry.index, {
                                  name: e.target.value,
                                })
                              }
                              className={fieldClass}
                            />
                          </label>
                          <label className="space-y-1 text-sm">
                            <span className="text-xs uppercase tracking-[0.12em] text-muted">
                              Seats
                            </span>
                            <input
                              name="fareTotalSeats"
                              type="number"
                              min={0}
                              required
                              value={entry.row.totalSeats}
                              onChange={(e) => {
                                const totalSeats = Number(e.target.value);
                                updateFareRow(entry.index, {
                                  totalSeats,
                                  remainingSeats: editing
                                    ? Math.min(
                                        entry.row.remainingSeats,
                                        totalSeats,
                                      )
                                    : totalSeats,
                                });
                              }}
                              className={fieldClass}
                            />
                          </label>
                          <label className="space-y-1 text-sm">
                            <span className="text-xs uppercase tracking-[0.12em] text-muted">
                              One-way
                            </span>
                            <MoneyInput
                              key={"ow-" + entry.row.uid + "-" + entry.row.priceCents}
                              name="farePriceAud"
                              required
                              defaultValue={(entry.row.priceCents / 100).toFixed(2)}
                              className={fieldClass}
                            />
                          </label>
                          <label className="space-y-1 text-sm">
                            <span className="text-xs uppercase tracking-[0.12em] text-muted">
                              Round trip
                            </span>
                            <MoneyInput
                              key={"rt-" + entry.row.uid + "-" + entry.row.roundTripPriceCents}
                              name="fareRoundTripPriceAud"
                              required
                              defaultValue={(
                                entry.row.roundTripPriceCents / 100
                              ).toFixed(2)}
                              className={fieldClass}
                            />
                          </label>
                          <div className="flex items-end justify-end">
                            <button
                              type="button"
                              onClick={() => removeFareRow(entry.index)}
                              className="tap-target text-xs font-medium text-muted/80 transition hover:text-accent-red"
                            >
                              Remove
                            </button>
                          </div>
                          {editing ? (
                            <label className="space-y-1 text-sm sm:col-span-2">
                              <span className="text-xs uppercase tracking-[0.12em] text-muted">
                                Seats still for sale
                              </span>
                              <input
                                name="fareRemainingSeats"
                                type="number"
                                min={0}
                                required
                                value={entry.row.remainingSeats}
                                onChange={(e) =>
                                  updateFareRow(entry.index, {
                                    remainingSeats: Number(e.target.value),
                                  })
                                }
                                className={fieldClass}
                              />
                              <span className="block text-xs leading-relaxed text-muted">
                                {entry.row.remainingSeats <= 0
                                  ? "0 closes this fare for one-way and round-trip. Cancelled invoices and expired holds will not put seats back on sale until you raise this number."
                                  : "Round trip uses the same seats as one-way. Unpaid invoices that are cancelled normally return these seats. Set this to 0 to keep the fare closed."}
                              </span>
                            </label>
                          ) : (
                            <input
                              type="hidden"
                              name="fareRemainingSeats"
                              value={entry.row.totalSeats}
                            />
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap gap-3 sm:col-span-2">
              {flightSticky.formError ? (
                <div className="w-full">
                  <Alert tone="danger">{flightSticky.formError}</Alert>
                </div>
              ) : null}
              <SubmitButton
                pending={flightSticky.pending}
                pendingLabel={editing ? "Saving…" : "Publishing…"}
                className="btn-grad inline-flex min-h-10 items-center rounded-control px-5 text-sm font-semibold text-white transition-colors disabled:cursor-not-allowed disabled:opacity-50"
              >
                {editing ? "Save changes" : "Publish flight"}
              </SubmitButton>
              <button
                type="button"
                onClick={() => {
                  setEditingId(null);
                  selectTab("flights");
                }}
                className="inline-flex min-h-10 items-center rounded-control border border-line bg-surface px-5 text-sm font-medium text-muted transition-colors hover:border-accent/60 hover:text-foreground"
              >
                Back to flights
              </button>
            </div>
          </form>
        </section>
      )}

      {tab === "bookings" && (
        <section className="space-y-8">

          <div className="rounded-card border border-line bg-surface p-5 shadow-ui-sm sm:p-6">
            <p className="text-xs font-semibold uppercase tracking-[0.1em] text-muted">
              Walk-in
            </p>
            <h3 className="mt-1.5 text-base font-semibold text-foreground">
              Book for a client
            </h3>
            <p className="mt-1 text-sm text-muted">
              Counter / phone bookings. Cash or card = confirmed immediately.
              Bank transfer = unpaid seat hold until the expiry you set. GST is
              set automatically (10% from 1 January 2027, the same as online)
              and shown on the invoice. Docs are not emailed automatically.
            </p>
            <form
              key={walkInFormKey}
              onSubmit={walkInSticky.onSubmit}
              data-skip-busy
              className="mt-6 grid gap-4 sm:grid-cols-2"
            >
              <FormSection
                title="Flight"
                description="Pick the departure, then the cabin and fare this booking is sold on."
              >
              <label className="space-y-1 text-sm sm:col-span-2">
                <span className="text-xs uppercase tracking-[0.12em] text-muted">
                  Flight
                </span>
                <Combobox
                  name="flightId"
                  required
                  value={walkInOutboundChoice}
                  onChange={(next) => {
                    setWalkInOutboundChoice(next);
                    setWalkInReturnChoice("");
                    setWalkInReturnDate("");
                    setWalkInTripType("one_way");
                    // Ticket types belong to one flight; drop a pick from the old one.
                    setWalkInFareProductId("");
                  }}
                  placeholder="Select outbound flight"
                  searchPlaceholder="Flight number, route, date…"
                  options={bookableFlightOptions}
                />
              </label>
              {walkInOutboundChoice === CUSTOM_FLIGHT_VALUE && (
                <CustomFlightFields
                  prefix="outbound"
                  fieldErrors={walkInSticky.fieldErrors}
                />
              )}

              {walkInOutboundChoice && (
                <div className="space-y-2 sm:col-span-2">
                  <span className="block text-xs uppercase tracking-[0.12em] text-muted">
                    Trip type
                  </span>
                  <div className="inline-flex rounded-full border border-line bg-white p-1 text-sm font-medium">
                    <button
                      type="button"
                      onClick={() => {
                        setWalkInTripType("one_way");
                        setWalkInReturnChoice("");
                        setWalkInReturnDate("");
                      }}
                      className={`rounded-full px-4 py-2 transition ${
                        walkInTripType === "one_way"
                          ? "bg-accent-deep text-white"
                          : "text-muted hover:text-foreground"
                      }`}
                    >
                      One way
                    </button>
                    <button
                      type="button"
                      onClick={() => setWalkInTripType("round_trip")}
                      className={`rounded-full px-4 py-2 transition ${
                        walkInTripType === "round_trip"
                          ? "bg-accent-deep text-white"
                          : "text-muted hover:text-foreground"
                      }`}
                    >
                      Round trip
                    </button>
                  </div>
                  {walkInTripType === "round_trip" && walkInCanAutoRoundTrip && walkInPairedReturn ? (
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-card border border-line bg-background/60 px-3 py-2.5">
                      <p className="text-xs text-muted">
                        Suggested paired return:{" "}
                        <span className="font-medium text-foreground">
                          {walkInPairedReturn.airline}{" "}
                          {walkInPairedReturn.flightNumber}
                        </span>{" "}
                        · {walkInPairedReturn.origin}→
                        {walkInPairedReturn.destination} ·{" "}
                        {formatFlightDateTime(walkInPairedReturn.departureAt)}
                      </p>
                      {walkInReturnChoice !== walkInPairedReturn.id ? (
                        <button
                          type="button"
                          onClick={() => {
                            setWalkInReturnDate(
                              toFlightYmd(walkInPairedReturn.departureAt),
                            );
                            setWalkInReturnChoice(walkInPairedReturn.id);
                          }}
                          className="text-xs font-medium text-accent underline-offset-2 hover:underline"
                        >
                          Use the paired return
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              )}

              {walkInTripType === "round_trip" && walkInOutboundChoice ? (
                <>
                  <label className="space-y-1 text-sm sm:col-span-2">
                    <span className="text-xs uppercase tracking-[0.12em] text-muted">
                      Return flight
                    </span>
                    <Combobox
                      name="returnFlightId"
                      required
                      value={walkInReturnChoice}
                      onChange={(id) => {
                        setWalkInReturnChoice(id);
                        if (id && id !== CUSTOM_FLIGHT_VALUE) {
                          const selected = flights.find((f) => f.id === id);
                          if (selected) {
                            setWalkInReturnDate(
                              toFlightYmd(selected.departureAt),
                            );
                          }
                        }
                      }}
                      placeholder="Select return flight"
                      searchPlaceholder="Flight number, route, date…"
                      options={walkInReturnOptions}
                    />
                    <span className="block text-xs text-muted">
                      {walkInReturnFlights.length === 0
                        ? "No reverse-route flights after this outbound. Use a custom flight if needed."
                        : `${walkInReturnFlights.length} return flight${
                            walkInReturnFlights.length === 1 ? "" : "s"
                          } on the reverse route${
                            walkInReturnDateSummary.length > 0
                              ? ` · ${walkInReturnDateSummary.join(", ")}`
                              : ""
                          }. Open the list to see every option.`}
                    </span>
                  </label>
                  <DateTimePicker
                    name="returnDateFilter"
                    label="Narrow by return date"
                    showTime={false}
                    value={walkInReturnDate}
                    onChange={setWalkInReturnDate}
                    min={
                      walkInOutboundFlight
                        ? toFlightYmd(walkInOutboundFlight.departureAt)
                        : undefined
                    }
                    wrapperClassName="sm:col-span-2"
                    helper={
                      walkInReturnDate
                        ? `${walkInReturnDateMatchCount} flight${
                            walkInReturnDateMatchCount === 1 ? "" : "s"
                          } on this date are listed first — every other return stays in the list.`
                        : "Optional. Matching flights move to the top of the list; every other return stays visible."
                    }
                  />
                  {walkInReturnDate ? (
                    <button
                      type="button"
                      onClick={() => setWalkInReturnDate("")}
                      className="text-xs font-medium text-accent underline-offset-2 hover:underline sm:col-span-2"
                    >
                      Show all return dates
                    </button>
                  ) : null}
                </>
              ) : null}
              {walkInTripType === "round_trip" &&
                walkInReturnChoice === CUSTOM_FLIGHT_VALUE && (
                  <CustomFlightFields
                    prefix="return"
                    fieldErrors={walkInSticky.fieldErrors}
                  />
                )}
              <SegmentedField
                name="cabinClass"
                label="Cabin"
                className="sm:col-span-2"
                value={walkInCabin}
                onChange={(next) => {
                  setWalkInCabin(next as CabinClass);
                  // Tier options are cabin-specific; drop a now-mismatched pick.
                  setWalkInFareProductId("");
                }}
                options={[
                  {
                    value: "economy",
                    label: "Economy",
                    hint: walkInCabinHint("economy"),
                  },
                  {
                    value: "business",
                    label: "Business",
                    hint: walkInCabinHint("business"),
                  },
                ]}
              />
              <label className="space-y-1 text-sm sm:col-span-2">
                <span className="text-xs uppercase tracking-[0.12em] text-muted">
                  Ticket type (optional)
                </span>
                <Combobox
                  name="fareProductId"
                  value={walkInFareProductId}
                  onChange={setWalkInFareProductId}
                  placeholder="Auto — use the flight's current ticket type"
                  searchPlaceholder="Ticket type…"
                  options={fareProductOptions}
                />
                <span className="block text-xs text-muted">
                  {walkInOutboundFlight
                    ? "Sell a specific ticket type on this flight instead of the current one. Round trip uses its round-trip price, and the return leg uses the same-named ticket type."
                    : "Pick the outbound flight first to choose one of its ticket types."}
                </span>
              </label>
              <details className="group sm:col-span-2">
                <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 text-sm font-medium text-accent [&::-webkit-details-marker]:hidden">
                  <span aria-hidden className="transition-transform group-open:rotate-180">
                    ▾
                  </span>
                  Override the price
                </summary>
                <label className="mt-3 block space-y-1 text-sm">
                  <span className="text-xs uppercase tracking-[0.12em] text-muted">
                    Custom total price (AUD)
                  </span>
                  <MoneyInput
                    name="customPriceAud"
                    placeholder="Leave blank to use system price"
                    value={walkInCustomPrice}
                    onChange={(e) => setWalkInCustomPrice(e.target.value)}
                    className={fieldClass}
                  />
                  <span className="block text-xs text-muted">
                    Overrides everything above — the fare release price and any
                    fare tier selected — with this exact total for the whole
                    booking (all seats/legs, before baggage).
                  </span>
                </label>
              </details>
              <input
                type="hidden"
                name="tzOffsetMinutes"
                value={new Date().getTimezoneOffset()}
              />
              </FormSection>

              <FormSection
                title="Travellers"
                description="The lead contact receives the confirmation email; everyone else is listed on the documents."
              >
              <div className="sm:col-span-2 space-y-3">
                <p className="text-xs font-semibold uppercase tracking-[0.1em] text-muted">
                  Primary passenger (contact)
                </p>
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className="space-y-1 text-sm">
                    <span className="text-xs uppercase tracking-[0.12em] text-muted">
                      Passenger name
                    </span>
                    <input
                      name="passengerName"
                      required
                      data-field-key="passengerName"
                      aria-invalid={
                        walkInSticky.fieldErrors.passengerName ? true : undefined
                      }
                      className={labeledControlClass(
                        fieldClass,
                        walkInSticky.fieldErrors.passengerName,
                      )}
                    />
                    <FieldError error={walkInSticky.fieldErrors.passengerName} />
                  </label>
                  <label className="space-y-1 text-sm">
                    <span className="text-xs uppercase tracking-[0.12em] text-muted">
                      Email
                    </span>
                    <input
                      name="email"
                      type="email"
                      required
                      data-field-key="email"
                      aria-invalid={
                        walkInSticky.fieldErrors.email ? true : undefined
                      }
                      className={labeledControlClass(
                        fieldClass,
                        walkInSticky.fieldErrors.email,
                      )}
                    />
                    <FieldError error={walkInSticky.fieldErrors.email} />
                  </label>
                  <label className="space-y-1 text-sm">
                    <span className="text-xs uppercase tracking-[0.12em] text-muted">
                      Phone
                    </span>
                    <input name="passengerPhone" className={fieldClass} />
                  </label>
                  <label className="space-y-1 text-sm">
                    <span className="text-xs uppercase tracking-[0.12em] text-muted">
                      Passport
                    </span>
                    <input name="passportNumber" className={fieldClass} />
                  </label>
                  <label className="space-y-1 text-sm sm:col-span-2">
                    <span className="text-xs uppercase tracking-[0.12em] text-muted">
                      Nationality
                    </span>
                    <input name="nationality" className={fieldClass} />
                  </label>
                  <div className="sm:col-span-2 border-t border-line pt-4">
                    <input type="hidden" name="docStagingToken" value={walkInDocToken} />
                    <PassengerDocsFields
                      heading={false}
                      who="the lead passenger"
                      uploadFields={{ scope: "walkin", stagingToken: walkInDocToken, travellerKey: "lead" }}
                      docs={walkInDocs.lead ?? { passport: null, visa: null }}
                      onDocs={(next) => walkInDocuments.onDocs("lead", next)}
                      visa={walkInLeadVisa}
                      onVisa={setWalkInLeadVisa}
                      expiry={walkInLeadExpiry}
                      onExpiry={setWalkInLeadExpiry}
                      travelYmd={walkInDocuments.travelYmd}
                      names={{ noVisa: "noVisa_lead", reason: "visaReason_lead", other: "visaReasonOther_lead", expiry: "passportExpiry_lead" }}
                      errors={{
                        passport: walkInSticky.fieldErrors.passportDoc_lead,
                        visa: walkInSticky.fieldErrors.visaDoc_lead,
                        reason: walkInSticky.fieldErrors.visaReason_lead,
                        expiry: walkInSticky.fieldErrors.passportExpiry_lead,
                      }}
                      fieldKeys={{ passport: "passportDoc_lead", visa: "visaDoc_lead", reason: "visaReason_lead" }}
                    />
                  </div>
                  {walkInBagOptions.length > 0 ? (
                    <div className="sm:col-span-2">
                      <StaffBaggageSelect
                        name="leadPassengerBaggage"
                        value={walkInLeadBag}
                        onChange={setWalkInLeadBag}
                        options={walkInBagOptions}
                        flights={walkInFlights}
                        selectClassName={fieldClass}
                      />
                    </div>
                  ) : null}
                </div>
              </div>

              <div className="sm:col-span-2 space-y-4">
                <PassengerGroupFields
                  type="adult"
                  prefix="extra"
                  items={walkInAdults}
                  documents={walkInDocuments}
                  onChange={setWalkInAdults}
                  baggageOptions={walkInBagOptions}
                  baggageFlights={walkInFlights}
                  canChangeCount
                  fieldErrors={walkInSticky.fieldErrors}
                  description="Extra adults each get a seat and use the adult fare. Listed on travel docs and invoice."
                />
                <PassengerGroupFields
                  type="child"
                  prefix="child"
                  items={walkInChildren}
                  documents={walkInDocuments}
                  onChange={setWalkInChildren}
                  baggageOptions={walkInBagOptions}
                  baggageFlights={walkInFlights}
                  canChangeCount
                  priceMode="auto"
                  autoPriceAud={walkInChildPriceAud}
                  autoRateBps={companionFareRates.childRateBps}
                  fieldErrors={walkInSticky.fieldErrors}
                  description={`Children get a seat at ${formatRateBps(companionFareRates.childRateBps)} of the adult fare. Date of birth is required — 2–11 years old on the departure date.`}
                />
                <PassengerGroupFields
                  type="infant"
                  prefix="infant"
                  items={walkInInfants}
                  documents={walkInDocuments}
                  onChange={setWalkInInfants}
                  canChangeCount
                  priceMode="auto"
                  autoPriceAud={walkInInfantPriceAud}
                  autoRateBps={companionFareRates.infantRateBps}
                  fieldErrors={walkInSticky.fieldErrors}
                  description={`Infants get a ticket at ${formatRateBps(companionFareRates.infantRateBps)} of the adult fare but no seat. ${INFANT_BAGGAGE_POLICY} Date of birth is required — under 2 years on the departure date.`}
                />
                <p className="text-sm text-muted">
                  Seats (adults + children):{" "}
                  <span className="font-medium text-foreground">
                    {1 + walkInAdults.length + walkInChildren.length}
                  </span>
                  {walkInInfants.length > 0 ? (
                    <>
                      {" "}
                      · Infants (no seat):{" "}
                      <span className="font-medium text-foreground">
                        {walkInInfants.length}
                      </span>
                    </>
                  ) : null}
                  {walkInAdultUnitCents > 0 ? (
                    <>
                      {" "}
                      · Party fare:{" "}
                      <span className="font-medium text-foreground">
                        {formatAud(walkInPartyTotalCents)}
                      </span>
                      <span className="text-xs">
                        {" "}
                        ({formatAud(walkInAdultUnitCents)} adult ·{" "}
                        {formatAud(childFareCents(walkInAdultUnitCents, companionFareRates))} child ·{" "}
                        {formatAud(infantFareCents(walkInAdultUnitCents, companionFareRates))}{" "}
                        infant)
                      </span>
                    </>
                  ) : null}
                </p>
              </div>
              </FormSection>

              <FormSection
                title="Special assistance"
                description="Optional. We'll pass this to the airline so they can arrange help at the airport or on board."
              >
                <SpecialAssistanceFields fieldClass={fieldClass} />
              </FormSection>

              <FormSection
                title="Payment"
                description="Cash and card are marked paid immediately. Bank transfer holds the seats until the expiry you set."
              >
              <SegmentedField
                name="bookingSource"
                label="How was this booked?"
                className="sm:col-span-2"
                defaultValue="walk_in"
                options={[
                  { value: "walk_in", label: "Walk-in", hint: "Counter or phone booking." },
                  {
                    value: "online",
                    label: "Online",
                    hint: "Entered on the customer's behalf.",
                  },
                ]}
              />
              <SegmentedField
                name="paymentMethod"
                label="Payment method"
                className="sm:col-span-2"
                value={walkInPaymentMethod}
                onChange={(next) =>
                  setWalkInPaymentMethod(
                    next as "cash" | "card" | "bank_transfer",
                  )
                }
                options={[
                  { value: "cash", label: "Cash", hint: "Marked paid now." },
                  {
                    value: "card",
                    label: "Credit card",
                    hint: "Taken at the counter — marked paid now.",
                  },
                  {
                    value: "bank_transfer",
                    label: "Bank transfer",
                    hint: "Unpaid seat hold until the expiry you set below.",
                  },
                ]}
              />
              {walkInPaymentMethod === "bank_transfer" ? (
                <DateTimePicker
                  name="holdExpiresAt"
                  label="Seat hold expires"
                  required
                  wrapperClassName="sm:col-span-2"
                  error={walkInSticky.fieldErrors.holdExpiresAt}
                  defaultValue={toDateTimeLocalValue(
                    bankHoldExpiresAt(new Date(), 48),
                  )}
                  helper={
                    walkInSticky.fieldErrors.holdExpiresAt
                      ? undefined
                      : "Seats stay reserved until this time. Not shown on the invoice — set an invoice due date separately if needed."
                  }
                />
              ) : null}
              <div className="space-y-3 sm:col-span-2">
                {/* "auto" lets the server apply the rule at the moment of
                    booking (e.g. a form opened on 31 Dec, sent on 1 Jan). */}
                <input
                  type="hidden"
                  name="gstChoice"
                  value={walkInGstChoice === null && walkInCustomGstCents === 0 ? "auto" : "manual"}
                />
                <GstModeFields
                  value={walkInGstMode}
                  onChange={(mode) =>
                    setWalkInGstChoice(mode === walkInGstRule.mode ? null : mode)
                  }
                  note={
                    walkInGstOverridden ? (
                      <span className="text-accent-red">
                        Changed from the automatic setting ({gstModeLabel(walkInGstRule.mode)}). This is
                        recorded in the audit log.{" "}
                        <button
                          type="button"
                          onClick={() => {
                            setWalkInGstChoice(null);
                            setWalkInCustomGst("");
                          }}
                          className="font-semibold underline underline-offset-2"
                        >
                          Use automatic
                        </button>
                      </span>
                    ) : (
                      <>Automatic: {walkInGstRule.reason}</>
                    )
                  }
                />
                <details className="group">
                  <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 text-sm font-medium text-accent [&::-webkit-details-marker]:hidden">
                    <span aria-hidden className="transition-transform group-open:rotate-180">
                      ▾
                    </span>
                    Set an exact GST amount instead
                  </summary>
                  <label className="mt-3 block space-y-1 text-sm">
                    <span className="text-xs uppercase tracking-[0.12em] text-muted">
                      Custom GST (AUD)
                    </span>
                    <MoneyInput
                      name="customGstAud"
                      value={walkInCustomGst}
                      onChange={(e) => setWalkInCustomGst(e.target.value)}
                      className={fieldClass}
                    />
                    <span className="block text-xs text-muted">
                      Leave blank to use the GST option above. An amount here is
                      added on top of the fare instead of 10%.
                    </span>
                  </label>
                </details>

                <div
                  className="rounded-card border border-line bg-background/60 p-4 text-sm"
                  aria-live="polite"
                >
                  <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted">
                    Payment summary
                  </p>
                  {walkInCharge.fareCents > 0 || walkInUsingCustomPrice ? (
                    <dl className="mt-2 space-y-1">
                      <div className="flex justify-between gap-4">
                        <dt className="text-muted">
                          {walkInUsingCustomPrice ? "Fare (custom price)" : "Fare"}
                        </dt>
                        <dd className="tabular-nums">{formatAud(walkInCharge.fareCents)}</dd>
                      </div>
                      {walkInCharge.baggageCents > 0 ? (
                        <div className="flex justify-between gap-4">
                          <dt className="text-muted">Extra baggage</dt>
                          <dd className="tabular-nums">{formatAud(walkInCharge.baggageCents)}</dd>
                        </div>
                      ) : null}
                      {walkInCharge.serviceFeeCents > 0 ? (
                        <div className="flex justify-between gap-4">
                          <dt className="text-muted">Card service charge (2.2%)</dt>
                          <dd className="tabular-nums">{formatAud(walkInCharge.serviceFeeCents)}</dd>
                        </div>
                      ) : null}
                      <div className="flex justify-between gap-4">
                        <dt className="text-muted">
                          {walkInCharge.gstOverrideCents > 0
                            ? "GST (custom amount)"
                            : walkInGstMode === "inclusive"
                              ? "GST included (10%)"
                              : walkInGstMode === "exclusive"
                                ? "GST (10%)"
                                : "GST"}
                        </dt>
                        <dd className="tabular-nums">
                          {walkInGstMode === "none" && walkInCharge.gstOverrideCents === 0
                            ? "None"
                            : formatAud(walkInCharge.gstCents)}
                        </dd>
                      </div>
                      <div className="flex justify-between gap-4 border-t border-line pt-1.5 font-semibold">
                        <dt>Total (AUD)</dt>
                        <dd className="tabular-nums">{formatAud(walkInCharge.totalCents)}</dd>
                      </div>
                    </dl>
                  ) : (
                    <p className="mt-2 text-muted">
                      Choose a flight and ticket type (or enter a custom price) to see the total.
                    </p>
                  )}
                </div>
              </div>
              </FormSection>

              <div className="sm:col-span-2 space-y-3">
                {walkInSticky.formError ? (
                  <Alert tone="danger">{walkInSticky.formError}</Alert>
                ) : null}
                <SubmitButton
                  pending={walkInSticky.pending}
                  pendingLabel="Creating booking…"
                  className="btn-grad inline-flex min-h-10 items-center rounded-control px-5 text-sm font-semibold text-white transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                >
                  Create walk-in booking
                </SubmitButton>
              </div>
            </form>
          </div>

          <BulkSelectBar
            count={bookingBulk.selected.size}
            itemLabel="booking"
            pending={bulkPending}
            onDelete={bulkDeleteBookings}
            onClear={bookingBulk.clear}
          />

          {bookings.length === 0 ? (
            <div className="border border-dashed border-line bg-surface/70 px-6 py-14 text-center text-sm text-muted">
              No bookings yet.
            </div>
          ) : (
            <>
            <ListFilterBar
              query={bookingQuery}
              onQueryChange={setBookingQuery}
              placeholder="Search ref, ticket, name, email, phone, flight…"
              chips={[
                { value: "all", label: "All", count: bookings.length },
                {
                  value: "confirmed",
                  label: "Confirmed",
                  count: bookings.filter((b) => b.status === "confirmed").length,
                },
                {
                  value: "unpaid_bank",
                  label: "Awaiting payment",
                  count: bookings.filter(
                    (b) =>
                      b.paymentMethod === "bank_transfer" &&
                      b.status === "pending_payment",
                  ).length,
                },
                {
                  value: "cancelled",
                  label: "Cancelled",
                  count: bookings.filter((b) => b.status === "cancelled").length,
                },
                {
                  value: "hold_expired",
                  label: "Expired",
                  count: bookings.filter((b) => b.status === "hold_expired")
                    .length,
                },
              ]}
              activeChip={bookingFilter}
              onChipChange={setBookingFilter}
              resultCount={visibleBookings.length}
              totalCount={bookings.length}
              itemLabel="booking"
            />

            {visibleBookings.length === 0 ? (
              <NoMatches
                label="No bookings match that search."
                onReset={() => {
                  setBookingQuery("");
                  setBookingFilter("all");
                }}
              />
            ) : (
            <TableWrap>
              <Table className="min-w-[1040px]">
                <THead>
                  <Tr>
                    <Th>
                      <SelectAllCheckbox
                        allSelected={bookingBulk.allSelected}
                        someSelected={bookingBulk.someSelected}
                        onToggle={bookingBulk.toggleAll}
                      />
                    </Th>
                    <Th>Ref</Th>
                    <Th>Status</Th>
                    <Th>Payment</Th>
                    <Th>Source</Th>
                    <Th>Customer</Th>
                    <Th>Cabin</Th>
                    <Th>Flights</Th>
                    <Th align="right">Amount</Th>
                    <Th align="right">Actions</Th>
                  </Tr>
                </THead>
                <TBody>
                  {visibleBookings.map((b) => (
                    <Tr key={b.id}>
                      <Td>
                        <input
                          type="checkbox"
                          aria-label={`Select ${b.bookingRef}`}
                          checked={bookingBulk.selected.has(b.id)}
                          onChange={() => bookingBulk.toggle(b.id)}
                          className="size-4 accent-accent-deep"
                        />
                      </Td>
                      <Td>
                        <p className="font-medium">{b.bookingRef}</p>
                        <p className="text-xs text-muted">{b.ticketNumber}</p>
                      </Td>
                      <Td>
                        <Badge
                          tone={
                            b.status === "confirmed"
                              ? "success"
                              : b.status === "pending_payment"
                                ? "info"
                                : b.status === "cancelled"
                                  ? "danger"
                                  : "neutral"
                          }
                        >
                          {b.status.replaceAll("_", " ")}
                        </Badge>
                        {b.status === "cancelled" && b.cancelledAt ? (
                          <p className="mt-1 text-xs text-muted">
                            Cancelled{" "}
                            {new Date(b.cancelledAt).toLocaleDateString("en-AU")}
                            {b.cancelledBy
                              ? ` by ${b.cancelledBy === "sub_admin" ? "Sub-admin" : b.cancelledBy === "admin" ? "Admin" : b.cancelledBy}`
                              : ""}
                            {b.cancellationReason
                              ? ` · ${cancellationReasonLabel(b.cancellationReason)}`
                              : ""}
                            {b.cancellationNote ? (
                              <>
                                <br />“{b.cancellationNote}”
                              </>
                            ) : null}
                            <br />
                            {b.cancellationEmailSentAt
                              ? "Customer emailed"
                              : "Customer not emailed"}
                          </p>
                        ) : null}
                        {b.holdExpiresAt && b.status === "pending_payment" ? (
                          <p className="mt-1 text-xs text-muted">
                            Hold until{" "}
                            {new Date(b.holdExpiresAt).toLocaleString("en-AU")}
                          </p>
                        ) : null}
                      </Td>
                      <Td muted>
                        {b.paymentMethod === "card"
                          ? "Credit card"
                          : b.paymentMethod === "bank_transfer"
                            ? "Bank transfer"
                            : b.paymentMethod === "cash"
                              ? "Cash"
                              : "—"}
                      </Td>
                      <Td muted>
                        {b.source === "walk_in" ? "Walk-in" : "Online"}
                      </Td>
                      <Td>
                        <p>{b.passengerName}</p>
                        <p className="text-xs text-muted">{b.email}</p>
                        {(() => {
                          const kids =
                            b.passengers?.filter(
                              (p) => p.passengerType === "child",
                            ).length ?? 0;
                          const infants =
                            b.passengers?.filter(
                              (p) => p.passengerType === "infant",
                            ).length ?? 0;
                          const parts = [
                            b.seatsBooked > 1
                              ? `${b.seatsBooked} seats`
                              : null,
                            kids > 0
                              ? `${kids} ${kids === 1 ? "child" : "children"}`
                              : null,
                            infants > 0
                              ? `${infants} infant${infants === 1 ? "" : "s"}`
                              : null,
                          ].filter(Boolean);
                          return parts.length ? (
                            <p className="text-xs text-muted">
                              {parts.join(" · ")}
                            </p>
                          ) : null;
                        })()}
                        {hasSpecialAssistance(b.specialAssistance) ? (
                          <p className="text-xs text-muted">
                            Assistance:{" "}
                            {formatSpecialAssistance(b.specialAssistance)}
                          </p>
                        ) : null}
                        {b.passengers
                          ?.filter((p) => p.meal || p.extraBaggage)
                          .map((p, i) => (
                            <p key={`${p.fullName}-${i}`} className="text-xs text-muted">
                              {p.fullName}:{" "}
                              {[p.meal, p.extraBaggage ? `Extra baggage ${p.extraBaggage}` : ""]
                                .filter(Boolean)
                                .join(" · ")}
                            </p>
                          ))}
                      </Td>
                      <Td muted>
                        {b.flight.cabinClass === "business"
                          ? "Business"
                          : "Economy"}
                      </Td>
                      <Td muted>
                        {b.flight.flightNumber} {b.flight.origin}→
                        {b.flight.destination}
                        {b.returnFlight
                          ? ` · ${b.returnFlight.flightNumber} ${b.returnFlight.origin}→${b.returnFlight.destination}`
                          : ""}
                        {b.includedBaggageLabel ? (
                          <p className="mt-0.5 text-xs text-muted">
                            Included {b.includedBaggageLabel} · {CARRY_ON_LABEL}{" "}
                            carry-on
                          </p>
                        ) : (
                          <p className="mt-0.5 text-xs text-muted">
                            {CARRY_ON_LABEL} carry-on
                          </p>
                        )}
                        {(b.passengers?.some(
                          (p) => p.passengerType === "infant",
                        ) ??
                          false) ? (
                          <p className="mt-0.5 text-xs text-muted">
                            Infants: {infantBaggageSummaryLine()}
                          </p>
                        ) : null}
                        {b.extraBaggageKg > 0 ? (
                          <p className="mt-0.5 text-xs text-muted">
                            +{b.extraBaggageKg} extra bag
                            {b.extraBaggageKg === 1 ? "" : "s"}
                          </p>
                        ) : null}
                        {b.status !== "cancelled" &&
                        Boolean(b.flight.departureAt) &&
                        new Date(b.flight.departureAt!).getTime() > mountedAt &&
                        (b.passengers ?? []).some((p) => p.id && passengerDocsMissing({ documents: p.documents ?? [], visaNotRequiredReason: p.visaNotRequiredReason ?? "", passportExpiry: p.passportExpiry ?? "" })) ? (
                          <span className="mt-1 inline-block">
                            <Badge tone="danger">Passport / visa missing</Badge>
                          </span>
                        ) : null}
                      </Td>
                      <Td align="right" numeric className="font-medium">
                        {formatAud(b.amountPaidCents)}
                      </Td>
                      <Td align="right">
                        {/*
                          One visible action per row — the rest fold into the
                          overflow menu. Every form, handler and confirm() is
                          the same, only its position changed.
                        */}
                        <div className="flex items-center justify-end gap-1">
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => setEditingBookingId(b.id)}
                            >
                              Edit
                            </Button>

                          <Menu label={`Actions for ${b.bookingRef}`}>
                            {b.paymentMethod === "bank_transfer" &&
                            (b.status === "pending_payment" ||
                              b.status === "hold_expired" ||
                              b.status === "cancelled") ? (
                              <MenuItem>
                                <form action={markBookingPaidAction}>
                                  <input type="hidden" name="id" value={b.id} />
                                  <SubmitButton
                                    pendingLabel="Confirming…"
                                    onClick={
                                      b.status === "pending_payment"
                                        ? undefined
                                        : (e) => {
                                            if (
                                              !confirm(
                                                `Payment received after the hold expired. Re-hold seats if still available and mark ${b.bookingRef} paid?`,
                                              )
                                            ) {
                                              e.preventDefault();
                                            }
                                          }
                                    }
                                  >
                                    {b.status === "pending_payment"
                                      ? "Mark paid"
                                      : "Reactivate and mark paid"}
                                  </SubmitButton>
                                </form>
                              </MenuItem>
                            ) : null}
                            {(b.paymentMethod === "bank_transfer" &&
                              b.status === "hold_expired") ||
                            b.status === "cancelled" ? (
                              <MenuItem>
                                <form action={reactivateBookingAction}>
                                  <input type="hidden" name="id" value={b.id} />
                                  <SubmitButton
                                    pendingLabel="Reopening…"
                                    onClick={(e) => {
                                      if (
                                        !confirm(
                                          b.invoiceStatus === "paid" ||
                                            (!b.invoiceId &&
                                              b.paymentMethod !== "bank_transfer")
                                            ? `Reopen ${b.bookingRef} as confirmed and take the seats again? If those seats have already been sold, this will fail.`
                                            : `Reopen ${b.bookingRef} as unpaid and hold the seats again for 48 hours? If those seats have already been sold, this will fail.`,
                                        )
                                      ) {
                                        e.preventDefault();
                                      }
                                    }}
                                  >
                                    Reactivate booking
                                  </SubmitButton>
                                </form>
                              </MenuItem>
                            ) : null}
                            {b.paymentMethod === "bank_transfer" &&
                            b.status === "confirmed" ? (
                              <MenuItem>
                                <form action={markBookingUnpaidAction}>
                                  <input type="hidden" name="id" value={b.id} />
                                  <SubmitButton pendingLabel="Updating…">
                                    Mark unpaid
                                  </SubmitButton>
                                </form>
                              </MenuItem>
                            ) : null}
                            {b.paymentMethod === "card" ||
                            b.paymentMethod === "cash" ? (
                              <p className="px-3 py-2 text-xs text-muted">
                                Paid automatically at booking.
                              </p>
                            ) : null}
                            {b.status === "hold_expired" ? (
                              <p className="px-3 py-2 text-xs text-accent-red">
                                Hold expired — seats returned. Reactivate to
                                reopen, or mark paid if the transfer arrived late.
                              </p>
                            ) : null}

                            {b.status === "cancelled" && b.email ? (
                              <MenuItem>
                                <form action={sendBookingCancellationEmailAction}>
                                  <input type="hidden" name="id" value={b.id} />
                                  <SubmitButton
                                    pendingLabel="Sending…"
                                    confirmMessage={`Email ${b.email} that booking ${b.bookingRef} is cancelled?`}
                                  >
                                    {b.cancellationEmailSentAt
                                      ? "Resend cancellation email"
                                      : "Send cancellation email"}
                                  </SubmitButton>
                                </form>
                              </MenuItem>
                            ) : null}

                            <MenuDivider />
                            {canCancelBooking(b.status) ? (
                              <MenuItem tone="danger">
                                <button
                                  type="button"
                                  aria-haspopup="dialog"
                                  onClick={(e) => {
                                    cancelReturnFocusRef.current =
                                      e.currentTarget
                                        .closest("[data-menu-root]")
                                        ?.querySelector<HTMLElement>(
                                          "[data-menu-trigger]",
                                        ) ?? null;
                                    setCancellingBookingId(b.id);
                                  }}
                                >
                                  Cancel booking…
                                </button>
                              </MenuItem>
                            ) : null}
                            <MenuItem tone="danger">
                              <form action={deleteBookingAction}>
                                <input type="hidden" name="id" value={b.id} />
                                <SubmitButton
                                  pendingLabel="Deleting…"
                                  onClick={(e) => {
                                    if (
                                      !confirm(
                                        `Delete booking ${b.bookingRef} permanently? Its invoice (if any) is deleted too and both are recorded in the Deleted tab.`,
                                      )
                                    ) {
                                      e.preventDefault();
                                    }
                                  }}
                                >
                                  Delete
                                </SubmitButton>
                              </form>
                            </MenuItem>
                          </Menu>
                        </div>
                      </Td>
                    </Tr>
                  ))}
                </TBody>
              </Table>
            </TableWrap>
            )}
            </>
          )}
        </section>
      )}

      {tab === "invoices" && <InvoiceAdminPanel invoices={invoices} />}

      {tab === "cargo" && (
        <CargoAdminPanel
          submissions={cargoSubmissions}
          weightOptions={cargoWeightOptions}
          ticketTypes={ticketTypeChoices}
          canEditCatalogue={adminRole === "admin"}
        />
      )}

      {tab === "settings" && canAccessAdminTab(adminRole, "settings") && (
        <div className="space-y-5">
          <SettingsAdminPanel settings={settings} />
          <ExtraBaggageOptionsAdmin options={baggageOptions} />
        </div>
      )}

      {tab === "audit" && canAccessAdminTab(adminRole, "audit") && (
        <AuditLogAdminPanel rows={auditRows} />
      )}

      {tab === "passengers" && (
        passengerManifest || manifestOverview ? (
          <PassengerListAdminPanel
            manifest={passengerManifest}
            overview={manifestOverview}
            months={manifestMonths}
            sectors={manifestSectors}
          />
        ) : (
          <p className="text-sm text-muted">Loading passenger lists…</p>
        )
      )}

      {tab === "cancellations" && (
        <CancellationsAdminPanel
          rows={seatReviewQueue}
          overbooked={overbookedFlights}
          canDecide={adminRole === "admin"}
        />
      )}

      {tab === "deleted" && (
        <DeletedRecordsPanel
          deletedFlights={deletedFlights}
          records={deletedRecords}
        />
      )}

      </AdminShell>

      {cancellingBooking && (
        <CancelBookingDialog
          key={cancellingBooking.id}
          booking={{
            id: cancellingBooking.id,
            bookingRef: cancellingBooking.bookingRef,
            passengerName: cancellingBooking.passengerName,
            email: cancellingBooking.email,
            status: cancellingBooking.status,
            seatsBooked: cancellingBooking.seatsBooked,
            invoiceStatus: cancellingBooking.invoiceStatus,
            route: `${cancellingBooking.flight.flightNumber} ${cancellingBooking.flight.origin}→${cancellingBooking.flight.destination}${
              cancellingBooking.returnFlight
                ? ` · ${cancellingBooking.returnFlight.flightNumber} ${cancellingBooking.returnFlight.origin}→${cancellingBooking.returnFlight.destination}`
                : ""
            }`,
          }}
          onClose={closeCancelDialog}
          returnFocusRef={cancelReturnFocusRef}
        />
      )}

      {editingBooking && (
        <BookingEditModal
          booking={{
            id: editingBooking.id,
            bookingRef: editingBooking.bookingRef,
            ticketNumber: editingBooking.ticketNumber,
            passengerName: editingBooking.passengerName,
            email: editingBooking.email,
            passengerPhone: editingBooking.passengerPhone,
            passportNumber: editingBooking.passportNumber,
            nationality: editingBooking.nationality,
            seatsBooked: editingBooking.seatsBooked,
            extraBaggageKg: editingBooking.extraBaggageKg,
            specialAssistance: editingBooking.specialAssistance,
            fareReleaseName: editingBooking.fareReleaseName,
            amountPaidCents: editingBooking.amountPaidCents,
            status: editingBooking.status,
            paymentMethod: editingBooking.paymentMethod,
            holdExpiresAt: editingBooking.holdExpiresAt,
            passengers: editingBooking.passengers ?? [],
            flightId: editingBooking.flightId,
            returnFlightId: editingBooking.returnFlightId,
            cabinClass: editingBooking.flight.cabinClass,
            departureAt: editingBooking.flight.departureAt,
            flightLabel: `${editingBooking.flight.flightNumber} ${editingBooking.flight.origin}→${editingBooking.flight.destination}${
              editingBooking.returnFlight
                ? ` · ${editingBooking.returnFlight.flightNumber} ${editingBooking.returnFlight.origin}→${editingBooking.returnFlight.destination}`
                : ""
            }`,
          }}
          flightOptions={bookingEditFlightOptions}
          companionFareRates={companionFareRates}
          onClose={() => setEditingBookingId(null)}
        />
      )}
    </div>
  );
}
