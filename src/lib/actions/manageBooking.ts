"use server";

import { after } from "next/server";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { redirect } from "next/navigation";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { canAccessBooking, withAccessToken } from "@/lib/documentAccess";
import { getAdminLoginClientIp } from "@/lib/adminLoginRateLimit";
import {
  manageLookupAllowed,
  recordManageLookupFailure,
} from "@/lib/manageBookingRateLimit";
import {
  BaggagePurchaseError,
  fulfillBaggagePurchase,
  loadManageBooking,
  startBaggagePurchase,
  type BaggagePurchaseItem,
} from "@/lib/booking/baggagePurchase";
import { sendBaggagePurchaseEmails } from "@/lib/email/baggageMail";
import { isStripeConfigured } from "@/lib/payments/stripe";
import type { FormActionResult } from "@/lib/forms/formAction";

const lookupSchema = z.object({
  bookingRef: z.string().trim().toUpperCase().min(4, "Enter your booking reference").max(20),
  email: z.string().trim().toLowerCase().email("Enter the email address used to book").max(160),
});

const NOT_FOUND =
  "We could not find a booking with that reference and email. Check both and try again.";

/** Public: find a booking by reference + email, then open Manage booking. */
export async function findBookingAction(
  _prev: FormActionResult | null,
  formData: FormData,
): Promise<FormActionResult> {
  const parsed = lookupSchema.safeParse({
    bookingRef: formData.get("bookingRef"),
    email: formData.get("email"),
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      ok: false,
      error: issue?.message ?? NOT_FOUND,
      fieldErrors: issue ? { [String(issue.path[0])]: issue.message } : undefined,
    };
  }

  const ip = await getAdminLoginClientIp();
  if (!(await manageLookupAllowed(ip))) {
    return { ok: false, error: "Too many attempts. Please wait 30 minutes and try again." };
  }

  // The booking reference may be the lead PNR or any passenger's own PNR.
  const ref = parsed.data.bookingRef;
  const booking =
    (await prisma.booking.findUnique({
      where: { bookingRef: ref },
      select: { id: true, email: true, accessToken: true },
    })) ??
    (await prisma.bookingPassenger.findUnique({
      where: { bookingRef: ref },
      select: { booking: { select: { id: true, email: true, accessToken: true } } },
    }))?.booking ??
    null;

  if (!booking || booking.email.trim().toLowerCase() !== parsed.data.email) {
    await recordManageLookupFailure(ip);
    return { ok: false, error: NOT_FOUND };
  }

  redirect(withAccessToken(`/manage-booking/${booking.id}`, booking.accessToken));
}

async function authorise(bookingId: string, token: string) {
  const booking = await loadManageBooking(bookingId);
  if (!booking) return null;
  const allowed = await canAccessBooking({
    accessToken: booking.accessToken,
    quoteSessionId: booking.quote?.sessionId,
    providedToken: token,
  });
  return allowed ? booking : null;
}

export type StartBaggageResult =
  | {
      ok: true;
      clientSecret: string;
      items: BaggagePurchaseItem[];
      subtotalCents: number;
      serviceFeeCents: number;
      gstCents: number;
      amountCents: number;
    }
  | { ok: false; error: string };

/** Public (token-gated): price the chosen baggage and open a card payment. */
export async function startBaggagePurchaseAction(input: {
  bookingId: string;
  token: string;
  picks: Record<string, string>;
}): Promise<StartBaggageResult> {
  try {
    if (!isStripeConfigured()) {
      return { ok: false, error: "Card payments are not available right now. Please contact us." };
    }
    const booking = await authorise(input.bookingId, input.token);
    if (!booking) return { ok: false, error: "This link has expired. Find your booking again." };

    const picks: Record<string, string> = {};
    for (const [k, v] of Object.entries(input.picks ?? {})) {
      if (typeof k === "string" && typeof v === "string") picks[k.slice(0, 40)] = v.slice(0, 40);
    }
    const started = await startBaggagePurchase({ bookingId: booking.id, picks });
    return { ok: true, ...started };
  } catch (error) {
    if (error instanceof BaggagePurchaseError) return { ok: false, error: error.message };
    console.error("startBaggagePurchaseAction", error);
    return { ok: false, error: "Could not start the payment. Please try again." };
  }
}

/** Public (token-gated): called after Stripe confirms the card payment. */
export async function completeBaggagePurchaseAction(input: {
  bookingId: string;
  token: string;
  paymentIntentId: string;
}): Promise<{ error?: string }> {
  try {
    const booking = await authorise(input.bookingId, input.token);
    if (!booking) return { error: "This link has expired. Your payment is safe; we will email you." };

    const result = await fulfillBaggagePurchase(String(input.paymentIntentId ?? ""));
    if (!result.ok) return { error: result.error };
    if (result.bookingId !== booking.id) {
      return { error: "This payment belongs to a different booking. Please contact us." };
    }
    if (!result.alreadyFulfilled) {
      const purchaseId = result.purchaseId;
      after(() => sendBaggagePurchaseEmails(purchaseId));
    }
    redirect(withAccessToken(`/manage-booking/${booking.id}?bags=added`, booking.accessToken));
  } catch (error) {
    if (isRedirectError(error)) throw error;
    console.error("completeBaggagePurchaseAction", error);
    return { error: "Your payment was received, but we could not update the booking yet. Please refresh." };
  }
}
