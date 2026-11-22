import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_COMPANION_FARE_RATES,
  applyCatalogueCompanionFares,
  childAgeHint,
  childFareCents,
  companionRates,
  companionRatesNote,
  formatRateBps,
  infantAgeHint,
  infantFareCents,
  keepStoredCompanionFares,
  partyFareCents,
  type TravellerDetail,
} from "@/lib/booking/passengers";
import {
  auditToCsv,
  clientIpFrom,
  describeUserAgent,
  diffFields,
  entityIdFromForm,
  roleLabel,
  sanitiseFormData,
  type AuditRow,
} from "@/lib/audit/auditFormat";

/* ----------------------------------------------------- fare rates */

test("defaults are child 75% and infant 25%", () => {
  assert.deepEqual(DEFAULT_COMPANION_FARE_RATES, { childRateBps: 7500, infantRateBps: 2500 });
  assert.equal(childFareCents(199_900), 149_925);
  assert.equal(infantFareCents(199_900), 49_975);
});

test("any admin rate is applied exactly, including fractions of a percent", () => {
  const rates = { childRateBps: 6250, infantRateBps: 1250 }; // 62.5% / 12.5%
  assert.equal(childFareCents(100_000, rates), 62_500);
  assert.equal(infantFareCents(100_000, rates), 12_500);
  assert.equal(infantFareCents(99_999, { childRateBps: 0, infantRateBps: 3333 }), 33_330); // rounds to the cent
  assert.equal(childFareCents(100_000, { childRateBps: 0, infantRateBps: 0 }), 0);
  assert.equal(childFareCents(100_000, { childRateBps: 10_000, infantRateBps: 0 }), 100_000);
});

test("out-of-range or junk rates are clamped, never negative or above 100%", () => {
  assert.deepEqual(companionRates({ childRateBps: -5, infantRateBps: 50_000 }), { childRateBps: 0, infantRateBps: 10_000 });
  assert.deepEqual(companionRates({ childRateBps: Number.NaN, infantRateBps: undefined }), { childRateBps: 0, infantRateBps: 2500 });
  assert.deepEqual(companionRates(null), DEFAULT_COMPANION_FARE_RATES);
  // Quote rows use the *FareRateBps column names.
  assert.deepEqual(companionRates({ childFareRateBps: 7000, infantFareRateBps: 1000 }), { childRateBps: 7000, infantRateBps: 1000 });
  assert.equal(infantFareCents(-100, DEFAULT_COMPANION_FARE_RATES), 0);
});

test("party totals use the given rates", () => {
  const rates = { childRateBps: 5000, infantRateBps: 2000 };
  assert.equal(partyFareCents({ adultUnitFareCents: 100_000, adults: 2, children: 1, infants: 1, rates }), 200_000 + 50_000 + 20_000);
});

test("rate labels read naturally", () => {
  assert.equal(formatRateBps(2500), "25%");
  assert.equal(formatRateBps(1250), "12.5%");
  assert.equal(formatRateBps(3333), "33.33%");
  assert.equal(companionRatesNote({ childRateBps: 7500, infantRateBps: 2500 }), "child 75% · infant 25% (no seat)");
  assert.match(infantAgeHint({ childRateBps: 7500, infantRateBps: 2500 }), /^Under 2 years · 25% of adult fare/);
  assert.match(childAgeHint({ childRateBps: 8000, infantRateBps: 2500 }), /80% of adult fare/);
});

const pax = (passengerType: TravellerDetail["passengerType"], priceCents = 0): TravellerDetail => ({
  fullName: passengerType,
  email: "",
  phone: "",
  passportNumber: "",
  nationality: "",
  passengerType,
  dateOfBirth: null,
  priceCents,
});

test("editing an old booking keeps the fare each passenger was sold at", () => {
  const stored = [
    { passengerType: "adult", priceCents: 100_000 },
    { passengerType: "child", priceCents: 75_000 },
    { passengerType: "infant", priceCents: 10_000 }, // sold at the old 10%
  ];
  const repriced = applyCatalogueCompanionFares([pax("adult"), pax("child"), pax("infant"), pax("infant")], 100_000);
  const kept = keepStoredCompanionFares(repriced, stored);
  assert.deepEqual(kept.map((p) => p.priceCents), [0, 75_000, 10_000, 25_000], "new infant gets 25%, old infant keeps 10%");
});

