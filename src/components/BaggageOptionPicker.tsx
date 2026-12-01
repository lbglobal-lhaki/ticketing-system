"use client";

import { useId } from "react";
import { cn } from "@/components/ui/cn";
import {
  maxSavingPercent,
  optionDisplayName,
  optionSavingCents,
  type ExtraBaggageOptionRow,
} from "@/lib/booking/extraBaggage";

/** "AUD $190" — the client's price list format. */
function aud(cents: number) {
  const n = cents / 100;
  return `AUD $${n.toLocaleString("en-AU", { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
}

function SuitcaseIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className="size-5 shrink-0 text-muted" fill="none" stroke="currentColor" strokeWidth="1.6">
      <rect x="3.5" y="7" width="17" height="12.5" rx="2" />
      <path d="M9 7V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V7M3.5 12.5h17M12 11.5v2" strokeLinecap="round" />
    </svg>
  );
}

/**
 * Extra baggage choice as a radio list: "No additional baggage" first, then
 * each option with its online price and saving against the regular price.
 * Native radios, so it works with the keyboard and screen readers and posts
 * the chosen option id under `name` like the old select did.
 */
export function BaggageOptionPicker({
  name,
  value,
  onChange,
  options,
  flights,
  legend,
  disabled,
}: {
  name: string;
  value: string;
  onChange: (optionId: string) => void;
  options: ExtraBaggageOptionRow[];
  /** 2 on a round trip: prices are per flight. */
  flights: number;
  legend: string;
  disabled?: boolean;
}) {
  const id = useId();
  const savePct = maxSavingPercent(options);
  const rows = [{ id: "", kg: 0, label: "No additional baggage", priceCents: 0, compareAtPriceCents: 0 }, ...options];

  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="sr-only">{legend}</legend>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {savePct > 0 ? (
          <span className="inline-flex items-center rounded-full bg-[color:var(--success)]/12 px-3 py-1 text-xs font-semibold [color:var(--success)]">
            Save up to {savePct}% online
          </span>
        ) : null}
        <span className="text-xs text-muted">
          Per passenger, per flight{flights > 1 ? " — a return trip is charged for both flights" : ""}.
        </span>
      </div>
      <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-white">
        {rows.map((o) => {
          const checked = (value || "") === o.id;
          const saving = optionSavingCents(o);
          const inputId = `${id}-${o.id || "none"}`;
          return (
            <li key={o.id || "none"}>
              <label
                htmlFor={inputId}
                className={cn(
                  "flex cursor-pointer items-center gap-3 px-4 py-3 transition",
                  checked ? "bg-accent/6" : "hover:bg-background",
                  disabled && "cursor-not-allowed opacity-60",
                )}
              >
                <input
                  id={inputId}
                  type="radio"
                  name={name}
                  value={o.id}
                  checked={checked}
                  onChange={() => onChange(o.id)}
                  className="size-5 shrink-0 accent-[var(--accent-deep)]"
                />
                <SuitcaseIcon />
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold text-foreground">
                    {o.id ? optionDisplayName(o) : o.label}
                  </span>
                  {saving > 0 ? (
                    <span className="block text-sm text-muted">Save {aud(saving)}</span>
                  ) : null}
                </span>
                <span className="shrink-0 text-right">
                  <span className="block font-semibold tabular-nums text-foreground">{aud(o.priceCents)}</span>
                  {o.id && flights > 1 ? (
                    <span className="block text-xs tabular-nums text-muted">
                      {aud(o.priceCents * flights)} for {flights} flights
                    </span>
                  ) : null}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}
