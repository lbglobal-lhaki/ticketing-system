/**
 * Passport and visa copies (Australian Border Force requirement, Dec 2026).
 *
 * Every passenger — adults, children and infants, on both routes — uploads a
 * passport copy and a visa grant before the booking is completed. A passenger
 * who needs no visa ticks "No visa needed" and says why instead.
 *
 * Pure and browser-safe: the upload widgets and the server share these rules.
 */

export type TravelDocKind = "passport" | "visa";

/**
 * Upper limit for one file. Vercel caps a request body at 4.5 MB; photos are
 * shrunk in the browser first, so this mostly bounds PDFs.
 */
export const TRAVEL_DOC_MAX_BYTES = 4 * 1024 * 1024;
/** Photos are resized to this longest edge before upload (still legible). */
export const TRAVEL_DOC_IMAGE_MAX_EDGE = 2200;

export const TRAVEL_DOC_ACCEPT = "image/jpeg,image/png,image/webp,application/pdf,.pdf,.jpg,.jpeg,.png,.webp";

export const VISA_EXEMPT_REASONS = [
  "Citizen of the destination country",
  "Permanent resident of the destination country",
  "Holds a visa that does not need to be shown (e.g. ETA / eVisitor)",
] as const;
export const VISA_EXEMPT_OTHER = "Other";
export const VISA_REASON_MAX = 200;

export type AllowedDocType = { contentType: string; extension: string; label: string };

/**
 * The real file type, from its first bytes — never from the name or the
 * browser's claim. Anything else (HTML, SVG, scripts, Office files) is refused.
 */
export function sniffDocType(head: Uint8Array): AllowedDocType | null {
  const b = head;
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    return { contentType: "image/jpeg", extension: "jpg", label: "JPEG image" };
  }
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) {
    return { contentType: "image/png", extension: "png", label: "PNG image" };
  }
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
    return { contentType: "image/webp", extension: "webp", label: "WebP image" };
  }
  if (b.length >= 5 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d) {
    return { contentType: "application/pdf", extension: "pdf", label: "PDF" };
  }
  return null;
}

/** Keep a readable original name for staff, without paths or odd characters. */
export function cleanFileName(raw: string, extension: string) {
  const base = String(raw ?? "")
    .split(/[\\/]/)
    .pop()!
    .replace(/\.[A-Za-z0-9]{1,5}$/, "")
    .replace(/[^\w .()-]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return `${base || "document"}.${extension}`;
}

export function docKindLabel(kind: TravelDocKind) {
  return kind === "passport" ? "Passport" : "Visa grant";
}

/**
 * A passenger's visa reason from the form: one of the listed reasons, or
 * "Other: <their words>". Returns "" when no exemption was claimed.
 */
export function visaExemptionFrom(choice: string, other: string): { reason: string; error: string | null } {
  const picked = String(choice ?? "").trim();
  if (!picked) return { reason: "", error: null };
  if ((VISA_EXEMPT_REASONS as readonly string[]).includes(picked)) return { reason: picked, error: null };
  if (picked === VISA_EXEMPT_OTHER) {
    const note = String(other ?? "").replace(/\s+/g, " ").trim().slice(0, VISA_REASON_MAX);
    if (note.length < 3) return { reason: "", error: "Tell us why no visa is needed" };
    return { reason: `Other: ${note}`, error: null };
  }
  return { reason: "", error: "Choose why no visa is needed" };
}

export type StagedDocRef = { travellerKey: string; kind: TravelDocKind };

/**
 * Field errors for missing copies: every traveller needs a passport copy, and
 * a visa copy unless they gave a "no visa needed" reason. Keys are
 * `passportDoc_<key>` / `visaDoc_<key>` so the form can point at the widget.
 */
export function missingTravelDocs(
  travellers: Array<{ key: string; label: string; visaExemptReason: string }>,
  staged: StagedDocRef[],
): Record<string, string> {
  const has = (key: string, kind: TravelDocKind) =>
    staged.some((d) => d.travellerKey === key && d.kind === kind);
  const errors: Record<string, string> = {};
  for (const t of travellers) {
    if (!has(t.key, "passport")) errors[`passportDoc_${t.key}`] = `Upload a copy of ${t.label}'s passport`;
    if (!t.visaExemptReason && !has(t.key, "visa")) {
      errors[`visaDoc_${t.key}`] = `Upload ${t.label}'s visa grant, or tick "No visa needed"`;
    }
  }
  return errors;
}

/**
 * A passport must still be valid this many months after the travel date
 * (the outbound departure's local calendar date). Client rule, Dec 2026.
 */
export const PASSPORT_MIN_VALIDITY_MONTHS = 6;

const YMD = /^(\d{4})-(\d{2})-(\d{2})$/;

function ymdParts(ymd: string): { y: number; m: number; d: number } | null {
  const match = String(ymd ?? "").trim().match(YMD);
  if (!match) return null;
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) return null;
  return { y, m, d };
}

const pad2 = (n: number) => String(n).padStart(2, "0");

/** YYYY-MM-DD plus whole months; the 31st becomes the month's last day. */
export function addMonthsYmd(ymd: string, months: number): string {
  const p = ymdParts(ymd);
  if (!p) return "";
  const index = p.y * 12 + (p.m - 1) + months;
  const y = Math.floor(index / 12);
  const m = (index % 12) + 1;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${y}-${pad2(m)}-${pad2(Math.min(p.d, last))}`;
}

/** The earliest passport expiry accepted for a trip departing on `travelYmd`. */
export function passportMinExpiry(travelYmd: string): string {
  return addMonthsYmd(travelYmd, PASSPORT_MIN_VALIDITY_MONTHS);
}

/** "9 Jun 2027" for a YYYY-MM-DD date (no timezone shift). */
export function formatYmd(ymd: string): string {
  const p = ymdParts(ymd);
  if (!p) return "";
  return new Date(Date.UTC(p.y, p.m - 1, p.d)).toLocaleDateString("en-AU", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

/**
 * Check a passenger's passport expiry against the travel date. Returns the
 * normalised YYYY-MM-DD, or the message to show. A passport expiring before
 * the 6-month mark is refused — the booking cannot go ahead with it.
 */
export function passportExpiryCheck(
  raw: string,
  travelYmd: string,
  label: string,
): { ymd: string; error: string | null } {
  const value = String(raw ?? "").trim();
  if (!value) return { ymd: "", error: `Enter ${label}'s passport expiry date` };
  const p = ymdParts(value);
  if (!p) return { ymd: "", error: "Enter a valid passport expiry date" };
  const ymd = `${p.y}-${pad2(p.m)}-${pad2(p.d)}`;
  const min = passportMinExpiry(travelYmd);
  if (min && ymd < min) {
    return {
      ymd,
      error: `${label}'s passport expires on ${formatYmd(ymd)}. It must be valid until at least ${formatYmd(min)} — ${PASSPORT_MIN_VALIDITY_MONTHS} months after the travel date. Please renew the passport before booking.`,
    };
  }
  return { ymd, error: null };
}

/** YYYY-MM-DD → Date at UTC noon (same storage convention as dateOfBirth). */
export function ymdToStoredDate(ymd: string): Date | null {
  const p = ymdParts(ymd);
  return p ? new Date(Date.UTC(p.y, p.m - 1, p.d, 12)) : null;
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
