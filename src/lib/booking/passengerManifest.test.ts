import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_MANIFEST_FILTERS,
  activeFilterCount,
  buildManifestOverview,
  describeManifestFilters,
  filterManifestRows,
  groupRowsByFlight,
  loadFactorPct,
  manifestFiltersFromParams,
  manifestFiltersToParams,
  monthLabel,
  parseSectorKey,
  shiftMonth,
  summariseManifest,
  type ManifestFilters,
  type ManifestFlight,
  type ManifestRow,
} from "@/lib/booking/passengerManifest.shared";
import {
  manifestPdfFilename,
  passengerManifestPdfOptions,
  renderPassengerManifestHtml,
} from "@/lib/documents/passengerManifestPdf";

const row = (over: Partial<ManifestRow> = {}): ManifestRow => ({
  flightId: "f1",
  flightNumber: "KB 451",
  origin: "PER",
  destination: "PBH",
  departureAt: "2026-11-20T08:30:00.000Z",
  leg: "outbound",
  bookingId: "b1",
  bookingRef: "LB1001",
  passengerRef: "LB1001",
  ticketNumber: "1234567890",
  bookingStatus: "confirmed",
  paymentMethod: "card",
  passengerName: "Pema Dorji",
  passengerKind: "adult",
  passengerType: "Adult",
  dateOfBirth: null,
  passportNumber: "PA123",
  nationality: "Bhutanese",
  phone: "+61 400 000 000",
  email: "pema@example.com",
  seat: "",
  meal: "",
  mealPreference: "",
  mealAllergies: "",
  mealNote: "",
  extraBaggage: "",
  extraBaggageKg: 0,
  specialAssistance: "",
  ...over,
});

const filters = (over: Partial<ManifestFilters> = {}): ManifestFilters => ({ ...DEFAULT_MANIFEST_FILTERS, ...over });

const party: ManifestRow[] = [
  row({ passengerName: "Pema Dorji", seat: "12A", meal: "Vegetarian", mealPreference: "veg" }),
  row({
    passengerName: "Karma Wangmo",
    passengerRef: "LB1002",
    seat: "3C",
    meal: "Non-vegetarian · Allergies: Peanuts",
    mealPreference: "non_veg",
    mealAllergies: "Peanuts",
    extraBaggage: "+10 kg",
    extraBaggageKg: 10,
  }),
  row({
    passengerName: "Baby Dorji",
    passengerRef: "LB1003",
    passengerKind: "infant",
    passengerType: "Infant",
    passportNumber: "",
    email: "",
    phone: "",
  }),
  row({
    flightId: "f2",
    flightNumber: "KB 453",
    departureAt: "2026-11-27T08:30:00.000Z",
    bookingId: "b2",
    bookingRef: "LB2001",
    passengerRef: "LB2001",
    passengerName: "Sonam Choden",
    bookingStatus: "pending_payment",
    paymentMethod: "bank_transfer",
    passengerKind: "child",
    passengerType: "Child",
    seat: "",
    specialAssistance: "Wheelchair to the gate",
    phone: "0412 345 678",
  }),
];

/* ------------------------------------------------------------- filters */

test("search finds people by name, ref, ticket, passport and phone, ignoring spaces and case", () => {
  const names = (q: string) => filterManifestRows(party, filters({ q })).map((r) => r.passengerName);
  assert.deepEqual(names("karma"), ["Karma Wangmo"]);
  assert.deepEqual(names("lb2001"), ["Sonam Choden"]);
  assert.deepEqual(names("0412345678"), ["Sonam Choden"], "phone digits match without the spaces");
  assert.equal(names("pa123").length, 3, "everyone but the infant has that passport in this fixture");
  assert.deepEqual(names("nobody-here"), []);
});

test("status, type and flight filters narrow the list", () => {
  assert.deepEqual(filterManifestRows(party, filters({ status: "awaiting" })).map((r) => r.bookingRef), ["LB2001"]);
  assert.equal(filterManifestRows(party, filters({ status: "confirmed" })).length, 3);
  assert.deepEqual(filterManifestRows(party, filters({ type: "infant" })).map((r) => r.passengerName), ["Baby Dorji"]);
  assert.equal(filterManifestRows(party, filters({ flightId: "f2" })).length, 1);
});

test("flags must all match: meal + allergy finds only the allergic passenger", () => {
  const pick = (flags: ManifestFilters["flags"]) =>
    filterManifestRows(party, filters({ flags })).map((r) => r.passengerName);
  assert.deepEqual(pick(["meal"]), ["Pema Dorji", "Karma Wangmo"]);
  assert.deepEqual(pick(["meal", "allergy"]), ["Karma Wangmo"]);
  assert.deepEqual(pick(["baggage"]), ["Karma Wangmo"]);
  assert.deepEqual(pick(["assistance"]), ["Sonam Choden"]);
  assert.deepEqual(pick(["missing_passport"]), ["Baby Dorji"]);
});

