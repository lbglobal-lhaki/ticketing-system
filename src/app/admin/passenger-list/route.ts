import { getAdminSession } from "@/lib/adminAuth";
import { canAccessAdminTab } from "@/lib/adminAccess";
import {
  loadPassengerManifest,
  manifestToCsv,
} from "@/lib/booking/passengerManifest";

/**
 * CSV download of the monthly passenger list (Passenger lists tab).
 * `?month=2026-11&sector=PER-PBH`. Admin and sub-admin logins only: it
 * holds passport numbers and contact details.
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
  if (!manifest.sector) {
    return new Response("Choose a sector, e.g. ?sector=PER-PBH", { status: 400 });
  }

  const filename = `passenger-list-${manifest.sector.key}-${manifest.month}.csv`;
  return new Response(manifestToCsv(manifest), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      // Personal data: never cache in shared caches or the browser.
      "Cache-Control": "private, no-store",
    },
  });
}
