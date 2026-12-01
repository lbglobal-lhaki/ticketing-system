"use server";

import { revalidatePath } from "next/cache";
import { recordAudit } from "@/lib/audit/auditLog";
import { requireAdmin } from "@/lib/adminAuth";
import { toFlightYmd } from "@/lib/datetime";
import { prisma } from "@/lib/db";
import { failFromUnknown, formFail, formOk, type FormActionResult } from "@/lib/forms/formAction";
import { formatYmd, passportExpiryCheck, ymdToStoredDate } from "@/lib/travelDocs/rules";

/**
 * Staff: record or correct a booked passenger's passport expiry. The same
 * 6-month rule as booking applies, against the booking's outbound flight.
 */
export async function setPassportExpiryAction(passengerId: string, expiryYmd: string): Promise<FormActionResult> {
  await requireAdmin();
  try {
    const id = String(passengerId ?? "").trim();
    const pax = id
      ? await prisma.bookingPassenger.findUnique({
          where: { id },
          select: {
            fullName: true,
            passportExpiry: true,
            booking: { select: { id: true, bookingRef: true, flight: { select: { departureAt: true } } } },
          },
        })
      : null;
    if (!pax) return formFail("This passenger no longer exists — refresh the page");

    const check = passportExpiryCheck(expiryYmd, toFlightYmd(pax.booking.flight.departureAt), pax.fullName);
    if (check.error) return formFail(check.error, { passportExpiry: check.error });

    const before = pax.passportExpiry ? toFlightYmd(pax.passportExpiry) : "";
    if (before === check.ymd) return formOk();
    await prisma.bookingPassenger.update({
      where: { id },
      data: { passportExpiry: ymdToStoredDate(check.ymd) },
    });
    await recordAudit({
      action: "travel_doc.expiry",
      entityType: "booking",
      entityId: pax.booking.id,
      summary: `${before ? "Changed" : "Recorded"} passport expiry for ${pax.fullName} on booking ${pax.booking.bookingRef}: ${
        before ? `${formatYmd(before)} → ` : ""
      }${formatYmd(check.ymd)}`,
      details: { passengerId: id, from: before || null, to: check.ymd },
    });
    revalidatePath("/admin");
    return formOk();
  } catch (error) {
    return failFromUnknown(error, "Could not save the passport expiry");
  }
}
