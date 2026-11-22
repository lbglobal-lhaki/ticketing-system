/**
 * Pure passenger-list helpers and types, shared by the server loader, the
 * admin panel and the PDF export. No database access, so it is unit-tested.
 *
 * Filtering lives here (not in the panel) so the PDF download is guaranteed
 * to contain exactly the rows the admin was looking at.
 */

export type ManifestSector = { origin: string; destination: string; key: string };

/** URL value for "every sector" in the sector picker. */
export const ALL_SECTORS = "all";

export type PassengerKind = "adult" | "child" | "infant";

export type ManifestRow = {
  flightId: string;
  flightNumber: string;
  origin: string;
  destination: string;
  departureAt: string;
  leg: "outbound" | "return";
  bookingId: string;
  bookingRef: string;
  passengerRef: string;
  ticketNumber: string;
  bookingStatus: string;
  paymentMethod: string;
  passengerName: string;
  passengerKind: PassengerKind;
  /** Display label: Adult / Child / Infant. */
  passengerType: string;
  dateOfBirth: string | null;
  passportNumber: string;
  nationality: string;
  phone: string;
  email: string;
  seat: string;
  /** Summary line, e.g. "Vegetarian · Allergies: Nuts". */
  meal: string;
  /** "veg" | "non_veg" | "" — for catering counts. */
  mealPreference: string;
  mealAllergies: string;
  mealNote: string;
  extraBaggage: string;
  extraBaggageKg: number;
  specialAssistance: string;
};

export type ManifestFlight = {
  id: string;
  flightNumber: string;
  origin: string;
  destination: string;
  departureAt: string;
  totalSeats: number;
  passengerCount: number;
  seatedCount: number;
};

export type PassengerManifest = {
  month: string;
  /** null = every sector. */
  sector: ManifestSector | null;
  flights: ManifestFlight[];
  rows: ManifestRow[];
};

export function sectorKey(origin: string, destination: string) {
  return `${origin}-${destination}`;
}

export function parseSectorKey(raw: string | null | undefined): ManifestSector | null {
  const m = /^([A-Z]{3})-([A-Z]{3})$/.exec(String(raw ?? "").trim().toUpperCase());
  if (!m || m[1] === m[2]) return null;
  return { origin: m[1]!, destination: m[2]!, key: `${m[1]}-${m[2]}` };
}

export function sectorLabel(sector: ManifestSector | null) {
  return sector ? `${sector.origin} → ${sector.destination}` : "All sectors";
}

/** "2026-11" → [start, end) in UTC; null for anything malformed. */
export function monthRange(raw: string | null | undefined): { month: string; start: Date; end: Date } | null {
  const m = /^(\d{4})-(\d{2})$/.exec(String(raw ?? "").trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12 || year < 2000 || year > 2100) return null;
  return {
    month: `${m[1]}-${m[2]}`,
    start: new Date(Date.UTC(year, month - 1, 1)),
    end: new Date(Date.UTC(year, month, 1)),
  };
}

