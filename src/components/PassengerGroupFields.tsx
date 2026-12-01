"use client";

import { MoneyInput } from "@/components/MoneyInput";
import { DateTimePicker } from "@/components/ui/DateTimePicker";
import { FieldError, labeledControlClass } from "@/components/forms/FieldError";
import {
  CHILD_AGE_RANGE_LABEL,
  INFANT_MAX_AGE_YEARS,
  formatRateBps,
  passengerTypeLabel,
  type PassengerType,
} from "@/lib/booking/passengers";
import { formatAud } from "@/lib/pricing";
import { optionDisplayName, type ExtraBaggageOptionRow } from "@/lib/booking/extraBaggage";
import {
  PassengerDocsFields,
  visaDraftFromReason,
  type PassengerDocsState,
  type VisaExemptDraft,
} from "@/components/PassengerDocsFields";
import { INFANT_CHECKED_LABEL } from "@/lib/fares/baggageAllowance";

/**
 * Companions carry no contact details — email/phone are collected once on the
 * primary passenger.
 */
export type CompanionDraft = {
  fullName: string;
  passportNumber: string;
  nationality: string;
  priceAud: string;
  ticketNumber?: string;
  /** YYYY-MM-DD. Required for child/infant. */
  dateOfBirth?: string;
  /** Extra baggage option id (walk-in form only); "" = none. */
  extraBaggageOptionId?: string;
  /** Stable key for this row's passport / visa uploads (walk-in form). */
  docKey?: string;
  visa?: VisaExemptDraft;
  /** YYYY-MM-DD; walk-in only (see PassengerDocsFields). */
  passportExpiry?: string;
};

let docKeySeq = 0;
/** Row keys for document uploads: unique, URL-safe, stable while editing. */
export function newDocKey() {
  docKeySeq += 1;
  return `p${docKeySeq}${Math.random().toString(36).slice(2, 9)}`;
}

const fieldClass =
  "w-full min-w-0 border-0 border-b border-line bg-transparent py-2 text-sm text-foreground outline-none transition focus:border-accent";

export function emptyCompanion(priceAud = "0.00"): CompanionDraft {
  return {
    docKey: newDocKey(),
    fullName: "",
    passportNumber: "",
    nationality: "",
    priceAud,
    dateOfBirth: "",
  };
}

type Props = {
  type: PassengerType;
  /** Form field prefix: extra | child | infant */
  prefix: "extra" | "child" | "infant";
  items: CompanionDraft[];
  onChange: (next: CompanionDraft[]) => void;
  canChangeCount: boolean;
  max?: number;
  description: string;
  /**
   * "edit" — admin types a price (legacy / custom bookings).
   * "auto" — the admin-set child / infant rate of the adult fare; read-only.
   */
  priceMode?: "edit" | "auto";
  /** AUD string used when priceMode is "auto". */
  autoPriceAud?: string;
  /** The rate behind autoPriceAud (basis points), for the helper text. */
  autoRateBps?: number;
  fieldErrors?: Record<string, string>;
  /**
   * Walk-in form: offer the online extra baggage options per passenger
   * (never for infants). Omitted in the edit modal.
   */
  baggageOptions?: ExtraBaggageOptionRow[];
  /** 2 on a round trip — baggage is priced per flight. */
  baggageFlights?: number;
  /**
   * Walk-in form: passport / visa uploads per passenger (Border Force).
   * Omitted in the edit modal, which manages copies of booked passengers.
   */
  documents?: {
    stagingToken: string;
    /** Outbound travel date (YYYY-MM-DD) once a flight is chosen. */
    travelYmd?: string;
    docs: Record<string, PassengerDocsState>;
    onDocs: (docKey: string, next: PassengerDocsState) => void;
  };
};

