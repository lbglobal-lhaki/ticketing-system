"use server";

import { formatAud } from "@/lib/pricing";
import { diffFields, recordAudit } from "@/lib/audit/auditLog";
import { requireAdmin } from "@/lib/adminAuth";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import {
  buildRouteLabel,
  computeInvoiceTotals,
  defaultEndorsementText,
  defaultFareCalculationLine,
  defaultInvoiceIdentity,
} from "@/lib/documents/invoiceFields";
import {
  sendAirfareInvoiceEmail,
  sendInvoiceEmailForBooking,
  sendTravelDocumentEmail,
} from "@/lib/email/bookingMail";
import { invalidateInvoicePdfBlob } from "@/lib/documents/invoiceBlob";
import { recordDeletion } from "@/lib/audit/deletionLog";
import { parseDateTimeLocal } from "@/lib/datetime";
import { extraBaggageCentsForBags } from "@/lib/pricing/baggage";
import { specialAssistanceToJson } from "@/lib/booking/specialAssistance";
import { z } from "zod";
import {
  bookingNeedsSeatReclaim,
  reclaimExpiredBookingHold,
} from "@/lib/booking/reactivateHold";


function moneyAud(value: FormDataEntryValue | null) {
  const n = Number(String(value ?? "0").replace(/,/g, ""));
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * 100);
}

function warningQuery(result: object) {
  const raw = (result as { warning?: unknown }).warning;
  return typeof raw === "string" && raw
    ? `&error=${encodeURIComponent(raw)}`
    : "";
}

export async function markInvoicePaidAction(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("id") ?? "");
  if (!id) redirect("/admin?tab=invoices&error=Missing+invoice");

  const current = await prisma.invoice.findUnique({
    where: { id },
    include: { booking: true },
  });
  if (!current) redirect("/admin?tab=invoices&error=Invoice+not+found");

  try {
    await prisma.$transaction(async (tx) => {
      if (bookingNeedsSeatReclaim(current.booking.status)) {
        await reclaimExpiredBookingHold(tx, current.bookingId, {
          markPaid: true,
        });
        return;
      }
      const updated = await tx.invoice.update({
        where: { id },
        data: {
          status: "paid",
          paidAt: new Date(),
          markedPaidByAdmin: true,
          pdfBlobUrl: null,
          pdfBlobPathname: null,
        },
      });
      await tx.booking.update({
        where: { id: updated.bookingId },
        data: { status: "confirmed", holdExpiresAt: null },
      });
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Could not mark invoice paid";
    redirect(`/admin?tab=invoices&error=${encodeURIComponent(message)}`);
  }

  revalidatePath("/admin");
  await recordAudit({ action: "invoice.mark_paid", entityType: "invoice", formData: formData });
  redirect("/admin?tab=invoices&saved=invoice-paid");
}

export async function reactivateInvoiceAction(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("id") ?? "");
  if (!id) redirect("/admin?tab=invoices&error=Missing+invoice");

  const current = await prisma.invoice.findUnique({
    where: { id },
    include: { booking: true },
  });
  if (!current) redirect("/admin?tab=invoices&error=Invoice+not+found");
  if (
    current.status !== "cancelled" &&
    !bookingNeedsSeatReclaim(current.booking.status)
  ) {
    redirect(
      `/admin?tab=invoices&error=${encodeURIComponent(
        "This invoice is not cancelled.",
      )}`,
    );
  }

  try {
    await prisma.$transaction(async (tx) => {
      await reclaimExpiredBookingHold(tx, current.bookingId, {
        markPaid: false,
      });
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Could not reactivate invoice";
    redirect(`/admin?tab=invoices&error=${encodeURIComponent(message)}`);
  }

  revalidatePath("/admin");
  await recordAudit({ action: "invoice.reactivate", entityType: "invoice", formData: formData });
  redirect("/admin?tab=invoices&saved=invoice-reactivated");
}

export async function markInvoiceUnpaidAction(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("id") ?? "");
  if (!id) redirect("/admin?tab=invoices&error=Missing+invoice");

  const { bankHoldExpiresAt } = await import("@/lib/branding");
  const current = await prisma.invoice.findUnique({
    where: { id },
    include: { booking: true },
  });
  if (!current) redirect("/admin?tab=invoices&error=Invoice+not+found");
  if (current.booking.paymentMethod !== "bank_transfer") {
    redirect(
      "/admin?tab=invoices&error=Only+bank+transfer+invoices+can+be+marked+unpaid",
    );
  }
  if (
    current.booking.status === "hold_expired" ||
    current.booking.status === "cancelled"
  ) {
    redirect(
      `/admin?tab=invoices&error=${encodeURIComponent(
        "Cannot mark unpaid — booking hold expired or cancelled.",
      )}`,
    );
  }

  const holdExpiresAt =
    current.booking.holdExpiresAt && current.booking.holdExpiresAt > new Date()
      ? current.booking.holdExpiresAt
      : bankHoldExpiresAt(new Date(), 48);

  await prisma.$transaction(async (tx) => {
    await tx.invoice.update({
      where: { id },
      data: {
        status: "unpaid",
        paidAt: null,
        markedPaidByAdmin: true,
        pdfBlobUrl: null,
        pdfBlobPathname: null,
      },
    });
    await tx.booking.update({
      where: { id: current.bookingId },
      data: {
        status: "pending_payment",
        holdExpiresAt,
      },
    });
  });

  revalidatePath("/admin");
  await recordAudit({ action: "invoice.mark_unpaid", entityType: "invoice", formData: formData });
  redirect("/admin?tab=invoices&saved=invoice-unpaid");
}

export async function markInvoiceSentAction(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("id") ?? "");
  if (!id) redirect("/admin?tab=invoices&error=Missing+invoice");

  const result = await sendInvoiceEmailModalAction(id);
  if (!result.ok) {
    redirect(
      `/admin?tab=invoices&error=${encodeURIComponent(result.error)}`,
    );
  }
  revalidatePath("/admin");
  await recordAudit({ action: "invoice.email_sent", entityType: "invoice", formData: formData });
  redirect(`/admin?tab=invoices&saved=invoice-sent${warningQuery(result)}`);
}

