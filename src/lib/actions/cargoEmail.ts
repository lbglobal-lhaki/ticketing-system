"use server";

import { recordAudit } from "@/lib/audit/auditLog";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/adminAuth";
import { extractCargoShipment, type CargoAnswers } from "@/lib/cargo/parties";
import { prisma } from "@/lib/db";
import { processCargoLifecycleEvent } from "@/lib/cargo/notifications";
import { cargoNotificationEmail } from "@/lib/email/cargoTemplates";
import { sendEmail } from "@/lib/email/send";
import { z } from "zod";

export type AdminCargoEmailNotice = {
  id: string;
  cargoId: string;
  role: "sender" | "receiver";
  toEmail: string;
  toName: string;
  subject: string;
  bodyHtml: string;
  bodyText: string;
  pickupLocation: string;
  arrivalNote: string;
  status: "draft" | "sent";
  sentAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};

function asAnswers(value: unknown): CargoAnswers {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as CargoAnswers;
  }
  return {};
}

function serializeNotice(row: {
  id: string;
  cargoId: string;
  role: "sender" | "receiver";
  toEmail: string;
  toName: string;
  subject: string;
  bodyHtml: string;
  bodyText: string;
  pickupLocation: string;
  arrivalNote: string;
  status: "draft" | "sent";
  sentAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}): AdminCargoEmailNotice {
  return {
    id: row.id,
    cargoId: row.cargoId,
    role: row.role,
    toEmail: row.toEmail,
    toName: row.toName,
    subject: row.subject,
    bodyHtml: row.bodyHtml,
    bodyText: row.bodyText,
    pickupLocation: row.pickupLocation,
    arrivalNote: row.arrivalNote,
    status: row.status,
    sentAt: row.sentAt?.toISOString() ?? null,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const generateSchema = z.object({
  cargoId: z.string().min(1),
  roles: z.array(z.enum(["sender", "receiver"])).min(1),
  pickupLocation: z.string().trim().max(240).optional().or(z.literal("")),
  arrivalNote: z.string().trim().max(240).optional().or(z.literal("")),
  /** If true, overwrite existing draft for that role. Sent notices are never overwritten. */
  overwriteDrafts: z.boolean().optional(),
});

/** Create editable email drafts for sender and/or receiver. Does not send. */
async function generateCargoEmailNoticesActionImpl(input: {
  cargoId: string;
  roles?: Array<"sender" | "receiver">;
  pickupLocation?: string;
  arrivalNote?: string;
  overwriteDrafts?: boolean;
}) {
  await requireAdmin();

  const parsed = generateSchema.safeParse({
    cargoId: input.cargoId,
    roles: input.roles?.length ? input.roles : ["sender", "receiver"],
    pickupLocation: input.pickupLocation ?? "",
    arrivalNote: input.arrivalNote ?? "",
    overwriteDrafts: input.overwriteDrafts ?? true,
  });
  if (!parsed.success) {
    return { ok: false as const, error: "Invalid generate request" };
  }

  const cargo = await prisma.cargoSubmission.findUnique({
    where: { id: parsed.data.cargoId },
  });
  if (!cargo) return { ok: false as const, error: "Cargo enquiry not found" };

  const shipment = extractCargoShipment({
    id: cargo.id,
    parcelNumber: cargo.parcelNumber,
    email: cargo.email,
    phone: cargo.phone,
    submitterName: cargo.submitterName,
    answers: asAnswers(cargo.answers),
  });

  const created: AdminCargoEmailNotice[] = [];
  const skipped: string[] = [];

  for (const role of parsed.data.roles) {
    const tpl = cargoNotificationEmail({
      role,
      shipment,
      pickupLocation: parsed.data.pickupLocation || undefined,
      arrivalNote: parsed.data.arrivalNote || undefined,
    });

    if (!tpl.toEmail.trim()) {
      skipped.push(
        role === "sender"
          ? "Sender has no email on this enquiry"
          : "Receiver has no email on this enquiry",
      );
      continue;
    }

    const existingDraft = await prisma.cargoEmailNotice.findFirst({
      where: { cargoId: cargo.id, role, status: "draft" },
      orderBy: { createdAt: "desc" },
    });

    if (existingDraft && !parsed.data.overwriteDrafts) {
      created.push(serializeNotice(existingDraft));
      continue;
    }

    if (existingDraft && parsed.data.overwriteDrafts) {
      const updated = await prisma.cargoEmailNotice.update({
        where: { id: existingDraft.id },
        data: {
          toEmail: tpl.toEmail.trim(),
          toName: tpl.toName || "",
          subject: tpl.subject,
          bodyHtml: tpl.html,
          bodyText: tpl.text,
          pickupLocation: tpl.pickupLocation,
          arrivalNote: tpl.arrivalNote,
          lastError: null,
        },
      });
      created.push(serializeNotice(updated));
      continue;
    }

    const row = await prisma.cargoEmailNotice.create({
      data: {
        cargoId: cargo.id,
        role,
        toEmail: tpl.toEmail.trim(),
        toName: tpl.toName || "",
        subject: tpl.subject,
        bodyHtml: tpl.html,
        bodyText: tpl.text,
        pickupLocation: tpl.pickupLocation,
        arrivalNote: tpl.arrivalNote,
        status: "draft",
      },
    });
    created.push(serializeNotice(row));
  }

  revalidatePath("/admin");
  if (created.length === 0) {
    return {
      ok: false as const,
      error: skipped.join(". ") || "Could not generate any email drafts",
    };
  }

  return {
    ok: true as const,
    notices: created,
    warning: skipped.length ? skipped.join(". ") : undefined,
  };
}

const updateSchema = z.object({
  id: z.string().min(1),
  toEmail: z.string().trim().email(),
  toName: z.string().trim().max(120).optional().or(z.literal("")),
  subject: z.string().trim().min(1).max(200),
  bodyHtml: z.string().trim().min(1).max(100_000),
  bodyText: z.string().trim().max(50_000).optional().or(z.literal("")),
  pickupLocation: z.string().trim().max(240).optional().or(z.literal("")),
  arrivalNote: z.string().trim().max(240).optional().or(z.literal("")),
});

async function updateCargoEmailNoticeActionImpl(input: {
  id: string;
  toEmail: string;
  toName?: string;
  subject: string;
  bodyHtml: string;
  bodyText?: string;
  pickupLocation?: string;
  arrivalNote?: string;
}) {
  await requireAdmin();
  const parsed = updateSchema.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false as const,
      error: parsed.error.issues[0]?.message ?? "Invalid email draft",
    };
  }

  const existing = await prisma.cargoEmailNotice.findUnique({
    where: { id: parsed.data.id },
  });
  if (!existing) return { ok: false as const, error: "Email notice not found" };

  const updated = await prisma.cargoEmailNotice.update({
    where: { id: existing.id },
    data: {
      toEmail: parsed.data.toEmail,
      toName: parsed.data.toName || "",
      subject: parsed.data.subject,
      bodyHtml: parsed.data.bodyHtml,
      bodyText: parsed.data.bodyText || "",
      pickupLocation: parsed.data.pickupLocation || "",
      arrivalNote: parsed.data.arrivalNote || "",
      // Editing a sent notice turns it back into a draft for re-send control.
      status: "draft",
      sentAt: null,
      lastError: null,
    },
  });

  revalidatePath("/admin");
  return { ok: true as const, notice: serializeNotice(updated) };
}

