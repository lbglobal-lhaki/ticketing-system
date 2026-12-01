/**
 * Passport / visa storage against a real, throwaway Postgres and the local
 * file store (never the client's Blob store).
 *
 *   TEST_DATABASE_URL=postgresql://postgres:test@localhost:47432/ticketing_test?sslmode=disable \
 *     npx tsx --test src/lib/travelDocs/travelDocs.integration.test.ts
 */
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";

const TEST_URL = process.env.TEST_DATABASE_URL?.trim() ?? "";
const isLocal = /@(localhost|127\.0\.0\.1)(:\d+)?\//.test(TEST_URL);

if (!TEST_URL) {
  test("travel document integration tests skipped (set TEST_DATABASE_URL to a local database)", { skip: true }, () => {});
} else if (!isLocal) {
  throw new Error("TEST_DATABASE_URL must point at localhost — refusing to touch a real database.");
} else {
  process.env.DATABASE_URL = TEST_URL;
  process.env.DATABASE_PUBLIC_URL = TEST_URL;
  process.env.TRAVEL_DOCS_STORAGE = "local";

  const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000, 7)]);
  const PDF = Buffer.from("%PDF-1.4\n" + "x".repeat(3000));
  const localFile = (key: string) => path.join(process.cwd(), ".data", "travel-docs", key.replace(/^travel-docs\//, ""));

  type M = typeof import("@/lib/travelDocs/server");
  let m: M;
  let prisma: typeof import("@/lib/db").prisma;
  let bookingId = "";
  let passengerIds: string[] = [];
  const token = `itest${Date.now()}abcdefghijkl`;

  before(async () => {
    prisma = (await import("@/lib/db")).prisma;
    m = await import("@/lib/travelDocs/server");
    const dep = new Date(Date.now() + 20 * 86_400_000);
    const flight = await prisma.flight.create({
      data: {
        airline: "Drukair",
        flightNumber: `DOC${Date.now() % 10000}`,
        origin: "PER",
        destination: "PBH",
        departureAt: dep,
        arrivalAt: new Date(dep.getTime() + 8 * 3_600_000),
        totalSeats: 10,
        remainingSeats: 10,
      },
    });
    const booking = await prisma.booking.create({
      data: {
        flightId: flight.id,
        passengerName: "Pema Dorji",
        email: "p@example.com",
        seatsBooked: 2,
        amountPaidCents: 0,
        bookingRef: `D${Date.now() % 100000}`,
        ticketNumber: `T${Date.now()}`,
        accessToken: `tok${Date.now()}`,
        status: "confirmed",
        passengers: {
          create: [
            { sortOrder: 0, fullName: "Pema Dorji", passengerType: "adult", ticketNumber: `TA${Date.now()}` },
            { sortOrder: 1, fullName: "Baby Dorji", passengerType: "infant", ticketNumber: `TB${Date.now()}` },
          ],
        },
      },
      include: { passengers: { orderBy: { sortOrder: "asc" } } },
    });
    bookingId = booking.id;
    passengerIds = booking.passengers.map((p) => p.id);
  });

  after(async () => {
    await prisma?.$disconnect().catch(() => {});
  });

  test("staging stores the file privately and replacing removes the old one", async () => {
    const key = m.walkInStagingKey(token);
    const first = await m.stageTravelDocument({ stagingKey: key, travellerKey: "lead", kind: "passport", originalName: "a.jpg", bytes: JPEG, uploadedBy: "admin" });
    const firstRow = await prisma.travelDocument.findUniqueOrThrow({ where: { id: first.id } });
    assert.ok(existsSync(localFile(firstRow.storageKey)), "file written");
    assert.equal(firstRow.contentType, "image/jpeg");
    assert.equal(firstRow.sha256.length, 64);

    const second = await m.stageTravelDocument({ stagingKey: key, travellerKey: "lead", kind: "passport", originalName: "b.pdf", bytes: PDF, uploadedBy: "admin" });
    assert.equal(await prisma.travelDocument.count({ where: { id: first.id } }), 0, "old row gone");
    assert.ok(!existsSync(localFile(firstRow.storageKey)), "old file deleted");
    assert.equal(second.contentType, "application/pdf");
  });

  test("bad files are refused before anything is stored", async () => {
    const key = m.walkInStagingKey(token);
    const before = await prisma.travelDocument.count();
    await assert.rejects(
      m.stageTravelDocument({ stagingKey: key, travellerKey: "lead", kind: "visa", originalName: "x.pdf", bytes: Buffer.from("<html>not a pdf</html>"), uploadedBy: "admin" }),
      /photo \(JPEG, PNG or WebP\) or a PDF/,
    );
    await assert.rejects(
      m.stageTravelDocument({ stagingKey: key, travellerKey: "lead", kind: "visa", originalName: "x.pdf", bytes: Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(4 * 1024 * 1024)]), uploadedBy: "admin" }),
      /under 4 MB/,
    );
    assert.equal(await prisma.travelDocument.count(), before);
  });

  test("missing documents are reported per passenger, and linking attaches them", async () => {
    const key = m.walkInStagingKey(token);
    const travellers = [
      { key: "lead", label: "Pema Dorji", visaExemptReason: "" },
      { key: "baby", label: "Baby Dorji", visaExemptReason: "Citizen of the destination country" },
    ];
    let missing = await m.missingStagedDocuments(key, travellers);
    assert.deepEqual(Object.keys(missing).sort(), ["passportDoc_baby", "visaDoc_lead"]);
    await m.stageTravelDocument({ stagingKey: key, travellerKey: "lead", kind: "visa", originalName: "v.jpg", bytes: JPEG, uploadedBy: "admin" });
    await m.stageTravelDocument({ stagingKey: key, travellerKey: "baby", kind: "passport", originalName: "p.jpg", bytes: JPEG, uploadedBy: "admin" });
    missing = await m.missingStagedDocuments(key, travellers);
    assert.deepEqual(missing, {});

    await prisma.$transaction((tx) =>
      m.linkStagedDocuments(tx, key, [
        { id: passengerIds[0]!, key: "lead", fullName: "Pema Dorji", visaNotRequiredReason: "", passportExpiry: "2031-03-15" },
        { id: passengerIds[1]!, key: "baby", fullName: "Baby Dorji", visaNotRequiredReason: "Citizen of the destination country" },
      ]),
    );
    const docs = await m.documentsForBooking(bookingId);
    assert.deepEqual(docs.map((p) => p.travelDocuments.map((d) => d.kind).sort()), [["passport", "visa"], ["passport"]]);
    assert.equal(docs[1]!.visaNotRequiredReason, "Citizen of the destination country");
    assert.equal(docs[0]!.travelDocuments[0]!.passengerName, "Pema Dorji");
    const lead = await prisma.bookingPassenger.findUniqueOrThrow({ where: { id: passengerIds[0]! } });
    assert.equal(lead.passportExpiry?.toISOString(), "2031-03-15T12:00:00.000Z", "passport expiry stored as a calendar date");
    assert.equal(await prisma.travelDocument.count({ where: { stagingKey: key } }), 0, "nothing left staged");
  });

  test("staff replacing a booked passenger's copy keeps only the new one", async () => {
    const res = await m.attachTravelDocumentToPassenger({ bookingPassengerId: passengerIds[0]!, kind: "passport", originalName: "new.jpg", bytes: JPEG, uploadedBy: "admin" });
    assert.equal(res.replaced, 1);
    assert.equal(await prisma.travelDocument.count({ where: { bookingPassengerId: passengerIds[0]!, kind: "passport" } }), 1);
  });

  test("abandoned staged copies are purged after 48 hours; attached ones never are", async () => {
    const abandoned = await m.stageTravelDocument({ stagingKey: m.checkoutStagingKey("gone-quote"), travellerKey: "k1", kind: "passport", originalName: "old.jpg", bytes: JPEG, uploadedBy: "customer" });
    const row = await prisma.travelDocument.findUniqueOrThrow({ where: { id: abandoned.id } });
    await prisma.travelDocument.update({ where: { id: abandoned.id }, data: { createdAt: new Date(Date.now() - 49 * 3_600_000) } });
    const attachedBefore = await prisma.travelDocument.count({ where: { bookingPassengerId: { not: null } } });
    const purged = await m.purgeAbandonedStagedDocuments();
    assert.ok(purged >= 1);
    assert.equal(await prisma.travelDocument.count({ where: { id: abandoned.id } }), 0);
    assert.ok(!existsSync(localFile(row.storageKey)), "file deleted too");
    assert.equal(await prisma.travelDocument.count({ where: { bookingPassengerId: { not: null } } }), attachedBefore);
  });

  test("deleting a booking leaves no files behind", async () => {
    const keys = await m.travelDocFilesFor(prisma, { bookingIds: [bookingId] });
    assert.ok(keys.length >= 3);
    await prisma.booking.delete({ where: { id: bookingId } });
    await m.deleteTravelDocFiles(keys);
    assert.equal(await prisma.travelDocument.count({ where: { bookingPassenger: { bookingId } } }), 0);
    for (const k of keys) assert.ok(!existsSync(localFile(k)), `${k} deleted`);
  });
}
