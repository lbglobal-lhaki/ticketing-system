import type Stripe from "stripe";
import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import {
  pickFromOption,
  purchasableLegs,
} from "@/lib/booking/extraBaggage";
import { listSellableExtraBaggageOptions } from "@/lib/booking/extraBaggage.server";
import { calculateCardServiceFee, exclusiveGstAppliesToFare } from "@/lib/payments/fees";
import {
  createBaggagePaymentIntent,
  paymentIntentWasRefunded,
  retrievePaymentIntent,
} from "@/lib/payments/stripe";

/**
 * Extra baggage bought after booking ("Manage booking").
 *
 *   1. startBaggagePurchase: price the picks from live options, store a
 *      `pending` BaggagePurchase and create its card PaymentIntent.
 *   2. fulfillBaggagePurchase: once Stripe says the payment succeeded
 *      (checkout action or webhook, whichever is first), flip the purchase
 *      to `paid` with a compare-and-set and add the baggage to the
 *      passengers, booking total and invoice, all in one transaction.
 *
 * Like flight card payments, this never refunds automatically: a captured
 * payment that cannot be applied is logged for the accounts team.
 */

export class BaggagePurchaseError extends Error {}

export type BaggagePurchaseItem = {
  passengerId: string;
  passengerName: string;
  optionId: string;
  label: string;
  kg: number;
  unitCents: number;
  flights: number;
  totalCents: number;
};

const TX_OPTIONS = { maxWait: 20_000, timeout: 60_000 } as const;

export async function loadManageBooking(bookingId: string) {
  return prisma.booking.findUnique({
    where: { id: bookingId },
    include: {
      flight: true,
      returnFlight: true,
      quote: { select: { sessionId: true } },
      passengers: { orderBy: { sortOrder: "asc" } },
    },
  });
}

export type ManageBooking = NonNullable<Awaited<ReturnType<typeof loadManageBooking>>>;

/** Which flights and passengers can still have baggage added, and why not. */
export function baggageEligibility(booking: ManageBooking, now = new Date()) {
  const legs = purchasableLegs(
    [
      { leg: "outbound" as const, departureAt: booking.flight.departureAt },
      ...(booking.returnFlight
        ? [{ leg: "return" as const, departureAt: booking.returnFlight.departureAt }]
        : []),
    ],
    now,
  );
  const passengers = booking.passengers.filter((p) => p.passengerType !== "infant");
  let blocked: string | null = null;
  if (booking.status === "pending_payment") {
    blocked = "Extra baggage can be added once this booking is paid.";
  } else if (booking.status !== "confirmed") {
    blocked = "This booking is no longer active, so baggage cannot be added.";
  } else if (legs.length === 0) {
    blocked =
      "Online baggage purchases close 24 hours before departure. Please contact us to add baggage.";
  } else if (passengers.length === 0) {
    blocked = "Please contact us to add baggage to this booking.";
  }
  return { legs, passengers, blocked };
}

export async function startBaggagePurchase(input: {
  bookingId: string;
  /** passengerId → optionId ("" = none). */
  picks: Record<string, string>;
}) {
  const booking = await loadManageBooking(input.bookingId);
  if (!booking) throw new BaggagePurchaseError("Booking not found.");
  const { legs, passengers, blocked } = baggageEligibility(booking);
  if (blocked) throw new BaggagePurchaseError(blocked);

  const options = await listSellableExtraBaggageOptions();
  const items: BaggagePurchaseItem[] = [];
  for (const p of passengers) {
    if (p.extraBaggageKg > 0) continue; // already has extra baggage
    const pick = pickFromOption(input.picks[p.id] ?? "", options);
    if (pick.extraBaggageKg <= 0) continue;
    items.push({
      passengerId: p.id,
      passengerName: p.fullName,
      optionId: pick.extraBaggageOptionId,
      label: pick.extraBaggageLabel,
      kg: pick.extraBaggageKg,
      unitCents: pick.extraBaggageUnitCents,
      flights: legs.length,
      totalCents: pick.extraBaggageUnitCents * legs.length,
    });
  }
  if (items.length === 0) {
    throw new BaggagePurchaseError("Choose extra baggage for at least one passenger.");
  }

  const subtotalCents = items.reduce((s, i) => s + i.totalCents, 0);
  const fee = calculateCardServiceFee(subtotalCents, {
    includeGst: exclusiveGstAppliesToFare(booking),
  });

  const purchase = await prisma.baggagePurchase.create({
    data: {
      bookingId: booking.id,
      items: items as unknown as Prisma.InputJsonValue,
      subtotalCents,
      serviceFeeCents: fee.serviceFeeCents,
      amountCents: fee.totalCents,
    },
  });

  const intent = await createBaggagePaymentIntent({
    amountCents: fee.totalCents,
    purchaseId: purchase.id,
    bookingId: booking.id,
    description: `Extra baggage ${booking.bookingRef}`,
    receiptEmail: booking.email,
  });
  await prisma.baggagePurchase.update({
    where: { id: purchase.id },
    data: { stripePaymentIntentId: intent.id },
  });

  return {
    purchaseId: purchase.id,
    clientSecret: intent.clientSecret,
    items,
    subtotalCents,
    serviceFeeCents: fee.serviceFeeCents,
    gstCents: fee.gstCents,
    amountCents: fee.totalCents,
  };
}

