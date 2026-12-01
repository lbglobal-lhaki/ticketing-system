import { NextResponse } from "next/server";
import { getAdminSession } from "@/lib/adminAuth";
import { recordAudit } from "@/lib/audit/auditLog";
import { prisma } from "@/lib/db";
import { getSessionId } from "@/lib/session";
import { docKindLabel } from "@/lib/travelDocs/rules";
import { checkoutStagingKey, removeTravelDocument } from "@/lib/travelDocs/server";
import { readTravelDoc } from "@/lib/travelDocs/storage";

export const maxDuration = 30;

/**
 * View a passport / visa copy — staff only. Every view is written to the
 * audit log (who, when, IP), because these are identity documents.
 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await getAdminSession();
  if (!session) return new NextResponse("Unauthorized — sign in to Admin first.", { status: 401 });

  const { id } = await context.params;
  const doc = await prisma.travelDocument.findUnique({
    where: { id },
    select: {
      id: true,
      kind: true,
      storageKey: true,
      fileName: true,
      contentType: true,
      passengerName: true,
      bookingPassenger: { select: { fullName: true, booking: { select: { id: true, bookingRef: true } } } },
    },
  });
  if (!doc) return new NextResponse("Document not found", { status: 404 });

  const body = await readTravelDoc(doc.storageKey);
  if (!body) return new NextResponse("The stored file could not be found", { status: 404 });

  await recordAudit({
    action: "travel_doc.view",
    entityType: "booking",
    entityId: doc.bookingPassenger?.booking.id ?? doc.id,
    summary: `Viewed ${docKindLabel(doc.kind).toLowerCase()} copy of ${doc.bookingPassenger?.fullName ?? doc.passengerName ?? "a passenger"}${doc.bookingPassenger ? ` (booking ${doc.bookingPassenger.booking.bookingRef})` : ""}`,
    details: { documentId: doc.id },
  });

  const headers: Record<string, string> = {
    "Content-Type": doc.contentType,
    "Content-Disposition": `inline; filename="${doc.fileName.replace(/"/g, "")}"`,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  };
  // Images can be fully sandboxed; Chrome's PDF viewer does not run under `sandbox`.
  if (doc.contentType.startsWith("image/")) headers["Content-Security-Policy"] = "default-src 'none'; sandbox";
  return new NextResponse(new Uint8Array(body), { headers });
}

/**
 * Remove a copy. Customers may remove their own not-yet-booked upload
 * (`?quoteId=` of their checkout); staff may remove any copy (audited).
 */
export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const { id } = await context.params;
  const doc = await prisma.travelDocument.findUnique({
    where: { id },
    select: { stagingKey: true, bookingPassengerId: true },
  });
  if (!doc) return NextResponse.json({ ok: true });

  const session = await getAdminSession();
  if (!session) {
    const quoteId = new URL(request.url).searchParams.get("quoteId")?.trim() ?? "";
    const quote = quoteId
      ? await prisma.priceQuote.findUnique({ where: { id: quoteId }, select: { sessionId: true } })
      : null;
    const ownsUpload =
      quote &&
      quote.sessionId === (await getSessionId()) &&
      !doc.bookingPassengerId &&
      doc.stagingKey === checkoutStagingKey(quoteId);
    if (!ownsUpload) return NextResponse.json({ ok: false, error: "Not allowed" }, { status: 403 });
  }

  const pax = doc.bookingPassengerId
    ? await prisma.bookingPassenger.findUnique({
        where: { id: doc.bookingPassengerId },
        select: { fullName: true, booking: { select: { id: true, bookingRef: true } } },
      })
    : null;
  const removed = await removeTravelDocument(id);
  if (session && removed) {
    await recordAudit({
      action: "travel_doc.delete",
      entityType: "booking",
      entityId: pax?.booking.id ?? id,
      summary: `Deleted ${docKindLabel(removed.kind).toLowerCase()} copy of ${pax?.fullName ?? removed.passengerName ?? "a passenger"}${pax ? ` (booking ${pax.booking.bookingRef})` : ""}`,
      details: { documentId: id, fileName: removed.fileName },
    });
  }
  return NextResponse.json({ ok: true });
}
