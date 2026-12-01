"use client";

import { useId } from "react";
import { MoneyInput } from "@/components/MoneyInput";
import { SubmitButton } from "@/components/SubmitButton";
import { FieldError } from "@/components/forms/FieldError";
import { useStickyAction } from "@/components/forms/useStickyAction";
import { Badge } from "@/components/ui/Badge";
import { buttonClasses } from "@/components/ui/Button";
import { controlPadding, controlShell } from "@/components/ui/Input";
import { cn } from "@/components/ui/cn";
import {
  deleteExtraBaggageOptionAction,
  saveExtraBaggageOptionAction,
} from "@/lib/actions/extraBaggageOptions";
import {
  EXTRA_BAGGAGE_KG_MAX,
  EXTRA_BAGGAGE_LABEL_MAX,
  maxSavingPercent,
  optionSavingCents,
  type ExtraBaggageOptionRow,
} from "@/lib/booking/extraBaggage";
import { formatAud } from "@/lib/pricing";

const inputClass = cn(controlShell, controlPadding);

/**
 * Settings tab: extra baggage passengers can buy online, at checkout or later
 * from Manage booking. Price is per passenger, per flight.
 */
export function ExtraBaggageOptionsAdmin({
  options,
}: {
  options: ExtraBaggageOptionRow[];
}) {
  const live = options.filter((o) => o.active && o.priceCents > 0);
  return (
    <section
      aria-labelledby="extra-baggage-heading"
      className="rounded-card border border-line bg-surface p-5 shadow-ui-sm"
    >
      <h3 id="extra-baggage-heading" className="text-sm font-semibold text-foreground">
        Extra baggage for sale online
      </h3>
      <p className="mt-1 max-w-2xl text-sm text-muted">
        Passengers choose one option each, at checkout or later from Manage
        booking, and pay by card. The price is per passenger, per flight, so a
        round trip pays it twice. Changing a price only affects new purchases.
        Staff bookings use the same options and prices. Add a regular price to
        show customers how much they save by booking online.
      </p>
      <p className="mt-2 text-sm text-foreground">
        {live.length === 0
          ? "Nothing is on sale yet. Add an option below to switch extra baggage on."
          : `${live.length} option${live.length === 1 ? "" : "s"} on sale${
              maxSavingPercent(live) > 0 ? ` · customers see “Save up to ${maxSavingPercent(live)}% online”` : ""
            }.`}
      </p>

      <ul className="mt-4 space-y-3">
        {options.map((o) => (
          <li key={o.id}>
            <OptionForm option={o} />
          </li>
        ))}
        <li>
          <OptionForm />
        </li>
      </ul>
    </section>
  );
}

