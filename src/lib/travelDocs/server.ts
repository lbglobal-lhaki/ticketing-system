import { createHash, randomBytes } from "crypto";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { toFlightYmd } from "@/lib/datetime";
import {
  TRAVEL_DOC_MAX_BYTES,
  cleanFileName,
  missingTravelDocs,
  passportExpiryCheck,
  sniffDocType,
  ymdToStoredDate,
  type TravelDocKind,
} from "@/lib/travelDocs/rules";
import { deleteTravelDocFile, putTravelDoc } from "@/lib/travelDocs/storage";

/**
 * Passport / visa copies: storing, replacing, attaching to a booking and
 * deleting. See lib/travelDocs/rules.ts for the requirement itself.
 */

type Tx = Prisma.TransactionClient;

/** One checkout or staff form can't hold more than this many staged copies. */
export const MAX_STAGED_PER_FORM = 60;
/** Staged copies never attached to a booking are deleted after this. */
export const STAGED_DOC_TTL_HOURS = 48;

export class TravelDocRejected extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TravelDocRejected";
  }
}

export function checkoutStagingKey(quoteId: string) {
  return `quote:${quoteId}`;
}
export function walkInStagingKey(token: string) {
  return `walkin:${token}`;
}

export type StoredDocSummary = {
  id: string;
  kind: TravelDocKind;
  travellerKey: string;
  fileName: string;
  sizeBytes: number;
  contentType: string;
};

const summarySelect = {
  id: true,
  kind: true,
  travellerKey: true,
  fileName: true,
  sizeBytes: true,
  contentType: true,
} as const;

