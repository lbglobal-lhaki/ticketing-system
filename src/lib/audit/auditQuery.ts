import { prisma } from "@/lib/db";
import type { AuditRow } from "@/lib/audit/auditFormat";

export * from "@/lib/audit/auditFormat";

/** Newest first. The tab filters client-side; the CSV export gets everything. */
export async function loadAuditLog(limit = 2000): Promise<AuditRow[]> {
  const rows = await prisma.auditLog.findMany({
    orderBy: { createdAt: "desc" },
    take: Math.min(Math.max(1, limit), 50_000),
  });
  return rows.map((r) => ({
    ...r,
    createdAt: r.createdAt.toISOString(),
  }));
}