async function sendCargoEmailNoticeActionImpl(id: string) {
  await requireAdmin();
  if (!id) return { ok: false as const, error: "Missing notice id" };

  const notice = await prisma.cargoEmailNotice.findUnique({ where: { id } });
  if (!notice) return { ok: false as const, error: "Email notice not found" };
  if (!notice.toEmail.trim()) {
    return { ok: false as const, error: "Recipient email is empty" };
  }

  const result = await sendEmail({
    to: notice.toEmail.trim(),
    subject: notice.subject,
    html: notice.bodyHtml,
    text: notice.bodyText || notice.subject,
    mailbox: "ticketing",
  });

  if (!result.ok) {
    if (!result.skipped) {
      await prisma.cargoEmailNotice.update({
        where: { id: notice.id },
        data: { lastError: result.error },
      });
      revalidatePath("/admin");
      return { ok: false as const, error: result.error };
    }

    const updatedSkipped = await prisma.cargoEmailNotice.update({
      where: { id: notice.id },
      data: {
        status: "sent",
        sentAt: new Date(),
        lastError: result.error,
      },
    });
    revalidatePath("/admin");
    return {
      ok: true as const,
      notice: serializeNotice(updatedSkipped),
      warning:
        "Marked sent locally — configure TICKETING_SMTP_USER/PASS to actually email customers.",
    };
  }

  const updated = await prisma.cargoEmailNotice.update({
    where: { id: notice.id },
    data: {
      status: "sent",
      sentAt: new Date(),
      lastError: null,
    },
  });

  revalidatePath("/admin");
  return { ok: true as const, notice: serializeNotice(updated) };
}

async function deleteCargoEmailNoticeActionImpl(id: string) {
  await requireAdmin();
  if (!id) return { ok: false as const, error: "Missing notice id" };

  try {
    await prisma.cargoEmailNotice.delete({ where: { id } });
  } catch {
    return { ok: false as const, error: "Email notice not found" };
  }

  revalidatePath("/admin");
  return { ok: true as const };
}

export async function listCargoEmailNoticesAction(cargoId: string) {
  await requireAdmin();
  const rows = await prisma.cargoEmailNotice.findMany({
    where: { cargoId },
    orderBy: [{ role: "asc" }, { createdAt: "desc" }],
  });
  return rows.map(serializeNotice);
}

/** Re-send the cargo invoice / acknowledgement. Never sends confirmation. */
async function sendCargoInvoiceEmailsActionImpl(parcelNumber: string) {
  await requireAdmin();
  const result = await processCargoLifecycleEvent(
    parcelNumber,
    "BOOKING_CREATED",
    { forceResend: true },
  );
  if (!result.ok) {
    return {
      ok: false as const,
      error: result.error || "Could not send cargo invoice emails",
    };
  }
  revalidatePath("/admin");
  return {
    ok: true as const,
    message: "Acknowledgement and invoice sent.",
  };
}

