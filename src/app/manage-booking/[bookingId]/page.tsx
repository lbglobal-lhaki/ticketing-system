import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BaggagePurchasePanel } from "@/components/manage/BaggagePurchasePanel";
import { canAccessBooking, withAccessToken } from "@/lib/documentAccess";
import { baggageEligibility, loadManageBooking } from "@/lib/booking/baggagePurchase";
import { extraBaggageText } from "@/lib/booking/extraBaggage";
import { listSellableExtraBaggageOptions } from "@/lib/booking/extraBaggage.server";
import { formatMeal } from "@/lib/booking/meals";
import { passengerTypeLabel } from "@/lib/booking/passengers";
import { airportLabel, formatFlightTime } from "@/lib/format";
import { getStripePublicConfig } from "@/lib/payments/stripe";

export const metadata: Metadata = {
  title: "Manage booking",
  robots: { index: false },
};

// Confirming the card payment updates the invoice in the same request.
export const maxDuration = 60;

export default async function ManageBookingPage({
  params,
  searchParams,
}: {
  params: Promise<{ bookingId: string }>;
  searchParams: Promise<{ t?: string; bags?: string }>;
}) {
  const { bookingId } = await params;
  const query = await searchParams;
  const [booking, options] = await Promise.all([
    loadManageBooking(bookingId),
    listSellableExtraBaggageOptions(),
  ]);
  if (!booking) notFound();
  const allowed = await canAccessBooking({
    accessToken: booking.accessToken,
    quoteSessionId: booking.quote?.sessionId,
    providedToken: query.t,
  });
  if (!allowed) notFound();

  const { legs, passengers, blocked } = baggageEligibility(booking);
  const stripe = getStripePublicConfig();
  const flightsByLeg = {
    outbound: booking.flight,
    return: booking.returnFlight,
  } as const;
  const flightLabels = legs.map((leg) => {
    const f = flightsByLeg[leg]!;
    return `${f.flightNumber} ${f.origin} → ${f.destination}`;
  });
  const confirmationHref = withAccessToken(`/confirmation/${booking.id}`, booking.accessToken);

  const reason = blocked
    ? blocked
    : options.length === 0
      ? "Extra baggage is not on sale online right now. Please contact us to add baggage."
      : !stripe.configured
        ? "Card payments are not available right now. Please contact us to add baggage."
        : null;

  return (
    <main className="page-shell bg-background pb-safe">
      <div className="mx-auto w-full max-w-3xl px-4 py-8 sm:px-6 sm:py-12">
        <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent">Manage booking</p>
        <h1 className="heading-gradient mt-2 font-[family-name:var(--font-syne)] text-3xl font-semibold tracking-tight">
          {booking.bookingRef}
        </h1>
        <p className="mt-1 text-sm text-muted">
          {booking.passengerName} · {booking.email}
        </p>

        {query.bags === "added" ? (
          <p role="status" className="mt-6 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
            Extra baggage added. We have emailed your receipt to {booking.email}.
          </p>
        ) : null}

        <section aria-labelledby="flights-heading" className="mt-8 rounded-2xl border border-line bg-white p-5 sm:p-6">
          <h2 id="flights-heading" className="font-[family-name:var(--font-syne)] text-lg font-bold text-accent-deep">
            Flights
          </h2>
          <ul className="mt-3 space-y-3 text-sm">
            {[booking.flight, ...(booking.returnFlight ? [booking.returnFlight] : [])].map((f, i) => (
              <li key={f.id}>
                <p className="font-medium text-foreground">
                  {i === 0 ? "Outbound" : "Return"} · {f.flightNumber}
                </p>
                <p className="text-muted">
                  {airportLabel(f.origin)} → {airportLabel(f.destination)} ·{" "}
                  {formatFlightTime(f.departureAt, f.origin)}
                </p>
              </li>
            ))}
          </ul>
          <h3 className="mt-5 text-sm font-semibold text-foreground">Passengers</h3>
          <ul className="mt-2 space-y-1.5 text-sm">
            {booking.passengers.map((p) => {
              const meal = formatMeal(p);
              const bag = extraBaggageText(p);
              return (
                <li key={p.id}>
                  <span className="font-medium text-foreground">{p.fullName}</span>
                  <span className="text-muted">
                    {" "}· {passengerTypeLabel(p.passengerType)}
                    {meal ? ` · ${meal}` : ""}
                    {bag ? ` · Extra baggage ${bag}` : ""}
                  </span>
                </li>
              );
            })}
          </ul>
          <Link href={confirmationHref} className="mt-5 inline-block text-sm font-semibold text-accent underline-offset-2 hover:underline">
            View booking and travel documents
          </Link>
        </section>

        <section aria-labelledby="bags-heading" className="mt-6 rounded-2xl border border-line bg-white p-5 sm:p-6">
          <h2 id="bags-heading" className="font-[family-name:var(--font-syne)] text-lg font-bold text-accent-deep">
            Add extra baggage
          </h2>
          {reason ? (
            <p className="mt-3 text-sm text-muted">{reason}</p>
          ) : (
            <div className="mt-4">
              <BaggagePurchasePanel
                bookingId={booking.id}
                token={booking.accessToken}
                passengers={passengers.map((p) => ({
                  id: p.id,
                  name: p.fullName,
                  typeLabel: passengerTypeLabel(p.passengerType),
                  existing: extraBaggageText(p),
                }))}
                options={options}
                flights={legs.length}
                flightLabels={flightLabels}
                contact={{
                  name: booking.passengerName,
                  email: booking.email,
                  phone: booking.passengerPhone,
                }}
                publishableKey={stripe.publishableKey}
              />
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
