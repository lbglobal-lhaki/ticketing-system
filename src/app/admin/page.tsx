import { randomUUID } from "crypto";
import { createHash, timingSafeEqual } from "crypto";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { AdminDashboard } from "@/components/AdminDashboard";
import { SubmitButton } from "@/components/SubmitButton";
import {
  canAccessAdminTab,
  clearAdminSessionCookie,
  getAdminSession,
  homeTabForRole,
  isSubAdminPasswordConfigured,
  setAdminSessionCookie,
  type AdminRole,
  type AdminTab,
} from "@/lib/adminAuth";
import {
  clearAdminLoginFailures,
  getAdminLoginClientIp,
  getAdminLoginThrottle,
  recordAdminLoginFailure,
} from "@/lib/adminLoginRateLimit";
import {
  emptySystemAnalytics,
  getSystemAnalytics,
} from "@/lib/analytics/systemAnalytics";
import { expireStaleHoldsForAdminLoad } from "@/lib/booking/expireHolds";
import { prisma } from "@/lib/db";
import { toFlightYmd } from "@/lib/datetime";
import { recordAudit } from "@/lib/audit/auditLog";
import { loadAuditLog } from "@/lib/audit/auditQuery";
import { listCargoWeightOptionsAdmin } from "@/lib/cargo/weightOptions.server";
import { getSiteSettings } from "@/lib/settings";
import { listExtraBaggageOptionsAdmin } from "@/lib/booking/extraBaggage.server";
import { extraBaggageText } from "@/lib/booking/extraBaggage";
import { formatMeal } from "@/lib/booking/meals";
import {
  ALL_SECTORS,
  currentMonthKey,
  listManifestMonths,
  listManifestSectors,
  loadManifestOverview,
  loadPassengerManifest,
} from "@/lib/booking/passengerManifest";
import {
  countPendingSeatReviews,
  loadOverbookedFlights,
  loadSeatReviewQueue,
} from "@/lib/booking/cancelBooking";
import { adminLoginSchema } from "@/lib/validation";
import { staffGstInEffect } from "@/lib/pricing/staffGst";

// Walk-in confirmations and invoice resends generate PDF attachments via
// headless Chromium, which can take longer than the platform default.
export const maxDuration = 60;

/** Fixed-length digest compare — avoids leaking password length via early return. */
function passwordMatches(input: string, expected: string) {
  const a = createHash("sha256").update(`admin-pw:${input}`).digest();
  const b = createHash("sha256").update(`admin-pw:${expected}`).digest();
  return timingSafeEqual(a, b);
}

function parseTab(value?: string): AdminTab | undefined {
  if (
    value === "analytics" ||
    value === "flights" ||
    value === "form" ||
    value === "bookings" ||
    value === "cancellations" ||
    value === "passengers" ||
    value === "invoices" ||
    value === "cargo" ||
    value === "settings" ||
    value === "audit" ||
    value === "deleted"
  ) {
    return value;
  }
  return undefined;
}

function matchLoginRole(password: string): AdminRole | null {
  const adminExpected = process.env.ADMIN_PASSWORD?.trim() || "";
  if (adminExpected && passwordMatches(password, adminExpected)) return "admin";
  const subExpected = process.env.SUB_ADMIN_PASSWORD?.trim() || "";
  if (
    isSubAdminPasswordConfigured() &&
    passwordMatches(password, subExpected)
  ) {
    return "sub_admin";
  }
  return null;
}