/** List-row send — travel document only, then back to the Invoices tab. */
export async function sendTravelDocumentEmailAction(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("id") ?? "");
  if (!id) redirect("/admin?tab=invoices&error=Missing+invoice");

  const result = await sendTravelDocumentEmailModalAction(id);
  if (!result.ok) {
    redirect(
      `/admin?tab=invoices&error=${encodeURIComponent(result.error)}`,
    );
  }
  revalidatePath("/admin");
  await recordAudit({ action: "invoice.travel_doc_email", entityType: "invoice", formData: formData });
  redirect(`/admin?tab=invoices&saved=travel-doc-sent${warningQuery(result)}`);
}

/** List-row send — airfare invoice only, then back to the Invoices tab. */
export async function sendAirfareInvoiceEmailAction(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("id") ?? "");
  if (!id) redirect("/admin?tab=invoices&error=Missing+invoice");

  const result = await sendAirfareInvoiceEmailModalAction(id);
  if (!result.ok) {
    redirect(
      `/admin?tab=invoices&error=${encodeURIComponent(result.error)}`,
    );
  }
  revalidatePath("/admin");
  await recordAudit({ action: "invoice.airfare_invoice_email", entityType: "invoice", formData: formData });
  redirect(
    `/admin?tab=invoices&saved=airfare-invoice-sent${warningQuery(result)}`,
  );
}

const updateSchema = z.object({
  id: z.string().min(1),
  customerName: z.string().trim().min(1).max(120),
  customerEmail: z.string().trim().email(),
  customerPhone: z.string().trim().max(40).optional().or(z.literal("")),
  passportNumber: z.string().trim().max(40).optional().or(z.literal("")),
  nationality: z.string().trim().max(60).optional().or(z.literal("")),
  notes: z.string().trim().max(2000).optional().or(z.literal("")),
  accountNumber: z.string().trim().max(80).optional().or(z.literal("")),
  businessTpn: z.string().trim().max(80).optional().or(z.literal("")),
  routeLabel: z.string().trim().max(80).optional().or(z.literal("")),
  seatLabel: z.string().trim().max(40).optional().or(z.literal("")),
  nameRef: z.string().trim().max(40).optional().or(z.literal("")),
  endorsementText: z.string().trim().max(240).optional().or(z.literal("")),
  fareCalculationLine: z.string().trim().max(240).optional().or(z.literal("")),
  gstMode: z.enum(["none", "exclusive", "inclusive"]).optional(),
  dueAt: z.string().optional().or(z.literal("")),
});