export type BaggageFulfillmentResult =
  | { ok: true; purchaseId: string; bookingId: string; alreadyFulfilled: boolean }
  | { ok: false; error: string };

const MANUAL_MESSAGE =
  "Your payment was received. Do not pay again: our team will add the baggage to your booking.";

export async function fulfillBaggagePurchase(
  paymentIntentId: string,
  intentIn?: Stripe.PaymentIntent,
): Promise<BaggageFulfillmentResult> {
  const purchase = await prisma.baggagePurchase.findUnique({
    where: { stripePaymentIntentId: paymentIntentId },
  });
  if (!purchase) {
    console.error("BAGGAGE_PAYMENT_NO_PURCHASE", paymentIntentId);
    return { ok: false, error: MANUAL_MESSAGE };
  }
  if (purchase.status === "paid") {
    return { ok: true, purchaseId: purchase.id, bookingId: purchase.bookingId, alreadyFulfilled: true };
  }

  let intent: Stripe.PaymentIntent;
  try {
    intent = intentIn ?? (await retrievePaymentIntent(paymentIntentId));
  } catch {
    return { ok: false, error: "Could not verify the card payment. Please refresh." };
  }
  if (intent.status !== "succeeded") {
    return { ok: false, error: `Payment was not completed (status: ${intent.status}).` };
  }
  if (paymentIntentWasRefunded(intent) || intent.currency !== "aud" || intent.amount !== purchase.amountCents) {
    console.error("BAGGAGE_PAYMENT_NEEDS_MANUAL_REVIEW", paymentIntentId, intent.amount, purchase.amountCents);
    return { ok: false, error: MANUAL_MESSAGE };
  }

  const items = (Array.isArray(purchase.items) ? purchase.items : []) as unknown as BaggagePurchaseItem[];

  const applied = await prisma.$transaction(async (tx) => {
    const claimed = await tx.baggagePurchase.updateMany({
      where: { id: purchase.id, status: "pending" },
      data: { status: "paid", paidAt: new Date() },
    });
    if (claimed.count !== 1) return false;

    for (const item of items) {
      const pax = await tx.bookingPassenger.findFirst({
        where: { id: item.passengerId, bookingId: purchase.bookingId },
        select: { extraBaggageKg: true, extraBaggageLabel: true },
      });
      if (!pax) continue;
      // Additive: money was captured, so it is always recorded, even in the
      // unlikely case two purchases for one passenger raced each other.
      await tx.bookingPassenger.update({
        where: { id: item.passengerId },
        data: {
          extraBaggageKg: { increment: item.kg },
          extraBaggageCents: { increment: item.totalCents },
          extraBaggageLabel: pax.extraBaggageKg > 0
            ? `${pax.extraBaggageLabel} + ${item.label}`
            : item.label,
        },
      });
    }

    await tx.booking.update({
      where: { id: purchase.bookingId },
      data: { amountPaidCents: { increment: purchase.amountCents } },
    });
    await tx.invoice.updateMany({
      where: { bookingId: purchase.bookingId },
      data: {
        extraBaggageCents: { increment: purchase.subtotalCents },
        serviceFeeCents: { increment: purchase.serviceFeeCents },
        amountCents: { increment: purchase.amountCents },
        // Line items changed, so the cached PDF is stale.
        pdfBlobUrl: null,
        pdfBlobPathname: null,
      },
    });
    return true;
  }, TX_OPTIONS);

  return {
    ok: true,
    purchaseId: purchase.id,
    bookingId: purchase.bookingId,
    alreadyFulfilled: !applied,
  };
}
