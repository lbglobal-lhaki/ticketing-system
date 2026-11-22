"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Spinner } from "@/components/Spinner";
import { FlightLoader } from "@/components/loading/FlightLoader";
import { clearAllBusy, useBusyEntries } from "@/components/loading/busyStore";
import { customerHint, customerNavLabel } from "@/components/loading/labels";

/** Quick actions finish before this and never flash an overlay. */
const SHOW_AFTER_MS = 250;
/** Once shown, stay long enough to read rather than blink. */
const MIN_VISIBLE_MS = 450;
/** After this, reassure that nothing is frozen. */
const SLOW_AFTER_MS = 6_000;
/** A link that never resolves (cancelled, offline) must not trap the page. */
const NAV_SAFETY_MS = 15_000;

function isInternalNavigation(anchor: HTMLAnchorElement): URL | null {
  if (!anchor.href) return null;
  if (anchor.target && anchor.target !== "_self") return null;
  if (anchor.hasAttribute("download")) return null;
  const raw = anchor.getAttribute("href") ?? "";
  if (raw.startsWith("#") || raw.startsWith("mailto:") || raw.startsWith("tel:")) return null;
  let url: URL;
  try {
    url = new URL(anchor.href, window.location.href);
  } catch {
    return null;
  }
  if (url.origin !== window.location.origin) return null;
  // Route handlers stream files (PDFs, CSVs) — no page change to wait for.
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/documents/")) return null;
  if (url.pathname === window.location.pathname && url.search === window.location.search) return null;
  return url;
}

/**
 * One loading overlay for the whole site.
 *
 * Shows while any component has slow work registered (busyStore) or while a
 * link navigation is in flight, after a short delay so fast actions never
 * flicker. Admin pages get a calm "please wait" card; customer pages get the
 * flight animation. Route-level loading.tsx screens already show the same
 * art, so the overlay steps aside while one of those is on screen.
 */
export function LoadingOverlay() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const entries = useBusyEntries();
  const [nav, setNav] = useState<{ label: string } | null>(null);
  const [visible, setVisible] = useState(false);
  const [slow, setSlow] = useState(false);
  const [pageLoading, setPageLoading] = useState(false);
  const shownAt = useRef(0);

  // Any change of address means the navigation we were waiting for arrived.
  const locationKey = `${pathname}?${searchParams.toString()}`;
  const [settledKey, setSettledKey] = useState(locationKey);
  if (locationKey !== settledKey) {
    setSettledKey(locationKey);
    if (nav) setNav(null);
  }

  useEffect(() => {
    function onClick(e: MouseEvent) {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const anchor = (e.target as HTMLElement | null)?.closest("a");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const url = isInternalNavigation(anchor);
      if (!url) return;
      const toAdmin = url.pathname.startsWith("/admin");
      setNav({ label: toAdmin ? "Loading…" : customerNavLabel(url.pathname) });
    }
    function onPopState() {
      setNav({ label: window.location.pathname.startsWith("/admin") ? "Loading…" : customerNavLabel(window.location.pathname) });
    }
    function onPageShow(e: PageTransitionEvent) {
      // Restored from the back/forward cache with a stale "loading" state.
      if (e.persisted) {
        clearAllBusy();
        setNav(null);
      }
    }
    document.addEventListener("click", onClick);
    window.addEventListener("popstate", onPopState);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("click", onClick);
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, []);

  useEffect(() => {
    if (!nav) return;
    const t = window.setTimeout(() => setNav(null), NAV_SAFETY_MS);
    return () => window.clearTimeout(t);
  }, [nav]);

  const active = entries.length > 0 || nav !== null;

  // Delay before showing; minimum time once shown; "still working" after a while.
  useEffect(() => {
    if (active && !visible) {
      const t = window.setTimeout(() => {
        shownAt.current = Date.now();
        setSlow(false);
        setVisible(true);
      }, SHOW_AFTER_MS);
      return () => window.clearTimeout(t);
    }
    if (!active && visible) {
      const wait = Math.max(0, MIN_VISIBLE_MS - (Date.now() - shownAt.current));
      const t = window.setTimeout(() => {
        setVisible(false);
        setPageLoading(false);
      }, wait);
      return () => window.clearTimeout(t);
    }
    if (active && visible && !slow) {
      const t = window.setTimeout(() => setSlow(true), SLOW_AFTER_MS);
      return () => window.clearTimeout(t);
    }
  }, [active, visible, slow]);

  // Step aside while a route's own loading screen (same art) is showing.
  useEffect(() => {
    if (!visible) return;
    const check = () => setPageLoading(Boolean(document.querySelector("[data-page-loading]")));
    const first = window.setTimeout(check, 0);
    const t = window.setInterval(check, 150);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(t);
    };
  }, [visible]);

  if (!visible || pageLoading) return null;

  const isAdmin = pathname.startsWith("/admin");
  const label =
    [...entries].reverse().find((e) => e.label)?.label ||
    nav?.label ||
    (isAdmin ? "Please wait…" : "Loading…");

  if (isAdmin) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="busy-backdrop fixed inset-0 z-[250] flex cursor-wait items-center justify-center bg-white/65 px-4 backdrop-blur-[2px]"
      >
        <div className="w-full max-w-xs overflow-hidden rounded-2xl border border-line bg-white shadow-[0_16px_40px_rgba(15,23,42,0.15)]">
          <div className="flex items-center gap-4 px-6 py-5">
            <Spinner className="size-8 shrink-0 text-accent" />
            <div className="min-w-0">
              <p className="text-sm font-semibold text-foreground">{label}</p>
              <p className="mt-0.5 text-xs text-muted">
                {slow ? "Still working — this one takes a little longer." : "Please wait a moment."}
              </p>
            </div>
          </div>
          <div aria-hidden className="h-1 overflow-hidden bg-line/60">
            <div className="busy-bar h-full w-2/5 rounded-full [background-image:var(--grad-card-accent)]" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="busy-backdrop fixed inset-0 z-[250] flex cursor-wait items-center justify-center bg-[rgba(9,9,70,0.35)] px-4 backdrop-blur-[3px]"
    >
      <FlightLoader label={label} hint={customerHint(label, slow)} />
    </div>
  );
}
