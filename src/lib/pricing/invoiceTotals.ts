/**
 * Invoice money maths: line subtotal, GST and the payable total.
 *
 * Pure and browser-safe (no env or Node imports), so the admin walk-in form
 * can preview exactly what the server will charge. Re-exported from
 * lib/documents/invoiceFields for existing callers.
 */

export function invoiceLineSubtotal(lines: {
  airfareCents: number;
  airportTaxesCents: number;
  extraBaggageCents: number;
  travelInsuranceCents: number;
  otherChargesCents: number;
}) {
  return (
    lines.airfareCents +
    lines.airportTaxesCents +
    lines.extraBaggageCents +
    lines.travelInsuranceCents +
    lines.otherChargesCents
  );
}

/** GST to add on top of a GST-exclusive amount (bps, e.g. 1000 = 10%). */
export function gstExclusiveAmount(amountCents: number, gstRateBps: number) {
  if (amountCents <= 0 || gstRateBps <= 0) return 0;
  return Math.round((amountCents * gstRateBps) / 10_000);
}

/** GST portion already embedded in a GST-inclusive amount (legacy invoices). */
export function gstIncludedPortion(amountCents: number, gstRateBps: number) {
  if (amountCents <= 0 || gstRateBps <= 0) return 0;
  return Math.round((amountCents * gstRateBps) / (10_000 + gstRateBps));
}

/**
 * Invoice totals.
 *
 * Default (gstIncluded=false): line items are GST-exclusive. GST is 10% of
 * (all line items + service charge) and is added on top of that total.
 *
 * Legacy (gstIncluded=true): line items already include GST; gstCents is the
 * embedded portion for disclosure only and is not added again.
 *
 * gstOverrideCents: when > 0, use that exact GST amount as an exclusive add-on
 * (admin custom GST), ignoring rate / inclusive mode for the GST figure.
 */
export function computeInvoiceTotals(input: {
  airfareCents: number;
  airportTaxesCents: number;
  extraBaggageCents: number;
  travelInsuranceCents: number;
  otherChargesCents: number;
  serviceFeeCents?: number;
  gstRateBps?: number;
  gstIncluded?: boolean;
  gstOverrideCents?: number;
}) {
  const lines = invoiceLineSubtotal(input);
  const serviceFeeCents = input.serviceFeeCents ?? 0;
  const gstRateBps = input.gstRateBps ?? 1000;
  const gstIncluded = input.gstIncluded ?? false;
  const taxableCents = lines + serviceFeeCents;
  const override = Math.max(0, Math.round(input.gstOverrideCents ?? 0));

  if (override > 0) {
    return {
      linesCents: lines,
      taxableCents,
      subtotalCents: taxableCents,
      gstCents: override,
      serviceFeeCents,
      amountCents: taxableCents + override,
      gstRateBps,
      gstIncluded: false as const,
      gstOverrideCents: override,
    };
  }

  if (gstIncluded) {
    const gstCents = gstIncludedPortion(taxableCents, gstRateBps);
    return {
      linesCents: lines,
      taxableCents,
      subtotalCents: taxableCents - gstCents,
      gstCents,
      serviceFeeCents,
      amountCents: taxableCents,
      gstRateBps,
      gstIncluded: true as const,
      gstOverrideCents: 0,
    };
  }

  const gstCents = gstExclusiveAmount(taxableCents, gstRateBps);
  return {
    linesCents: lines,
    taxableCents,
    subtotalCents: taxableCents,
    gstCents,
    serviceFeeCents,
    amountCents: taxableCents + gstCents,
    gstRateBps,
    gstIncluded: false as const,
    gstOverrideCents: 0,
  };
}

export type InvoiceMoneyFields = {
  airfareCents?: number | null;
  fareCents?: number | null;
  airportTaxesCents?: number | null;
  extraBaggageCents?: number | null;
  travelInsuranceCents?: number | null;
  otherChargesCents?: number | null;
  serviceFeeCents?: number | null;
  gstRateBps?: number | null;
  gstIncluded?: boolean | null;
  gstOverrideCents?: number | null;
};

/**
 * The GST line to show customers for a stored invoice, or null when there is
 * no GST. One wording everywhere: confirmation page, receipt, emails.
 */
export function invoiceGstLine(
  invoice: InvoiceMoneyFields | null | undefined,
): { label: string; cents: number; included: boolean } | null {
  if (!invoice) return null;
  const totals = computeInvoiceTotals({
    airfareCents: invoice.airfareCents || invoice.fareCents || 0,
    airportTaxesCents: invoice.airportTaxesCents || 0,
    extraBaggageCents: invoice.extraBaggageCents || 0,
    travelInsuranceCents: invoice.travelInsuranceCents || 0,
    otherChargesCents: invoice.otherChargesCents || 0,
    serviceFeeCents: invoice.serviceFeeCents || 0,
    gstRateBps: invoice.gstRateBps ?? 0,
    gstIncluded: invoice.gstIncluded ?? false,
    gstOverrideCents: invoice.gstOverrideCents || 0,
  });
  if (totals.gstCents <= 0) return null;
  const pct = `${(totals.gstRateBps / 100).toFixed(0)}%`;
  if ((invoice.gstOverrideCents ?? 0) > 0) return { label: "GST", cents: totals.gstCents, included: false };
  if (totals.gstIncluded) return { label: `Includes GST (${pct})`, cents: totals.gstCents, included: true };
  return { label: `GST (${pct})`, cents: totals.gstCents, included: false };
}
