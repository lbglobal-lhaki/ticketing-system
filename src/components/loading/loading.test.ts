import test from "node:test";
import assert from "node:assert/strict";
import { clearAllBusy, openBusyLabels, startBusy, trackBusy } from "@/components/loading/busyStore";
import { customerHint, customerNavLabel } from "@/components/loading/labels";

test("busy entries are released only by their owner, and releasing twice is harmless", () => {
  clearAllBusy();
  const a = startBusy("Opening Bookings…");
  const b = startBusy("Saving…");
  assert.deepEqual(openBusyLabels(), ["Opening Bookings…", "Saving…"]);
  a();
  a(); // a second release must not remove someone else's entry
  assert.deepEqual(openBusyLabels(), ["Saving…"]);
  b();
  assert.deepEqual(openBusyLabels(), []);
});

test("clearAllBusy wipes everything (page restored from the back/forward cache)", () => {
  startBusy("Finding your flights…");
  startBusy("x");
  clearAllBusy();
  assert.deepEqual(openBusyLabels(), []);
});

test("trackBusy stays open until the work settles, success or failure (e.g. a redirect)", async () => {
  clearAllBusy();
  let resolve!: (v: number) => void;
  const work = trackBusy(new Promise<number>((r) => (resolve = r)), "Deleting invoice…");
  assert.deepEqual(openBusyLabels(), ["Deleting invoice…"]);
  resolve(42);
  assert.equal(await work, 42);
  await Promise.resolve();
  assert.deepEqual(openBusyLabels(), []);

  const failing = trackBusy(Promise.reject(new Error("NEXT_REDIRECT")), "Cancelling…");
  await assert.rejects(failing, /NEXT_REDIRECT/, "the caller still sees the original outcome");
  await Promise.resolve();
  assert.deepEqual(openBusyLabels(), []);
});

test("customer messages match where the visitor is going", () => {
  assert.equal(customerNavLabel("/flights"), "Finding your flights…");
  assert.equal(customerNavLabel("/flights/trip"), "Finding your flights…");
  assert.equal(customerNavLabel("/checkout/q_123/seats"), "Loading the seat map…");
  assert.equal(customerNavLabel("/checkout/q_123/passengers"), "Preparing passenger details…");
  assert.equal(customerNavLabel("/checkout/q_123/card"), "Preparing secure payment…");
  assert.equal(customerNavLabel("/checkout/q_123"), "Preparing your booking…");
  assert.equal(customerNavLabel("/confirmation/b1"), "Confirming your booking…");
  assert.equal(customerNavLabel("/"), "Taking you home…");
  assert.equal(customerNavLabel("/privacy"), "Loading…");
});

test("payments warn not to close the page; slow waits reassure", () => {
  assert.match(customerHint("Processing your payment…", false) ?? "", /don’t close or refresh/);
  assert.match(customerHint("Confirming your booking…", false) ?? "", /don’t close or refresh/);
  assert.equal(customerHint("Finding your flights…", false), undefined);
  assert.match(customerHint("Finding your flights…", true) ?? "", /Still working/);
});
