import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  maxSavingPercent,
  optionDisplayName,
  optionSavingCents,
  pickFromOption,
  type ExtraBaggageOptionRow,
} from "@/lib/booking/extraBaggage";

/** The client's list (screenshot, 29 Nov 2026): kg → online price, saving. */
const CLIENT_LIST: Array<[kg: number, priceAud: number, saveAud: number]> = [
  [5, 100, 25],
  [10, 190, 60],
  [15, 285, 90],
  [20, 360, 140],
  [25, 450, 175],
  [30, 540, 210],
  [40, 680, 320],
  [50, 850, 400],
];

/** Rows exactly as the migration inserts them. */
function migrationRows(): ExtraBaggageOptionRow[] {
  const sql = readFileSync(
    path.join(process.cwd(), "prisma/migrations/20261129000000_baggage_regular_price/migration.sql"),
    "utf8",
  );
  const rows = [...sql.matchAll(/\('(\w+)', '([^']+)',\s*(\d+),\s*(\d+),\s*(\d+),\s*(\d+)\)/g)];
  return rows.map((m) => ({
    id: m[1]!,
    label: m[2]!,
    kg: Number(m[3]),
    priceCents: Number(m[4]),
    compareAtPriceCents: Number(m[5]),
    sortOrder: Number(m[6]),
    active: true,
  }));
}

test("the migration loads the client's list exactly: price and 'Save AUD' for every option", () => {
  const rows = migrationRows();
  assert.equal(rows.length, CLIENT_LIST.length);
  for (const [kg, priceAud, saveAud] of CLIENT_LIST) {
    const row = rows.find((r) => r.kg === kg);
    assert.ok(row, `${kg} kg option missing`);
    assert.equal(row.priceCents, priceAud * 100, `${kg} kg price`);
    assert.equal(optionSavingCents(row), saveAud * 100, `${kg} kg saving`);
    assert.equal(optionDisplayName(row), `Extra ${kg} kg`);
  }
  assert.deepEqual(rows.map((r) => r.kg), [5, 10, 15, 20, 25, 30, 40, 50], "listed smallest first");
});

test("'Save up to 32% online' comes from the best option", () => {
  assert.equal(maxSavingPercent(migrationRows()), 32);
  assert.equal(maxSavingPercent([]), 0);
  assert.equal(maxSavingPercent([{ priceCents: 10_000, compareAtPriceCents: 0 }]), 0, "no regular price, no badge");
});

test("no 'Save' when the regular price is missing or not higher", () => {
  assert.equal(optionSavingCents({ priceCents: 19_000, compareAtPriceCents: 0 }), 0);
  assert.equal(optionSavingCents({ priceCents: 19_000, compareAtPriceCents: 15_000 }), 0);
});

test("display name falls back to the kg when an admin leaves the label blank", () => {
  assert.equal(optionDisplayName({ label: "  ", kg: 12 }), "Extra 12 kg");
  assert.equal(optionDisplayName({ label: "Sports bag", kg: 23 }), "Sports bag");
});

test("staff and online picks are re-priced from the live options, never trusted from the form", () => {
  const rows = migrationRows();
  assert.equal(pickFromOption("bagopt_2026_10kg", rows).extraBaggageUnitCents, 19_000);
  assert.equal(pickFromOption("forged-id", rows).extraBaggageKg, 0);
  const hidden = rows.map((r) => (r.kg === 10 ? { ...r, active: false } : r));
  assert.equal(pickFromOption("bagopt_2026_10kg", hidden).extraBaggageKg, 0, "a hidden option can't be bought");
});