export function currentMonthKey(now = new Date()) {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** "2026-11" → "November 2026". */
export function monthLabel(key: string) {
  const range = monthRange(key);
  if (!range) return key;
  return range.start.toLocaleDateString("en-AU", { month: "long", year: "numeric", timeZone: "UTC" });
}

/** Neighbouring month key, for previous / next buttons. */
export function shiftMonth(key: string, delta: number) {
  const range = monthRange(key) ?? monthRange(currentMonthKey())!;
  const d = new Date(range.start);
  d.setUTCMonth(d.getUTCMonth() + delta);
  return currentMonthKey(d);
}

/* --------------------------------------------------------------- filters */

export type ManifestStatusFilter = "all" | "confirmed" | "awaiting";
export type ManifestTypeFilter = "all" | PassengerKind;
export type ManifestSort = "departure" | "name" | "booking" | "seat";

export const MANIFEST_FLAGS = [
  { value: "meal", label: "Meal requests" },
  { value: "allergy", label: "Allergies" },
  { value: "baggage", label: "Extra baggage" },
  { value: "assistance", label: "Special assistance" },
  { value: "missing_passport", label: "Missing passport" },
] as const;
export type ManifestFlag = (typeof MANIFEST_FLAGS)[number]["value"];

export const MANIFEST_SORTS: Array<{ value: ManifestSort; label: string }> = [
  { value: "departure", label: "Flight & booking" },
  { value: "name", label: "Passenger name (A–Z)" },
  { value: "booking", label: "Booking reference" },
  { value: "seat", label: "Seat number" },
];

export type ManifestFilters = {
  q: string;
  /** "" = every flight in the list. */
  flightId: string;
  status: ManifestStatusFilter;
  type: ManifestTypeFilter;
  /** Every selected flag must match (they narrow, not widen). */
  flags: ManifestFlag[];
  sort: ManifestSort;
};

export const DEFAULT_MANIFEST_FILTERS: ManifestFilters = {
  q: "",
  flightId: "",
  status: "all",
  type: "all",
  flags: [],
  sort: "departure",
};

export const MANIFEST_SEARCH_MAX = 100;

/**
 * URL params owned by the Passenger lists tab. The search is `pq`, not `q`,
 * because the Bookings tab already reads `q` for its own search box.
 */
export const MANIFEST_URL_PARAMS = ["month", "sector", "view", "pq", "flight", "status", "type", "flags", "sort"] as const;

type ParamReader = { get(name: string): string | null };

function oneOf<T extends string>(value: string | null, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

/** Untrusted URL params → filters. Unknown values fall back to defaults. */
export function manifestFiltersFromParams(params: ParamReader): ManifestFilters {
  const flagValues = MANIFEST_FLAGS.map((f) => f.value) as ManifestFlag[];
  const flags = String(params.get("flags") ?? "")
    .split(",")
    .map((f) => f.trim())
    .filter((f): f is ManifestFlag => flagValues.includes(f as ManifestFlag));
  return {
    q: String(params.get("pq") ?? "").trim().slice(0, MANIFEST_SEARCH_MAX),
    flightId: String(params.get("flight") ?? "").trim().slice(0, 64),
    status: oneOf(params.get("status"), ["all", "confirmed", "awaiting"] as const, "all"),
    type: oneOf(params.get("type"), ["all", "adult", "child", "infant"] as const, "all"),
    flags: [...new Set(flags)],
    sort: oneOf(params.get("sort"), ["departure", "name", "booking", "seat"] as const, "departure"),
  };
}

/** Filters → URL params, leaving defaults out so links stay short. */
export function manifestFiltersToParams(f: ManifestFilters, into = new URLSearchParams()) {
  const set = (key: string, value: string, isDefault: boolean) => {
    if (isDefault || !value) into.delete(key);
    else into.set(key, value);
  };
  set("pq", f.q.trim(), !f.q.trim());
  set("flight", f.flightId, !f.flightId);
  set("status", f.status, f.status === "all");
  set("type", f.type, f.type === "all");
  set("flags", f.flags.join(","), f.flags.length === 0);
  set("sort", f.sort, f.sort === "departure");
  return into;
}

/** How many filters narrow the list (sorting doesn't count). */
export function activeFilterCount(f: ManifestFilters) {
  return (
    (f.q.trim() ? 1 : 0) +
    (f.flightId ? 1 : 0) +
    (f.status !== "all" ? 1 : 0) +
    (f.type !== "all" ? 1 : 0) +
    f.flags.length
  );
}

export function isAwaitingPayment(row: Pick<ManifestRow, "bookingStatus">) {
  return row.bookingStatus !== "confirmed";
}

function rowHasFlag(r: ManifestRow, flag: ManifestFlag) {
  switch (flag) {
    case "meal":
      return r.meal.trim() !== "";
    case "allergy":
      return r.mealAllergies.trim() !== "";
    case "baggage":
      return r.extraBaggageKg > 0 || r.extraBaggage.trim() !== "";
    case "assistance":
      return r.specialAssistance.trim() !== "";
    case "missing_passport":
      return r.passportNumber.trim() === "";
  }
}

const squash = (s: string) => s.toLowerCase().replace(/\s+/g, "");

function matchesSearch(r: ManifestRow, q: string) {
  const needle = squash(q);
  if (!needle) return true;
  return [
    r.passengerName,
    r.passengerRef,
    r.bookingRef,
    r.ticketNumber,
    r.passportNumber,
    r.nationality,
    r.phone,
    r.email,
    r.flightNumber,
    r.seat,
  ].some((v) => squash(v ?? "").includes(needle));
}

/** "12A" → [12, "A"]; empty seats sort last. */
function seatSortKey(seat: string): [number, string] {
  const m = /^(\d+)\s*([A-Z]*)$/i.exec(seat.trim());
  if (!m) return [seat.trim() ? 9_998 : 9_999, seat.toUpperCase()];
  return [Number(m[1]), m[2]!.toUpperCase()];
}

function compareRows(sort: ManifestSort) {
  const byFlight = (a: ManifestRow, b: ManifestRow) =>
    a.departureAt.localeCompare(b.departureAt) || a.flightNumber.localeCompare(b.flightNumber);
  return (a: ManifestRow, b: ManifestRow) => {
    switch (sort) {
      case "name":
        return a.passengerName.localeCompare(b.passengerName, "en", { sensitivity: "base" }) || byFlight(a, b);
      case "booking":
        return a.bookingRef.localeCompare(b.bookingRef) || byFlight(a, b);
      case "seat": {
        const [an, al] = seatSortKey(a.seat);
        const [bn, bl] = seatSortKey(b.seat);
        return byFlight(a, b) || an - bn || al.localeCompare(bl);
      }
      default:
        return byFlight(a, b) || a.bookingRef.localeCompare(b.bookingRef);
    }
  };
}

/** Filter, then sort. Stable, so a booking's passengers keep their order. */
export function filterManifestRows(rows: ManifestRow[], f: ManifestFilters): ManifestRow[] {
  return rows
    .filter((r) => {
      if (f.flightId && r.flightId !== f.flightId) return false;
      if (f.status === "confirmed" && isAwaitingPayment(r)) return false;
      if (f.status === "awaiting" && !isAwaitingPayment(r)) return false;
      if (f.type !== "all" && r.passengerKind !== f.type) return false;
      if (!f.flags.every((flag) => rowHasFlag(r, flag))) return false;
      return matchesSearch(r, f.q);
    })
    .sort(compareRows(f.sort));
}

/** Plain-English lines describing the active filters (PDF subtitle). */
export function describeManifestFilters(f: ManifestFilters, flights: ManifestFlight[]): string[] {
  const lines: string[] = [];
  if (f.flightId) {
    const flight = flights.find((x) => x.id === f.flightId);
    lines.push(`Flight ${flight ? flight.flightNumber : "(not in this list)"}`);
  }
  if (f.status === "confirmed") lines.push("Confirmed bookings only");
  if (f.status === "awaiting") lines.push("Awaiting payment only");
  if (f.type !== "all") lines.push(`${f.type === "adult" ? "Adults" : f.type === "child" ? "Children" : "Infants"} only`);
  for (const flag of f.flags) {
    lines.push(MANIFEST_FLAGS.find((x) => x.value === flag)!.label);
  }
  if (f.q.trim()) lines.push(`Search “${f.q.trim()}”`);
  return lines;
}

/* --------------------------------------------------------------- summary */

export type ManifestSummary = {
  passengers: number;
  bookings: number;
  adults: number;
  children: number;
  infants: number;
  /** Adults + children: infants travel on a lap. */
  seated: number;
  confirmed: number;
  awaiting: number;
  vegMeals: number;
  nonVegMeals: number;
  /** Adults/children who stated no meal preference. */
  noMealPreference: number;
  allergies: number;
  extraBaggage: number;
  extraBaggageKg: number;
  assistance: number;
  missingPassport: number;
};

export function summariseManifest(rows: ManifestRow[]): ManifestSummary {
  const s: ManifestSummary = {
    passengers: rows.length,
    bookings: new Set(rows.map((r) => r.bookingId)).size,
    adults: 0,
    children: 0,
    infants: 0,
    seated: 0,
    confirmed: 0,
    awaiting: 0,
    vegMeals: 0,
    nonVegMeals: 0,
    noMealPreference: 0,
    allergies: 0,
    extraBaggage: 0,
    extraBaggageKg: 0,
    assistance: 0,
    missingPassport: 0,
  };
  for (const r of rows) {
    if (r.passengerKind === "adult") s.adults += 1;
    else if (r.passengerKind === "child") s.children += 1;
    else s.infants += 1;
    if (r.passengerKind !== "infant") {
      s.seated += 1;
      if (r.mealPreference === "veg") s.vegMeals += 1;
      else if (r.mealPreference === "non_veg") s.nonVegMeals += 1;
      else s.noMealPreference += 1;
    }
    if (isAwaitingPayment(r)) s.awaiting += 1;
    else s.confirmed += 1;
    if (rowHasFlag(r, "allergy")) s.allergies += 1;
    if (rowHasFlag(r, "baggage")) {
      s.extraBaggage += 1;
      s.extraBaggageKg += Math.max(0, r.extraBaggageKg);
    }
    if (rowHasFlag(r, "assistance")) s.assistance += 1;
    if (rowHasFlag(r, "missing_passport")) s.missingPassport += 1;
  }
  return s;
}

export type ManifestFlightGroup = {
  flight: ManifestFlight;
  rows: ManifestRow[];
};

/** Rows grouped under their flight, in departure order; empty flights dropped. */
export function groupRowsByFlight(flights: ManifestFlight[], rows: ManifestRow[]): ManifestFlightGroup[] {
  const byFlight = new Map<string, ManifestRow[]>();
  for (const r of rows) {
    const list = byFlight.get(r.flightId);
    if (list) list.push(r);
    else byFlight.set(r.flightId, [r]);
  }
  return [...flights]
    .sort((a, b) => a.departureAt.localeCompare(b.departureAt) || a.flightNumber.localeCompare(b.flightNumber))
    .filter((f) => byFlight.has(f.id))
    .map((flight) => ({ flight, rows: byFlight.get(flight.id)! }));
}

/** Seats taken as a whole percentage, capped for the progress bar. */
export function loadFactorPct(seated: number, totalSeats: number) {
  if (totalSeats <= 0) return 0;
  return Math.min(100, Math.round((seated / totalSeats) * 100));
}

/* -------------------------------------------------------------- overview */

export type ManifestOverviewCell = {
  sector: ManifestSector;
  flights: number;
  passengers: number;
  seated: number;
  capacity: number;
  awaiting: number;
};

export type ManifestOverviewMonth = {
  month: string;
  /** Only sectors that fly this month, in sector order. */
  cells: ManifestOverviewCell[];
  flights: number;
  passengers: number;
  seated: number;
  capacity: number;
  awaiting: number;
};

export type ManifestOverview = {
  sectors: ManifestSector[];
  /** Newest month first. */
  months: ManifestOverviewMonth[];
};

export type OverviewFlightInput = {
  id: string;
  origin: string;
  destination: string;
  departureAt: Date;
  totalSeats: number;
};

export type OverviewBookingInput = {
  status: string;
  flightId: string;
  returnFlightId: string | null;
  /** Passenger types; empty for legacy single-passenger bookings. */
  passengerTypes: string[];
};

/**
 * Every month × sector with its flight count, passengers and seats sold.
 * A round trip counts once on each flight it uses, like the lists themselves.
 */
export function buildManifestOverview(
  flights: OverviewFlightInput[],
  bookings: OverviewBookingInput[],
): ManifestOverview {
  const perFlight = new Map<string, { passengers: number; seated: number; awaiting: number }>();
  const bump = (flightId: string, b: OverviewBookingInput) => {
    const types = b.passengerTypes.length > 0 ? b.passengerTypes : ["adult"];
    const seated = types.filter((t) => t !== "infant").length;
    const cur = perFlight.get(flightId) ?? { passengers: 0, seated: 0, awaiting: 0 };
    cur.passengers += types.length;
    cur.seated += seated;
    if (b.status !== "confirmed") cur.awaiting += types.length;
    perFlight.set(flightId, cur);
  };
  for (const b of bookings) {
    bump(b.flightId, b);
    if (b.returnFlightId && b.returnFlightId !== b.flightId) bump(b.returnFlightId, b);
  }

  const sectorsByKey = new Map<string, ManifestSector>();
  const months = new Map<string, Map<string, ManifestOverviewCell>>();
  for (const f of flights) {
    const key = sectorKey(f.origin, f.destination);
    const sector = sectorsByKey.get(key) ?? { origin: f.origin, destination: f.destination, key };
    sectorsByKey.set(key, sector);
    const month = currentMonthKey(f.departureAt);
    const cells = months.get(month) ?? new Map<string, ManifestOverviewCell>();
    months.set(month, cells);
    const cell = cells.get(key) ?? { sector, flights: 0, passengers: 0, seated: 0, capacity: 0, awaiting: 0 };
    const counts = perFlight.get(f.id);
    cell.flights += 1;
    cell.capacity += Math.max(0, f.totalSeats);
    cell.passengers += counts?.passengers ?? 0;
    cell.seated += counts?.seated ?? 0;
    cell.awaiting += counts?.awaiting ?? 0;
    cells.set(key, cell);
  }

  const sectors = [...sectorsByKey.values()].sort((a, b) => a.key.localeCompare(b.key));
  return {
    sectors,
    months: [...months.entries()]
      .sort(([a], [b]) => b.localeCompare(a))
      .map(([month, cells]) => {
        const list = sectors.map((s) => cells.get(s.key)).filter((c): c is ManifestOverviewCell => Boolean(c));
        return {
          month,
          cells: list,
          flights: list.reduce((n, c) => n + c.flights, 0),
          passengers: list.reduce((n, c) => n + c.passengers, 0),
          seated: list.reduce((n, c) => n + c.seated, 0),
          capacity: list.reduce((n, c) => n + c.capacity, 0),
          awaiting: list.reduce((n, c) => n + c.awaiting, 0),
        };
      }),
  };
}
