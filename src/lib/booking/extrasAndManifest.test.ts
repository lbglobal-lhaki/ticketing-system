import test from "node:test";
import assert from "node:assert/strict";
import {
  draftExtraBaggageCents,
  pickFromDraft,
  pickFromOption,
  purchasableLegs,
  quoteExtraBaggageCents,
  sellableOptions,
  type ExtraBaggageOptionRow,
} from "@/lib/booking/extraBaggage";
import { formatMeal, normaliseMeal, MEAL_ALLERGIES_MAX } from "@/lib/booking/meals";
import {
  manifestToCsv,
  monthRange,
  parseSectorKey,
  type ManifestRow,
} from "@/lib/booking/passengerManifest.shared";
import {
  CARGO_DESCRIPTION_REQUIRED_MESSAGE,
  cargoBookingSchema,
} from "@/lib/cargo/bookingForm";
import { parseGoodsLines } from "@/lib/cargo/goodsLines";
import { extraBaggageRows } from "@/lib/documents/airfareInvoice";

const opt = (over: Partial<ExtraBaggageOptionRow> = {}): ExtraBaggageOptionRow => ({
  id: "o10",
  label: "+10 kg",
  kg: 10,
  priceCents: 6000,
  active: true,
  sortOrder: 0,
  ...over,
});

/* ------------------------------------------------------------ baggage */

test("pickFromOption only accepts live, priced options", () => {
  const options = [opt(), opt({ id: "off", active: false }), opt({ id: "free", priceCents: 0 })];
  assert.equal(pickFromOption("o10", options).extraBaggageUnitCents, 6000);
  assert.equal(pickFromOption("off", options).extraBaggageKg, 0);
  assert.equal(pickFromOption("free", options).extraBaggageKg, 0);
  assert.equal(pickFromOption("forged-id", options).extraBaggageKg, 0);
  assert.equal(pickFromOption("", options).extraBaggageKg, 0);
});

test("sellableOptions sorts by order then kg and drops hidden ones", () => {
  const out = sellableOptions([
    opt({ id: "b", kg: 20, sortOrder: 1 }),
    opt({ id: "a", kg: 5, sortOrder: 1 }),
    opt({ id: "c", sortOrder: 0 }),
    opt({ id: "x", active: false }),
  ]);
  assert.deepEqual(out.map((o) => o.id), ["c", "a", "b"]);
});

test("draft baggage is charged per flight and never for infants", () => {
  const drafts = [
    { passengerType: "adult", extraBaggageKg: 10, extraBaggageUnitCents: 6000 },
    { passengerType: "child", extraBaggageKg: 5, extraBaggageUnitCents: 3500 },
    // Should never happen, but must not be billed if it does.
    { passengerType: "infant", extraBaggageKg: 5, extraBaggageUnitCents: 3500 },
    { passengerType: "adult" },
  ];
  assert.equal(draftExtraBaggageCents(drafts, false), 9500);
  assert.equal(draftExtraBaggageCents(drafts, true), 19000);
  assert.equal(draftExtraBaggageCents("not-an-array", true), 0);
});

test("a round trip only counts when the quote really has a return flight", () => {
  const travellersDraft = [{ passengerType: "adult", extraBaggageKg: 10, extraBaggageUnitCents: 6000 }];
  assert.equal(quoteExtraBaggageCents({ travellersDraft, tripType: "round_trip", returnFlightId: "r1" }), 12000);
  assert.equal(quoteExtraBaggageCents({ travellersDraft, tripType: "round_trip", returnFlightId: null }), 6000);
});

test("pickFromDraft tolerates junk from old drafts", () => {
  assert.equal(pickFromDraft(null).extraBaggageKg, 0);
  assert.equal(pickFromDraft({ extraBaggageKg: "abc", extraBaggageUnitCents: 100 }).extraBaggageKg, 0);
  assert.equal(pickFromDraft({ extraBaggageKg: 10, extraBaggageUnitCents: 100 }).extraBaggageLabel, "+10 kg");
});

