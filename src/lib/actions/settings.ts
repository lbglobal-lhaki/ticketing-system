"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireFullAdmin } from "@/lib/adminAuth";
import { prisma } from "@/lib/db";
import {
  failFromUnknown,
  formFail,
  zodFieldErrors,
  type FormActionResult,
} from "@/lib/forms/formAction";
import { SITE_SETTING_ID, getSiteSettings } from "@/lib/settings";
import { diffFields, recordAudit } from "@/lib/audit/auditLog";
import { formatRateBps } from "@/lib/booking/passengers";

const aud = (max = 10_000) => z.coerce.number().min(0).max(max);
const percent = (label: string) =>
  z.coerce
    .number({ message: `${label}: enter a percentage` })
    .min(0, `${label} cannot be below 0%`)
    .max(100, `${label} cannot be above 100%`);

const settingsSchema = z.object({
  seatWindowAud: aud(),
  seatExitRowAud: aud(),
  seatStandardAud: aud(),
  cargoRatePerKgAud: aud(1_000),
  cargoMinChargeAud: aud(100_000),
  defaultPayloadKg: z.coerce.number().int().min(0).max(200_000),
  passengerPayloadKg: z.coerce
    .number()
    .int()
    .min(1, "Per-passenger weight must be at least 1 kg")
    .max(500),
  childRatePct: percent("Child fare"),
  infantRatePct: percent("Infant fare"),
});

const cents = (amount: number) => Math.round(amount * 100);

export async function updateSiteSettingsAction(
  _prev: FormActionResult | null,
  formData: FormData,
): Promise<FormActionResult> {
  await requireFullAdmin();

  const parsed = settingsSchema.safeParse({
    seatWindowAud: formData.get("seatWindowAud") || 0,
    seatExitRowAud: formData.get("seatExitRowAud") || 0,
    seatStandardAud: formData.get("seatStandardAud") || 0,
    cargoRatePerKgAud: formData.get("cargoRatePerKgAud") || 0,
    cargoMinChargeAud: formData.get("cargoMinChargeAud") || 0,
    defaultPayloadKg: formData.get("defaultPayloadKg") || 0,
    passengerPayloadKg: formData.get("passengerPayloadKg") || 100,
    childRatePct: formData.get("childRatePct") ?? "",
    infantRatePct: formData.get("infantRatePct") ?? "",
  });
  if (!parsed.success) {
    return formFail(
      parsed.error.issues[0]?.message ?? "Please fix the highlighted fields",
      zodFieldErrors(parsed.error),
    );
  }

  const data = {
    seatWindowCents: cents(parsed.data.seatWindowAud),
    seatExitRowCents: cents(parsed.data.seatExitRowAud),
    seatStandardCents: cents(parsed.data.seatStandardAud),
    cargoRatePerKgCents: cents(parsed.data.cargoRatePerKgAud),
    cargoMinChargeCents: cents(parsed.data.cargoMinChargeAud),
    defaultPayloadKg: parsed.data.defaultPayloadKg,
    passengerPayloadKg: parsed.data.passengerPayloadKg,
    // Percent → basis points, so 12.5% is stored exactly as 1250.
    childFareRateBps: Math.round(parsed.data.childRatePct * 100),
    infantFareRateBps: Math.round(parsed.data.infantRatePct * 100),
  };

  const before = await getSiteSettings();
  try {
    await prisma.siteSetting.upsert({
      where: { id: SITE_SETTING_ID },
      update: data,
      create: { id: SITE_SETTING_ID, ...data },
    });
  } catch (error) {
    console.error("updateSiteSettingsAction", error);
    return failFromUnknown(error, "Could not save settings");
  }

  const changes = diffFields(before, data);
  if (Object.keys(changes).length > 0) {
    const rateLines = [
      changes.childFareRateBps
        ? `Child fare ${formatRateBps(before.childFareRateBps)} → ${formatRateBps(data.childFareRateBps)}`
        : "",
      changes.infantFareRateBps
        ? `Infant fare ${formatRateBps(before.infantFareRateBps)} → ${formatRateBps(data.infantFareRateBps)}`
        : "",
    ].filter(Boolean);
    const others = Object.keys(changes).filter(
      (k) => k !== "childFareRateBps" && k !== "infantFareRateBps",
    );
    await recordAudit({
      action: "settings.update",
      entityType: "settings",
      entityId: SITE_SETTING_ID,
      summary: [...rateLines, others.length ? `Changed ${others.join(", ")}` : ""]
        .filter(Boolean)
        .join(" · "),
      details: { changes },
    });
  }

  revalidatePath("/admin");
  revalidatePath("/cargo");
  revalidatePath("/flights", "layout");
  redirect("/admin?tab=settings&saved=settings-updated");
}

/** Cargo tab — one rate for every booking. Type of goods lives on the enquiry. */
export async function updateCargoRatesAction(
  _prev: FormActionResult | null,
  formData: FormData,
): Promise<FormActionResult> {
  await requireFullAdmin();

  const parsed = z
    .object({
      cargoRatePerKgAud: aud(1_000),
      cargoMinChargeAud: aud(100_000),
    })
    .safeParse({
      cargoRatePerKgAud: formData.get("cargoRatePerKgAud") || 0,
      cargoMinChargeAud: formData.get("cargoMinChargeAud") || 0,
    });
  if (!parsed.success) {
    return formFail(
      parsed.error.issues[0]?.message ?? "Please fix the highlighted fields",
      zodFieldErrors(parsed.error),
    );
  }

  const data = {
    cargoRatePerKgCents: cents(parsed.data.cargoRatePerKgAud),
    cargoMinChargeCents: cents(parsed.data.cargoMinChargeAud),
  };

  try {
    await prisma.siteSetting.upsert({
      where: { id: SITE_SETTING_ID },
      update: data,
      create: { id: SITE_SETTING_ID, ...data },
    });
  } catch (error) {
    console.error("updateCargoRatesAction", error);
    return failFromUnknown(error, "Could not save cargo rates");
  }

  revalidatePath("/admin");
  revalidatePath("/cargo");
  await recordAudit({ action: "cargo_rates.update", entityType: "settings", formData: formData });
  redirect("/admin?tab=cargo&saved=cargo-rates-updated");
}