/** Validate the bytes and write the file. Returns what the DB row needs. */
async function storeFile(bytes: Buffer, originalName: string) {
  if (bytes.length === 0) throw new TravelDocRejected("That file is empty");
  if (bytes.length > TRAVEL_DOC_MAX_BYTES) {
    throw new TravelDocRejected("That file is too large — please use a file under 4 MB");
  }
  const type = sniffDocType(bytes.subarray(0, 16));
  if (!type) throw new TravelDocRejected("Please upload a photo (JPEG, PNG or WebP) or a PDF");
  const now = new Date();
  const storageKey = `travel-docs/${now.getUTCFullYear()}/${String(now.getUTCMonth() + 1).padStart(2, "0")}/${randomBytes(18).toString("hex")}.${type.extension}`;
  await putTravelDoc(storageKey, bytes, type.contentType);
  return {
    storageKey,
    fileName: cleanFileName(originalName, type.extension),
    contentType: type.contentType,
    sizeBytes: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

/**
 * Stage a copy for a passenger on a checkout or staff form, replacing any
 * earlier copy of the same kind for that passenger.
 */
export async function stageTravelDocument(input: {
  stagingKey: string;
  travellerKey: string;
  kind: TravelDocKind;
  originalName: string;
  bytes: Buffer;
  uploadedBy: string;
}): Promise<StoredDocSummary> {
  const count = await prisma.travelDocument.count({ where: { stagingKey: input.stagingKey } });
  if (count >= MAX_STAGED_PER_FORM) {
    throw new TravelDocRejected("Too many uploads on this booking — please refresh and try again");
  }
  const file = await storeFile(input.bytes, input.originalName);
  let replaced: string[] = [];
  try {
    const created = await prisma.$transaction(async (tx) => {
      const old = await tx.travelDocument.findMany({
        where: { stagingKey: input.stagingKey, travellerKey: input.travellerKey, kind: input.kind },
        select: { id: true, storageKey: true },
      });
      if (old.length) await tx.travelDocument.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
      replaced = old.map((o) => o.storageKey);
      return tx.travelDocument.create({
        data: {
          kind: input.kind,
          stagingKey: input.stagingKey,
          travellerKey: input.travellerKey,
          uploadedBy: input.uploadedBy,
          ...file,
        },
        select: summarySelect,
      });
    });
    await Promise.all(replaced.map(deleteTravelDocFile));
    return created;
  } catch (error) {
    await deleteTravelDocFile(file.storageKey);
    throw error;
  }
}

/** Staff: add or replace a copy on a passenger already on a booking. */
export async function attachTravelDocumentToPassenger(input: {
  bookingPassengerId: string;
  kind: TravelDocKind;
  originalName: string;
  bytes: Buffer;
  uploadedBy: string;
}): Promise<StoredDocSummary & { replaced: number }> {
  const passenger = await prisma.bookingPassenger.findUnique({
    where: { id: input.bookingPassengerId },
    select: { id: true, fullName: true },
  });
  if (!passenger) throw new TravelDocRejected("That passenger is no longer on the booking");
  const file = await storeFile(input.bytes, input.originalName);
  let replaced: string[] = [];
  try {
    const created = await prisma.$transaction(async (tx) => {
      const old = await tx.travelDocument.findMany({
        where: { bookingPassengerId: passenger.id, kind: input.kind },
        select: { id: true, storageKey: true },
      });
      if (old.length) await tx.travelDocument.deleteMany({ where: { id: { in: old.map((o) => o.id) } } });
      replaced = old.map((o) => o.storageKey);
      return tx.travelDocument.create({
        data: {
          kind: input.kind,
          bookingPassengerId: passenger.id,
          passengerName: passenger.fullName,
          uploadedBy: input.uploadedBy,
          ...file,
        },
        select: summarySelect,
      });
    });
    await Promise.all(replaced.map(deleteTravelDocFile));
    return { ...created, replaced: replaced.length };
  } catch (error) {
    await deleteTravelDocFile(file.storageKey);
    throw error;
  }
}

export async function listStagedDocuments(stagingKey: string): Promise<StoredDocSummary[]> {
  return prisma.travelDocument.findMany({
    where: { stagingKey, bookingPassengerId: null },
    select: summarySelect,
    orderBy: { createdAt: "asc" },
  });
}

/** Field errors for anything still missing on a staged form ({} when complete). */
export async function missingStagedDocuments(
  stagingKey: string,
  travellers: Array<{ key: string; label: string; visaExemptReason: string }>,
) {
  const staged = await prisma.travelDocument.findMany({
    where: { stagingKey, bookingPassengerId: null },
    select: { travellerKey: true, kind: true },
  });
  return missingTravelDocs(travellers, staged);
}

/**
 * Inside the booking transaction: attach each passenger's staged copies and
 * record any "no visa needed" reason. Staged copies for passengers no longer
 * on the form are left for the purge.
 */
export async function linkStagedDocuments(
  tx: Tx,
  stagingKey: string,
  passengers: Array<{
    id: string;
    key: string;
    fullName: string;
    visaNotRequiredReason: string;
    /** YYYY-MM-DD, already checked against the travel date. */
    passportExpiry?: string;
  }>,
) {
  for (const p of passengers) {
    await tx.travelDocument.updateMany({
      where: { stagingKey, travellerKey: p.key, bookingPassengerId: null },
      data: { bookingPassengerId: p.id, stagingKey: null, passengerName: p.fullName },
    });
    const passportExpiry = p.passportExpiry ? ymdToStoredDate(p.passportExpiry) : null;
    if (p.visaNotRequiredReason || passportExpiry) {
      await tx.bookingPassenger.update({
        where: { id: p.id },
        data: {
          ...(p.visaNotRequiredReason ? { visaNotRequiredReason: p.visaNotRequiredReason } : {}),
          ...(passportExpiry ? { passportExpiry } : {}),
        },
      });
    }
  }
}

/** Remove one copy (row + file). Returns what was removed, for the audit log. */
export async function removeTravelDocument(id: string) {
  const doc = await prisma.travelDocument.findUnique({
    where: { id },
    select: { id: true, kind: true, storageKey: true, fileName: true, stagingKey: true, bookingPassengerId: true, passengerName: true },
  });
  if (!doc) return null;
  await prisma.travelDocument.delete({ where: { id } });
  await deleteTravelDocFile(doc.storageKey);
  return doc;
}

/**
 * Before deleting bookings or passengers: the files to remove afterwards. The
 * rows go with the passengers (cascade); the stored files must be deleted.
 */
export async function travelDocFilesFor(
  db: Tx | typeof prisma,
  where: { bookingIds?: string[]; passengerIds?: string[] },
): Promise<string[]> {
  const or: Prisma.TravelDocumentWhereInput[] = [];
  if (where.bookingIds?.length) or.push({ bookingPassenger: { bookingId: { in: where.bookingIds } } });
  if (where.passengerIds?.length) or.push({ bookingPassengerId: { in: where.passengerIds } });
  if (or.length === 0) return [];
  const rows = await db.travelDocument.findMany({ where: { OR: or }, select: { storageKey: true } });
  return rows.map((r) => r.storageKey);
}

export async function deleteTravelDocFiles(keys: string[]) {
  await Promise.all(keys.map(deleteTravelDocFile));
}

/** Cron: copies staged for checkouts / staff forms that never became bookings. */
export async function purgeAbandonedStagedDocuments(now = new Date()) {
  const cutoff = new Date(now.getTime() - STAGED_DOC_TTL_HOURS * 3_600_000);
  const stale = await prisma.travelDocument.findMany({
    where: { bookingPassengerId: null, createdAt: { lt: cutoff } },
    select: { id: true, storageKey: true },
    take: 500,
  });
  if (stale.length === 0) return 0;
  await prisma.travelDocument.deleteMany({ where: { id: { in: stale.map((s) => s.id) } } });
  await deleteTravelDocFiles(stale.map((s) => s.storageKey));
  return stale.length;
}

/** Staff view of one booking's copies, per passenger. */
export async function documentsForBooking(bookingId: string) {
  return prisma.bookingPassenger.findMany({
    where: { bookingId },
    orderBy: { sortOrder: "asc" },
    select: {
      id: true,
      fullName: true,
      passengerType: true,
      visaNotRequiredReason: true,
      travelDocuments: {
        select: { id: true, kind: true, fileName: true, sizeBytes: true, contentType: true, passengerName: true, uploadedBy: true, createdAt: true },
        orderBy: { createdAt: "desc" },
      },
    },
  });
}

/**
 * Checkout guard: the first missing document on a quote, or null when every
 * traveller has a passport copy and a visa copy (or a "no visa" reason).
 * Drafts without a docKey (saved before this requirement) count as missing.
 */
export async function quoteTravelDocsProblem(
  quoteId: string,
  drafts: Array<{
    docKey?: string;
    visaNotRequiredReason?: string;
    passportExpiry?: string;
    title?: string;
    firstName: string;
    lastName: string;
  }>,
): Promise<string | null> {
  if (drafts.length === 0) return null;
  const label = (d: (typeof drafts)[number], i: number) =>
    [d.firstName, d.lastName && d.lastName !== "—" ? d.lastName : ""].filter(Boolean).join(" ") || `passenger ${i + 1}`;
  const [staged, quote] = await Promise.all([
    listStagedDocuments(checkoutStagingKey(quoteId)),
    prisma.priceQuote.findUnique({ where: { id: quoteId }, select: { flight: { select: { departureAt: true } } } }),
  ]);
  const missing = missingTravelDocs(
    drafts.map((d, i) => ({
      key: d.docKey || `missing-${i}`,
      label: label(d, i),
      visaExemptReason: d.visaNotRequiredReason ?? "",
    })),
    staged,
  );
  const firstMissing = Object.values(missing)[0];
  if (firstMissing) return firstMissing;
  // Re-checked here as well as on the passenger step: drafts saved before
  // this rule have no expiry, and the flight date can change after saving.
  const travelYmd = quote?.flight ? toFlightYmd(quote.flight.departureAt) : "";
  for (const [i, d] of drafts.entries()) {
    const { error } = passportExpiryCheck(d.passportExpiry ?? "", travelYmd, label(d, i));
    if (error) return error;
  }
  return null;
}
