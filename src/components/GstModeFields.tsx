"use client";

import { useState, type ReactNode } from "react";
import type { GstMode } from "@/lib/pricing/staffGst";

export type { GstMode };

export function resolveGstMode(input: {
  gstRateBps?: number | null;
  gstIncluded?: boolean | null;
}): GstMode {
  if ((input.gstRateBps ?? 0) <= 0) return "none";
  return input.gstIncluded ? "inclusive" : "exclusive";
}

export function gstModeToRates(mode: GstMode): {
  gstRateBps: number;
  gstIncluded: boolean;
} {
  if (mode === "none") return { gstRateBps: 0, gstIncluded: false };
  if (mode === "inclusive") return { gstRateBps: 1000, gstIncluded: true };
  return { gstRateBps: 1000, gstIncluded: false };
}

const btnClass = (active: boolean) =>
  `flex-1 cursor-pointer border px-3 py-2 text-center text-xs font-semibold uppercase tracking-[0.08em] transition ${
    active
      ? "border-accent-deep bg-accent-deep text-white"
      : "border-line bg-white text-muted hover:border-accent hover:text-foreground"
  }`;

export function GstModeFields({
  name = "gstMode",
  defaultMode = "none",
  value,
  onChange,
  note,
  className = "",
}: {
  name?: string;
  defaultMode?: GstMode;
  /** Controlled mode (walk-in form follows the automatic GST rule). */
  value?: GstMode;
  onChange?: (mode: GstMode) => void;
  /** Replaces the default explanation under the options. */
  note?: ReactNode;
  className?: string;
}) {
  const [own, setOwn] = useState<GstMode>(defaultMode);
  const mode = value ?? own;
  const setMode = (next: GstMode) => {
    if (value === undefined) setOwn(next);
    onChange?.(next);
  };

  return (
    <fieldset className={`space-y-2 ${className}`.trim()}>
      <legend className="text-xs uppercase tracking-[0.12em] text-muted">
        GST (10%)
      </legend>
      <div className="flex flex-wrap gap-2">
        {(
          [
            ["none", "None"],
            ["exclusive", "Exclusive"],
            ["inclusive", "Inclusive"],
          ] as const
        ).map(([value, label]) => (
          <label key={value} className={btnClass(mode === value)}>
            <input
              type="radio"
              name={name}
              value={value}
              checked={mode === value}
              onChange={() => setMode(value)}
              className="sr-only"
            />
            {label}
          </label>
        ))}
      </div>
      <p className="text-xs text-muted">
        {note ?? (mode === "exclusive"
          ? "Exclusive: 10% GST is added on top of the fare (and service charge if any)."
          : mode === "inclusive"
            ? "Inclusive: amounts already include GST; the GST portion is shown but not added again."
            : "None: no GST on this booking / invoice.")}
      </p>
    </fieldset>
  );
}
