/**
 * Online extra baggage: admin-priced kg options, bought per passenger and
 * charged once per flight on the booking (a round trip pays twice).
 *
 * Pure helpers only — safe to import from client components. Database reads
 * live in `extraBaggage.server.ts`.
 */

export type ExtraBaggageOptionRow = {
  id: string;
  label: string;
  kg: number;
  /** Per passenger, per flight (AUD cents). */
  priceCents: number;
  active: boolean;
  sortOrder: number;
};

/** What a traveller picked, snapshotted from the option at selection time. */
export type ExtraBaggagePick = {
  extraBaggageOptionId: string;
  extraBaggageKg: number;
  extraBaggageLabel: string;
  /** Per flight (AUD cents). */
  extraBaggageUnitCents: number;
};

export const NO_EXTRA_BAGGAGE: ExtraBaggagePick = {
  extraBaggageOptionId: "",
  extraBaggageKg: 0,
  extraBaggageLabel: "",
  extraBaggageUnitCents: 0,
};

/** Online purchases close this long before the first remaining departure. */
export const BAGGAGE_PURCHASE_CUTOFF_HOURS = 24;

export const EXTRA_BAGGAGE_KG_MAX = 100;
export const EXTRA_BAGGAGE_LABEL_MAX = 40;

export function defaultOptionLabel(kg: number) {
  return `+${kg} kg`;
}

/** Only options a customer may buy right now. */
export function sellableOptions(options: ExtraBaggageOptionRow[]) {
  return options
    .filter((o) => o.active && o.kg > 0 && o.priceCents > 0)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.kg - b.kg);
}

/**
 * Resolve a submitted option id against the live options. Unknown, inactive
 * or unpriced ids resolve to "no extra baggage" — never trust a client price.
 */
export function pickFromOption(
  optionId: string,
  options: ExtraBaggageOptionRow[],
): ExtraBaggagePick {
  const id = optionId.trim();
  if (!id) return NO_EXTRA_BAGGAGE;
  const option = sellableOptions(options).find((o) => o.id === id);
  if (!option) return NO_EXTRA_BAGGAGE;
  return {
    extraBaggageOptionId: option.id,
    extraBaggageKg: option.kg,
    extraBaggageLabel: option.label || defaultOptionLabel(option.kg),
    extraBaggageUnitCents: option.priceCents,
  };
}

/** Read a pick back out of stored traveller JSON, tolerating old drafts. */
export function pickFromDraft(raw: unknown): ExtraBaggagePick {
  if (!raw || typeof raw !== "object") return NO_EXTRA_BAGGAGE;
  const r = raw as Record<string, unknown>;
  const kg = Math.max(0, Math.floor(Number(r.extraBaggageKg) || 0));
  const unit = Math.max(0, Math.round(Number(r.extraBaggageUnitCents) || 0));
  if (kg <= 0 || unit <= 0) return NO_EXTRA_BAGGAGE;
  return {
    extraBaggageOptionId: String(r.extraBaggageOptionId ?? ""),
    extraBaggageKg: kg,
    extraBaggageLabel: String(r.extraBaggageLabel ?? "") || defaultOptionLabel(kg),
    extraBaggageUnitCents: unit,
  };
}

export function flightsOnTrip(roundTrip: boolean) {
  return roundTrip ? 2 : 1;
}

/** Total extra baggage on a checkout quote, from its traveller drafts. */
export function draftExtraBaggageCents(
  travellersDraft: unknown,
  roundTrip: boolean,
): number {
  if (!Array.isArray(travellersDraft)) return 0;
  const flights = flightsOnTrip(roundTrip);
  return travellersDraft.reduce<number>((sum, t) => {
    if ((t as { passengerType?: string })?.passengerType === "infant") return sum;
    return sum + pickFromDraft(t).extraBaggageUnitCents * flights;
  }, 0);
}

export function quoteExtraBaggageCents(quote: {
  travellersDraft: unknown;
  tripType?: string | null;
  returnFlightId?: string | null;
}): number {
  const roundTrip = quote.tripType === "round_trip" && Boolean(quote.returnFlightId);
  return draftExtraBaggageCents(quote.travellersDraft, roundTrip);
}

/** "+10 kg" / "+10 kg (A$60.00)" style text for documents and lists. */
export function extraBaggageText(p: {
  extraBaggageKg?: number | null;
  extraBaggageLabel?: string | null;
}): string {
  const kg = Math.max(0, p.extraBaggageKg ?? 0);
  if (kg <= 0) return "";
  return p.extraBaggageLabel?.trim() || defaultOptionLabel(kg);
}

/**
 * Flights a post-booking purchase can still cover: those departing after the
 * cutoff. Returns the legs in order; an empty list means it is too late.
 */
export function purchasableLegs(
  legs: Array<{ leg: "outbound" | "return"; departureAt: Date }>,
  now: Date = new Date(),
): Array<"outbound" | "return"> {
  const cutoff = now.getTime() + BAGGAGE_PURCHASE_CUTOFF_HOURS * 3_600_000;
  return legs.filter((l) => l.departureAt.getTime() > cutoff).map((l) => l.leg);
}