test("sorting by name, seat and booking", () => {
  const order = (sort: ManifestFilters["sort"]) =>
    filterManifestRows(party, filters({ sort })).map((r) => r.passengerName);
  assert.deepEqual(order("name"), ["Baby Dorji", "Karma Wangmo", "Pema Dorji", "Sonam Choden"]);
  // Seat order is per flight: 3C before 12A (numeric, not text), empty seats last.
  assert.deepEqual(order("seat"), ["Karma Wangmo", "Pema Dorji", "Baby Dorji", "Sonam Choden"]);
  assert.deepEqual(order("booking").at(-1), "Sonam Choden");
});

test("filters survive a round trip through the URL, and junk is ignored", () => {
  const f = filters({ q: "karma", flightId: "f1", status: "awaiting", type: "child", flags: ["meal", "allergy"], sort: "seat" });
  const params = manifestFiltersToParams(f);
  assert.equal(params.get("pq"), "karma", "search uses pq so it never collides with the Bookings tab's q");
  assert.equal(params.has("q"), false);
  assert.deepEqual(manifestFiltersFromParams(params), f);

  assert.equal(manifestFiltersToParams(DEFAULT_MANIFEST_FILTERS).toString(), "", "defaults keep the link short");
  const junk = manifestFiltersFromParams(
    new URLSearchParams({ status: "drop table", type: "pilot", flags: "meal,evil,meal", sort: "x", pq: "a".repeat(500) }),
  );
  assert.equal(junk.status, "all");
  assert.equal(junk.type, "all");
  assert.deepEqual(junk.flags, ["meal"]);
  assert.equal(junk.sort, "departure");
  assert.equal(junk.q.length, 100);
});

test("filter count and plain-English description", () => {
  const f = filters({ q: "x", status: "confirmed", flags: ["baggage"], sort: "name" });
  assert.equal(activeFilterCount(f), 3, "sorting is not a filter");
  const flights: ManifestFlight[] = [
    { id: "f1", flightNumber: "KB 451", origin: "PER", destination: "PBH", departureAt: "", totalSeats: 1, passengerCount: 0, seatedCount: 0 },
  ];
  assert.deepEqual(describeManifestFilters({ ...f, flightId: "f1" }, flights), [
    "Flight KB 451",
    "Confirmed bookings only",
    "Extra baggage",
    "Search “x”",
  ]);
});

/* ------------------------------------------------------------- summary */

test("summary counts people, seats, catering and problems", () => {
  const s = summariseManifest(party);
  assert.equal(s.passengers, 4);
  assert.equal(s.bookings, 2);
  assert.deepEqual([s.adults, s.children, s.infants, s.seated], [2, 1, 1, 3]);
  assert.deepEqual([s.confirmed, s.awaiting], [3, 1]);
  assert.deepEqual([s.vegMeals, s.nonVegMeals, s.noMealPreference, s.allergies], [1, 1, 1, 1], "infants get no meal");
  assert.deepEqual([s.extraBaggage, s.extraBaggageKg], [1, 10]);
  assert.deepEqual([s.assistance, s.missingPassport], [1, 1]);
});

test("rows group under their flights in departure order; empty flights are dropped", () => {
  const flights: ManifestFlight[] = [
    { id: "f2", flightNumber: "KB 453", origin: "PER", destination: "PBH", departureAt: "2026-11-27T08:30:00.000Z", totalSeats: 40, passengerCount: 1, seatedCount: 1 },
    { id: "f0", flightNumber: "KB 449", origin: "PER", destination: "PBH", departureAt: "2026-11-01T08:30:00.000Z", totalSeats: 40, passengerCount: 0, seatedCount: 0 },
    { id: "f1", flightNumber: "KB 451", origin: "PER", destination: "PBH", departureAt: "2026-11-20T08:30:00.000Z", totalSeats: 40, passengerCount: 3, seatedCount: 2 },
  ];
  const groups = groupRowsByFlight(flights, party);
  assert.deepEqual(groups.map((g) => [g.flight.flightNumber, g.rows.length]), [["KB 451", 3], ["KB 453", 1]]);
  assert.equal(loadFactorPct(2, 40), 5);
  assert.equal(loadFactorPct(50, 40), 100, "oversold is capped for the bar");
  assert.equal(loadFactorPct(3, 0), 0);
});

test("month helpers", () => {
  assert.equal(monthLabel("2026-11"), "November 2026");
  assert.equal(shiftMonth("2026-12", 1), "2027-01");
  assert.equal(shiftMonth("2026-01", -1), "2025-12");
  assert.equal(parseSectorKey("all"), null, "'all' means every sector");
});

