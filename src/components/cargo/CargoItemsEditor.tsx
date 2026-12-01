"use client";

import { useId, useRef } from "react";
import { MoneyInput } from "@/components/MoneyInput";
import { FieldError, labeledControlClass } from "@/components/forms/FieldError";
import {
  CARGO_DESCRIPTION_REQUIRED_MESSAGE,
} from "@/lib/cargo/bookingForm";
import {
  CARGO_ITEMS_MAX,
  CARGO_ITEM_DESCRIPTION_MAX,
} from "@/lib/cargo/declaration";

export type CargoItemDraft = { key: number; description: string; quantity: string; valueAud: string };

export function newCargoItem(key: number): CargoItemDraft {
  return { key, description: "", quantity: "", valueAud: "" };
}

const cell =
  "w-full rounded-lg border border-line bg-white px-3 py-2.5 text-sm text-foreground outline-none transition focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/35";

/** Total declared value of the rows as typed (for the live total). */
export function itemsTotalAud(items: CargoItemDraft[]) {
  return items.reduce((sum, i) => {
    const n = Number(i.valueAud);
    return sum + (Number.isFinite(n) && n > 0 ? n : 0);
  }, 0);
}

/**
 * Itemised goods for customs: one row per item with quantity and declared
 * value, "Add item" for more. Posts parallel lists itemDescription /
 * itemQuantity / itemValueAud; errors come back as `items.<row>.<field>`.
 */
export function CargoItemsEditor({
  items,
  onChange,
  fieldErrors,
}: {
  items: CargoItemDraft[];
  onChange: (next: CargoItemDraft[]) => void;
  fieldErrors: Record<string, string>;
}) {
  const id = useId();
  const nextKey = useRef(items.reduce((m, i) => Math.max(m, i.key), 0) + 1);
  const listError = fieldErrors.items;

  function update(index: number, patch: Partial<CargoItemDraft>) {
    onChange(items.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  }
  function add() {
    if (items.length >= CARGO_ITEMS_MAX) return;
    const key = nextKey.current++;
    onChange([...items, newCargoItem(key)]);
    // Put the cursor in the new row's description.
    requestAnimationFrame(() => document.getElementById(`${id}-desc-${key}`)?.focus());
  }
  function remove(index: number) {
    onChange(items.filter((_, i) => i !== index));
  }

  const total = itemsTotalAud(items);

  return (
    <div className="sm:col-span-2" data-field-key="items">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-medium text-foreground">
          Items in this shipment<span className="text-accent-red"> *</span>
        </p>
        <p className="text-xs text-muted">List each item separately, e.g. Item: Jacket · Quantity: 4 · Value: A$300</p>
      </div>

      {/* Column headings for wider screens; rows stack on phones. */}
      <div className="mt-3 hidden grid-cols-[2rem_minmax(0,1fr)_6.5rem_9rem_2.5rem] gap-2 px-1 text-xs font-semibold uppercase tracking-[0.08em] text-muted sm:grid" aria-hidden>
        <span>No</span>
        <span>Description of goods</span>
        <span>Qty</span>
        <span>Declared value (AUD)</span>
        <span />
      </div>

      <ol className="mt-2 space-y-3 sm:space-y-2">
        {items.map((item, i) => {
          const err = (f: string) => fieldErrors[`items.${i}.${f}`];
          return (
            <li
              key={item.key}
              className="grid gap-2 rounded-xl border border-line bg-background/50 p-3 sm:grid-cols-[2rem_minmax(0,1fr)_6.5rem_9rem_2.5rem] sm:items-start sm:border-0 sm:bg-transparent sm:p-1"
            >
              <span className="pt-2.5 text-sm font-semibold text-muted" aria-hidden>
                {i + 1}
              </span>
              <label className="block text-sm">
                <span className="sm:sr-only">Item {i + 1} description</span>
                <input
                  id={`${id}-desc-${item.key}`}
                  name="itemDescription"
                  value={item.description}
                  onChange={(e) => update(i, { description: e.target.value })}
                  maxLength={CARGO_ITEM_DESCRIPTION_MAX}
                  placeholder={i === 0 ? "e.g. Jacket" : "Item description"}
                  required
                  data-field-key={`items.${i}.description`}
                  aria-invalid={err("description") ? true : undefined}
                  onInvalid={(e) => e.currentTarget.setCustomValidity(CARGO_DESCRIPTION_REQUIRED_MESSAGE)}
                  onInput={(e) => e.currentTarget.setCustomValidity("")}
                  className={labeledControlClass(cell, err("description"))}
                />
                <FieldError error={err("description")} />
              </label>
              <label className="block text-sm">
                <span className="sm:sr-only">Item {i + 1} quantity</span>
                <input
                  name="itemQuantity"
                  type="number"
                  inputMode="numeric"
                  min={1}
                  step={1}
                  value={item.quantity}
                  onChange={(e) => update(i, { quantity: e.target.value })}
                  placeholder="4"
                  required
                  data-field-key={`items.${i}.quantity`}
                  aria-invalid={err("quantity") ? true : undefined}
                  className={labeledControlClass(cell, err("quantity"))}
                />
                <FieldError error={err("quantity")} />
              </label>
              <label className="block text-sm">
                <span className="sm:sr-only">Item {i + 1} declared value in AUD</span>
                <MoneyInput
                  name="itemValueAud"
                  value={item.valueAud}
                  onChange={(e) => update(i, { valueAud: e.target.value })}
                  placeholder="0.00"
                  required
                  data-field-key={`items.${i}.valueAud`}
                  aria-invalid={err("valueAud") ? true : undefined}
                  className={labeledControlClass(cell, err("valueAud"))}
                />
                <FieldError error={err("valueAud")} />
              </label>
              <div className="flex justify-end sm:justify-center sm:pt-1">
                <button
                  type="button"
                  onClick={() => remove(i)}
                  disabled={items.length === 1}
                  aria-label={`Remove item ${i + 1}${item.description ? ` (${item.description})` : ""}`}
                  title={items.length === 1 ? "At least one item is required" : "Remove this item"}
                  className="inline-flex size-10 items-center justify-center rounded-lg text-lg text-muted transition hover:bg-red-50 hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  ×
                </button>
              </div>
            </li>
          );
        })}
      </ol>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={add}
          disabled={items.length >= CARGO_ITEMS_MAX}
          className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-accent/45 px-4 text-sm font-semibold text-accent transition hover:border-accent hover:bg-accent/5 disabled:opacity-50"
        >
          + Add item
        </button>
        <p className="text-sm text-foreground" aria-live="polite">
          {items.length} item{items.length === 1 ? "" : "s"} · Total declared value{" "}
          <span className="font-semibold tabular-nums">
            A${total.toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </span>
        </p>
      </div>
      <FieldError error={listError} />
    </div>
  );
}
