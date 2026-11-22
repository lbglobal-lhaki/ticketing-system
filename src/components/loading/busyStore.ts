"use client";

import { useEffect, useSyncExternalStore } from "react";

/**
 * Site-wide "something is loading" register behind the loading overlay.
 *
 * Any component that starts slow work (a server action, a tab switch, a PDF)
 * registers it here; the overlay shows while at least one entry is open. Each
 * entry is released by the same component, so one slow screen can never
 * clear another's overlay.
 */

export type BusyEntry = { id: number; label: string };

const EMPTY: BusyEntry[] = [];
let entries: BusyEntry[] = EMPTY;
let nextId = 1;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/** Register slow work. Call the returned function when it finishes (safe to call twice). */
export function startBusy(label = ""): () => void {
  const id = nextId++;
  entries = [...entries, { id, label }];
  emit();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    entries = entries.filter((e) => e.id !== id);
    emit();
  };
}

/**
 * Keep the overlay up until `work` settles. For server actions fired without
 * awaiting (`void action(fd)`): a transition's `pending` ends as soon as the
 * call starts, but the promise settles only when the server has answered —
 * with a redirect, just before the new page renders.
 */
export function trackBusy<T>(work: Promise<T>, label?: string): Promise<T> {
  const release = startBusy(label);
  work.then(release, release);
  return work;
}

/** Back/forward cache restores a page mid-"loading" — wipe it. */
export function clearAllBusy() {
  if (entries.length === 0) return;
  entries = EMPTY;
  emit();
}

/** Labels of the open entries, oldest first (tests and debugging). */
export function openBusyLabels(): string[] {
  return entries.map((e) => e.label);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useBusyEntries(): BusyEntry[] {
  return useSyncExternalStore(
    subscribe,
    () => entries,
    () => EMPTY,
  );
}

/** Keep the overlay up while `active` is true, e.g. a transition's `pending`. */
export function useBusyWhile(active: boolean, label?: string) {
  useEffect(() => {
    if (!active) return;
    return startBusy(label);
  }, [active, label]);
}
