"use client";

import { useBusyWhile } from "@/components/loading/busyStore";
import { useCallback, useMemo, useState, useTransition } from "react";
import { StripePaymentFields } from "@/components/StripePaymentFields";
import {
  completeBaggagePurchaseAction,
  startBaggagePurchaseAction,
  type StartBaggageResult,
} from "@/lib/actions/manageBooking";
import type { ExtraBaggageOptionRow } from "@/lib/booking/extraBaggage";
import { formatAud } from "@/lib/pricing";

const fieldClass =
  "mt-1.5 w-full rounded-lg border border-line bg-white px-3.5 py-3 text-sm text-foreground outline-none transition focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/35 disabled:bg-background disabled:text-muted";

export type BaggagePassenger = {
  id: string;
  name: string;
  typeLabel: string;
  /** Already-bought extra baggage, e.g. "+10 kg". Empty if none. */
  existing: string;
};

type Started = Extract<StartBaggageResult, { ok: true }>;

/**
 * Manage booking: pick extra baggage per passenger, review the price, then
 * pay by card. Prices shown here are a preview; the server re-prices every
 * pick from the live admin options before the payment is created.
 */
export function BaggagePurchasePanel({
  bookingId,
  token,
  passengers,
  options,
  flights,
  flightLabels,
  contact,
  publishableKey,
}: {
  bookingId: string;
  token: string;
  passengers: BaggagePassenger[];
  options: ExtraBaggageOptionRow[];
  flights: number;
  flightLabels: string[];
  contact: { name: string; email: string; phone: string };
  publishableKey: string;
}) {
  const [picks, setPicks] = useState<Record<string, string>>({});
  const [started, setStarted] = useState<Started | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  useBusyWhile(pending, "Processing your baggage request…");
  const [billing, setBilling] = useState({ line1: "", city: "", state: "", postal: "", country: "AU" });

  const buyable = passengers.filter((p) => !p.existing);
  const previewCents = useMemo(
    () =>
      buyable.reduce((sum, p) => {
        const o = options.find((x) => x.id === picks[p.id]);
        return sum + (o ? o.priceCents * flights : 0);
      }, 0),
    [buyable, options, picks, flights],
  );

  const billingOk =
    billing.line1.trim().length >= 3 &&
    billing.city.trim().length >= 2 &&
    billing.postal.trim().length >= 3 &&
    billing.country.trim().length === 2;

  const [given, ...rest] = contact.name.trim().split(/\s+/);
  const billingContact = useMemo(
    () => ({
      givenName: given ?? "",
      familyName: rest.join(" "),
      email: contact.email,
      phone: contact.phone || undefined,
      addressLines: [billing.line1.trim()],
      city: billing.city.trim(),
      state: billing.state.trim(),
      postalCode: billing.postal.trim(),
      countryCode: billing.country.trim().toUpperCase() || "AU",
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [contact.email, contact.name, contact.phone, billing],
  );

  const handleError = useCallback((m: string) => setError(m || null), []);

  function review() {
    setError(null);
    startTransition(async () => {
      const result = await startBaggagePurchaseAction({ bookingId, token, picks });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setStarted(result);
    });
  }

  if (buyable.length === 0) {
    return (
      <p className="text-sm text-muted">
        Every passenger on this booking already has extra baggage. To change it,
        please contact us.
      </p>
    );
  }

  return (
    <div className="space-y-6">
      <fieldset disabled={Boolean(started)} className="space-y-4">
        <legend className="sr-only">Choose extra baggage for each passenger</legend>
        {passengers.map((p) => {
          const selectId = `bag-${p.id}`;
          const chosen = options.find((o) => o.id === picks[p.id]);
          return (
            <div key={p.id} className="rounded-xl border border-line bg-white p-4">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="font-medium text-foreground">{p.name}</p>
                <p className="text-xs text-muted">{p.typeLabel}</p>
              </div>
              {p.existing ? (
                <p className="mt-2 text-sm text-muted">Already added: {p.existing}</p>
              ) : (
                <label htmlFor={selectId} className="mt-2 block text-sm">
                  <span className="text-muted">Extra baggage</span>
                  <select
                    id={selectId}
                    value={picks[p.id] ?? ""}
                    onChange={(e) => setPicks((prev) => ({ ...prev, [p.id]: e.target.value }))}
                    className={fieldClass}
                  >
                    <option value="">No extra baggage</option>
                    {options.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.label} ({formatAud(o.priceCents)} per flight)
                      </option>
                    ))}
                  </select>
                  {chosen ? (
                    <span className="mt-1.5 block text-foreground">
                      {formatAud(chosen.priceCents * flights)}
                      {flights > 1 ? ` for ${flights} flights` : ""}
                    </span>
                  ) : null}
                </label>
              )}
            </div>
          );
        })}
      </fieldset>

      <p className="text-sm text-muted">
        Covers {flightLabels.join(" and ")}. Prices are per passenger, per
        flight. A 2.2% card service charge applies{" "}
        (plus GST where your fare includes it).
      </p>

      {!started ? (
        <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-foreground">
            Baggage total{" "}
            <span className="font-[family-name:var(--font-syne)] text-xl font-semibold">
              {formatAud(previewCents)}
            </span>
          </p>
          <button
            type="button"
            onClick={review}
            disabled={pending || previewCents <= 0}
            className="btn-cta min-h-12 px-8 text-sm disabled:cursor-not-allowed disabled:opacity-60"
          >
            {pending ? "Preparing payment…" : "Continue to payment"}
          </button>
        </div>
      ) : (
        <div className="space-y-5">
          <div className="rounded-xl border border-line bg-surface/70 p-4">
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted">Price breakdown</p>
            <dl className="mt-3 space-y-2 text-sm">
              {started.items.map((i) => (
                <div key={i.passengerId} className="flex justify-between gap-4">
                  <dt className="text-muted">
                    {i.passengerName}: {i.label} × {i.flights}
                  </dt>
                  <dd className="font-medium">{formatAud(i.totalCents)}</dd>
                </div>
              ))}
              <div className="flex justify-between gap-4">
                <dt className="text-muted">Service charge (2.2%)</dt>
                <dd className="font-medium">{formatAud(started.serviceFeeCents)}</dd>
              </div>
              {started.gstCents > 0 ? (
                <div className="flex justify-between gap-4">
                  <dt className="text-muted">GST (10%)</dt>
                  <dd className="font-medium">{formatAud(started.gstCents)}</dd>
                </div>
              ) : null}
              <div className="flex justify-between gap-4 border-t border-line pt-2">
                <dt className="font-semibold text-foreground">Total due</dt>
                <dd className="font-[family-name:var(--font-syne)] text-xl font-semibold">
                  {formatAud(started.amountCents)}
                </dd>
              </div>
            </dl>
            <button
              type="button"
              onClick={() => setStarted(null)}
              className="mt-3 text-sm font-semibold text-accent underline-offset-2 hover:underline"
            >
              Change baggage
            </button>
          </div>

          <div className="rounded-xl border border-line bg-white p-4">
            <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted">Billing address</p>
            <div className="mt-3 grid gap-4 sm:grid-cols-2">
              <label className="block text-sm sm:col-span-2">
                <span className="text-muted">Street address</span>
                <input
                  value={billing.line1}
                  onChange={(e) => setBilling((b) => ({ ...b, line1: e.target.value }))}
                  autoComplete="billing address-line1"
                  className={fieldClass}
                />
              </label>
              <label className="block text-sm">
                <span className="text-muted">Suburb / city</span>
                <input
                  value={billing.city}
                  onChange={(e) => setBilling((b) => ({ ...b, city: e.target.value }))}
                  autoComplete="billing address-level2"
                  className={fieldClass}
                />
              </label>
              <label className="block text-sm">
                <span className="text-muted">State / region</span>
                <input
                  value={billing.state}
                  onChange={(e) => setBilling((b) => ({ ...b, state: e.target.value }))}
                  autoComplete="billing address-level1"
                  className={fieldClass}
                />
              </label>
              <label className="block text-sm">
                <span className="text-muted">Postcode</span>
                <input
                  value={billing.postal}
                  onChange={(e) => setBilling((b) => ({ ...b, postal: e.target.value }))}
                  autoComplete="billing postal-code"
                  inputMode="numeric"
                  className={fieldClass}
                />
              </label>
              <label className="block text-sm">
                <span className="text-muted">Country code</span>
                <input
                  value={billing.country}
                  maxLength={2}
                  onChange={(e) => setBilling((b) => ({ ...b, country: e.target.value.toUpperCase() }))}
                  autoComplete="billing country"
                  className={`${fieldClass} uppercase`}
                  placeholder="AU"
                />
              </label>
            </div>
          </div>

          <StripePaymentFields
            publishableKey={publishableKey}
            clientSecret={started.clientSecret}
            billingContact={billingContact}
            disabled={pending || !billingOk}
            buttonLabel={pending ? "Processing…" : `Pay ${formatAud(started.amountCents)}`}
            onError={handleError}
            onSuccess={async (paymentIntentId) => {
              startTransition(async () => {
                const result = await completeBaggagePurchaseAction({
                  bookingId,
                  token,
                  paymentIntentId,
                });
                if (result?.error) setError(result.error);
              });
            }}
          />
          {!billingOk ? (
            <p className="text-xs text-muted">Enter your billing address to enable payment.</p>
          ) : null}
        </div>
      )}

      {error ? (
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </p>
      ) : null}
    </div>
  );
}
