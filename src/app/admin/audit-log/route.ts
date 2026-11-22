import { getAdminSession } from "@/lib/adminAuth";
import { canAccessAdminTab } from "@/lib/adminAccess";
import { auditToCsv, loadAuditLog } from "@/lib/audit/auditQuery";
import { recordAudit } from "@/lib/audit/auditLog";

/** Full audit log as CSV. Full admin login only. */
export async function GET() {
  const session = await getAdminSession();
  if (!session || !canAccessAdminTab(session.role, "audit")) {
    return new Response("Unauthorized", { status: 401 });
  }
  const rows = await loadAuditLog(50_000);
  // Exporting the log is itself worth recording.
  await recordAudit({ action: "audit.export", entityType: "audit", summary: `Exported ${rows.length} audit entries` });
  const stamp = new Date().toISOString().slice(0, 10);
  return new Response(auditToCsv(rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="audit-log-${stamp}.csv"`,
      "Cache-Control": "private, no-store",
    },
  });
}