function parseGstMode(formData: FormData): "none" | "exclusive" | "inclusive" {
  const raw = String(formData.get("gstMode") ?? "").trim();
  if (raw === "exclusive" || raw === "inclusive" || raw === "none") return raw;
  // Legacy checkbox fallback
  if (formData.get("applyGst") === "on") return "exclusive";
  return "none";
}

function parseUpdateForm(formData: FormData) {
  return updateSchema.safeParse({
    id: formData.get("id"),
    customerName: formData.get("customerName"),
    customerEmail: formData.get("customerEmail"),
    customerPhone: formData.get("customerPhone") || "",
    passportNumber: formData.get("passportNumber") || "",
    nationality: formData.get("nationality") || "",
    notes: formData.get("notes") || "",
    accountNumber: formData.get("accountNumber") || "",
    businessTpn: formData.get("businessTpn") || "",
    routeLabel: formData.get("routeLabel") || "",
    seatLabel: formData.get("seatLabel") || "",
    nameRef: formData.get("nameRef") || "",
    endorsementText: formData.get("endorsementText") || "",
    fareCalculationLine: formData.get("fareCalculationLine") || "",
    gstMode: parseGstMode(formData),
    dueAt: formData.get("dueAt") || "",
  });
}

async function persistInvoiceDocument(formData: FormData) {
  const parsed = parseUpdateForm(formData);
  if (!parsed.success) {
    return {
      ok: false as const,
      error: parsed.error.issues[0]?.message ?? "Please fix the highlighted fields",
      fieldErrors: Object.fromEntries(
        parsed.error.issues.map((issue) => [
          issue.path.map(String).join(".") || "_form",
          issue.message,
        ]),
      ),
    };
  }

  const existing = await prisma.invoice.findUnique({
    where: { id: parsed.data.id },
    include: {
      booking: {
        select: {
          bookingRef: true,
          extraBaggageKg: true,
          status: true,
          paymentMethod: true,
          specialAssistance: true,
          passengers: {
            orderBy: { sortOrder: "asc" },
            select: {
              id: true,
              fullName: true,
              passportNumber: true,
              nationality: true,
              passengerType: true,
              extraBaggageCents: true,
              ticketNumber: true,
            },
          },
        },
      },
    },
  });
  if (!existing) return { ok: false as const, error: "Invoice not found" };

  const companionEdits = readCompanionEdits(formData);
  if (!companionEdits.ok) {
    return {
      ok: false as const,
      error: companionEdits.error,
      fieldErrors: companionEdits.fieldErrors,
    };
  }
  const companionIds = new Set(
    existing.booking.passengers.slice(1).map((p) => p.id),
  );
  // Older modals don't post the assistance fields — absent means "keep".
  const specialAssistance = formData.has("specialAssistanceOther")
    ? specialAssistanceToJson(formData)
    : undefined;

  const airfareCents = moneyAud(formData.get("airfareAud"));
  const airportTaxesCents = moneyAud(formData.get("airportTaxesAud"));
  const extraBaggageKgRaw = Number(String(formData.get("extraBaggageKg") ?? "").trim());
  const extraBaggageKg =
    Number.isFinite(extraBaggageKgRaw) && extraBaggageKgRaw >= 0
      ? Math.min(20, Math.floor(extraBaggageKgRaw))
      : existing.booking.extraBaggageKg;
  // The form edits the walk-in bag count only; keep baggage bought online.
  const onlineBaggageCents = existing.booking.passengers.reduce(
    (sum, p) => sum + (p.extraBaggageCents || 0),
    0,
  );
  const extraBaggageCents =
    extraBaggageCentsForBags(extraBaggageKg) + onlineBaggageCents;
  const travelInsuranceCents = moneyAud(formData.get("travelInsuranceAud"));
  const otherChargesCents = moneyAud(formData.get("otherChargesAud"));
  const serviceFeeCents = moneyAud(formData.get("serviceFeeAud"));
  const gstMode = parsed.data.gstMode ?? "none";
  let gstRateBps = gstMode === "none" ? 0 : 1000;
  let gstIncluded = gstMode === "inclusive";
  // Empty custom field clears override; omit field (travel tab) keeps existing.
  const customGstRaw = formData.get("customGstAud");
  let gstOverrideCents = existing.gstOverrideCents ?? 0;
  if (customGstRaw !== null) {
    const raw = String(customGstRaw).trim();
    gstOverrideCents = raw ? moneyAud(raw) : 0;
  }
  if (gstOverrideCents > 0) {
    gstIncluded = false;
    if (gstRateBps === 0) gstRateBps = 1000;
  }

  const totals = computeInvoiceTotals({
    airfareCents,
    airportTaxesCents,
    extraBaggageCents,
    travelInsuranceCents,
    otherChargesCents,
    serviceFeeCents,
    gstRateBps,
    gstIncluded,
    gstOverrideCents,
  });

  // Empty dueAt clears; filled value uses admin browser TZ (same as flights).
  let dueAt: Date | null = existing.dueAt;
  const dueRaw = formData.get("dueAt");
  if (dueRaw !== null) {
    const dueStr = String(dueRaw).trim();
    if (!dueStr) {
      dueAt = null;
    } else {
      const tzRaw = Number(formData.get("tzOffsetMinutes"));
      const tzOffsetMinutes = Number.isFinite(tzRaw) ? tzRaw : 0;
      try {
        dueAt = parseDateTimeLocal(dueStr, tzOffsetMinutes);
      } catch {
        return { ok: false as const, error: "Invalid due date/time" };
      }
    }
  }

  await prisma.invoice.update({
    where: { id: existing.id },
    data: {
      customerName: parsed.data.customerName,
      customerEmail: parsed.data.customerEmail,
      customerPhone: parsed.data.customerPhone || "",
      notes: parsed.data.notes || "",
      accountNumber: parsed.data.accountNumber || "",
      businessTpn: parsed.data.businessTpn || "",
      routeLabel: parsed.data.routeLabel || "",
      seatLabel: parsed.data.seatLabel || "",
      nameRef: parsed.data.nameRef || "",
      endorsementText: parsed.data.endorsementText || "",
      fareCalculationLine: parsed.data.fareCalculationLine || "",
      airfareCents,
      airportTaxesCents,
      extraBaggageCents,
      travelInsuranceCents,
      otherChargesCents,
      fareCents: airfareCents,
      serviceFeeCents,
      gstRateBps,
      gstIncluded: totals.gstIncluded,
      gstOverrideCents,
      amountCents: totals.amountCents,
      dueAt,
      // Line items / customer details changed — invalidate cached PDF.
      pdfBlobUrl: null,
      pdfBlobPathname: null,
    },
  });

  await prisma.booking.update({
    where: { id: existing.bookingId },
    data: {
      passengerName: parsed.data.customerName,
      email: parsed.data.customerEmail,
      passengerPhone: parsed.data.customerPhone || "",
      passportNumber: parsed.data.passportNumber || "",
      nationality: parsed.data.nationality || "",
      amountPaidCents: totals.amountCents,
      serviceFeeCents,
      extraBaggageKg,
      ...(specialAssistance !== undefined ? { specialAssistance } : {}),
      ...(dueAt &&
      existing.booking.status === "pending_payment" &&
      existing.booking.paymentMethod === "bank_transfer"
        ? { holdExpiresAt: dueAt }
        : {}),
    },
  });

  // Travel docs prefer BookingPassenger rows when present — keep primary in sync.
  const primaryPax = await prisma.bookingPassenger.findFirst({
    where: { bookingId: existing.bookingId },
    orderBy: { sortOrder: "asc" },
  });
  if (primaryPax) {
    await prisma.bookingPassenger.update({
      where: { id: primaryPax.id },
      data: {
        fullName: parsed.data.customerName,
        email: parsed.data.customerEmail,
        phone: parsed.data.customerPhone || "",
        passportNumber: parsed.data.passportNumber || "",
        nationality: parsed.data.nationality || "",
      },
    });
  }

  for (const edit of companionEdits.value) {
    if (!companionIds.has(edit.id)) continue;
    await prisma.bookingPassenger.update({
      where: { id: edit.id },
      data: {
        fullName: edit.fullName,
        passportNumber: edit.passportNumber,
        nationality: edit.nationality,
      },
    });
  }
  const editsById = new Map(companionEdits.value.map((e) => [e.id, e]));
  const companions = existing.booking.passengers.slice(1).map((p) => {
    const edit = editsById.get(p.id);
    return {
      id: p.id,
      fullName: edit?.fullName ?? p.fullName,
      passportNumber: edit?.passportNumber ?? p.passportNumber,
      nationality: edit?.nationality ?? p.nationality,
      passengerType: p.passengerType as "adult" | "child" | "infant",
      ticketNumber: p.ticketNumber,
    };
  });

  // Don't revalidatePath("/admin") here — the invoice modal updates local
  // state + preview iframe. Full admin revalidation was reloading the whole
  // dashboard after every Save and felt like a multi-minute hang.
  revalidatePath(`/confirmation/${existing.bookingId}`);
  revalidatePath(`/documents/invoice/${existing.invoiceNumber}`);
  revalidatePath(`/documents/eticket/${existing.booking.bookingRef}`);

  const moneyBefore = {
    airfareCents: existing.airfareCents,
    airportTaxesCents: existing.airportTaxesCents,
    extraBaggageCents: existing.extraBaggageCents,
    travelInsuranceCents: existing.travelInsuranceCents,
    otherChargesCents: existing.otherChargesCents,
    serviceFeeCents: existing.serviceFeeCents,
    gstRateBps: existing.gstRateBps,
    gstOverrideCents: existing.gstOverrideCents,
    amountCents: existing.amountCents,
    customerName: existing.customerName,
    customerEmail: existing.customerEmail,
    dueAt: existing.dueAt,
  };
  const invoiceChanges = diffFields(moneyBefore, {
    airfareCents,
    airportTaxesCents,
    extraBaggageCents,
    travelInsuranceCents,
    otherChargesCents,
    serviceFeeCents,
    gstRateBps,
    gstOverrideCents,
    amountCents: totals.amountCents,
    customerName: parsed.data.customerName,
    customerEmail: parsed.data.customerEmail,
    dueAt,
  });
  await recordAudit({
    action: "invoice.update",
    entityType: "invoice",
    entityId: existing.id,
    summary: `Invoice ${existing.invoiceNumber} edited${
      invoiceChanges.amountCents
        ? `: total ${formatAud(existing.amountCents)} → ${formatAud(totals.amountCents)}`
        : Object.keys(invoiceChanges).length
          ? `: ${Object.keys(invoiceChanges).join(", ")}`
          : " (no changes)"
    }`,
    details: { changes: invoiceChanges },
    formData,
  });

  return {
    ok: true as const,
    bookingId: existing.bookingId,
    invoice: {
      id: existing.id,
      customerName: parsed.data.customerName,
      customerEmail: parsed.data.customerEmail,
      customerPhone: parsed.data.customerPhone || "",
      passportNumber: parsed.data.passportNumber || "",
      nationality: parsed.data.nationality || "",
      notes: parsed.data.notes || "",
      accountNumber: parsed.data.accountNumber || "",
      businessTpn: parsed.data.businessTpn || "",
      routeLabel: parsed.data.routeLabel || "",
      seatLabel: parsed.data.seatLabel || "",
      nameRef: parsed.data.nameRef || "",
      endorsementText: parsed.data.endorsementText || "",
      fareCalculationLine: parsed.data.fareCalculationLine || "",
      airfareCents,
      airportTaxesCents,
      extraBaggageCents,
      extraBaggageKg,
      travelInsuranceCents,
      otherChargesCents,
      fareCents: airfareCents,
      serviceFeeCents,
      gstIncluded: totals.gstIncluded,
      gstRateBps,
      gstOverrideCents,
      amountCents: totals.amountCents,
      dueAt: dueAt?.toISOString() ?? null,
      companions,
      specialAssistance:
        specialAssistance !== undefined
          ? specialAssistance
          : existing.booking.specialAssistance,
    },
  };
}

