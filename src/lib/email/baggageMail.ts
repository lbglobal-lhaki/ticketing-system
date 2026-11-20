import { prisma } from "@/lib/db";
import { getBrand } from "@/lib/branding";
import { formatFlightDateTime } from "@/lib/datetime";
import { withAccessToken } from "@/lib/documentAccess";
import { formatAud } from "@/lib/pricing";
import type { BaggagePurchaseItem } from "@/lib/booking/baggagePurchase";
import { emailLogoImgHtml } from "@/lib/email/inlineLogo";
import { sendEmail } from "@/lib/email/send";
import { notifyStaffOfBaggagePurchase } from "@/lib/email/staffAlerts";

function esc(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Customer receipt for extra baggage bought after booking. */
async function sendCustomerBaggageReceipt(purchaseId: string) {
  const purchase = await prisma.baggagePurchase.findUnique({
    where: { id: purchaseId },
    include: { booking: { include: { flight: true, returnFlight: true } } },
  });
  if (!purchase || purchase.status !== "paid" || !purchase.booking.email) return;

  const brand = getBrand();
  const b = purchase.booking;
  const items = (Array.isArray(purchase.items) ? purchase.items : []) as unknown as BaggagePurchaseItem[];
  const subject = `Extra baggage added to booking ${b.bookingRef}: ${brand.issuingAgent}`;
  const sectors = [b.flight, ...(b.returnFlight ? [b.returnFlight] : [])].map(
    (f) => `${f.flightNumber} ${f.origin} → ${f.destination}, ${formatFlightDateTime(f.departureAt)}`,
  );
  const manageUrl = withAccessToken(
    `${brand.siteUrl.replace(/\/$/, "")}/manage-booking/${b.id}`,
    b.accessToken,
  );
  const label =
    "font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:#475569;margin:0 0 4px";

  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#ffffff">
  <div style="font-family:Georgia,serif;color:#0F172A;line-height:1.55;max-width:640px;padding:16px">
    <p style="margin:0 0 12px">${emailLogoImgHtml(brand.shortName)}</p>
    <p style="color:#2563EB;letter-spacing:0.12em;text-transform:uppercase;font-size:12px">${esc(brand.issuingAgent)} Ticketing</p>
    <h1 style="font-size:24px;margin:8px 0 16px">Your extra baggage is confirmed</h1>
    <p>Dear ${esc(b.passengerName)},</p>
    <p>Thank you. We have added extra checked baggage to booking <strong>${esc(b.bookingRef)}</strong>.</p>
    <p style="${label}">Baggage added</p>
    <p style="margin:0 0 12px">${items
      .map((i) => `${esc(i.passengerName)}: ${esc(i.label)} on ${i.flights} flight${i.flights === 1 ? "" : "s"} (${esc(formatAud(i.totalCents))})`)
      .join("<br/>")}</p>
    <p style="${label}">Flights</p>
    <p style="margin:0 0 12px">${sectors.map(esc).join("<br/>")}</p>
    <p style="${label}">Paid by card</p>
    <p style="margin:0 0 16px"><strong>${esc(formatAud(purchase.amountCents))}</strong>${
      purchase.serviceFeeCents > 0 ? ` (includes ${esc(formatAud(purchase.serviceFeeCents))} service charge)` : ""
    }</p>
    <p>Please show your booking reference at check-in. You can view your booking any time here: <a href="${esc(manageUrl)}">Manage booking</a>.</p>
    <p>Kind regards,<br/>${esc(brand.reservationsTeam)}<br/>${esc(brand.issuingAgent)}</p>
  </div>
</body>
</html>`;

  const text = [
    `Dear ${b.passengerName},`,
    "",
    `We have added extra checked baggage to booking ${b.bookingRef}.`,
    ...items.map((i) => `  ${i.passengerName}: ${i.label} on ${i.flights} flight(s), ${formatAud(i.totalCents)}`),
    "",
    ...sectors,
    "",
    `Paid by card: ${formatAud(purchase.amountCents)}`,
    `Manage booking: ${manageUrl}`,
    "",
    "Kind regards,",
    brand.reservationsTeam,
  ].join("\n");

  const result = await sendEmail({
    to: b.email,
    subject,
    html,
    text,
    mailbox: "ticketing",
  });
  if (!result.ok) console.error("[email] baggage receipt failed", purchaseId, result.error);
}

/** After a baggage purchase is paid: customer receipt + staff alert. Never throws. */
export async function sendBaggagePurchaseEmails(purchaseId: string) {
  await Promise.all([
    sendCustomerBaggageReceipt(purchaseId).catch((e) =>
      console.error("[email] baggage receipt failed", purchaseId, e),
    ),
    notifyStaffOfBaggagePurchase(purchaseId),
  ]);
}
