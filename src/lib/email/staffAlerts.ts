import { prisma } from "@/lib/db";
import { formatDocDateTime, getBrand } from "@/lib/branding";
import { formatFlightDateTime } from "@/lib/datetime";
import { formatAud } from "@/lib/pricing";
import { formatMeal } from "@/lib/booking/meals";
import { extraBaggageText } from "@/lib/booking/extraBaggage";
import { passengerTypeLabel } from "@/lib/booking/passengers";
import {
  formatSpecialAssistance,
  hasSpecialAssistance,
  parseSpecialAssistance,
} from "@/lib/booking/specialAssistance";
import { emailLogoImgHtml } from "@/lib/email/inlineLogo";
import { mailboxInboxAddress, sendEmail } from "@/lib/email/send";

/**
 * Internal alerts to the ticketing team. They go to the ticketing inbox
 * (the mailbox emails itself); set BOOKING_ALERT_EMAIL to a comma-separated
 * list to send them somewhere else instead.
 */
function staffRecipients(): string | null {
  const override = process.env.BOOKING_ALERT_EMAIL?.split(",")
    .map((a) => a.trim())
    .filter(Boolean)
    .join(", ");
  return override || mailboxInboxAddress("ticketing");
}

function esc(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function adminBookingsUrl(bookingRef: string) {
  const base = getBrand().siteUrl.replace(/\/$/, "");
  return `${base}/admin?tab=bookings&q=${encodeURIComponent(bookingRef)}`;
}

const cell = "padding:6px 10px;border-bottom:1px solid #E2E8F0;vertical-align:top;text-align:left";
const head = `${cell};font-size:12px;letter-spacing:0.06em;text-transform:uppercase;color:#475569`;

function wrap(subject: string, heading: string, body: string) {
  const brand = getBrand();
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#ffffff">
  <div style="font-family:Arial,Helvetica,sans-serif;color:#0F172A;line-height:1.5;max-width:720px;padding:16px">
    <p style="margin:0 0 12px">${emailLogoImgHtml(brand.shortName)}</p>
    <p style="color:#2563EB;letter-spacing:0.12em;text-transform:uppercase;font-size:12px;margin:0">${esc(brand.issuingAgent)} · Staff alert</p>
    <h1 style="font-size:22px;margin:6px 0 16px">${esc(heading)}</h1>
    ${body}
    <p style="font-size:12px;color:#64748B;margin-top:24px">Automatic alert from the booking system. Customers do not receive this email.</p>
  </div>
</body>
</html>`;
}

async function loadAlertBooking(bookingId: string) {
  return prisma.booking.findUnique({
    where: { id: bookingId },
    include: {
      flight: true,
      returnFlight: true,
      invoice: { select: { invoiceNumber: true, status: true } },
      passengers: { orderBy: { sortOrder: "asc" } },
    },
  });
}

type AlertBooking = NonNullable<Awaited<ReturnType<typeof loadAlertBooking>>>;

function sectorLines(b: AlertBooking) {
  return [b.flight, ...(b.returnFlight ? [b.returnFlight] : [])].map(
    (f) => `${f.flightNumber} ${f.origin} → ${f.destination} · ${formatFlightDateTime(f.departureAt)}`,
  );
}

function paymentLine(b: AlertBooking) {
  if (b.status === "confirmed") {
    return b.paymentMethod === "card" ? "Paid by card" : "Paid";
  }
  if (b.paymentMethod === "bank_transfer") {
    const until = b.holdExpiresAt
      ? ` · seats held until ${formatDocDateTime(b.holdExpiresAt)}`
      : "";
    return `Bank transfer, awaiting payment${until}`;
  }
  return b.status.replaceAll("_", " ");
}

function passengerRows(b: AlertBooking) {
  if (b.passengers.length === 0) {
    return [
      {
        name: b.passengerName,
        type: "Adult",
        passport: b.passportNumber,
        meal: "",
        baggage: "",
      },
    ];
  }
  return b.passengers.map((p) => ({
    name: p.fullName,
    type: passengerTypeLabel(p.passengerType),
    passport: p.passportNumber,
    meal: formatMeal(p),
    baggage: extraBaggageText(p),
  }));
}

/**
 * Tells the ticketing team about a new online booking (card paid or bank
 * transfer pending). Exactly once per booking: the claim on staffNotifiedAt
 * stops the checkout action and the Stripe webhook from both sending it.
 * Never throws, because a mail outage must not affect the customer's booking.
 */
export async function notifyStaffOfOnlineBooking(bookingId: string): Promise<void> {
  const to = staffRecipients();
  if (!to) {
    console.warn("[staff-alert] ticketing mailbox not configured; skipping new-booking alert");
    return;
  }

  const claimed = await prisma.booking.updateMany({
    where: { id: bookingId, source: "online", staffNotifiedAt: null },
    data: { staffNotifiedAt: new Date() },
  });
  if (claimed.count !== 1) return;

  try {
    const b = await loadAlertBooking(bookingId);
    if (!b) return;

    const route = `${b.flight.origin} → ${b.flight.destination}${b.returnFlight ? " (return)" : ""}`;
    const subject = `New online booking ${b.bookingRef}: ${route}, ${b.flight.departureAt.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" })}`;
    const sectors = sectorLines(b);
    const pax = passengerRows(b);
    const assistance = parseSpecialAssistance(b.specialAssistance);
    const assistanceText = hasSpecialAssistance(assistance)
      ? formatSpecialAssistance(assistance)
      : "";
    const payment = paymentLine(b);
    const adminUrl = adminBookingsUrl(b.bookingRef);

    const html = wrap(
      subject,
      `New online booking ${b.bookingRef}`,
      `
    <table role="presentation" style="border-collapse:collapse;width:100%;margin-bottom:16px">
      <tr><th style="${head}">Payment</th><td style="${cell}"><strong>${esc(payment)}</strong> · ${esc(formatAud(b.amountPaidCents))}</td></tr>
      <tr><th style="${head}">Flights</th><td style="${cell}">${sectors.map(esc).join("<br/>")}</td></tr>
      <tr><th style="${head}">Contact</th><td style="${cell}">${esc(b.passengerName)}<br/>${esc(b.email)}${b.passengerPhone ? `<br/>${esc(b.passengerPhone)}` : ""}</td></tr>
      ${b.invoice ? `<tr><th style="${head}">Invoice</th><td style="${cell}">${esc(b.invoice.invoiceNumber)} (${esc(b.invoice.status)})</td></tr>` : ""}
      ${assistanceText ? `<tr><th style="${head}">Special assistance</th><td style="${cell}">${esc(assistanceText)}</td></tr>` : ""}
    </table>
    <table role="presentation" style="border-collapse:collapse;width:100%">
      <thead><tr>
        <th style="${head}">Passenger</th><th style="${head}">Type</th><th style="${head}">Passport</th><th style="${head}">Meal</th><th style="${head}">Extra baggage</th>
      </tr></thead>
      <tbody>
        ${pax
          .map(
            (p) =>
              `<tr><td style="${cell}">${esc(p.name)}</td><td style="${cell}">${esc(p.type)}</td><td style="${cell}">${esc(p.passport || "—")}</td><td style="${cell}">${esc(p.meal || "—")}</td><td style="${cell}">${esc(p.baggage || "—")}</td></tr>`,
          )
          .join("")}
      </tbody>
    </table>
    <p style="margin-top:20px"><a href="${esc(adminUrl)}" style="display:inline-block;background:#1D4ED8;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:6px">Open in admin</a></p>`,
    );

    const text = [
      `New online booking ${b.bookingRef}`,
      "",
      `Payment: ${payment} · ${formatAud(b.amountPaidCents)}`,
      `Flights:`,
      ...sectors.map((s) => `  ${s}`),
      `Contact: ${b.passengerName} · ${b.email}${b.passengerPhone ? ` · ${b.passengerPhone}` : ""}`,
      ...(assistanceText ? [`Special assistance: ${assistanceText}`] : []),
      "",
      "Passengers:",
      ...pax.map(
        (p) =>
          `  ${p.name} (${p.type})${p.passport ? ` · ${p.passport}` : ""}${p.meal ? ` · Meal: ${p.meal}` : ""}${p.baggage ? ` · Extra baggage: ${p.baggage}` : ""}`,
      ),
      "",
      `Admin: ${adminUrl}`,
    ].join("\n");

    const result = await sendEmail({ to, subject, html, text, mailbox: "ticketing" });
    if (!result.ok) throw new Error(result.error);
  } catch (error) {
    // Release the claim so a later retry (e.g. a Stripe webhook redelivery) can send it.
    await prisma.booking
      .updateMany({ where: { id: bookingId }, data: { staffNotifiedAt: null } })
      .catch(() => {});
    console.error("[staff-alert] new-booking alert failed", bookingId, error);
  }
}

/** Tells the ticketing team a customer bought extra baggage after booking. */
export async function notifyStaffOfBaggagePurchase(purchaseId: string): Promise<void> {
  const to = staffRecipients();
  if (!to) return;
  try {
    const purchase = await prisma.baggagePurchase.findUnique({
      where: { id: purchaseId },
      include: { booking: { include: { flight: true, returnFlight: true } } },
    });
    if (!purchase || purchase.status !== "paid") return;
    const b = purchase.booking;
    const items = Array.isArray(purchase.items)
      ? (purchase.items as Array<{ passengerName?: string; label?: string; flights?: number; totalCents?: number }>)
      : [];
    const subject = `Extra baggage purchased: booking ${b.bookingRef}`;
    const sectors = [b.flight, ...(b.returnFlight ? [b.returnFlight] : [])].map(
      (f) => `${f.flightNumber} ${f.origin} → ${f.destination} · ${formatFlightDateTime(f.departureAt)}`,
    );
    const html = wrap(
      subject,
      `Extra baggage purchased for ${b.bookingRef}`,
      `
    <p><strong>Paid by card:</strong> ${esc(formatAud(purchase.amountCents))}</p>
    <p>${sectors.map(esc).join("<br/>")}</p>
    <table role="presentation" style="border-collapse:collapse;width:100%">
      <thead><tr><th style="${head}">Passenger</th><th style="${head}">Baggage</th><th style="${head}">Flights</th><th style="${head}">Amount</th></tr></thead>
      <tbody>${items
        .map(
          (i) =>
            `<tr><td style="${cell}">${esc(i.passengerName ?? "")}</td><td style="${cell}">${esc(i.label ?? "")}</td><td style="${cell}">${esc(String(i.flights ?? ""))}</td><td style="${cell}">${esc(formatAud(i.totalCents ?? 0))}</td></tr>`,
        )
        .join("")}</tbody>
    </table>
    <p style="margin-top:20px"><a href="${esc(adminBookingsUrl(b.bookingRef))}" style="display:inline-block;background:#1D4ED8;color:#ffffff;text-decoration:none;padding:10px 16px;border-radius:6px">Open in admin</a></p>`,
    );
    const text = [
      subject,
      `Paid by card: ${formatAud(purchase.amountCents)}`,
      ...sectors,
      "",
      ...items.map((i) => `  ${i.passengerName}: ${i.label} × ${i.flights} flight(s) = ${formatAud(i.totalCents ?? 0)}`),
    ].join("\n");
    const result = await sendEmail({ to, subject, html, text, mailbox: "ticketing" });
    if (!result.ok) console.error("[staff-alert] baggage alert failed", purchaseId, result.error);
  } catch (error) {
    console.error("[staff-alert] baggage alert failed", purchaseId, error);
  }
}
