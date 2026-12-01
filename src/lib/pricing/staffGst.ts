/**
 * GST on bookings made by staff (walk-in / phone / on a customer's behalf).
 *
 * From 1 January 2027 (Perth time, by the date the booking is made) staff
 * bookings get the same 10% GST as online bookings, added on top of the fare
 * staff enter. The fare rule is shared with online checkout
 * (`exclusiveGstAppliesToFare`), so a fare never costs a different amount at
 * the counter than online. A custom price typed by staff always attracts GST.
 *
 * Staff can still pick another GST option for an exempt case; the booking's
 * audit entry records when that differs from the rule.
 *
 * Pure and browser-safe: the admin form uses it for the live total, the
 * server action for the amount actually charged.
 */
import { calculateCardServiceFee, exclusiveGstAppliesToFare } from "@/lib/payments/fees";
import { computeInvoiceTotals } from "@/lib/pricing/invoiceTotals";

export type GstMode = "none" | "exclusive" | "inclusive";

/** 1 Jan 2027 00:00 in Perth (AWST, UTC+8, no daylight saving). */
export const STAFF_GST_STARTS_AT = new Date("2026-12-31T16:00:00.000Z");
export const STAFF_GST_STARTS_LABEL = "1 January 2027";

/**
 * Start of the rule. `STAFF_GST_STARTS_AT` (ISO date-time, server env) can
 * move it without a code change; anything unparseable keeps 1 Jan 2027.
 */
export function staffGstStartsAt(): Date {
  const raw = typeof process !== "undefined" ? process.env.STAFF_GST_STARTS_AT?.trim() : "";
  const parsed = raw ? new Date(raw) : null;
  return parsed && !Number.isNaN(parsed.getTime()) ? parsed : STAFF_GST_STARTS_AT;
}

/** Whether a staff booking made at `at` falls under the automatic GST rule. */
export function staffGstInEffect(at: Date = new Date()): boolean {
  return at.getTime() >= staffGstStartsAt().getTime();
}

export type StaffGstRule = {
  mode: GstMode;
  /** One line for staff explaining the automatic choice. */
  reason: string;
};

/**
 * The GST option a staff booking should use.
 * `fareName` is the fare release actually sold (picked or current).
 */
export function staffGstRule(input: {
  inEffect: boolean;
  usingCustomPrice: boolean;
  fareName: string;
}): StaffGstRule {
  if (!input.inEffect) {
    return {
      mode: "none",
      reason: `GST is added automatically to staff bookings from ${STAFF_GST_STARTS_LABEL}. Until then it's optional.`,
    };
  }
  if (input.usingCustomPrice) {
    return { mode: "exclusive", reason: "10% GST is added on top of the custom price." };
  }
  if (!exclusiveGstAppliesToFare({ fareProductName: input.fareName })) {
    return {
      mode: "none",
      reason: `${input.fareName} fares are sold GST-free, the same as online.`,
    };
  }
  return { mode: "exclusive", reason: "10% GST is added on top of the fare, the same as online." };
}

export function gstModeRates(mode: GstMode): { gstRateBps: number; gstIncluded: boolean } {
  if (mode === "none") return { gstRateBps: 0, gstIncluded: false };
  return { gstRateBps: 1000, gstIncluded: mode === "inclusive" };
}

export type StaffBookingTotals = {
  fareCents: number;
  baggageCents: number;
  serviceFeeCents: number;
  gstCents: number;
  totalCents: number;
  gstRateBps: number;
  gstIncluded: boolean;
  gstOverrideCents: number;
};

/**
 * What a staff booking charges. Card payments add the 2.2% service charge,
 * and GST (when applied) is 10% of fare + baggage + service charge — exactly
 * how online card checkout works. A custom GST amount replaces the 10%.
 */
export function computeStaffBookingTotals(input: {
  fareCents: number;
  baggageCents: number;
  paymentMethod: string;
  gstMode: GstMode;
  /** Staff-entered exact GST (AUD cents); 0 = use the mode. */
  customGstCents?: number;
}): StaffBookingTotals {
  const fareCents = Math.max(0, Math.round(input.fareCents));
  const baggageCents = Math.max(0, Math.round(input.baggageCents));
  const serviceFeeCents =
    input.paymentMethod === "card"
      ? calculateCardServiceFee(fareCents + baggageCents, { includeGst: false }).serviceFeeCents
      : 0;

  let { gstRateBps, gstIncluded } = gstModeRates(input.gstMode);
  const gstOverrideCents = Math.max(0, Math.round(input.customGstCents ?? 0));
  if (gstOverrideCents > 0) {
    // A custom amount is always added on top, and still shown as GST.
    gstIncluded = false;
    if (gstRateBps === 0) gstRateBps = 1000;
  }

  const totals = computeInvoiceTotals({
    airfareCents: fareCents,
    airportTaxesCents: 0,
    extraBaggageCents: baggageCents,
    travelInsuranceCents: 0,
    otherChargesCents: 0,
    serviceFeeCents,
    gstRateBps,
    gstIncluded,
    gstOverrideCents,
  });

  return {
    fareCents,
    baggageCents,
    serviceFeeCents,
    gstCents: totals.gstCents,
    totalCents: totals.amountCents,
    gstRateBps,
    gstIncluded,
    gstOverrideCents,
  };
}

export function gstModeLabel(mode: GstMode): string {
  if (mode === "exclusive") return "10% GST added";
  if (mode === "inclusive") return "GST included in the price";
  return "no GST";
}

/** Plain words for the audit log and admin notices. */
export function describeGst(mode: GstMode, gstCents: number, custom: boolean): string {
  const amount = `$${(gstCents / 100).toFixed(2)}`;
  if (custom) return `custom GST ${amount}`;
  if (mode === "exclusive") return `10% GST added (${amount})`;
  if (mode === "inclusive") return `GST included in the price (${amount})`;
  return "no GST";
}