export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<{
    error?: string;
    saved?: string;
    tab?: string;
    count?: string;
    month?: string;
    sector?: string;
    view?: string;
  }>;
}) {
  const params = await searchParams;
  const session = await getAdminSession();

  async function login(formData: FormData) {
    "use server";
    const ip = await getAdminLoginClientIp();
    const throttle = await getAdminLoginThrottle(ip);
    if (!throttle.ok) {
      await recordAudit({
        action: "auth.sign_in_blocked",
        role: "anonymous",
        summary: "Sign-in blocked: too many failed attempts",
      });
      redirect(
        `/admin?error=${encodeURIComponent(throttle.message)}`,
      );
    }

    const parsed = adminLoginSchema.safeParse({
      password: formData.get("password"),
    });
    if (!process.env.ADMIN_PASSWORD?.trim()) {
      redirect("/admin?error=ADMIN_PASSWORD+is+not+configured");
    }
    const role = parsed.success ? matchLoginRole(parsed.data.password) : null;
    if (!role) {
      await recordAdminLoginFailure(ip);
      await recordAudit({
        action: "auth.sign_in_failed",
        role: "anonymous",
        summary: "Wrong admin password",
      });
      redirect("/admin?error=Invalid+password");
    }
    await clearAdminLoginFailures(ip);
    await setAdminSessionCookie(role);
    await recordAudit({
      action: "auth.sign_in",
      role,
      summary: `Signed in as ${role === "admin" ? "Admin" : "Sub-admin"}`,
    });
    redirect(`/admin?tab=${homeTabForRole(role)}`);
  }

  async function logout() {
    "use server";
    // Record before the cookie is cleared, so the role is still known.
    await recordAudit({ action: "auth.sign_out" });
    await clearAdminSessionCookie();
    redirect("/admin");
  }

  if (!session) {
    return (
      <main className="relative flex min-h-[calc(100svh-4rem)] items-center justify-center overflow-hidden px-4 py-16">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundImage: `
              radial-gradient(ellipse at 15% 20%, rgba(37, 99, 235, 0.18), transparent 45%),
              radial-gradient(ellipse at 85% 80%, rgba(220, 38, 38, 0.1), transparent 40%),
              linear-gradient(165deg, #F8FAFC 0%, #FFFFFF 55%, #EEF2FF 100%)
            `,
          }}
        />
        <div className="relative w-full max-w-md">
          <div className="flex items-center gap-3">
            <img
              src="/drukair_logo.png"
              alt=""
              width={40}
              height={40}
              className="size-10 object-contain"
            />
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-accent">
              {process.env.NEXT_PUBLIC_BRAND_SHORT_NAME || "L&B Global"}
            </p>
          </div>
          <h1 className="heading-gradient mt-3 font-[family-name:var(--font-syne)] text-4xl font-semibold tracking-tight">
            Operations
          </h1>
          <p className="mt-3 text-sm leading-relaxed text-muted">
            Sign in with the admin or sub-admin password.
          </p>
          <form
            action={login}
            className="glass-panel mt-8 space-y-5 rounded-2xl p-6 shadow-[0_16px_40px_rgba(15,23,42,0.08)]"
          >
            <label className="block space-y-2 text-sm">
              <span className="text-xs font-medium uppercase tracking-[0.14em] text-muted">
                Password
              </span>
              <input
                type="password"
                name="password"
                placeholder="Enter password"
                required
                className="w-full border-0 border-b border-line bg-transparent py-3 outline-none transition focus:border-accent"
              />
            </label>
            <SubmitButton
              pendingLabel="Signing in…"
              className="btn-cta w-full rounded-xl py-3.5 text-sm tracking-wide disabled:cursor-not-allowed disabled:opacity-70"
            >
              Enter dashboard
            </SubmitButton>
          </form>
          {params.error && (
            <p className="mt-4 text-sm text-red-700">
              {decodeURIComponent(params.error)}
            </p>
          )}
        </div>
      </main>
    );
  }

  const role = session.role;
  const requestedTab = parseTab(params.tab);
  if (requestedTab && !canAccessAdminTab(role, requestedTab)) {
    redirect(`/admin?tab=${homeTabForRole(role)}`);
  }

  // Best-effort hold expiry — never block dashboard TTFB on it. The hourly
  // cron is the source of truth; this is just a warm-up for ops sessions.
  void expireStaleHoldsForAdminLoad();

  const [
    flights,
    deletedFlights,
    bookings,
    invoices,
    cargoSubmissions,
    deletedRecords,
    analytics,
    settings,
    cargoWeightOptions,
    seatReviewQueue,
    overbookedFlights,
    seatReviewCount,
    baggageOptions,
    manifestMonths,
    manifestSectors,
    auditRows,
  ] = await Promise.all([
      prisma.flight.findMany({
        where: { deletedAt: null },
        orderBy: [{ active: "desc" }, { departureAt: "asc" }],
        include: { fareReleases: { orderBy: { sortOrder: "asc" } } },
      }),
      prisma.flight.findMany({
        where: { deletedAt: { not: null } },
        orderBy: { deletedAt: "desc" },
        select: {
          id: true,
          airline: true,
          flightNumber: true,
          origin: true,
          destination: true,
          departureAt: true,
          deletedAt: true,
          activeBeforeDelete: true,
          _count: {
            select: { bookings: true, returnBookings: true, cargoBookings: true },
          },
        },
      }),
      // Full history — search / reissue must reach older bookings, not only
      // the latest page of 50.
      prisma.booking.findMany({
        orderBy: { createdAt: "desc" },
        include: {
          flight: true,
          returnFlight: true,
          // A flight sells both cabins — the booked one is its fare release's.
          fareRelease: { select: { cabinClass: true } },
          invoice: { select: { id: true, status: true } },
          passengers: {
            orderBy: { sortOrder: "asc" },
            include: {
              travelDocuments: {
                select: { id: true, kind: true, fileName: true, sizeBytes: true, contentType: true, passengerName: true },
                orderBy: { createdAt: "desc" },
              },
            },
          },
        },
      }),
      // Full history — search / reissue travel docs must reach older invoices,
      // not only the latest page of 50.
      prisma.invoice.findMany({
        orderBy: { createdAt: "desc" },
        include: {
          booking: {
            select: {
              bookingRef: true,
              passportNumber: true,
              nationality: true,
              extraBaggageKg: true,
              specialAssistance: true,
              fareRelease: { select: { cabinClass: true } },
              passengers: {
                orderBy: { sortOrder: "asc" },
                select: {
                  id: true,
                  fullName: true,
                  passportNumber: true,
                  nationality: true,
                  passengerType: true,
                  ticketNumber: true,
                },
              },
            },
          },
        },
      }),
      prisma.cargoSubmission.findMany({
        orderBy: { createdAt: "desc" },
        take: 100,
        include: {
          flight: {
            select: {
              airline: true,
              flightNumber: true,
              origin: true,
              destination: true,
              departureAt: true,
            },
          },
          notifications: {
            select: {
              kind: true,
              status: true,
              lastError: true,
              sentAt: true,
              createdAt: true,
            },
            orderBy: { createdAt: "desc" },
          },
        },
      }),
      prisma.deletedRecord.findMany({
        orderBy: { deletedAt: "desc" },
        take: 300,
        // Snapshots are large JSON blobs — load on demand when ops expand a row.
        select: {
          id: true,
          entityType: true,
          entityId: true,
          label: true,
          summary: true,
          deletedAt: true,
          deletedBy: true,
        },
      }),
      role === "admin"
        ? getSystemAnalytics()
        : Promise.resolve(emptySystemAnalytics()),
      getSiteSettings(),
      listCargoWeightOptionsAdmin(),
      // Full review data only on its own tab — the pg pool is small (5) and
      // every extra parallel query on each admin load starves transactions.
      requestedTab === "cancellations"
        ? loadSeatReviewQueue()
        : Promise.resolve([]),
      requestedTab === "cancellations"
        ? loadOverbookedFlights()
        : Promise.resolve([]),
      countPendingSeatReviews(),
      // Settings edits them; the Bookings tab's walk-in form sells them.
      requestedTab === "settings" || requestedTab === "bookings"
        ? listExtraBaggageOptionsAdmin()
        : Promise.resolve([]),
      requestedTab === "passengers" ? listManifestMonths() : Promise.resolve([]),
      requestedTab === "passengers" ? listManifestSectors() : Promise.resolve([]),
      // Full admin only (enforced by the tab redirect above).
      requestedTab === "audit" ? loadAuditLog() : Promise.resolve([]),
    ]);

  // Opens on this month across every sector; "All lists" swaps in the
  // month × sector overview instead (one or the other, never both).
  const passengerView = params.view === "overview" ? "overview" : "list";
  const [passengerManifest, manifestOverview] =
    requestedTab === "passengers"
      ? passengerView === "overview"
        ? [null, await loadManifestOverview()]
        : [
            await loadPassengerManifest({
              month: params.month ?? currentMonthKey(),
              sector: params.sector ?? ALL_SECTORS,
            }),
            null,
          ]
      : [null, null];

  const SAVED_MESSAGES: Record<string, string> = {
    added: "Flight added — customers can now see it.",
    updated: "Flight details saved.",
    price: "Ticket price updated.",
    removed: "Flight removed from the website.",
    restored: "Flight is visible to customers again.",
    "flight-trashed":
      "Flight moved to the Deleted tab — restore it from there, or delete it permanently.",
    "flights-trashed":
      "Flights moved to the Deleted tab — restore them from there, or delete them permanently.",
    "flight-restored": "Flight restored — it's back in the Flights tab.",
    "flights-restored": "Flights restored — they're back in the Flights tab.",
    deleted:
      "Flight deleted permanently. Any bookings and invoices on it are logged below.",
    "flights-deleted":
      "Flights deleted permanently. Any bookings and invoices on them are logged below.",
    "invoice-paid":
      "Invoice marked paid. No email was sent — use Travel doc / Invoice to send it.",
    "invoice-reactivated":
      "Invoice reopened as unpaid. Seats are held again for 48 hours — mark paid when the transfer arrives.",
    "invoice-unpaid": "Invoice marked unpaid.",
    "invoice-sent":
      "Invoice email sent (or marked sent if email is not configured).",
    "travel-doc-sent": "Travel document emailed to the customer.",
    "airfare-invoice-sent":
      "Airfare invoice emailed (or marked sent if accounts email is not configured).",
    "invoice-updated": "Invoice document fields saved.",
    "invoice-generated": "Invoice document fields generated / refreshed.",
    "invoice-deleted": "Invoice deleted — logged in the Deleted tab.",
    "invoices-deleted": "Invoices deleted — logged in the Deleted tab.",
    "booking-paid":
      "Bank transfer marked paid. No email was sent — send documents from the Invoices tab.",
    "booking-reactivated":
      "Booking reopened and its seats re-held. Unpaid bookings are held for 48 hours — mark paid when the transfer arrives.",
    "booking-unpaid": "Booking marked unpaid — seat hold restored.",
    "booking-cancelled":
      "Booking cancelled. Its seats are still held — review them on the Cancellations tab.",
    "booking-cancelled-emailed":
      "Booking cancelled and the customer has been emailed. Its seats are still held — review them on the Cancellations tab.",
    "seats-returned": "Seats returned to sale. The decision is recorded on the booking.",
    "seats-not-returned":
      "Seats kept off sale. The decision is recorded on the booking.",
    "booking-cancellation-emailed": "Cancellation email sent to the customer.",
    "booking-updated": "Booking saved.",
    "booking-deleted":
      "Booking (and its invoice, if any) deleted — logged in the Deleted tab.",
    "bookings-deleted":
      "Bookings (and their invoices, if any) deleted — logged in the Deleted tab.",
    "walk-in":
      "Walk-in booking created. Edit and send documents from the Invoices tab when ready.",
    "cargo-updated": "Cargo submission updated.",
    "cargo-created": "Cargo booking created.",
    "cargo-deleted": "Cargo booking deleted — logged in the Deleted tab.",
    "cargo-bulk-deleted": "Cargo bookings deleted — logged in the Deleted tab.",
    "cargo-rates-updated": "Cargo price saved — customers pay this rate.",
    "cargo-weight-saved": "Weight option saved — live on the cargo page.",
    "cargo-weight-deleted": "Weight option removed.",
    "cargo-weight-retired":
      "Weight option hidden — existing bookings still show it.",
    "settings-updated": "Pricing and capacity settings saved.",
    "cargo-paid": "Cargo marked as paid.",
    "cargo-confirmed":
      "Payment verified. Official booking confirmation is being emailed.",
    "cargo-payment-recorded":
      "Payment recorded. Confirmation is sent only when the invoice is paid in full.",
    "cargo-unpaid": "Cargo marked as unpaid.",
    "cargo-cancelled": "Cargo booking cancelled.",
    "baggage-option-saved": "Extra baggage option saved. It is live in checkout and Manage booking.",
    "baggage-option-deleted": "Extra baggage option removed. Passengers who bought it keep their baggage.",
    "cargo-reopened": "Cargo booking reopened.",
    "deleted-record-purged":
      "Entry purged permanently — freed from the database.",
    "deleted-records-purged":
      "Entries purged permanently — freed from the database.",
  };
  const savedMessage =
    params.saved === "bulk-price"
      ? `Price applied to ${params.count ?? "0"} fare release(s) across matching flights.`
      : params.saved
        ? (SAVED_MESSAGES[params.saved] ?? null)
        : null;

  // Prefer explicit ?tab= — action redirects already include the right tab.
  // Do not infer tab from leftover ?saved= (that caused refresh jumps).
  const initialTab =
    requestedTab && canAccessAdminTab(role, requestedTab)
      ? requestedTab
      : role === "admin"
        ? "analytics"
        : "bookings";

  return (
    <main className="admin-ui min-h-[calc(100svh-4rem)] [background-image:var(--grad-admin-page)]">
      <div className="accent-top border-b border-line bg-surface/85 backdrop-blur-sm">
        <div className="mx-auto flex w-full max-w-[100rem] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-2.5">
            <img
              src="/drukair_logo.png"
              alt=""
              width={28}
              height={28}
              className="size-7 shrink-0 object-contain"
            />
            <p className="truncate text-xs font-semibold uppercase tracking-[0.14em]">
              <span className="heading-gradient">
                {process.env.NEXT_PUBLIC_BRAND_SHORT_NAME || "L&B Global"}
              </span>
              <span className="text-muted/70"> · Operations</span>
            </p>
          </div>
          <div className="flex items-center gap-3">
            {role === "sub_admin" ? (
              <span className="rounded-full border border-line bg-white px-2.5 py-1 text-[0.65rem] font-semibold uppercase tracking-[0.12em] text-muted">
                Sub-admin
              </span>
            ) : null}
          <form action={logout}>
            <SubmitButton
              pendingLabel="Signing out…"
              className="inline-flex min-h-10 items-center rounded-control border border-line bg-surface px-3.5 text-sm font-medium text-muted transition-colors hover:border-accent/60 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-60"
            >
              Sign out
            </SubmitButton>
          </form>
          </div>
        </div>
      </div>

      <div>
        <div>
          <Suspense
            fallback={
              <p className="text-sm text-muted">Loading dashboard…</p>
            }
          >
          <AdminDashboard
            adminRole={role}
            staffGstActive={staffGstInEffect()}
            docStagingSeed={randomUUID().replace(/-/g, "")}
            initialTab={initialTab}
            settings={settings}
            savedMessage={savedMessage}
            errorMessage={
              params.error ? decodeURIComponent(params.error) : null
            }
            analytics={analytics}
            flights={flights.map((f) => ({
              id: f.id,
              airline: f.airline,
              flightNumber: f.flightNumber,
              origin: f.origin,
              destination: f.destination,
              departureAt: f.departureAt.toISOString(),
              arrivalAt: f.arrivalAt.toISOString(),
              departureTerminal: f.departureTerminal,
              arrivalTerminal: f.arrivalTerminal,
              totalSeats: f.totalSeats,
              remainingSeats: f.remainingSeats,
              cargoPayloadKg: f.cargoPayloadKg,
              cargoBookedKg: f.cargoBookedKg,
              cargoAllowanceKg: f.cargoAllowanceKg,
              cargoBlockedKg: f.cargoBlockedKg,
              active: f.active,
              returnLegFlightId: f.returnLegFlightId,
              fareReleases: f.fareReleases.map((r) => ({
                id: r.id,
                cabinClass: r.cabinClass as "economy" | "business",
                name: r.name,
                sortOrder: r.sortOrder,
                totalSeats: r.totalSeats,
                remainingSeats: r.remainingSeats,
                priceCents: r.priceCents,
                roundTripPriceCents: r.roundTripPriceCents,
              })),
            }))}
            bookings={bookings.map((b) => ({
              id: b.id,
              bookingRef: b.bookingRef,
              ticketNumber: b.ticketNumber,
              tripType: b.tripType,
              flightId: b.flightId,
              returnFlightId: b.returnFlightId,
              passengerName: b.passengerName,
              email: b.email,
              passengerPhone: b.passengerPhone,
              passportNumber: b.passportNumber,
              nationality: b.nationality,
              seatsBooked: b.seatsBooked,
              amountPaidCents: b.amountPaidCents,
              fareReleaseName: b.fareReleaseName,
              extraBaggageKg: b.extraBaggageKg,
              includedBaggageLabel: b.includedBaggageLabel,
              specialAssistance: b.specialAssistance,
              status: b.status,
              paymentMethod: b.paymentMethod,
              source: b.source,
              holdExpiresAt: b.holdExpiresAt?.toISOString() ?? null,
              cancelledAt: b.cancelledAt?.toISOString() ?? null,
              cancelledBy: b.cancelledBy,
              cancellationReason: b.cancellationReason,
              cancellationNote: b.cancellationNote,
              cancellationEmailSentAt:
                b.cancellationEmailSentAt?.toISOString() ?? null,
              createdAt: b.createdAt.toISOString(),
              invoiceId: b.invoice?.id ?? null,
              invoiceStatus: b.invoice?.status ?? null,
              passengers: b.passengers.map((p) => ({
                id: p.id,
                visaNotRequiredReason: p.visaNotRequiredReason,
                passportExpiry: p.passportExpiry ? toFlightYmd(p.passportExpiry) : "",
                documents: p.travelDocuments,
                fullName: p.fullName,
                email: p.email,
                phone: p.phone,
                passportNumber: p.passportNumber,
                nationality: p.nationality,
                ticketNumber: p.ticketNumber,
                returnTicketNumber: p.returnTicketNumber,
                bookingRef: p.bookingRef,
                passengerType: p.passengerType as
                  | "adult"
                  | "child"
                  | "infant",
                dateOfBirth: p.dateOfBirth?.toISOString() ?? null,
                priceCents: p.priceCents,
                allocatesSeat: p.allocatesSeat,
                meal: formatMeal(p),
                extraBaggage: extraBaggageText(p),
              })),
              flight: {
                flightNumber: b.flight.flightNumber,
                origin: b.flight.origin,
                destination: b.flight.destination,
                departureAt: b.flight.departureAt.toISOString(),
                cabinClass: (b.fareRelease?.cabinClass ?? "economy") as
                  | "economy"
                  | "business",
              },
              returnFlight: b.returnFlight
                ? {
                    flightNumber: b.returnFlight.flightNumber,
                    origin: b.returnFlight.origin,
                    destination: b.returnFlight.destination,
                  }
                : null,
            }))}
            invoices={invoices.map((invoice) => ({
              id: invoice.id,
              invoiceNumber: invoice.invoiceNumber,
              status: invoice.status,
              paymentMethod: invoice.paymentMethod,
              amountCents: invoice.amountCents,
              fareCents: invoice.fareCents,
              serviceFeeCents: invoice.serviceFeeCents,
              airfareCents: invoice.airfareCents,
              airportTaxesCents: invoice.airportTaxesCents,
              extraBaggageCents: invoice.extraBaggageCents,
              extraBaggageKg: invoice.booking.extraBaggageKg,
              travelInsuranceCents: invoice.travelInsuranceCents,
              otherChargesCents: invoice.otherChargesCents,
              gstRateBps: invoice.gstRateBps,
              gstIncluded: invoice.gstIncluded,
              gstOverrideCents: invoice.gstOverrideCents,
              accountNumber: invoice.accountNumber,
              businessTpn: invoice.businessTpn,
              routeLabel: invoice.routeLabel,
              seatLabel: invoice.seatLabel,
              nameRef: invoice.nameRef,
              endorsementText: invoice.endorsementText,
              fareCalculationLine: invoice.fareCalculationLine,
              customerName: invoice.customerName,
              customerEmail: invoice.customerEmail,
              customerPhone: invoice.customerPhone,
              passportNumber: invoice.booking.passportNumber || "",
              nationality: invoice.booking.nationality || "",
              notes: invoice.notes,
              bankReference: invoice.bankReference,
              stripePaymentIntentId: invoice.stripePaymentIntentId,
              dueAt: invoice.dueAt?.toISOString() ?? null,
              sentAt: invoice.sentAt?.toISOString() ?? null,
              travelDocSentAt: invoice.travelDocSentAt?.toISOString() ?? null,
              paidAt: invoice.paidAt?.toISOString() ?? null,
              markedPaidByAdmin: invoice.markedPaidByAdmin,
              createdAt: invoice.createdAt.toISOString(),
              bookingRef: invoice.booking.bookingRef,
              bookingId: invoice.bookingId,
              cabinClass: (invoice.booking.fareRelease?.cabinClass ??
                "economy") as "economy" | "business",
              specialAssistance: invoice.booking.specialAssistance,
              // The primary passenger is edited through the customer fields.
              companions: invoice.booking.passengers.slice(1).map((p) => ({
                id: p.id,
                fullName: p.fullName,
                passportNumber: p.passportNumber,
                nationality: p.nationality,
                passengerType: p.passengerType as "adult" | "child" | "infant",
                ticketNumber: p.ticketNumber,
              })),
            }))}
            deletedFlights={deletedFlights.map((f) => ({
              id: f.id,
              label: `${f.airline} ${f.flightNumber}`,
              route: `${f.origin} → ${f.destination}`,
              departureAt: f.departureAt.toISOString(),
              deletedAt: (f.deletedAt ?? new Date()).toISOString(),
              wasLive: f.activeBeforeDelete ?? false,
              bookingCount: f._count.bookings + f._count.returnBookings,
              cargoCount: f._count.cargoBookings,
            }))}
            seatReviewQueue={seatReviewQueue}
            overbookedFlights={overbookedFlights}
            seatReviewCount={seatReviewCount}
            baggageOptions={baggageOptions}
            passengerManifest={passengerManifest}
            manifestOverview={manifestOverview}
            manifestMonths={manifestMonths}
            manifestSectors={manifestSectors}
            auditRows={auditRows}
            deletedRecords={deletedRecords.map((row) => ({
              id: row.id,
              entityType: row.entityType,
              entityId: row.entityId,
              label: row.label,
              summary: row.summary,
              deletedAt: row.deletedAt.toISOString(),
              deletedBy: row.deletedBy,
              snapshot: null,
            }))}
            cargoWeightOptions={cargoWeightOptions}
            cargoSubmissions={cargoSubmissions.map((row) => {
              const answers =
                row.answers &&
                typeof row.answers === "object" &&
                !Array.isArray(row.answers)
                  ? (row.answers as Record<
                      string,
                      string | number | boolean | string[]
                    >)
                  : {};
              const ack = row.notifications.find(
                (n) => n.kind === "acknowledgement",
              );
              const conf = row.notifications.find(
                (n) => n.kind === "confirmation",
              );
              return {
                id: row.id,
                parcelNumber: row.parcelNumber,
                status: row.status,
                bookingStatus: row.bookingStatus,
                paymentStatus: row.paymentStatus,
                paid: row.paid,
                paidAt: row.paidAt?.toISOString() ?? null,
                submitterName: row.submitterName,
                email: row.email,
                phone: row.phone,
                answers,
                weightKg: row.weightKg,
                pieces: row.pieces,
                quotedCents: row.quotedCents,
                quotedBtnCents: row.quotedBtnCents,
                freightCents: row.freightCents,
                gstCents: row.gstCents,
                paidAmountCents: row.paidAmountCents,
                paymentMethod: row.paymentMethod,
                paymentReference: row.paymentReference,
                paidVerifiedBy: row.paidVerifiedBy,
                acknowledgementStatus: ack?.status ?? null,
                acknowledgementError: ack?.lastError ?? null,
                confirmationStatus: conf?.status ?? null,
                confirmationError: conf?.lastError ?? null,
                productName: row.productName,
                flightLabel: row.flight
                  ? `${row.flight.airline} ${row.flight.flightNumber} · ${row.flight.origin}→${row.flight.destination} · ${row.flight.departureAt.toISOString().slice(0, 10)}`
                  : null,
                notes: row.notes,
                googleResponseId: row.googleResponseId,
                submittedAt: row.submittedAt?.toISOString() ?? null,
                createdAt: row.createdAt.toISOString(),
              };
            })}
          />
          </Suspense>
        </div>
      </div>
    </main>
  );
}