/** Companion name / passport / nationality rows posted by the invoice modal. */
function readCompanionEdits(formData: FormData):
  | {
      ok: true;
      value: {
        id: string;
        fullName: string;
        passportNumber: string;
        nationality: string;
      }[];
    }
  | { ok: false; error: string; fieldErrors: Record<string, string> } {
  const ids = formData.getAll("paxId").map(String);
  const names = formData.getAll("paxName").map((v) => String(v).trim());
  const passports = formData.getAll("paxPassport").map((v) => String(v).trim());
  const nationalities = formData
    .getAll("paxNationality")
    .map((v) => String(v).trim());
  const fieldErrors: Record<string, string> = {};
  const value = ids.map((id, i) => {
    const fullName = names[i] ?? "";
    if (fullName.length < 2) fieldErrors[`paxName.${i}`] = "Enter the passenger's name";
    return {
      id,
      fullName: fullName.slice(0, 120),
      passportNumber: (passports[i] ?? "").slice(0, 40),
      nationality: (nationalities[i] ?? "").slice(0, 60),
    };
  });
  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, error: "Every passenger needs a name", fieldErrors };
  }
  return { ok: true, value };
}

/** Modal-friendly save (no redirect). */
export async function saveInvoiceDocumentModalAction(formData: FormData) {
  await requireAdmin();
  return persistInvoiceDocument(formData);
}