/* ------------------------------------------------------------ overview */

test("overview counts each flight a round trip uses, infants without seats, legacy bookings as one adult", () => {
  const d = (s: string) => new Date(s);
  const overview = buildManifestOverview(
    [
      { id: "out", origin: "PER", destination: "PBH", departureAt: d("2026-11-03T09:00:00Z"), totalSeats: 10 },
      { id: "back", origin: "PBH", destination: "PER", departureAt: d("2026-12-01T09:00:00Z"), totalSeats: 10 },
      { id: "out2", origin: "PER", destination: "PBH", departureAt: d("2026-11-20T09:00:00Z"), totalSeats: 10 },
    ],
    [
      { status: "confirmed", flightId: "out", returnFlightId: "back", passengerTypes: ["adult", "child", "infant"] },
      { status: "pending_payment", flightId: "out2", returnFlightId: null, passengerTypes: [] },
      // A booking on a flight that no longer exists is ignored.
      { status: "confirmed", flightId: "gone", returnFlightId: null, passengerTypes: ["adult"] },
    ],
  );
  assert.deepEqual(overview.sectors.map((s) => s.key), ["PBH-PER", "PER-PBH"]);
  assert.deepEqual(overview.months.map((m) => m.month), ["2026-12", "2026-11"], "newest first");
  const nov = overview.months[1]!;
  assert.equal(nov.cells.length, 1);
  assert.deepEqual(
    { flights: nov.flights, passengers: nov.passengers, seated: nov.seated, capacity: nov.capacity, awaiting: nov.awaiting },
    { flights: 2, passengers: 4, seated: 3, capacity: 20, awaiting: 1 },
  );
  const dec = overview.months[0]!;
  assert.deepEqual([dec.cells[0]!.sector.key, dec.passengers, dec.seated], ["PBH-PER", 3, 2]);
});

/* ----------------------------------------------------------------- PDF */

test("PDF is landscape, branded, escapes customer text and shows the filters", () => {
  const manifest = {
    month: "2026-11",
    sector: parseSectorKey("PER-PBH"),
    flights: [
      { id: "f1", flightNumber: "KB 451", origin: "PER", destination: "PBH", departureAt: "2026-11-20T08:30:00.000Z", totalSeats: 40, passengerCount: 3, seatedCount: 2 },
    ],
    rows: party.slice(0, 3),
  };
  const f = filters({ flags: ["meal"] });
  const rows = filterManifestRows(
    [...manifest.rows, row({ passengerName: '<img src=x onerror="alert(1)">', meal: "Vegetarian", mealPreference: "veg" })],
    f,
  );
  const input = { manifest, filters: f, rows, generatedAt: new Date("2026-11-22T02:00:00Z"), generatedBy: "Sub-admin" };
  const html = renderPassengerManifestHtml(input);
  assert.ok(html.includes("PER → PBH · November 2026"));
  assert.ok(html.includes("Filtered:</b> Meal requests"));
  assert.ok(html.includes("&lt;img src=x onerror=&quot;alert(1)&quot;&gt;"), "customer text is escaped");
  assert.ok(!html.includes('<img src=x onerror="alert(1)">'));
  assert.ok(html.includes("Allergies: Peanuts"));
  assert.ok(!html.includes("Baby Dorji"), "filtered-out passengers are not in the file");
  assert.ok(html.includes(">2 / 40<"), "seats sold is the flight's real load, not the filtered count");
  assert.ok(html.includes("1 flight<"), "flight count follows the filtered list");

  const options = passengerManifestPdfOptions(input);
  assert.equal(options.landscape, true);
  assert.ok(options.headerTemplate?.includes("Passenger manifest"));
  assert.ok(options.headerTemplate?.includes("by Sub-admin"));
  assert.ok(options.footerTemplate?.includes("pageNumber"));
  assert.equal(manifestPdfFilename(manifest), "Passenger-List-PER-PBH-2026-11.pdf");
  assert.equal(manifestPdfFilename({ ...manifest, sector: null }), "Passenger-List-All-sectors-2026-11.pdf");

  const screen = renderPassengerManifestHtml(input, "screen");
  assert.ok(screen.includes('class="screen"'), "print view draws its own brand band");
});

test("PDF says so when nothing matches", () => {
  const manifest = { month: "2026-11", sector: null, flights: [], rows: [] };
  const html = renderPassengerManifestHtml({
    manifest,
    filters: filters({ q: "zzz" }),
    rows: [],
    generatedAt: new Date(),
    generatedBy: "Admin",
  });
  assert.ok(html.includes("No passengers match these filters"));
  assert.ok(html.includes("All sectors · November 2026"));
});
