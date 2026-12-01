"use client";

import { useId, useState } from "react";
import { TravelDocUpload, type UploadedDoc } from "@/components/TravelDocUpload";
import { DateTimePicker } from "@/components/ui/DateTimePicker";
import { toLocalYmd } from "@/lib/datetime";
import {
  PASSPORT_MIN_VALIDITY_MONTHS,
  VISA_EXEMPT_OTHER,
  VISA_EXEMPT_REASONS,
  VISA_REASON_MAX,
  addMonthsYmd,
  formatYmd,
  passportExpiryCheck,
  passportMinExpiry,
} from "@/lib/travelDocs/rules";

export type PassengerDocsState = {
  passport: UploadedDoc | null;
  visa: UploadedDoc | null;
};

export type VisaExemptDraft = {
  noVisa: boolean;
  choice: string;
  other: string;
};

/** Split a stored reason back into the form's choice + "other" text. */
export function visaDraftFromReason(reason: string | undefined | null): VisaExemptDraft {
  const r = String(reason ?? "").trim();
  if (!r) return { noVisa: false, choice: "", other: "" };
  if (r.startsWith("Other: ")) return { noVisa: true, choice: VISA_EXEMPT_OTHER, other: r.slice(7) };
  return { noVisa: true, choice: r, other: "" };
}

/**
 * "Passport and visa" for one passenger: passport copy and expiry date, visa
 * grant copy, or "No visa needed" with a reason. Used on online checkout and the staff
 * walk-in form; field names are passed in so each form posts its own shape.
 */
export function PassengerDocsFields({
  who,
  uploadFields,
  deleteQuery,
  docs,
  onDocs,
  visa,
  onVisa,
  expiry,
  onExpiry,
  travelYmd,
  names,
  errors,
  fieldKeys,
  heading = true,
}: {
  /** e.g. "Pema Dorji" or "passenger 2" — used in labels. */
  who: string;
  uploadFields: Record<string, string>;
  deleteQuery?: string;
  docs: PassengerDocsState;
  onDocs: (next: PassengerDocsState) => void;
  visa: VisaExemptDraft;
  onVisa: (next: VisaExemptDraft) => void;
  /** Passport expiry as YYYY-MM-DD ("" until chosen). */
  expiry: string;
  onExpiry: (next: string) => void;
  /** Outbound travel date (YYYY-MM-DD) when known, for the 6-month check. */
  travelYmd?: string;
  names: { noVisa: string; reason: string; other: string; expiry: string };
  errors: { passport?: string; visa?: string; reason?: string; expiry?: string };
  /** Same keys the server uses for these errors, so the form can scroll to them. */
  fieldKeys: { passport: string; visa: string; reason: string };
  heading?: boolean;
}) {
  const id = useId();
  // Only bounds the calendar (an expired passport can't be picked); the
  // 6-month rule itself is checked against the travel date below and on the server.
  const [todayYmd] = useState(() => toLocalYmd(new Date()));
  const minExpiry = travelYmd ? passportMinExpiry(travelYmd) : "";
  // Live feedback for the date shown; the server's message otherwise.
  const expiryError =
    expiry && travelYmd ? passportExpiryCheck(expiry, travelYmd, who).error ?? undefined : errors.expiry;
  return (
    <div>
      {heading ? (
        <>
          <h2 className="font-[family-name:var(--font-syne)] text-lg font-bold text-accent-deep">
            Passport and visa
          </h2>
          <p className="mt-1 text-sm text-muted">
            Required by Australian Border Force for every passenger, including children and
            infants. Upload a clear photo or scan of the passport photo page and of the visa
            grant. Copies are kept securely and only our ticketing staff can see them.
          </p>
        </>
      ) : null}

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <div className="space-y-4">
          <TravelDocUpload
            label="Passport"
            kind="passport"
            fields={uploadFields}
            deleteQuery={deleteQuery}
            value={docs.passport}
            onChange={(doc) => onDocs({ ...docs, passport: doc })}
            error={errors.passport}
            fieldKey={fieldKeys.passport}
            hint={`Photo page of ${who}'s passport`}
          />
          <DateTimePicker
            name={names.expiry}
            label="Passport expiry date"
            required
            showTime={false}
            value={expiry}
            onChange={onExpiry}
            min={todayYmd}
            max={addMonthsYmd(travelYmd || todayYmd, 15 * 12)}
            error={expiryError}
            placeholder="Select expiry date"
            helper={
              expiryError
                ? undefined
                : minExpiry
                  ? `Must be valid until at least ${formatYmd(minExpiry)} — ${PASSPORT_MIN_VALIDITY_MONTHS} months after travel.`
                  : `Must be valid for at least ${PASSPORT_MIN_VALIDITY_MONTHS} months after the travel date.`
            }
          />
        </div>
        {visa.noVisa ? (
          <div className="rounded-xl border border-line bg-background/60 p-4 text-sm" data-field-key={fieldKeys.reason}>
            <p className="font-medium text-foreground">No visa copy needed</p>
            <label className="mt-3 block">
              <span className="text-foreground">
                Why?<span className="text-accent-red"> *</span>
              </span>
              <select
                name={names.reason}
                value={visa.choice}
                onChange={(e) => onVisa({ ...visa, choice: e.target.value })}
                aria-invalid={errors.reason ? true : undefined}
                aria-describedby={errors.reason ? `${id}-reason-err` : undefined}
                className="mt-1.5 w-full rounded-lg border border-line bg-white px-3 py-2.5 text-sm outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/35"
              >
                <option value="">Choose a reason</option>
                {VISA_EXEMPT_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
                <option value={VISA_EXEMPT_OTHER}>Other reason</option>
              </select>
            </label>
            {visa.choice === VISA_EXEMPT_OTHER ? (
              <label className="mt-3 block">
                <span className="text-foreground">Tell us why</span>
                <input
                  name={names.other}
                  value={visa.other}
                  maxLength={VISA_REASON_MAX}
                  onChange={(e) => onVisa({ ...visa, other: e.target.value })}
                  className="mt-1.5 w-full rounded-lg border border-line bg-white px-3 py-2.5 text-sm outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/35"
                />
              </label>
            ) : null}
            {errors.reason ? (
              <p id={`${id}-reason-err`} role="alert" className="mt-1.5 text-sm font-medium text-red-700">
                {errors.reason}
              </p>
            ) : null}
          </div>
        ) : (
          <TravelDocUpload
            label="Visa grant"
            kind="visa"
            fields={uploadFields}
            deleteQuery={deleteQuery}
            value={docs.visa}
            onChange={(doc) => onDocs({ ...docs, visa: doc })}
            error={errors.visa}
            fieldKey={fieldKeys.visa}
            hint="The visa grant letter or e-visa for this trip"
          />
        )}
      </div>

      <label className="mt-3 inline-flex items-start gap-2.5 text-sm text-foreground">
        <input
          type="checkbox"
          name={names.noVisa}
          checked={visa.noVisa}
          onChange={(e) => onVisa({ ...visa, noVisa: e.target.checked })}
          className="mt-0.5 size-4 accent-[var(--accent)]"
        />
        <span>
          No visa needed for {who}
          <span className="block text-xs text-muted">
            For example a citizen or permanent resident of the destination country.
          </span>
        </span>
      </label>
    </div>
  );
}
