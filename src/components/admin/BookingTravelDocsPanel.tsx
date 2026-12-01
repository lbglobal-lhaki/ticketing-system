"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { TravelDocUpload, type UploadedDoc } from "@/components/TravelDocUpload";
import { Badge } from "@/components/ui/Badge";
import { DateTimePicker } from "@/components/ui/DateTimePicker";
import { setPassportExpiryAction } from "@/lib/actions/travelDocs";
import { toLocalYmd } from "@/lib/datetime";
import { passengerTypeLabel } from "@/lib/booking/passengers";
import {
  PASSPORT_MIN_VALIDITY_MONTHS,
  addMonthsYmd,
  formatYmd,
  passportExpiryCheck,
  passportMinExpiry,
  type TravelDocKind,
} from "@/lib/travelDocs/rules";

export type PassengerTravelDoc = UploadedDoc & {
  /** Name the copy was uploaded under (warns if the passenger was renamed). */
  passengerName: string;
};

export type PassengerDocsRow = {
  id: string;
  fullName: string;
  passengerType: string;
  visaNotRequiredReason: string;
  /** YYYY-MM-DD, or "" on bookings made before it was required. */
  passportExpiry: string;
  documents: PassengerTravelDoc[];
};

/** Is anything Border Force needs missing for this passenger? */
export function passengerDocsMissing(
  p: Pick<PassengerDocsRow, "documents" | "visaNotRequiredReason" | "passportExpiry">,
) {
  const has = (kind: TravelDocKind) => p.documents.some((d) => d.kind === kind);
  return !has("passport") || !p.passportExpiry || (!p.visaNotRequiredReason && !has("visa"));
}

/** Record or correct one passenger's passport expiry; saves on its own. */
function PassportExpiryEditor({ passenger, travelYmd }: { passenger: PassengerDocsRow; travelYmd?: string }) {
  const router = useRouter();
  const [value, setValue] = useState(passenger.passportExpiry);
  const [serverError, setServerError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();
  const [todayYmd] = useState(() => toLocalYmd(new Date()));
  const changed = value !== passenger.passportExpiry;
  const liveError = value && travelYmd ? passportExpiryCheck(value, travelYmd, passenger.fullName).error : null;
  const error = liveError ?? serverError ?? (!value ? "Passport expiry not recorded" : null);
  const min = travelYmd ? passportMinExpiry(travelYmd) : "";

  const save = () => {
    setServerError(null);
    setSaved(false);
    startTransition(async () => {
      const result = await setPassportExpiryAction(passenger.id, value);
      if (!result.ok) {
        setServerError(result.error ?? "Could not save the passport expiry");
        return;
      }
      setSaved(true);
      router.refresh();
    });
  };

  return (
    <div className="mt-3 flex flex-wrap items-end gap-3">
      <DateTimePicker
        name={`docPanelPassportExpiry_${passenger.id}`}
        label="Passport expiry date"
        showTime={false}
        value={value}
        onChange={(next) => {
          setValue(next);
          setServerError(null);
          setSaved(false);
        }}
        max={addMonthsYmd(travelYmd || todayYmd, 15 * 12)}
        error={error ?? undefined}
        helper={
          error
            ? undefined
            : saved
              ? "Saved."
              : min
                ? `Must be valid until at least ${formatYmd(min)} (${PASSPORT_MIN_VALIDITY_MONTHS} months after travel).`
                : undefined
        }
        placeholder="Select expiry date"
        wrapperClassName="min-w-[14rem] flex-1"
      />
      {changed && value ? (
        <button
          type="button"
          onClick={save}
          disabled={pending || Boolean(liveError)}
          className="rounded-full border border-accent bg-accent px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
        >
          {pending ? "Saving…" : "Save expiry"}
        </button>
      ) : null}
    </div>
  );
}

/**
 * Staff view of a booking's passport and visa copies: open (each view is
 * logged), replace, add a missing one, or delete. Changes apply immediately;
 * they are not part of "Save booking".
 */
export function BookingTravelDocsPanel({
  passengers,
  travelYmd,
}: {
  passengers: PassengerDocsRow[];
  /** Outbound travel date (YYYY-MM-DD) for the 6-month passport rule. */
  travelYmd?: string;
}) {
  const router = useRouter();
  const missing = passengers.filter(passengerDocsMissing).length;
  const [open, setOpen] = useState(missing > 0);

  return (
    <section className="space-y-3 border border-line bg-white/50 p-4" aria-labelledby="booking-docs-heading">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full flex-wrap items-center justify-between gap-2 text-left"
      >
        <span id="booking-docs-heading" className="text-xs font-semibold uppercase tracking-[0.14em] text-muted">
          Passport and visa copies
        </span>
        <span className="flex items-center gap-2">
          {missing > 0 ? (
            <Badge tone="danger">{missing} passenger{missing === 1 ? "" : "s"} missing documents</Badge>
          ) : (
            <Badge tone="success">All on file</Badge>
          )}
          <span aria-hidden className="text-muted">{open ? "▴" : "▾"}</span>
        </span>
      </button>

      {open ? (
        <>
          <p className="text-sm text-muted">
            Required by Australian Border Force. Opening a copy is recorded in the audit log.
            Changes here save straight away. Passengers added in this edit can have documents
            added after you save the booking.
          </p>
          <ul className="space-y-4">
            {passengers.map((p) => {
              const passport = p.documents.find((d) => d.kind === "passport") ?? null;
              const visa = p.documents.find((d) => d.kind === "visa") ?? null;
              const renamed = p.documents.filter(
                (d) => d.passengerName && d.passengerName.trim().toLowerCase() !== p.fullName.trim().toLowerCase(),
              );
              return (
                <li key={p.id} className="border-t border-line pt-3 first:border-t-0 first:pt-0">
                  <p className="text-sm font-semibold text-foreground">
                    {p.fullName}{" "}
                    <span className="font-normal text-muted">· {passengerTypeLabel(p.passengerType)}</span>
                  </p>
                  {renamed.length > 0 ? (
                    <p role="alert" className="mt-1 text-xs font-medium text-accent-red">
                      Check these copies: they were uploaded for {renamed.map((d) => d.passengerName).join(", ")}.
                    </p>
                  ) : null}
                  <div className="mt-2 grid gap-3 sm:grid-cols-2">
                    <TravelDocUpload
                      label="Passport"
                      kind="passport"
                      fields={{ scope: "passenger", passengerId: p.id }}
                      value={passport}
                      viewHref={passport ? `/api/travel-documents/${passport.id}` : undefined}
                      onChange={() => router.refresh()}
                      fieldKey={`doc-passport-${p.id}`}
                    />
                    {p.visaNotRequiredReason && !visa ? (
                      <div className="rounded-xl border border-line bg-background/60 p-3 text-sm">
                        <p className="font-medium text-foreground">No visa needed</p>
                        <p className="mt-0.5 text-muted">{p.visaNotRequiredReason}</p>
                      </div>
                    ) : (
                      <TravelDocUpload
                        label="Visa grant"
                        kind="visa"
                        fields={{ scope: "passenger", passengerId: p.id }}
                        value={visa}
                        viewHref={visa ? `/api/travel-documents/${visa.id}` : undefined}
                        onChange={() => router.refresh()}
                        fieldKey={`doc-visa-${p.id}`}
                      />
                    )}
                  </div>
                  <PassportExpiryEditor key={p.passportExpiry} passenger={p} travelYmd={travelYmd} />
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
    </section>
  );
}
