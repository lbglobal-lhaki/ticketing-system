"use server";

import { recordAudit } from "@/lib/audit/auditLog";
import { revalidatePath } from "next/cache";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireFullAdmin } from "@/lib/adminAuth";
import { prisma } from "@/lib/db";
import {
  EXTRA_BAGGAGE_KG_MAX,
  EXTRA_BAGGAGE_LABEL_MAX,
} from "@/lib/booking/extraBaggage";
import {
  failFromUnknown,
  formFail,
  zodFieldErrors,
  type FormActionResult,
} from "@/lib/forms/formAction";

const SETTINGS = "/admin?tab=settings";

/** New options read "Extra 10 kg", matching the client's price list. */
const defaultOptionLabel = (kg: number) => `Extra ${kg} kg`;

const optionSchema = z.object({
  id: z.string().trim().optional(),
  label: z.string().trim().max(EXTRA_BAGGAGE_LABEL_MAX).default(""),
  kg: z.coerce
    .number({ message: "Enter the extra kilograms" })
    .int("Use whole kilograms")
    .min(1, "At least 1 kg")
    .max(EXTRA_BAGGAGE_KG_MAX, `Up to ${EXTRA_BAGGAGE_KG_MAX} kg`),
  priceAud: z.coerce
    .number({ message: "Enter a price" })
    .min(1, "Price must be at least A$1")
    .max(10_000),
  /** Optional regular price; blank = no "Save" line for customers. */
  compareAtAud: z.coerce
    .number({ message: "Enter the regular price, or leave it blank" })
    .min(0, "Regular price cannot be negative")
    .max(10_000)
    .default(0),
  sortOrder: z.coerce.number().int().min(0).max(999).default(0),
  active: z.boolean(),
}).refine((v) => v.compareAtAud === 0 || v.compareAtAud > v.priceAud, {
  message: "The regular price must be higher than the online price, or left blank",
  path: ["compareAtAud"],
});

// Checkout and Manage booking are rendered per request (session/token
// gated), so only the admin view needs refreshing.
function revalidateBaggage() {
  revalidatePath("/admin");
}

/**
 * Full admin: create or update an extra baggage option. Prices are snapshotted
 * onto each booking when bought, so editing a price never changes past sales.
 */
export async function saveExtraBaggageOptionAction(
  _prev: FormActionResult | null,
  formData: FormData,
): Promise<FormActionResult> {
  await requireFullAdmin();

  const parsed = optionSchema.safeParse({
    id: String(formData.get("id") ?? "").trim() || undefined,
    label: formData.get("label") ?? "",
    kg: formData.get("kg"),
    priceAud: formData.get("priceAud"),
    compareAtAud: String(formData.get("compareAtAud") ?? "").trim() || 0,
    sortOrder: formData.get("sortOrder") || 0,
    active: formData.get("active") === "on" || formData.get("active") === "true",
  });
  if (!parsed.success) {
    return formFail(
      parsed.error.issues[0]?.message ?? "Check the option details",
      zodFieldErrors(parsed.error),
    );
  }

  const { id, kg, priceAud, compareAtAud, sortOrder, active } = parsed.data;
  const data = {
    label: parsed.data.label || defaultOptionLabel(kg),
    kg,
    priceCents: Math.round(priceAud * 100),
    compareAtPriceCents: Math.round(compareAtAud * 100),
    sortOrder,
    active,
  };

  try {
    if (id) {
      await prisma.extraBaggageOption.update({ where: { id }, data });
    } else {
      await prisma.extraBaggageOption.create({ data });
    }
  } catch (error) {
    if (isRedirectError(error)) throw error;
    return failFromUnknown(error, "Could not save the baggage option");
  }

  revalidateBaggage();
  await recordAudit({ action: "baggage_option.save", entityType: "baggage_option", formData: formData });
  redirect(`${SETTINGS}&saved=baggage-option-saved`);
}

/** Full admin: remove an option. Past purchases keep their own snapshot. */
export async function deleteExtraBaggageOptionAction(formData: FormData) {
  await requireFullAdmin();
  const id = String(formData.get("id") ?? "").trim();
  if (!id) redirect(`${SETTINGS}&error=${encodeURIComponent("Missing baggage option")}`);

  await prisma.extraBaggageOption.deleteMany({ where: { id } });
  revalidateBaggage();
  await recordAudit({ action: "baggage_option.delete", entityType: "baggage_option", formData: formData });
  redirect(`${SETTINGS}&saved=baggage-option-deleted`);
}
