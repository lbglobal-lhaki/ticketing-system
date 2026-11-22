import { getAdminSession } from "@/lib/adminAuth";
import { canAccessAdminTab } from "@/lib/adminAccess";
import { recordAudit } from "@/lib/audit/auditLog";
import { roleLabel } from "@/lib/audit/auditFormat";
import {
  filterManifestRows,
  loadPassengerManifest,
  manifestFiltersFromParams,
} from "@/lib/booking/passengerManifest";
import { htmlToPdf } from "@/lib/documents/pdf";
import {
  manifestPdfFilename,
  manifestTitle,
  passengerManifestPdfOptions,
  renderPassengerManifestHtml,
} from "@/lib/documents/passengerManifestPdf";

/** Cold serverless starts download Chromium before the first PDF. */
export const maxDuration = 60;

/**
 * Branded PDF of a passenger list (Passenger lists tab).
 * `?month=2026-11&sector=PER-PBH` (or `sector=all`) plus the panel's filters
 * (`pq`, `flight`, `status`, `type`, `flags`, `sort`), so the file matches the
 * screen. `&format=html` returns the same document as a web page to print.
 *
 * Admin and sub-admin logins only: it holds passport numbers and contact
 * details, so every download is written to the audit log.
 */
export async function GET(request: Request) {
  const session = await getAdminSession();
  if (!session || !canAccessAdminTab(session.role, "passengers")) {
    return new Response("Unauthorized", { status: 401 });
  }

  const url = new URL(request.url);
  const manifest = await loadPassengerManifest({
    month: url.searchParams.get("month"),
    sector: url.searchParams.get("sector"),
  });
  const filters = manifestFiltersFromParams(url.searchParams);
  const rows = filterManifestRows(manifest.rows, filters);
  const input = {
    manifest,
    filters,
    rows,
    generatedAt: new Date(),
    generatedBy: roleLabel(session.role),
  };
  const asHtml = url.searchParams.get("format") === "html";
  const html = renderPassengerManifestHtml(input, asHtml ? "screen" : "pdf");

  // Logged only once the personal data actually leaves the server.
  const logExport = () =>
    recordAudit({
      action: "passengers.export",
      entityType: "passenger_list",
      entityId: `${manifest.sector?.key ?? "all"}:${manifest.month}`,
      summary: `Downloaded passenger list ${manifestTitle(manifest)} (${rows.length} passenger${rows.length === 1 ? "" : "s"}, ${asHtml ? "print view" : "PDF"})`,
      details: { filters, passengers: rows.length },
    });

  const privateHeaders = {
    // Personal data: never cache in shared caches or the browser.
    "Cache-Control": "private, no-store",
  };

  if (asHtml) {
    await logExport();
    return new Response(html, {
      headers: { ...privateHeaders, "Content-Type": "text/html; charset=utf-8" },
    });
  }

  try {
    const pdf = await htmlToPdf(html, passengerManifestPdfOptions(input));
    await logExport();
    return new Response(new Uint8Array(pdf), {
      headers: {
        ...privateHeaders,
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${manifestPdfFilename(manifest)}"`,
      },
    });
  } catch (error) {
    console.error("[passenger-list] PDF generation failed", error);
    return new Response(
      "The PDF could not be created just now. Please try again in a minute, or use the print view.",
      { status: 503, headers: { ...privateHeaders, "Content-Type": "text/plain; charset=utf-8" } },
    );
  }
}