export async function updateInvoiceDocumentAction(formData: FormData) {
  await requireAdmin();
  const result = await persistInvoiceDocument(formData);
  if (!result.ok) {
    redirect(
      `/admin?tab=invoices&error=${encodeURIComponent(result.error)}`,
    );
  }
  redirect("/admin?tab=invoices&saved=invoice-updated");
}

async function loadInvoiceForGenerate(id: string) {
  return prisma.invoice.findUnique({
    where: { id },
    include: {
      booking: { include: { flight: true, returnFlight: true } },
    },
  });
}

/** Current airfare figure to seed default text fields (invoice's own line item, falling back to legacy fareCents / the total minus fees). */
function resolveAirfareCents(invoice: {
  airfareCents: number;
  fareCents: number;
  amountCents: number;
  serviceFeeCents: number;
}) {
  if (invoice.airfareCents > 0) return invoice.airfareCents;
  if (invoice.fareCents > 0) return invoice.fareCents;
  return Math.max(0, invoice.amountCents - invoice.serviceFeeCents);
}

/**
 * Regenerates the fields shown on the travel document / e-ticket (seat,
 * name ref, fare-calc line, endorsement) from the current booking + flight
 * data. "Generate" always recomputes fresh — use Save instead to keep a
 * one-off manual override.
 */