function OptionForm({ option }: { option?: ExtraBaggageOptionRow }) {
  const sticky = useStickyAction(saveExtraBaggageOptionAction);
  const err = (k: string) => sticky.fieldErrors[k];
  const base = useId();
  const ids = {
    kg: `${base}-kg`,
    label: `${base}-label`,
    price: `${base}-price`,
    regular: `${base}-regular`,
    sort: `${base}-sort`,
  };
  const isNew = !option;

  return (
    <div
      className={cn(
        "rounded-card border p-4",
        isNew ? "border-dashed border-line bg-background" : "border-line bg-surface",
      )}
    >
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <p className="text-sm font-medium text-foreground">
          {isNew ? "Add an option" : option.label}
        </p>
        {option ? (
          <Badge tone={option.active ? "success" : "neutral"}>
            {option.active ? "On sale" : "Hidden"}
          </Badge>
        ) : null}
        {option ? (
          <span className="text-xs text-muted">
            {formatAud(option.priceCents)} per passenger, per flight
            {optionSavingCents(option) > 0
              ? ` · saves ${formatAud(optionSavingCents(option))} on the regular ${formatAud(option.compareAtPriceCents)}`
              : ""}
          </span>
        ) : null}
      </div>

      <form onSubmit={sticky.onSubmit} className="grid gap-3 sm:grid-cols-[6rem_minmax(0,1fr)_8.5rem_8.5rem_5rem] lg:grid-cols-[6rem_minmax(0,1fr)_8.5rem_8.5rem_5rem_auto] sm:items-end">
        {option ? <input type="hidden" name="id" value={option.id} /> : null}
        <div className="space-y-1">
          <label htmlFor={ids.kg} className="block text-xs font-medium uppercase tracking-[0.08em] text-muted">
            Extra kg
          </label>
          <input
            id={ids.kg}
            name="kg"
            type="number"
            inputMode="numeric"
            min={1}
            max={EXTRA_BAGGAGE_KG_MAX}
            step={1}
            required
            defaultValue={option?.kg ?? ""}
            aria-invalid={err("kg") ? true : undefined}
            className={inputClass}
          />
          <FieldError error={err("kg")} />
        </div>
        <div className="space-y-1">
          <label htmlFor={ids.label} className="block text-xs font-medium uppercase tracking-[0.08em] text-muted">
            Name shown to customers
          </label>
          <input
            id={ids.label}
            name="label"
            maxLength={EXTRA_BAGGAGE_LABEL_MAX}
            defaultValue={option?.label ?? ""}
            placeholder="e.g. Extra 10 kg (blank uses the kg)"
            className={inputClass}
          />
        </div>
        <div className="space-y-1">
          <label htmlFor={ids.price} className="block text-xs font-medium uppercase tracking-[0.08em] text-muted">
            Price per flight (AUD)
          </label>
          <MoneyInput
            id={ids.price}
            name="priceAud"
            required
            defaultValue={option ? (option.priceCents / 100).toFixed(2) : ""}
            aria-invalid={err("priceAud") ? true : undefined}
            className={inputClass}
          />
          <FieldError error={err("priceAud")} />
        </div>
        <div className="space-y-1">
          <label htmlFor={ids.regular} className="block text-xs font-medium uppercase tracking-[0.08em] text-muted">
            Regular price (AUD)
          </label>
          <MoneyInput
            id={ids.regular}
            name="compareAtAud"
            placeholder="Optional"
            defaultValue={option && option.compareAtPriceCents > 0 ? (option.compareAtPriceCents / 100).toFixed(2) : ""}
            aria-invalid={err("compareAtAud") ? true : undefined}
            aria-describedby={`${ids.regular}-hint`}
            className={inputClass}
          />
          <span id={`${ids.regular}-hint`} className="sr-only">
            Optional. When higher than the online price, customers see how much they save.
          </span>
          <FieldError error={err("compareAtAud")} />
        </div>
        <div className="space-y-1">
          <label htmlFor={ids.sort} className="block text-xs font-medium uppercase tracking-[0.08em] text-muted">
            Order
          </label>
          <input
            id={ids.sort}
            name="sortOrder"
            type="number"
            inputMode="numeric"
            min={0}
            max={999}
            defaultValue={option?.sortOrder ?? 0}
            className={inputClass}
          />
        </div>
        <div className="flex flex-wrap items-center gap-3 sm:col-span-full sm:justify-end lg:col-span-1">
          <label className="inline-flex min-h-10 items-center gap-2 text-sm text-foreground">
            <input
              type="checkbox"
              name="active"
              defaultChecked={option?.active ?? true}
              className="size-4 accent-[var(--accent-deep)]"
            />
            On sale
          </label>
          <SubmitButton
            pending={sticky.pending}
            pendingLabel="Saving…"
            className={buttonClasses(isNew ? "primary" : "secondary", "md")}
          >
            {isNew ? "Add option" : "Save"}
          </SubmitButton>
        </div>
        {sticky.formError ? (
          <p role="alert" className="text-sm text-accent-red sm:col-span-full">
            {sticky.formError}
          </p>
        ) : null}
      </form>

      {option ? (
        <form action={deleteExtraBaggageOptionAction} className="mt-2 flex justify-end">
          <input type="hidden" name="id" value={option.id} />
          <SubmitButton
            pendingLabel="Removing…"
            confirmMessage={`Remove "${option.label}"? Passengers who already bought it keep their baggage.`}
            className="text-xs font-medium text-accent-red underline-offset-2 hover:underline"
          >
            Remove option
          </SubmitButton>
        </form>
      ) : null}
    </div>
  );
}
