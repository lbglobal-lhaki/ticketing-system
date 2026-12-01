import { NextResponse } from "next/server";
import { getAdminSession } from "@/lib/adminAuth";
import { recordAudit } from "@/lib/audit/auditLog";
import { prisma } from "@/lib/db";
import { getSessionId } from "@/lib/session";
import { TRAVEL_DOC_MAX_BYTES, docKindLabel, type TravelDocKind } from "@/lib/travelDocs/rules";
import {
  TravelDocRejected,
  attachTravelDocumentToPassenger,
  checkoutStagingKey,
  stageTravelDocument,
  walkInStagingKey,
} from "@/lib/travelDocs/server";
import { TravelDocStorageUnavailable } from "@/lib/travelDocs/storage";

export const maxDuration = 30;

const fail = (error: string, status = 400) => NextResponse.json({ ok: false, error }, { status });

/**
 * Upload a passport or visa copy.
 *
 * scope=checkout  — the customer, for a traveller on their own active quote
 *                   (session cookie must own the quote).
 * scope=walkin    — staff, for a passenger on the walk-in form (staging token).
 * scope=passenger — staff, adding / replacing a copy on a booked passenger.
 */
export async function POST(request: Request) {
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > TRAVEL_DOC_MAX_BYTES + 64 * 1024) {
    return fail("That file is too large — please use a file under 4 MB", 413);
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return fail("The upload could not be read — please try again");
  }
  const file = form.get("file");
  const kindRaw = String(form.get("kind") ?? "");
  const scope = String(form.get("scope") ?? "");
  if (!(file instanceof File)) return fail("Choose a file to upload");
  if (kindRaw !== "passport" && kindRaw !== "visa") return fail("Unknown document type");
  const kind = kindRaw as TravelDocKind;

  try {
    const bytes = Buffer.from(await file.arrayBuffer());

    if (scope === "checkout") {
      const quoteId = String(form.get("quoteId") ?? "").trim();
      const travellerKey = String(form.get("travellerKey") ?? "").trim();
      const sessionId = await getSessionId();
      const quote = quoteId
        ? await prisma.priceQuote.findUnique({
            where: { id: quoteId },
            select: { sessionId: true, status: true, expiresAt: true },
          })
        : null;
      if (!quote || quote.sessionId !== sessionId) return fail("Your booking session has ended — please start again", 401);
      if (quote.status !== "active" || quote.expiresAt <= new Date()) {
        return fail("This fare lock has expired — please select fares again", 409);
      }
      // The form's stable per-passenger key (see TravellerDraft.docKey).
      if (!/^[A-Za-z0-9_-]{1,40}$/.test(travellerKey)) return fail("Unknown traveller — please refresh the page");
      const doc = await stageTravelDocument({
        stagingKey: checkoutStagingKey(quoteId),
        travellerKey,
        kind,
        originalName: file.name,
        bytes,
        uploadedBy: "customer",
      });
      return NextResponse.json({ ok: true, doc });
    }

    const session = await getAdminSession();
    if (!session) return fail("Please sign in to Admin again", 401);

    if (scope === "walkin") {
      const token = String(form.get("stagingToken") ?? "").trim();
      const travellerKey = String(form.get("travellerKey") ?? "").trim();
      if (!/^[A-Za-z0-9_-]{16,64}$/.test(token) || !/^[A-Za-z0-9_-]{1,40}$/.test(travellerKey)) {
        return fail("This form has expired — please refresh the page");
      }
      const doc = await stageTravelDocument({
        stagingKey: walkInStagingKey(token),
        travellerKey,
        kind,
        originalName: file.name,
        bytes,
        uploadedBy: session.role,
      });
      return NextResponse.json({ ok: true, doc });
    }

    if (scope === "passenger") {
      const passengerId = String(form.get("passengerId") ?? "").trim();
      const doc = await attachTravelDocumentToPassenger({
        bookingPassengerId: passengerId,
        kind,
        originalName: file.name,
        bytes,
        uploadedBy: session.role,
      });
      const pax = await prisma.bookingPassenger.findUnique({
        where: { id: passengerId },
        select: { fullName: true, booking: { select: { id: true, bookingRef: true } } },
      });
      await recordAudit({
        action: "travel_doc.upload",
        entityType: "booking",
        entityId: pax?.booking.id ?? passengerId,
        summary: `${doc.replaced ? "Replaced" : "Added"} ${docKindLabel(kind).toLowerCase()} copy for ${pax?.fullName ?? "passenger"} on booking ${pax?.booking.bookingRef ?? ""}`,
        details: { documentId: doc.id, passengerId, kind, fileName: doc.fileName },
      });
      return NextResponse.json({ ok: true, doc });
    }

    return fail("Unknown upload type");
  } catch (error) {
    if (error instanceof TravelDocRejected) return fail(error.message);
    if (error instanceof TravelDocStorageUnavailable) return fail(error.message, 503);
    console.error("[travel-docs] upload failed", error);
    return fail("The upload failed — please try again", 500);
  }
}