async function generateTravelDocumentFields(id: string) {
  const invoice = await loadInvoiceForGenerate(id);
  if (!invoice) return { ok: false as const, error: "Invoice not found" };

  const flight = invoice.booking.flight;
  const tripType = invoice.booking.tripType;
  const airfare = resolveAirfareCents(invoice);

  const seatLabel = "Auto assigned";
  const nameRef = invoice.booking.bookingRef.slice(-7);
  const endorsementText = defaultEndorsementText();
  const fareCalculationLine = defaultFareCalculationLine({
    origin: flight.origin,
    destination: flight.destination,
    tripType,
    fareCents: airfare,
  });

  await prisma.invoice.update({
    where: { id },
    data: {
      seatLabel,
      nameRef,
      endorsementText,
      fareCalculationLine,
    },
  });

  // Modal updates local state — avoid forcing a full /admin reload.
  revalidatePath(`/documents/eticket/${invoice.booking.bookingRef}`);
  return {
    ok: true as const,
    invoice: {
      id,
      seatLabel,
      nameRef,
      endorsementText,
      fareCalculationLine,
    },
  };
}

/**
 * Regenerates the fields shown on the airfare invoice (route label,
 * account/TPN numbers, line-item backfill) and drops the cached PDF so the
 * next view/send renders fresh from the current template.
 */
async function generateAirfareInvoiceFields(id: string) {
  const invoice = await loadInvoiceForGenerate(id);
  if (!invoice) return { ok: false as const, error: "Invoice not found" };

  const identity = defaultInvoiceIdentity();
  const flight = invoice.booking.flight;
  const tripType = invoice.booking.tripType;
  const airfare = resolveAirfareCents(invoice);
  const routeLabel = buildRouteLabel({
    origin: flight.origin,
    destination: flight.destination,
    tripType,
  });
  const gstRateBps = invoice.gstRateBps ?? 0;
  const gstIncluded = Boolean(invoice.gstIncluded) && gstRateBps > 0;
  const gstOverrideCents = invoice.gstOverrideCents ?? 0;
  const totals = computeInvoiceTotals({
    airfareCents: airfare,
    airportTaxesCents: invoice.airportTaxesCents,
    extraBaggageCents: invoice.extraBaggageCents,
    travelInsuranceCents: invoice.travelInsuranceCents,
    otherChargesCents: invoice.otherChargesCents,
    serviceFeeCents: invoice.serviceFeeCents,
    gstRateBps,
    gstIncluded,
    gstOverrideCents,
  });

  await prisma.invoice.update({
    where: { id },
    data: {
      airfareCents: airfare,
      fareCents: airfare,
      accountNumber: identity.accountNumber,
      businessTpn: identity.businessTpn,
      routeLabel,
      gstRateBps,
      gstIncluded,
      gstOverrideCents,
      amountCents: totals.amountCents,
      pdfBlobUrl: null,
      pdfBlobPathname: null,
    },
  });

  await prisma.booking.update({
    where: { id: invoice.bookingId },
    data: { amountPaidCents: totals.amountCents },
  });

  // "Generate" means regenerate — drop any cached PDF so the next view
  // (preview, download, or email) renders fresh from the current template.
  await invalidateInvoicePdfBlob(id);

  // Modal updates local state — avoid forcing a full /admin reload.
  revalidatePath(`/documents/invoice/${invoice.invoiceNumber}`);
  return {
    ok: true as const,
    invoice: {
      id,
      airfareCents: airfare,
      fareCents: airfare,
      accountNumber: identity.accountNumber,
      businessTpn: identity.businessTpn,
      routeLabel,
      gstIncluded,
      gstRateBps,
      gstOverrideCents,
      amountCents: totals.amountCents,
    },
  };
}