test("a passenger whose type changed is re-priced at today's rate", () => {
  const stored = [{ passengerType: "adult", priceCents: 0 }, { passengerType: "infant", priceCents: 10_000 }];
  const repriced = applyCatalogueCompanionFares([pax("adult"), pax("child")], 100_000);
  assert.equal(keepStoredCompanionFares(repriced, stored)[1]!.priceCents, 75_000);
});

/* ---------------------------------------------------------- audit */

test("form data is recorded without secrets, framework fields or files", () => {
  const fd = new FormData();
  fd.set("id", "b1");
  fd.set("priceAud", "1999");
  fd.set("password", "x");
  fd.set("adminPassword", "x");
  fd.set("stripeToken", "x");
  fd.set("$ACTION_REF_1", "x");
  fd.append("ids", "a");
  fd.append("ids", "b");
  fd.set("note", "y".repeat(800));
  fd.set("upload", new Blob(["file"]), "f.txt");
  const out = sanitiseFormData(fd);
  assert.deepEqual(Object.keys(out).sort(), ["id", "ids", "note", "priceAud"]);
  assert.deepEqual(out.ids, ["a", "b"]);
  assert.ok((out.note as string).length <= 501);
});

test("entity id comes from the usual form field names", () => {
  const one = new FormData();
  one.set("bookingId", "bk_1");
  assert.equal(entityIdFromForm(one), "bk_1");
  const many = new FormData();
  many.append("ids", "x");
  many.append("ids", "y");
  assert.equal(entityIdFromForm(many), "x,y");
  assert.equal(entityIdFromForm(new FormData()), "");
});

test("client IP prefers the host's own headers over the spoofable one", () => {
  const h = (o: Record<string, string>) => ({ get: (k: string) => o[k] ?? null });
  assert.equal(clientIpFrom(h({ "x-vercel-forwarded-for": "1.1.1.1", "x-forwarded-for": "6.6.6.6" })), "1.1.1.1");
  assert.equal(clientIpFrom(h({ "x-real-ip": "2.2.2.2", "x-forwarded-for": "6.6.6.6" })), "2.2.2.2");
  assert.equal(clientIpFrom(h({ "x-forwarded-for": "3.3.3.3, 10.0.0.1" })), "3.3.3.3");
  assert.equal(clientIpFrom(h({})), "unknown");
});

test("diffFields reports only real changes, dates included", () => {
  const d = new Date("2026-11-01T00:00:00Z");
  assert.deepEqual(
    diffFields({ a: 1, b: "x", c: d, list: [1] }, { a: 1, b: "y", c: new Date(d), list: [1, 2] }),
    { b: { from: "x", to: "y" }, list: { from: [1], to: [1, 2] } },
  );
  assert.deepEqual(diffFields(null, { a: 1 }), { a: { from: null, to: 1 } });
});

test("audit CSV neutralises formulas and labels roles", () => {
  const row: AuditRow = {
    id: "1",
    createdAt: "2026-11-22T01:02:03.000Z",
    actorRole: "sub_admin",
    ipAddress: "1.2.3.4",
    userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537",
    action: "booking.update",
    entityType: "booking",
    entityId: "b1",
    summary: '=cmd|"/c calc"!A1',
    details: { a: 1 },
  };
  const csv = auditToCsv([row]);
  const line = csv.trim().split("\r\n")[1]!;
  assert.ok(line.startsWith("2026-11-22 01:02:03,Sub-admin,1.2.3.4,Chrome on Windows,booking.update"));
  assert.ok(line.includes(`"'=cmd|""/c calc""!A1"`));
  assert.equal(roleLabel("anonymous"), "Not signed in");
  assert.equal(describeUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Safari/604"), "Safari on iOS");
});