/** Official confirmation — refused unless payment is verified. */
async function sendCargoConfirmationEmailsActionImpl(parcelNumber: string) {
  await requireAdmin();
  const row = await prisma.cargoSubmission.findUnique({
    where: { parcelNumber },
    select: { paid: true, paymentStatus: true, bookingStatus: true },
  });
  if (!row) {
    return { ok: false as const, error: "Cargo booking not found" };
  }
  if (
    !row.paid ||
    row.paymentStatus !== "paid" ||
    row.bookingStatus !== "confirmed"
  ) {
    return {
      ok: false as const,
      error: "Official confirmation can only be sent after payment is verified",
    };
  }
  const result = await processCargoLifecycleEvent(
    parcelNumber,
    "PAYMENT_VERIFIED",
    { forceResend: true },
  );
  if (!result.ok) {
    return {
      ok: false as const,
      error: result.error || "Could not send cargo confirmation",
    };
  }
  revalidatePath("/admin");
  return {
    ok: true as const,
    message: "Booking confirmation sent.",
  };
}

async function retryCargoNotificationsActionImpl(parcelNumber: string) {
  await requireAdmin();
  const result = await processCargoLifecycleEvent(
    parcelNumber,
    "NOTIFICATION_FAILED",
  );
  if (!result.ok) {
    return {
      ok: false as const,
      error: result.error || "Could not retry notifications",
    };
  }
  revalidatePath("/admin");
  return {
    ok: true as const,
    message:
      result.sent > 0
        ? "Failed notifications were retried."
        : "No failed notifications to retry.",
  };
}

export async function generateCargoEmailNoticesAction(...args: Parameters<typeof generateCargoEmailNoticesActionImpl>) {
  const result = await generateCargoEmailNoticesActionImpl(...args);
  if ((result as { ok?: boolean }).ok !== false) {
    await recordAudit({
      action: "cargo.email_drafts_generate",
      entityType: "cargo",
      entityId: (args[0] as { cargoId?: string })?.cargoId ?? "",
      details: { input: args[0] as unknown },
    });
  }
  return result;
}

export async function updateCargoEmailNoticeAction(...args: Parameters<typeof updateCargoEmailNoticeActionImpl>) {
  const result = await updateCargoEmailNoticeActionImpl(...args);
  if ((result as { ok?: boolean }).ok !== false) {
    await recordAudit({
      action: "cargo.email_draft_update",
      entityType: "cargo",
      entityId: (args[0] as { id?: string })?.id ?? "",
      details: { input: args[0] as unknown },
    });
  }
  return result;
}

export async function sendCargoEmailNoticeAction(...args: Parameters<typeof sendCargoEmailNoticeActionImpl>) {
  const result = await sendCargoEmailNoticeActionImpl(...args);
  if ((result as { ok?: boolean }).ok !== false) {
    await recordAudit({
      action: "cargo.email_send",
      entityType: "cargo",
      entityId: String(args[0] ?? ""),
      details: { input: args[0] as unknown },
    });
  }
  return result;
}

export async function deleteCargoEmailNoticeAction(...args: Parameters<typeof deleteCargoEmailNoticeActionImpl>) {
  const result = await deleteCargoEmailNoticeActionImpl(...args);
  if ((result as { ok?: boolean }).ok !== false) {
    await recordAudit({
      action: "cargo.email_draft_delete",
      entityType: "cargo",
      entityId: String(args[0] ?? ""),
      details: { input: args[0] as unknown },
    });
  }
  return result;
}

export async function sendCargoInvoiceEmailsAction(...args: Parameters<typeof sendCargoInvoiceEmailsActionImpl>) {
  const result = await sendCargoInvoiceEmailsActionImpl(...args);
  if ((result as { ok?: boolean }).ok !== false) {
    await recordAudit({
      action: "cargo.invoice_email",
      entityType: "cargo",
      entityId: String(args[0] ?? ""),
      details: { input: args[0] as unknown },
    });
  }
  return result;
}

export async function sendCargoConfirmationEmailsAction(...args: Parameters<typeof sendCargoConfirmationEmailsActionImpl>) {
  const result = await sendCargoConfirmationEmailsActionImpl(...args);
  if ((result as { ok?: boolean }).ok !== false) {
    await recordAudit({
      action: "cargo.confirmation_email",
      entityType: "cargo",
      entityId: String(args[0] ?? ""),
      details: { input: args[0] as unknown },
    });
  }
  return result;
}

export async function retryCargoNotificationsAction(...args: Parameters<typeof retryCargoNotificationsActionImpl>) {
  const result = await retryCargoNotificationsActionImpl(...args);
  if ((result as { ok?: boolean }).ok !== false) {
    await recordAudit({
      action: "cargo.notifications_retry",
      entityType: "cargo",
      entityId: String(args[0] ?? ""),
      details: { input: args[0] as unknown },
    });
  }
  return result;
}