export function PassengerGroupFields({
  type,
  prefix,
  items,
  onChange,
  canChangeCount,
  max = 8,
  description,
  priceMode = "edit",
  autoPriceAud,
  autoRateBps,
  fieldErrors = {},
  baggageOptions,
  baggageFlights = 1,
  documents,
}: Props) {
  const label = passengerTypeLabel(type);
  // "Child" does not pluralise by adding an s — the group heading read "CHILDS".
  const pluralLabel = type === "child" ? "Children" : `${label}s`;
  const needsPrice = type === "child" || type === "infant";
  const needsDob = type === "child" || type === "infant";
  const namePrefix = `${prefix}Passenger`;

  function update(index: number, patch: Partial<CompanionDraft>) {
    const next = [...items];
    next[index] = { ...next[index]!, ...patch };
    onChange(next);
  }

  function setCount(n: number) {
    const count = Math.min(max, Math.max(0, n));
    if (count === items.length) return;
    if (count < items.length) {
      const removed = items.slice(count);
      const filledIn = removed.filter(
        (p) => p.fullName.trim() || p.passportNumber.trim(),
      );
      if (
        filledIn.length > 0 &&
        !confirm(
          `Remove ${filledIn.map((p) => p.fullName.trim() || "this passenger").join(", ")}? The details you entered for ${filledIn.length === 1 ? "them" : "these passengers"} will be cleared.`,
        )
      ) {
        return;
      }
      onChange(items.slice(0, count));
      return;
    }
    onChange([
      ...items,
      ...Array.from({ length: count - items.length }, () => emptyCompanion()),
    ]);
  }

  return (
    <div className="space-y-3 border border-line bg-white/50 p-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.14em] text-muted">
            {pluralLabel}
          </p>
          <p className="mt-1 text-sm text-muted">{description}</p>
          <p className="mt-1 text-sm text-muted">
            Contact details (email and phone) come from the primary passenger.
          </p>
        </div>
        {canChangeCount ? (
          <label className="space-y-1 text-sm">
            <span className="text-xs uppercase tracking-[0.12em] text-muted">
              How many
            </span>
            <input
              type="number"
              min={0}
              max={max}
              value={items.length}
              onChange={(e) => setCount(Number(e.target.value) || 0)}
              className={fieldClass}
            />
          </label>
        ) : null}
      </div>

      {canChangeCount && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setCount(items.length + 1)}
            disabled={items.length >= max}
            className="border border-line bg-white px-3 py-2 text-sm font-medium text-accent transition hover:border-accent disabled:opacity-50"
          >
            Add {label.toLowerCase()}
          </button>
          {items.length > 0 && (
            <button
              type="button"
              onClick={() => setCount(items.length - 1)}
              className="border border-line bg-white px-3 py-2 text-sm font-medium text-muted transition hover:text-red-700"
            >
              Remove last
            </button>
          )}
        </div>
      )}

      {items.map((pax, i) => (
        <div
          key={`${prefix}-${i}-${pax.ticketNumber || "new"}`}
          className="grid gap-4 border-t border-line pt-4 sm:grid-cols-2"
        >
          <p className="sm:col-span-2 text-xs font-semibold uppercase tracking-[0.14em] text-muted">
            {label} {i + 1}
            {pax.ticketNumber ? (
              <span className="ml-2 font-normal normal-case tracking-normal text-muted">
                · ticket {pax.ticketNumber}
              </span>
            ) : null}
          </p>
          <label className="space-y-1 text-sm">
            <span className="text-xs uppercase tracking-[0.12em] text-muted">
              Full name
            </span>
          <input
              name={`${namePrefix}Name`}
              required
              value={pax.fullName}
              data-field-key={`${namePrefix}Name.${i}`}
              aria-invalid={fieldErrors[`${namePrefix}Name.${i}`] ? true : undefined}
              onChange={(e) => update(i, { fullName: e.target.value })}
              className={labeledControlClass(
                fieldClass,
                fieldErrors[`${namePrefix}Name.${i}`],
              )}
            />
            <FieldError error={fieldErrors[`${namePrefix}Name.${i}`]} />
          </label>
          <label className="space-y-1 text-sm">
            <span className="text-xs uppercase tracking-[0.12em] text-muted">
              Passport
            </span>
            <input
              name={`${namePrefix}Passport`}
              value={pax.passportNumber}
              data-field-key={`${namePrefix}Passport.${i}`}
              aria-invalid={
                fieldErrors[`${namePrefix}Passport.${i}`] ? true : undefined
              }
              onChange={(e) => update(i, { passportNumber: e.target.value })}
              className={labeledControlClass(
                fieldClass,
                fieldErrors[`${namePrefix}Passport.${i}`],
              )}
            />
            <FieldError error={fieldErrors[`${namePrefix}Passport.${i}`]} />
          </label>
          <label className="space-y-1 text-sm">
            <span className="text-xs uppercase tracking-[0.12em] text-muted">
              Nationality
            </span>
            <input
              name={`${namePrefix}Nationality`}
              value={pax.nationality}
              data-field-key={`${namePrefix}Nationality.${i}`}
              aria-invalid={
                fieldErrors[`${namePrefix}Nationality.${i}`] ? true : undefined
              }
              onChange={(e) => update(i, { nationality: e.target.value })}
              className={labeledControlClass(
                fieldClass,
                fieldErrors[`${namePrefix}Nationality.${i}`],
              )}
            />
            <FieldError error={fieldErrors[`${namePrefix}Nationality.${i}`]} />
          </label>
          {needsDob ? (
            <DateTimePicker
              name={`${namePrefix}DateOfBirth`}
              label="Date of birth"
              required
              showTime={false}
              value={pax.dateOfBirth || ""}
              max={new Date().toLocaleDateString("en-CA")}
              error={fieldErrors[`${namePrefix}DateOfBirth.${i}`]}
              onChange={(next) => update(i, { dateOfBirth: next })}
              placeholder="Select date of birth"
              helper={
                fieldErrors[`${namePrefix}DateOfBirth.${i}`]
                  ? undefined
                  : type === "infant"
                    ? `Under ${INFANT_MAX_AGE_YEARS} years on the departure date. ${INFANT_CHECKED_LABEL} checked baggage, no cabin bag.`
                    : `${CHILD_AGE_RANGE_LABEL} years old on the departure date.`
              }
            />
          ) : null}
          {needsPrice && priceMode === "auto" ? (
            <div className="space-y-1 text-sm">
              <span className="text-xs uppercase tracking-[0.12em] text-muted">
                {label} price (AUD)
              </span>
              {(() => {
                // A passenger already on the booking keeps the fare they were
                // sold at (the server enforces this too); new ones get the rate.
                const kept = Boolean(pax.ticketNumber) && Number(pax.priceAud) > 0;
                const shown = kept ? pax.priceAud : autoPriceAud || "0.00";
                return (
                  <>
                    <input type="hidden" name={`${namePrefix}PriceAud`} value={shown} />
                    <p className="py-2 font-medium text-foreground">
                      {Number(shown) > 0 ? formatAud(Math.round(Number(shown) * 100)) : "—"}
                    </p>
                    <span className="block text-xs text-muted">
                      {kept
                        ? "Fare when booked · kept"
                        : `${autoRateBps !== undefined ? formatRateBps(autoRateBps) : "Set rate"} of the adult fare · automatic`}
                    </span>
                  </>
                );
              })()}
            </div>
          ) : needsPrice ? (
            <label className="space-y-1 text-sm">
              <span className="text-xs uppercase tracking-[0.12em] text-muted">
                {label} price (AUD)
              </span>
              <MoneyInput
                name={`${namePrefix}PriceAud`}
                required
                value={pax.priceAud}
                onChange={(e) => update(i, { priceAud: e.target.value })}
                className={fieldClass}
              />
            </label>
          ) : null}
          {documents && pax.docKey ? (
            <div className="sm:col-span-2 border-t border-line pt-4">
              <input type="hidden" name={`${namePrefix}DocKey`} value={pax.docKey} />
              <PassengerDocsFields
                heading={false}
                who={pax.fullName.trim() || `${label.toLowerCase()} ${i + 1}`}
                uploadFields={{ scope: "walkin", stagingToken: documents.stagingToken, travellerKey: pax.docKey }}
                docs={documents.docs[pax.docKey] ?? { passport: null, visa: null }}
                onDocs={(next) => documents.onDocs(pax.docKey!, next)}
                visa={pax.visa ?? visaDraftFromReason("")}
                onVisa={(visa) => update(i, { visa })}
                expiry={pax.passportExpiry ?? ""}
                onExpiry={(passportExpiry) => update(i, { passportExpiry })}
                travelYmd={documents.travelYmd}
                names={{
                  noVisa: `noVisa_${pax.docKey}`,
                  reason: `visaReason_${pax.docKey}`,
                  other: `visaReasonOther_${pax.docKey}`,
                  expiry: `passportExpiry_${pax.docKey}`,
                }}
                errors={{
                  passport: fieldErrors[`passportDoc_${pax.docKey}`],
                  visa: fieldErrors[`visaDoc_${pax.docKey}`],
                  reason: fieldErrors[`visaReason_${pax.docKey}`],
                  expiry: fieldErrors[`passportExpiry_${pax.docKey}`],
                }}
                fieldKeys={{
                  passport: `passportDoc_${pax.docKey}`,
                  visa: `visaDoc_${pax.docKey}`,
                  reason: `visaReason_${pax.docKey}`,
                }}
              />
            </div>
          ) : null}
          {baggageOptions && baggageOptions.length > 0 && type !== "infant" ? (
            <StaffBaggageSelect
              name={`${namePrefix}Baggage`}
              value={pax.extraBaggageOptionId ?? ""}
              onChange={(id) => update(i, { extraBaggageOptionId: id })}
              options={baggageOptions}
              flights={baggageFlights}
              selectClassName={fieldClass}
            />
          ) : null}
        </div>
      ))}
    </div>
  );
}

/**
 * Compact extra-baggage choice for staff entry: same options and online
 * prices customers see. Also used for the walk-in lead passenger.
 */
export function StaffBaggageSelect({
  name,
  value,
  onChange,
  options,
  flights,
  selectClassName,
}: {
  name: string;
  value: string;
  onChange: (optionId: string) => void;
  options: ExtraBaggageOptionRow[];
  flights: number;
  selectClassName: string;
}) {
  const chosen = options.find((o) => o.id === value);
  return (
    <label className="space-y-1 text-sm">
      <span className="text-xs uppercase tracking-[0.12em] text-muted">Extra baggage</span>
      <select name={name} value={value} onChange={(e) => onChange(e.target.value)} className={selectClassName}>
        <option value="">No additional baggage</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {optionDisplayName(o)} — {formatAud(o.priceCents)} per flight
          </option>
        ))}
      </select>
      <span className="block text-xs text-muted">
        {chosen
          ? `${formatAud(chosen.priceCents * flights)}${flights > 1 ? ` for ${flights} flights` : ""} · shown on this passenger's ticket`
          : "Online prices, per passenger, per flight."}
      </span>
    </label>
  );
}
