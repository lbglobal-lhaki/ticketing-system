"use client";

import { SubmitButton } from "@/components/SubmitButton";
import { FieldError, labeledControlClass } from "@/components/forms/FieldError";
import { useStickyAction } from "@/components/forms/useStickyAction";
import { findBookingAction } from "@/lib/actions/manageBooking";

const fieldClass =
  "mt-1.5 w-full rounded-lg border border-line bg-white px-3.5 py-3 text-sm text-foreground outline-none transition focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/35";

export function ManageBookingLookupForm({ initialRef = "" }: { initialRef?: string }) {
  const sticky = useStickyAction(findBookingAction);
  const err = (k: string) => sticky.fieldErrors[k];
  return (
    <form onSubmit={sticky.onSubmit} className="space-y-5" noValidate>
      {sticky.formError ? (
        <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {sticky.formError}
        </p>
      ) : null}
      <label className="block text-sm">
        <span className="font-medium text-foreground">Booking reference</span>
        <input
          name="bookingRef"
          required
          defaultValue={initialRef}
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          data-field-key="bookingRef"
          aria-invalid={err("bookingRef") ? true : undefined}
          className={labeledControlClass(`${fieldClass} uppercase tracking-wider`, err("bookingRef"))}
          placeholder="e.g. LB8941"
        />
        <span className="mt-1 block text-xs text-muted">
          Printed on your travel document and confirmation email.
        </span>
        <FieldError error={err("bookingRef")} />
      </label>
      <label className="block text-sm">
        <span className="font-medium text-foreground">Email used to book</span>
        <input
          name="email"
          type="email"
          required
          autoComplete="email"
          data-field-key="email"
          aria-invalid={err("email") ? true : undefined}
          className={labeledControlClass(fieldClass, err("email"))}
          placeholder="you@example.com"
        />
        <FieldError error={err("email")} />
      </label>
      <SubmitButton
        pending={sticky.pending}
        pendingLabel="Finding your booking…"
        className="btn-cta min-h-12 w-full px-8 text-sm disabled:cursor-not-allowed disabled:opacity-70 sm:w-auto"
      >
        Find my booking
      </SubmitButton>
    </form>
  );
}
