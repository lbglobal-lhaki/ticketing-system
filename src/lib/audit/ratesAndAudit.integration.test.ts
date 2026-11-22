/**
 * Integration tests against a real, throwaway Postgres.
 *
 *   TEST_DATABASE_URL=postgresql://postgres:test@localhost:55432/ticketing_test?sslmode=disable \
 *     npx tsx --test src/lib/audit/ratesAndAudit.integration.test.ts
 *
 * Refuses to run against anything that is not localhost: lib/databaseUrl
 * prefers DATABASE_PUBLIC_URL, which in .env points at production.
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";

const TEST_URL = process.env.TEST_DATABASE_URL?.trim() ?? "";
const isLocal = /@(localhost|127\.0\.0\.1)(:\d+)?\//.test(TEST_URL);

if (!TEST_URL) {
  test("integration tests skipped (set TEST_DATABASE_URL to a local database)", { skip: true }, () => {});
} else if (!isLocal) {
  throw new Error("TEST_DATABASE_URL must point at localhost — refusing to touch a real database.");
} else {
  // Both variables: resolveDatabaseUrl() picks DATABASE_PUBLIC_URL first.
  process.env.DATABASE_URL = TEST_URL;
  process.env.DATABASE_PUBLIC_URL = TEST_URL;

  type Mods = {
    prisma: typeof import("@/lib/db").prisma;
    recordAudit: typeof import("@/lib/audit/auditLog").recordAudit;
    getCompanionFareRates: typeof import("@/lib/settings").getCompanionFareRates;
    getSiteSettings: typeof import("@/lib/settings").getSiteSettings;
    createPriceQuote: typeof import("@/lib/booking/confirmBooking").createPriceQuote;
    confirmBooking: typeof import("@/lib/booking/confirmBooking").confirmBooking;
    loadAuditLog: typeof import("@/lib/audit/auditQuery").loadAuditLog;
  };
  let m: Mods;
  const session = `test-session-${Date.now()}`;
  let flightId = "";

  before(async () => {
    const db = await import("@/lib/db");
    const { resolveDatabaseUrl } = await import("@/lib/databaseUrl");
    assert.ok(resolveDatabaseUrl().includes(TEST_URL.split("?")[0]!.split("@")[1]!), "must target the test DB");
    m = {
      prisma: db.prisma,
      recordAudit: (await import("@/lib/audit/auditLog")).recordAudit,
      getCompanionFareRates: (await import("@/lib/settings")).getCompanionFareRates,
      getSiteSettings: (await import("@/lib/settings")).getSiteSettings,
      createPriceQuote: (await import("@/lib/booking/confirmBooking")).createPriceQuote,
      confirmBooking: (await import("@/lib/booking/confirmBooking")).confirmBooking,
      loadAuditLog: (await import("@/lib/audit/auditQuery")).loadAuditLog,
    };

    // Start every run from the migrated defaults (no settings row).
    await m.prisma.siteSetting.deleteMany({});

    const dep = new Date(Date.now() + 30 * 86_400_000);
    const flight = await m.prisma.flight.create({
      data: {
        airline: "Drukair",
        flightNumber: `TST${Date.now() % 10000}`,
        origin: "PER",
        destination: "PBH",
        departureAt: dep,
        arrivalAt: new Date(dep.getTime() + 8 * 3_600_000),
        totalSeats: 20,
        remainingSeats: 20,
        pricingSource: "ticket_types",
        fareReleases: {
          create: [{ cabinClass: "economy", name: "Saver", sortOrder: 0, totalSeats: 20, remainingSeats: 20, priceCents: 100_000 }],
        },
      },
    });
    flightId = flight.id;
  });

  after(async () => {
    await m?.prisma.$disconnect().catch(() => {});
  });

  test("migration seeds infant 25% / child 75% and records the change", async () => {
    const seeded = await m.prisma.auditLog.findUnique({ where: { id: "mig_20261122_infant_fare_rate" } });
    assert.equal(seeded?.actorRole, "system");
    assert.match(seeded?.summary ?? "", /Infant fare 10% → 25%/);
    // No settings row yet → code defaults, which must match the migration.
    const rates = await m.getCompanionFareRates();
    assert.deepEqual(rates, { childRateBps: 7500, infantRateBps: 2500 });
  });

  test("a stored settings row drives the rates", async () => {
    await m.prisma.siteSetting.upsert({
      where: { id: "default" },
      update: { childFareRateBps: 8000, infantFareRateBps: 2500 },
      create: { id: "default", childFareRateBps: 8000, infantFareRateBps: 2500 },
    });
    const s = await m.getSiteSettings();
    assert.equal(s.childFareRateBps, 8000);
    assert.equal(s.infantFareRateBps, 2500);
  });

  test("a quote snapshots the rates, and the booking keeps them after an admin change", async () => {
    await m.prisma.siteSetting.update({
      where: { id: "default" },
      data: { childFareRateBps: 7500, infantFareRateBps: 2500 },
    });
    const quote = await m.createPriceQuote({ flightId, sessionId: session, adults: 1, children: 1, infants: 1 });
    assert.ok(quote.ok, quote.ok ? "" : quote.error);
    const q = await m.prisma.priceQuote.findUniqueOrThrow({ where: { id: quote.quote.id } });
    assert.equal(q.childFareRateBps, 7500);
    assert.equal(q.infantFareRateBps, 2500);
    // $1000 adult + 75% child + 25% infant.
    assert.equal(q.quotedPriceCents, 100_000 + 75_000 + 25_000);

    // Admin changes the rates while the customer is in checkout.
    await m.prisma.siteSetting.update({
      where: { id: "default" },
      data: { childFareRateBps: 5000, infantFareRateBps: 9000 },
    });

    const booked = await m.confirmBooking({
      quoteId: q.id,
      sessionId: session,
      passengerName: "Test Adult",
      email: "adult@example.com",
      seatsBooked: 2,
      paymentMethod: "bank_transfer",
      invoiceStatus: "unpaid",
    });
    assert.ok(booked.ok, booked.ok ? "" : booked.error);
    const pax = await m.prisma.bookingPassenger.findMany({
      where: { bookingId: booked.booking.id },
      orderBy: { sortOrder: "asc" },
    });
    assert.deepEqual(
      pax.map((p) => [p.passengerType, p.priceCents]),
      [["adult", 0], ["child", 75_000], ["infant", 25_000]],
      "booking uses the quote's snapshot, not the rates changed mid-checkout",
    );
    const invoice = await m.prisma.invoice.findUniqueOrThrow({ where: { bookingId: booked.booking.id } });
    assert.equal(invoice.airfareCents, 200_000);
  });

  test("recordAudit stores role, strips secrets, and picks the record id", async () => {
    const fd = new FormData();
    fd.set("id", "booking_123");
    fd.set("amountAud", "1999.00");
    fd.set("password", "hunter2");
    fd.set("$ACTION_ID_abc", "x");
    await m.recordAudit({ action: "booking.update", entityType: "booking", role: "sub_admin", formData: fd, summary: "test entry" });
    const row = await m.prisma.auditLog.findFirstOrThrow({ where: { summary: "test entry" } });
    assert.equal(row.actorRole, "sub_admin");
    assert.equal(row.entityId, "booking_123");
    const submitted = (row.details as { submitted: Record<string, string> }).submitted;
    assert.equal(submitted.amountAud, "1999.00");
    assert.equal(submitted.password, undefined, "passwords never reach the log");
    assert.equal(submitted.$ACTION_ID_abc, undefined);
  });

  test("recordAudit never throws, even outside a request", async () => {
    // No role given: the session lookup fails outside Next — the row must still land.
    await m.recordAudit({ action: "test.no_request", summary: "outside request" });
    const row = await m.prisma.auditLog.findFirst({ where: { action: "test.no_request" } });
    assert.ok(row, "audit row written without a request context");
    assert.equal(row.actorRole, "anonymous");
  });

  test("loadAuditLog returns newest first", async () => {
    const rows = await m.loadAuditLog(50);
    assert.ok(rows.length >= 3);
    for (let i = 1; i < rows.length; i++) {
      assert.ok(rows[i - 1]!.createdAt >= rows[i]!.createdAt);
    }
  });
}
