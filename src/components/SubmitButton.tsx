"use client";

import type { ButtonHTMLAttributes, ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { Spinner } from "@/components/Spinner";
import { useBusyWhile } from "@/components/loading/busyStore";

type SubmitButtonProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "type" | "children"
> & {
  children: ReactNode;
  /** Shown next to the spinner while submitting; defaults to the normal label. */
  pendingLabel?: ReactNode;
  /**
   * Override `useFormStatus`. Pass this when the form uses `onSubmit` +
   * `useActionState` (sticky forms) instead of `action={...}`.
   */
  pending?: boolean;
  /** Asks the user to confirm first; cancelling stops the submit. */
  confirmMessage?: string;
  /** Message on the page-wide loading overlay. Defaults to a text `pendingLabel`. */
  busyLabel?: string;
  /** Set false for instant actions that shouldn't cover the page. */
  overlay?: boolean;
};

/**
 * Drop-in replacement for `<button type="submit">` inside a `<form action={...}>`.
 * Must be rendered as a descendant of that `<form>` — `useFormStatus` reads its
 * pending state from the nearest parent form.
 *
 * Disables itself and shows a spinner the instant the form starts submitting,
 * so a double-click (or a slow network round trip) can't fire the same server
 * action twice — e.g. sending an invoice email, marking a booking paid, or
 * creating a walk-in booking more than once.
 */
export function SubmitButton({
  children,
  pendingLabel,
  pending: pendingOverride,
  confirmMessage,
  busyLabel,
  overlay = true,
  disabled,
  className,
  onClick,
  ...rest
}: SubmitButtonProps) {
  const status = useFormStatus();
  const pending = pendingOverride ?? status.pending;
  useBusyWhile(
    overlay && pending,
    busyLabel ?? (typeof pendingLabel === "string" ? pendingLabel : undefined),
  );
  return (
    <button
      type="submit"
      disabled={disabled || pending}
      aria-busy={pending}
      className={className}
      onClick={(e) => {
        if (confirmMessage && !confirm(confirmMessage)) {
          e.preventDefault();
          return;
        }
        onClick?.(e);
      }}
      {...rest}
    >
      {pending ? (
        <span className="inline-flex items-center justify-center gap-1.5">
          <Spinner className="size-3.5" />
          {pendingLabel ?? children}
        </span>
      ) : (
        children
      )}
    </button>
  );
}
