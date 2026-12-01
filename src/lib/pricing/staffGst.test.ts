import test from "node:test";
import assert from "node:assert/strict";
import { calculateCardServiceFee } from "@/lib/payments/fees";
import { invoiceGstLine } from "@/lib/pricing/invoiceTotals";
import {
  computeStaffBookingTotals,
  describeGst,
  staffGstInEffect,
  staffGstRule,
  staffGstStartsAt,
} from "@/lib/pricing/staffGst";

test("the rule starts at midnight on 1 Jan 2027 in Perth, by booking time", () => {
  delete process.env.STAFF_GST_STARTS_AT;
  assert.equal(staffGstInEffect(new Date("2026-12-31T23:59:59+08:00")), false, "31 Dec 11:59:59 pm Perth");
  assert.equal(staffGstInEffect(new Date("2027-01-01T00:00:00+08:00")), true, "1 Jan midnight Perth");
  assert.equal(staffGstInEffect(new Date("2026-11-29T12:00:00+08:00")), false, "today, before the start");
});

test("the start can be moved by STAFF_GST_STARTS_AT; junk keeps 1 Jan 2027", () => {
  process.env.STAFF_GST_STARTS_AT = "2026-11-01T00:00:00+08:00";
  assert.equal(staffGstInEffect(new Date("2026-11-29T12:00:00+08:00")), true);
  process.env.STAFF_GST_STARTS_AT = "not a date";
  assert.equal(staffGstStartsAt().toISOString(), "2026-12-31T16:00:00.000Z");
  delete process.env.STAFF_GST_STARTS_AT;
});

test("which fares get GST matches online checkout exactly", () => {
  const rule = (fareName: string, usingCustomPrice = false, inEffect = true) =>
    staffGstRule({ inEffect, usingCustomPrice, fareName }).mode;
  assert.equal(rule("Standard"), "exclusive");
  assert.equal(rule("Final Release"), "exclusive");
  // Online only exempts fares named "Saver" (lib/payments/fees.ts).
  assert.equal(rule("Saver"), "none");
  assert.equal(rule("Early Bird"), "exclusive");
  assert.equal(rule("Saver", true), "exclusive", "a custom price typed by staff always gets GST");
  assert.equal(rule("Standard", false, false), "none", "before 1 Jan 2027 GST stays optional");
  assert.match(staffGstRule({ inEffect: false, usingCustomPrice: false, fareName: "Standard" }).reason, /1 January 2027/);
});

test("cash / bank: 10% is added on top of fare + extra bags", () => {
  const t = computeStaffBookingTotals({ fareCents: 100_000, baggageCents: 12_000, paymentMethod: "cash", gstMode: "exclusive" });
  assert.deepEqual([t.serviceFeeCents, t.gstCents, t.totalCents], [0, 11_200, 123_200]);
  assert.deepEqual([t.gstRateBps, t.gstIncluded], [1000, false]);
  const bank = computeStaffBookingTotals({ fareCents: 100_000, baggageCents: 0, paymentMethod: "bank_transfer", gstMode: "exclusive" });
  assert.equal(bank.totalCents, 110_000);
});

test("card: GST covers the 2.2% service charge too — the same total as online", () => {
  const staff = computeStaffBookingTotals({ fareCents: 100_000, baggageCents: 12_000, paymentMethod: "card", gstMode: "exclusive" });
  const online = calculateCardServiceFee(112_000, { includeGst: true });
  assert.equal(staff.serviceFeeCents, online.serviceFeeCents);
  assert.equal(staff.gstCents, online.gstCents);
  assert.equal(staff.totalCents, online.totalCents);
});

test("no GST, GST-inclusive and a custom GST amount", () => {
  const none = computeStaffBookingTotals({ fareCents: 100_000, baggageCents: 0, paymentMethod: "cash", gstMode: "none" });
  assert.deepEqual([none.gstCents, none.totalCents, none.gstRateBps], [0, 100_000, 0]);
  const inc = computeStaffBookingTotals({ fareCents: 110_000, baggageCents: 0, paymentMethod: "cash", gstMode: "inclusive" });
  assert.deepEqual([inc.gstCents, inc.totalCents], [10_000, 110_000], "GST shown but not added again");
  const custom = computeStaffBookingTotals({ fareCents: 100_000, baggageCents: 0, paymentMethod: "cash", gstMode: "none", customGstCents: 5_000 });
  assert.deepEqual([custom.gstCents, custom.totalCents, custom.gstRateBps, custom.gstOverrideCents], [5_000, 105_000, 1000, 5_000]);
});

test("rounding is to the cent and never negative", () => {
  const t = computeStaffBookingTotals({ fareCents: 33_333, baggageCents: -50, paymentMethod: "cash", gstMode: "exclusive" });
  assert.deepEqual([t.baggageCents, t.gstCents, t.totalCents], [0, 3_333, 36_666]);
});

test("customer-facing GST line wording", () => {
  const base = { airfareCents: 100_000, extraBaggageCents: 12_000 };
  assert.deepEqual(invoiceGstLine({ ...base, gstRateBps: 1000, gstIncluded: false }), { label: "GST (10%)", cents: 11_200, included: false });
  assert.deepEqual(invoiceGstLine({ ...base, gstRateBps: 1000, gstIncluded: true }), { label: "Includes GST (10%)", cents: 10_182, included: true });
  assert.deepEqual(invoiceGstLine({ ...base, gstRateBps: 1000, gstOverrideCents: 5_000 }), { label: "GST", cents: 5_000, included: false });
  assert.equal(invoiceGstLine({ ...base, gstRateBps: 0 }), null, "no GST, no line");
  assert.equal(invoiceGstLine(null), null);
});

test("audit wording", () => {
  assert.equal(describeGst("exclusive", 11_200, false), "10% GST added ($112.00)");
  assert.equal(describeGst("none", 0, false), "no GST");
  assert.equal(describeGst("none", 5_000, true), "custom GST $50.00");
});
