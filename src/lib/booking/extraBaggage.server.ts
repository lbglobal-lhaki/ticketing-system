import { prisma } from "@/lib/db";
import type { ExtraBaggageOptionRow } from "@/lib/booking/extraBaggage";
import { sellableOptions } from "@/lib/booking/extraBaggage";

const select = {
  id: true,
  label: true,
  kg: true,
  priceCents: true,
  compareAtPriceCents: true,
  active: true,
  sortOrder: true,
} as const;

/** Every option, for the admin Settings tab. */
export async function listExtraBaggageOptionsAdmin(): Promise<ExtraBaggageOptionRow[]> {
  return prisma.extraBaggageOption.findMany({
    select,
    orderBy: [{ sortOrder: "asc" }, { kg: "asc" }],
  });
}

/** Options a customer can buy right now (active and priced). */
export async function listSellableExtraBaggageOptions(): Promise<ExtraBaggageOptionRow[]> {
  const rows = await prisma.extraBaggageOption.findMany({
    where: { active: true, priceCents: { gt: 0 }, kg: { gt: 0 } },
    select,
    orderBy: [{ sortOrder: "asc" }, { kg: "asc" }],
  });
  return sellableOptions(rows);
}