test("post-booking purchase closes 24 hours before each departure", () => {
  const now = new Date("2026-12-01T00:00:00Z");
  const legs = [
    { leg: "outbound" as const, departureAt: new Date("2026-12-01T20:00:00Z") }, // 20h away
    { leg: "return" as const, departureAt: new Date("2026-12-10T00:00:00Z") },
  ];
  assert.deepEqual(purchasableLegs(legs, now), ["return"]);
  assert.deepEqual(purchasableLegs(legs, new Date("2026-11-20T00:00:00Z")), ["outbound", "return"]);
  assert.deepEqual(purchasableLegs(legs, new Date("2026-12-09T12:00:00Z")), []);
});

/* -------------------------------------------------------------- meals */

test("meal input is normalised and unknown preferences are dropped", () => {
  const m = normaliseMeal({ mealPreference: "veg", mealAllergies: "  peanuts \n gluten ", mealNote: "" });
  assert.deepEqual(m, { mealPreference: "veg", mealAllergies: "peanuts gluten", mealNote: "" });
  assert.equal(normaliseMeal({ mealPreference: "steak" }).mealPreference, "");
  assert.equal(normaliseMeal({ mealAllergies: "x".repeat(500) }).mealAllergies.length, MEAL_ALLERGIES_MAX);
});

test("formatMeal summarises only what was given", () => {
  assert.equal(formatMeal({ mealPreference: "", mealAllergies: "", mealNote: "" }), "");
  assert.equal(
    formatMeal({ mealPreference: "non_veg", mealAllergies: "Shellfish", mealNote: "No beef" }),
    "Non-vegetarian · Allergies: Shellfish · Note: No beef",
  );
});

/* ------------------------------------------------------ passenger list */

test("monthRange and parseSectorKey reject malformed input", () => {
  const r = monthRange("2026-11")!;
  assert.equal(r.start.toISOString(), "2026-11-01T00:00:00.000Z");
  assert.equal(r.end.toISOString(), "2026-12-01T00:00:00.000Z");
  assert.equal(monthRange("2026-13"), null);
  assert.equal(monthRange("Nov 2026"), null);
  assert.deepEqual(parseSectorKey("per-pbh"), { origin: "PER", destination: "PBH", key: "PER-PBH" });
  assert.equal(parseSectorKey("PER-PER"), null);
  assert.equal(parseSectorKey("PER;DROP"), null);
});

const row = (over: Partial<ManifestRow> = {}): ManifestRow => ({
  flightId: "f1",
  flightNumber: "KB 451",
  departureAt: "2026-11-20T08:30:00.000Z",
  leg: "outbound",
  bookingId: "b1",
  bookingRef: "LB1001",
  passengerRef: "LB1001",
  ticketNumber: "1234567890",
  bookingStatus: "confirmed",
  paymentMethod: "card",
  passengerName: "Pema Dorji",
  passengerType: "Adult",
  dateOfBirth: null,
  passportNumber: "PA123",
  nationality: "Bhutanese",
  phone: "+61 400 000 000",
  email: "pema@example.com",
  seat: "",
  meal: "Vegetarian",
  extraBaggage: "+10 kg",
  specialAssistance: "",
  ...over,
});

test("CSV escapes quotes and commas, keeps phones, and blocks formulas", () => {
  const csv = manifestToCsv({
    month: "2026-11",
    sector: { origin: "PER", destination: "PBH", key: "PER-PBH" },
    flights: [],
    rows: [
      row(),
      row({ passengerName: 'Karma "KC", Choden', meal: "=HYPERLINK(\"x\")", bookingStatus: "pending_payment" }),
    ],
  });
  assert.ok(csv.startsWith("﻿Flight,Departure,"));
  const lines = csv.trim().split("\r\n");
  assert.equal(lines.length, 3);
  assert.ok(lines[1]!.includes(",+61 400 000 000,"), "phone stays readable");
  assert.ok(lines[2]!.includes('"Karma ""KC"", Choden"'));
  assert.ok(lines[2]!.includes(`"'=HYPERLINK(""x"")"`), "formula neutralised");
  assert.ok(lines[2]!.includes(",Awaiting payment,"));
});

