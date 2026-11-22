/** Pure audit-log helpers and types: safe for client components and tests. */

export type AuditRow = {
  id: string;
  createdAt: string;
  actorRole: string;
  ipAddress: string;
  userAgent: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  details: unknown;
};

export function roleLabel(role: string) {
  if (role === "admin") return "Admin";
  if (role === "sub_admin") return "Sub-admin";
  if (role === "system") return "System";
  return "Not signed in";
}

/** Short browser description from a user agent, e.g. "Chrome on Windows". */
export function describeUserAgent(ua: string): string {
  if (!ua) return "";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\/|Opera/.test(ua)
      ? "Opera"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Firefox\//.test(ua)
          ? "Firefox"
          : /Safari\//.test(ua)
            ? "Safari"
            : "Browser";
  const os = /Windows/.test(ua)
    ? "Windows"
    : /iPhone|iPad/.test(ua)
      ? "iOS"
      : /Android/.test(ua)
        ? "Android"
        : /Mac OS X|Macintosh/.test(ua)
          ? "Mac"
          : /Linux/.test(ua)
            ? "Linux"
            : "";
  return os ? `${browser} on ${os}` : browser;
}

export function auditToCsv(rows: AuditRow[]): string {
  const header = ["Time (UTC)", "Role", "IP address", "Browser", "Action", "Record type", "Record id", "Summary", "Details"];
  const cell = (v: string) => {
    const safe = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  const lines = rows.map((r) => [
    r.createdAt.replace("T", " ").slice(0, 19),
    roleLabel(r.actorRole),
    r.ipAddress,
    describeUserAgent(r.userAgent),
    r.action,
    r.entityType,
    r.entityId,
    r.summary,
    JSON.stringify(r.details ?? {}),
  ]);
  return "﻿" + [header, ...lines].map((l) => l.map((c) => cell(String(c ?? ""))).join(",")).join("\r\n") + "\r\n";
}

const SECRET_KEY = /pass(word)?|secret|token|card|cvc|cvv|stripe/i;
const MAX_VALUE = 500;
const MAX_FIELDS = 120;

/** Form fields worth recording: no secrets, no framework internals, no files. */
export function sanitiseFormData(formData: FormData): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  let count = 0;
  for (const [key, raw] of formData.entries()) {
    if (key.startsWith("$ACTION") || key.startsWith("$") || SECRET_KEY.test(key)) continue;
    if (typeof raw !== "string") continue;
    if (count >= MAX_FIELDS) break;
    const value = raw.length > MAX_VALUE ? `${raw.slice(0, MAX_VALUE)}…` : raw;
    const prev = out[key];
    if (prev === undefined) {
      out[key] = value;
      count += 1;
    } else {
      out[key] = Array.isArray(prev) ? [...prev, value] : [prev, value];
    }
  }
  return out;
}

/**
 * Client IP as seen by the hosting edge. Vercel sets `x-vercel-forwarded-for`
 * and `x-real-ip` itself (clients cannot spoof them through Vercel); the
 * first `x-forwarded-for` hop is the fallback for other hosts and local dev.
 */
export function clientIpFrom(h: Pick<Headers, "get">): string {
  const first = (v: string | null) => v?.split(",")[0]?.trim() || "";
  return (
    first(h.get("x-vercel-forwarded-for")) ||
    first(h.get("x-real-ip")) ||
    first(h.get("x-forwarded-for")) ||
    "unknown"
  );
}

/** Record id(s) a form acted on, from the field names admin forms use. */
export function entityIdFromForm(formData: FormData): string {
  for (const key of ["id", "bookingId", "invoiceId", "flightId", "cargoId", "releaseId"]) {
    const v = formData.get(key);
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  const many = formData
    .getAll("ids")
    .filter((v): v is string => typeof v === "string" && v.trim() !== "");
  return many.join(",");
}

/** Shallow before→after diff of the keys that actually changed. */
export function diffFields<T extends Record<string, unknown>>(
  before: Partial<T> | null | undefined,
  after: Partial<T>,
): Record<string, { from: unknown; to: unknown }> {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of Object.keys(after)) {
    const from = before?.[key];
    const to = after[key];
    const a = from instanceof Date ? from.toISOString() : from;
    const b = to instanceof Date ? to.toISOString() : to;
    if (JSON.stringify(a) !== JSON.stringify(b)) changes[key] = { from: a ?? null, to: b ?? null };
  }
  return changes;
}
