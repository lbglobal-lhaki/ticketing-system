import { headers } from "next/headers";
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { getAdminSession } from "@/lib/adminAuth";
import { clientIpFrom, entityIdFromForm, sanitiseFormData } from "@/lib/audit/auditFormat";

export { clientIpFrom, diffFields, entityIdFromForm, sanitiseFormData } from "@/lib/audit/auditFormat";

/**
 * Append-only audit trail: who changed what, when, and from which IP.
 *
 * The admin area has two shared logins (admin / sub-admin) rather than named
 * accounts, so "who" is the login role plus the IP address and browser
 * (user agent) the request came from. That is enough to tell the developer's
 * machine apart from the office's.
 *
 * Writes are best-effort: a failed audit insert is logged to the server
 * console but never blocks or rolls back the change itself.
 */

export type AuditRole = "admin" | "sub_admin" | "anonymous" | "system";

export type AuditInput = {
  /** Dotted verb, e.g. "settings.update", "booking.cancel". */
  action: string;
  entityType?: string;
  entityId?: string | null;
  /** One readable line for the log table. */
  summary?: string;
  /** Before/after values or other structured detail. */
  details?: Record<string, unknown>;
  /** Raw form submission; secrets and framework fields are stripped. */
  formData?: FormData;
  /** Override the role (e.g. a sign-in before the cookie exists). */
  role?: AuditRole;
};

export async function requestContext(): Promise<{ ipAddress: string; userAgent: string }> {
  try {
    const h = await headers();
    return {
      ipAddress: clientIpFrom(h),
      userAgent: (h.get("user-agent") ?? "").slice(0, 400),
    };
  } catch {
    // Outside a request (scripts, cron without headers).
    return { ipAddress: "", userAgent: "" };
  }
}

const MAX_DETAILS_CHARS = 40_000;

function toJson(value: unknown): Prisma.InputJsonValue {
  const text = JSON.stringify(value ?? {}, (_k, v) => {
    if (v === undefined) return null;
    // Long free text (e.g. an email body) is kept, but trimmed.
    if (typeof v === "string" && v.length > 4_000) return `${v.slice(0, 4_000)}…`;
    return v;
  });
  if (text.length > MAX_DETAILS_CHARS) {
    return { truncated: true, preview: text.slice(0, MAX_DETAILS_CHARS) };
  }
  return JSON.parse(text) as Prisma.InputJsonValue;
}

export async function recordAudit(input: AuditInput): Promise<void> {
  try {
    const [session, ctx] = await Promise.all([
      // A failed session read must not lose the audit row itself.
      input.role ? Promise.resolve(null) : getAdminSession().catch(() => null),
      requestContext(),
    ]);
    const role: AuditRole = input.role ?? session?.role ?? "anonymous";
    const details: Record<string, unknown> = { ...(input.details ?? {}) };
    if (input.formData) details.submitted = sanitiseFormData(input.formData);
    const entityId = input.entityId ?? (input.formData ? entityIdFromForm(input.formData) : "");

    await prisma.auditLog.create({
      data: {
        actorRole: role,
        ipAddress: ctx.ipAddress,
        userAgent: ctx.userAgent,
        action: input.action.slice(0, 80),
        entityType: (input.entityType ?? "").slice(0, 40),
        entityId: entityId.slice(0, 200),
        summary: (input.summary ?? "").slice(0, 500),
        details: toJson(details),
      },
    });
  } catch (error) {
    console.error("[audit] failed to record", input.action, error);
  }
}