/* ------------------------------------------------------------- cargo */

test("cargo description is required, with the client's wording", () => {
  const base = {
    flightId: "f", weightOptionId: "w", pieces: 1, declaredValueAud: 0,
    senderName: "A", senderAddress: "A st", senderPhone: "123456", senderEmail: "a@b.co",
    receiverName: "B", receiverAddress: "B st", receiverPhone: "123456", receiverEmail: "",
    biosecurityDeclared: true, paymentMethod: "Bank transfer", termsAccepted: true,
    // Optional text fields: the real form always posts them, empty or not.
    dimensions: "", packaging: "", senderCompany: "", senderCity: "", senderCountry: "",
    senderPassport: "", receiverCompany: "", receiverPassport: "", relationship: "",
  };
  for (const description of ["", "   ", "-", undefined]) {
    const parsed = cargoBookingSchema.safeParse({ ...base, description });
    assert.equal(parsed.success, false);
    const issue = parsed.success ? null : parsed.error.issues.find((i) => i.path[0] === "description");
    assert.equal(issue?.message, CARGO_DESCRIPTION_REQUIRED_MESSAGE);
  }
  assert.equal(cargoBookingSchema.safeParse({ ...base, description: "T-shirt – 7 nos." }).success, true);
});

/* ------------------------------------------------- cargo goods lines */

test("run-together cargo descriptions split into one row per item", () => {
  assert.deepEqual(
    parseGoodsLines("Beaten Maize-1 Chilli Powder-1 Buckwheat flour-1 Black Tea (Tea Leave)-1"),
    [
      { description: "Beaten Maize", qty: "1" },
      { description: "Chilli Powder", qty: "1" },
      { description: "Buckwheat flour", qty: "1" },
      { description: "Black Tea (Tea Leave)", qty: "1" },
    ],
  );
});

test("line, comma and semicolon separated items keep their units", () => {
  assert.deepEqual(parseGoodsLines("T-shirt – 7 nos.\nPackaged tea – 3 boxes"), [
    { description: "T-shirt", qty: "7 nos." },
    { description: "Packaged tea", qty: "3 boxes" },
  ]);
  assert.deepEqual(parseGoodsLines("Rice - 5 kg, Chilli powder - 2 packets; Cheese - 1kg").map((l) => l.qty), [
    "5 kg",
    "2 packets",
    "1kg",
  ]);
});

test("text without quantities is kept whole, never dropped", () => {
  assert.deepEqual(parseGoodsLines("Clothes and shoes"), [{ description: "Clothes and shoes", qty: "" }]);
  assert.deepEqual(parseGoodsLines("Shoes - 2 pairs Books"), [
    { description: "Shoes", qty: "2 pairs" },
    { description: "Books", qty: "" },
  ]);
  assert.deepEqual(parseGoodsLines("   "), []);
});

/* ------------------------------------------- airfare invoice baggage */

test("invoice lists online baggage per passenger and keeps the total", () => {
  const rows = extraBaggageRows(
    22_000,
    [
      { fullName: "Pema", extraBaggageLabel: "+10 kg", extraBaggageCents: 12_000 },
      { fullName: "Karma", extraBaggageKg: 5, extraBaggageCents: 6_000 },
      { fullName: "Infant" },
    ],
    1,
  );
  assert.deepEqual(rows.map((r) => r.name), [
    "Extra Baggage (+10 kg) — Pema",
    "Extra Baggage (+5 kg) — Karma",
    "Extra Baggage (added at counter)",
  ]);
  assert.equal(rows.reduce((s, r) => s + r.totalCents, 0), 22_000);
});

test("invoice falls back to one line when online purchases do not fit the total", () => {
  assert.deepEqual(extraBaggageRows(12_000, [], 1).map((r) => r.name), ["Extra Baggage"]);
  const rows = extraBaggageRows(5_000, [{ fullName: "Pema", extraBaggageCents: 12_000 }], 0);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.totalCents, 5_000);
});