/** Modal-friendly generate — travel document only (no redirect). */
export async function generateTravelDocumentModalAction(invoiceId: string) {
  await requireAdmin();
  const result = await generateTravelDocumentFields(invoiceId);
  await recordAudit({ action: "invoice.generate_travel_doc", entityType: "invoice", entityId: invoiceId });
  return result;
}

/** Modal-friendly generate — airfare invoice only (no redirect). */
export async function generateAirfareInvoiceModalAction(invoiceId: string) {
  await requireAdmin();
  const result = await generateAirfareInvoiceFields(invoiceId);
  await recordAudit({ action: "invoice.generate_airfare_invoice", entityType: "invoice", entityId: invoiceId });
  return result;
}

/** Backfill both documents' fields on an existing invoice (generate / refresh). */
export async function generateInvoiceDocumentsAction(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("id") ?? "");
  if (!id) redirect("/admin?tab=invoices&error=Missing+invoice");

  const travel = await generateTravelDocumentFields(id);
  if (!travel.ok) {
    redirect(
      `/admin?tab=invoices&error=${encodeURIComponent(travel.error)}`,
    );
  }
  const airfare = await generateAirfareInvoiceFields(id);
  if (!airfare.ok) {
    redirect(
      `/admin?tab=invoices&error=${encodeURIComponent(airfare.error)}`,
    );
  }
  await recordAudit({ action: "invoice.generate", entityType: "invoice", formData: formData });
  redirect(
    `/admin?tab=invoices&saved=invoice-generated&focus=${encodeURIComponent(id)}`,
  );
}

/** Modal-friendly send — travel document only (accounts@, same as the invoice). */
export async function sendTravelDocumentEmailModalAction(invoiceId: string) {
  await requireAdmin();
  try {
    const invoice = await prisma.invoice.findUnique({
      where: { id: invoiceId },
    });
    if (!invoice) return { ok: false as const, error: "Invoice not found" };

    const result = await sendTravelDocumentEmail(invoice.bookingId);
    if (!result.ok && !("skipped" in result && result.skipped)) {
      return { ok: false as const, error: result.error };
    }
    const sentAt = new Date().toISOString();
    if (!result.ok && "skipped" in result && result.skipped) {
      return {
        ok: false as const,
        error:
          result.error ||
          "Travel document was not emailed — configure ACCOUNTS_SMTP_USER/PASS and try again.",
      };
    }

    await recordAudit({ action: "invoice.travel_doc_email", entityType: "invoice", entityId: invoiceId });
    return { ok: true as const, travelDocSentAt: sentAt };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Failed to send travel document";
    console.error("[invoice:send-travel]", message);
    return { ok: false as const, error: message };
  }
}

/** Modal-friendly send — airfare invoice only (accounts@). */
export async function sendAirfareInvoiceEmailModalAction(invoiceId: string) {
  await requireAdmin();
  const invoice = await prisma.invoice.findUnique({ where: { id: invoiceId } });
  if (!invoice) return { ok: false as const, error: "Invoice not found" };

  const result = await sendAirfareInvoiceEmail(invoice.bookingId);
  if (!result.ok && !("skipped" in result && result.skipped)) {
    return { ok: false as const, error: result.error };
  }
  const sentAt = new Date().toISOString();
  if (!result.ok && "skipped" in result && result.skipped) {
    await prisma.invoice.update({
      where: { id: invoiceId },
      data: { sentAt: new Date(sentAt) },
    });
    await recordAudit({
      action: "invoice.airfare_invoice_email",
      entityType: "invoice",
      entityId: invoiceId,
      summary: "Marked sent (email not configured)",
    });
    return {
      ok: true as const,
      sentAt,
      warning:
        "Marked sent locally — configure ACCOUNTS_SMTP_USER/PASS to actually email customers.",
    };
  }

  await recordAudit({ action: "invoice.airfare_invoice_email", entityType: "invoice", entityId: invoiceId });
  return { ok: true as const, sentAt };
}

/** Modal-friendly send email for both documents. */
export async function sendInvoiceEmailModalAction(invoiceId: string) {
  await requireAdmin();
  const invoice = await prisma.invoice.findUnique({ where: { id: invoiceId } });
  if (!invoice) return { ok: false as const, error: "Invoice not found" };

  const result = await sendInvoiceEmailForBooking(invoice.bookingId);
  if (!result.ok && !("skipped" in result && result.skipped)) {
    return { ok: false as const, error: result.error };
  }

  if (!result.ok && "skipped" in result && result.skipped) {
    await prisma.invoice.update({
      where: { id: invoiceId },
      data: { sentAt: new Date() },
    });
    revalidatePath("/admin");
    await recordAudit({
      action: "invoice.email",
      entityType: "invoice",
      entityId: invoiceId,
      summary: "Marked sent (email not configured)",
    });
    return {
      ok: true as const,
      warning:
        "Marked sent locally — configure TICKETING_SMTP_USER/PASS and ACCOUNTS_SMTP_USER/PASS to actually email customers.",
    };
  }

  revalidatePath("/admin");
  await recordAudit({ action: "invoice.email", entityType: "invoice", entityId: invoiceId });
  return { ok: true as const };
}

/** Permanently deletes an invoice — recorded on the admin Deleted tab first. */
/** Accepts one or many `id` fields — powers both the row Delete button and bulk-select delete. */
export async function deleteInvoiceAction(formData: FormData) {
  await requireAdmin();
  const ids = Array.from(new Set(formData.getAll("id").map(String).filter(Boolean)));
  if (ids.length === 0) redirect("/admin?tab=invoices&error=Missing+invoice");

  const invoices = await prisma.invoice.findMany({
    where: { id: { in: ids } },
    include: {
      booking: { select: { bookingRef: true, passengerName: true } },
    },
  });
  if (invoices.length === 0) {
    redirect("/admin?tab=invoices&error=Invoice(s)+not+found");
  }

  await prisma.$transaction(
    async (tx) => {
      for (const invoice of invoices) {
        await recordDeletion(
          {
            entityType: "invoice",
            entityId: invoice.id,
            label: invoice.invoiceNumber,
            summary: `${invoice.customerName} · Booking ${invoice.booking.bookingRef} · ${(invoice.amountCents / 100).toFixed(2)} AUD`,
            snapshot: invoice,
          },
          tx,
        );
      }
      await tx.invoice.deleteMany({
        where: { id: { in: invoices.map((i) => i.id) } },
      });
    },
    { maxWait: 20_000, timeout: 60_000 },
  );

  revalidatePath("/admin");
  await recordAudit({ action: "invoice.delete", entityType: "invoice", formData: formData });
  redirect(
    `/admin?tab=invoices&saved=${invoices.length > 1 ? "invoices-deleted" : "invoice-deleted"}`,
  );
}

/** Modal-friendly delete (no redirect) — used from the document editor modal. */
export async function deleteInvoiceModalAction(invoiceId: string) {
  await requireAdmin();

  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    include: {
      booking: { select: { bookingRef: true, passengerName: true } },
    },
  });
  if (!invoice) return { ok: false as const, error: "Invoice not found" };

  await prisma.$transaction(async (tx) => {
    await recordDeletion(
      {
        entityType: "invoice",
        entityId: invoice.id,
        label: invoice.invoiceNumber,
        summary: `${invoice.customerName} · Booking ${invoice.booking.bookingRef} · ${(invoice.amountCents / 100).toFixed(2)} AUD`,
        snapshot: invoice,
      },
      tx,
    );
    await tx.invoice.delete({ where: { id: invoiceId } });
  });

  revalidatePath("/admin");
  await recordAudit({
    action: "invoice.delete",
    entityType: "invoice",
    entityId: invoiceId,
    summary: `Invoice ${invoice.invoiceNumber} deleted (booking ${invoice.booking.bookingRef}, ${formatAud(invoice.amountCents)})`,
  });
  return { ok: true as const };
}
