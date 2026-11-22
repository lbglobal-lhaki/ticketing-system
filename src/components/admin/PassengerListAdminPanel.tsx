"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState, useTransition } from "react";
import { NoMatches } from "@/components/admin/ListFilterBar";
import { useBusyWhile } from "@/components/loading/busyStore";
import { SearchGlyph } from "@/components/admin/Combobox";
import { PassengerListOverview } from "@/components/admin/PassengerListOverview";
import { FlightGroupHeader, PassengerTable } from "@/components/admin/PassengerListTable";
import { Button, buttonClasses } from "@/components/ui/Button";
import { CountBadge } from "@/components/ui/Badge";
import { Alert, EmptyState } from "@/components/ui/Feedback";
import { controlPadding, controlShell } from "@/components/ui/Input";
import { Menu, MenuDivider, MenuItem, MenuLabel } from "@/components/ui/Menu";
import { Switch } from "@/components/ui/Toggle";
import { ChevronLeftIcon, ChevronRightIcon } from "@/components/ui/icons";
import { cn } from "@/components/ui/cn";
import {
  ALL_SECTORS,
  DEFAULT_MANIFEST_FILTERS,
  MANIFEST_FLAGS,
  MANIFEST_SEARCH_MAX,
  MANIFEST_SORTS,
  activeFilterCount,
  filterManifestRows,
  groupRowsByFlight,
  loadFactorPct,
  manifestFiltersFromParams,
  manifestFiltersToParams,
  monthLabel,
  sectorLabel,
  shiftMonth,
  summariseManifest,
  type ManifestFilters,
  type ManifestFlag,
  type ManifestOverview,
  type ManifestSector,
  type ManifestSort,
  type ManifestStatusFilter,
  type ManifestTypeFilter,
  type PassengerManifest,
} from "@/lib/booking/passengerManifest.shared";
import { formatFlightDateTime } from "@/lib/datetime";

const selectClass = cn(controlShell, controlPadding);
const fieldLabel = "block text-xs font-medium uppercase tracking-[0.08em] text-muted";

type Segment<T extends string> = { value: T; label: string; count?: number };

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Segment<T>[];
  onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex flex-wrap gap-1 rounded-full border border-line bg-white p-1">
      {options.map((o) => {
        const active = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(o.value)}
            className={cn(
              "rounded-full px-3 py-1.5 text-sm font-medium transition",
              active ? "bg-accent-deep text-white" : "text-muted hover:text-foreground",
            )}
          >
            {o.label}
            {typeof o.count === "number" ? (
              <span className={cn("ml-1.5 text-xs tabular-nums", active ? "text-white/70" : "text-muted/70")}>{o.count}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

/** Summary tile that doubles as a one-click filter. */
function StatToggle({
  label,
  value,
  hint,
  active,
  onClick,
  tone = "default",
}: {
  label: string;
  value: string | number;
  hint?: string;
  active?: boolean;
  onClick?: () => void;
  tone?: "default" | "alert";
}) {
  const body = (
    <>
      <span className="block text-xs font-medium uppercase tracking-[0.08em] text-muted">{label}</span>
      <span
        className={cn(
          "mt-1.5 block font-[family-name:var(--font-syne)] text-2xl font-semibold tracking-tight tabular-nums",
          tone === "alert" && Number(value) > 0 ? "text-accent-red" : "text-accent-deep",
        )}
      >
        {value}
      </span>
      {hint ? <span className="mt-1 block text-xs text-muted">{hint}</span> : null}
    </>
  );
  const shell = "accent-top relative block rounded-card border bg-surface p-4 text-left shadow-ui-sm";
  if (!onClick) return <div className={cn(shell, "border-line")}>{body}</div>;
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        shell,
        "transition hover:border-accent/50 focus-visible:outline-2 focus-visible:outline-offset-2",
        active ? "border-accent ring-2 ring-accent/25" : "border-line",
      )}
    >
      {body}
      <span className="mt-2 block text-xs font-medium text-accent">{active ? "Showing only these ✓" : "Show only these"}</span>
    </button>
  );
}

type PdfState = { kind: "idle" } | { kind: "loading" } | { kind: "error"; message: string };

/**
 * Passenger lists tab.
 *
 * "Passenger list" shows one month (one sector or all of them) flight by
 * flight, with search, quick filters and a branded PDF of exactly what is on
 * screen. "All lists" shows every month × sector at a glance.
 *
 * Month / sector / view need fresh server data (router navigation). Search and
 * filters run in the browser and are mirrored into the URL with
 * history.replaceState, so a refresh or a shared link keeps them.
 */
export function PassengerListAdminPanel({
  manifest,
  overview,
  months,
  sectors,
}: {
  manifest: PassengerManifest | null;
  overview: ManifestOverview | null;
  months: string[];
  sectors: ManifestSector[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();
  useBusyWhile(pending, "Loading passenger list…");
  const view = overview ? "overview" : "list";

  function navigate(changes: Record<string, string | null>, resetFlight = true) {
    const params = new URLSearchParams(searchParams.toString());
    params.set("tab", "passengers");
    for (const [key, value] of Object.entries(changes)) {
      if (value === null) params.delete(key);
      else params.set(key, value);
    }
    // Flight ids belong to one month's list.
    if (resetFlight) params.delete("flight");
    params.delete("saved");
    params.delete("error");
    startTransition(() => {
      router.replace(`${pathname}?${params.toString()}`, { scroll: false });
    });
  }

  return (
    <div className="space-y-5" aria-busy={pending || undefined}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented
          label="Passenger lists view"
          value={view}
          options={[
            { value: "list", label: "Passenger list" },
            { value: "overview", label: "All lists" },
          ]}
          onChange={(v) => navigate({ view: v === "overview" ? "overview" : null })}
        />
        {pending ? (
          <p className="text-sm text-muted" role="status">
            Loading…
          </p>
        ) : null}
      </div>

      <div className={cn("transition-opacity", pending && "pointer-events-none opacity-60")}>
        {overview ? (
          <PassengerListOverview
            overview={overview}
            onOpen={(month, sector) => navigate({ view: null, month, sector })}
          />
        ) : manifest ? (
          <ManifestListView
            // Fresh filter state per list, seeded from the URL.
            key={`${manifest.month}:${manifest.sector?.key ?? ALL_SECTORS}`}
            manifest={manifest}
            months={months}
            sectors={sectors}
            onNavigate={navigate}
          />
        ) : null}
      </div>
    </div>
  );
}

function ManifestListView({
  manifest,
  months,
  sectors,
  onNavigate,
}: {
  manifest: PassengerManifest;
  months: string[];
  sectors: ManifestSector[];
  onNavigate: (changes: Record<string, string | null>, resetFlight?: boolean) => void;
}) {
  const searchParams = useSearchParams();
  const [filters, setFilters] = useState<ManifestFilters>(() => {
    const fromUrl = manifestFiltersFromParams(searchParams);
    // A flight id from another month's link would silently hide everyone.
    return manifest.flights.some((f) => f.id === fromUrl.flightId) ? fromUrl : { ...fromUrl, flightId: "" };
  });
  const [grouped, setGrouped] = useState(true);
  const [pdf, setPdf] = useState<PdfState>({ kind: "idle" });
  useBusyWhile(pdf.kind === "loading", "Preparing your PDF…");
  const [notice, setNotice] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const monthId = useId();
  const sectorId = useId();
  const sortId = useId();

  const sectorValue = manifest.sector?.key ?? ALL_SECTORS;
  const monthOptions = months.includes(manifest.month) ? months : [manifest.month, ...months].sort().reverse();
  const title = `${sectorLabel(manifest.sector)} · ${monthLabel(manifest.month)}`;

  // Mirror filters into the address bar without a server round trip.
  useEffect(() => {
    const params = manifestFiltersToParams(filters, new URLSearchParams(window.location.search));
    const next = `${window.location.pathname}?${params.toString()}`;
    if (next !== `${window.location.pathname}${window.location.search}`) {
      window.history.replaceState(null, "", next);
    }
  }, [filters]);

  // "/" jumps to the search box, as in most admin tools.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const typing = target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
      if (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(""), 4000);
    return () => window.clearTimeout(t);
  }, [notice]);

  const update = (patch: Partial<ManifestFilters>) => setFilters((f) => ({ ...f, ...patch }));
  const toggleFlag = (flag: ManifestFlag) =>
    setFilters((f) => ({
      ...f,
      flags: f.flags.includes(flag) ? f.flags.filter((x) => x !== flag) : [...f.flags, flag],
    }));
  const clearFilters = () => setFilters({ ...DEFAULT_MANIFEST_FILTERS, sort: filters.sort });

  // Tiles and chip counts describe the chosen flight(s) before other filters,
  // so clicking a tile never makes the other numbers collapse to zero.
  const scopeRows = useMemo(
    () => (filters.flightId ? manifest.rows.filter((r) => r.flightId === filters.flightId) : manifest.rows),
    [manifest.rows, filters.flightId],
  );
  const scope = useMemo(() => summariseManifest(scopeRows), [scopeRows]);
  const visible = useMemo(() => filterManifestRows(manifest.rows, filters), [manifest.rows, filters]);
  const visibleSummary = useMemo(() => summariseManifest(visible), [visible]);
  const groups = useMemo(() => groupRowsByFlight(manifest.flights, visible), [manifest.flights, visible]);
  const narrowing = activeFilterCount(filters);
  const narrowingBeyondFlight = narrowing - (filters.flightId ? 1 : 0);

  const exportParams = useMemo(() => {
    const p = manifestFiltersToParams(filters);
    p.set("month", manifest.month);
    p.set("sector", sectorValue);
    return p;
  }, [filters, manifest.month, sectorValue]);
  const printHref = `/admin/passenger-list?${exportParams.toString()}&format=html`;

  async function downloadPdf() {
    setPdf({ kind: "loading" });
    try {
      const res = await fetch(`/admin/passenger-list?${exportParams.toString()}`, { cache: "no-store" });
      if (res.status === 401) {
        throw new Error("Your admin session has ended. Sign in again, then download the PDF.");
      }
      if (!res.ok) {
        const text = (await res.text()).trim();
        throw new Error(text && text.length < 300 ? text : `The PDF could not be created (error ${res.status}). Please try again.`);
      }
      if (!(res.headers.get("content-type") ?? "").includes("application/pdf")) {
        throw new Error("The server did not send a PDF. Please try again.");
      }
      const blob = await res.blob();
      const filename =
        /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? "Passenger-List.pdf";
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.append(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setPdf({ kind: "idle" });
      setNotice(`Downloaded ${filename}`);
    } catch (error) {
      setPdf({
        kind: "error",
        message: error instanceof Error ? error.message : "The PDF could not be created. Please try again.",
      });
    }
  }

  async function copyList(label: string, values: string[]) {
    const unique = [...new Set(values.map((v) => v.trim()).filter(Boolean))];
    if (unique.length === 0) {
      setNotice(`No ${label} in the passengers shown.`);
      return;
    }
    try {
      await navigator.clipboard.writeText(unique.join(label === "email addresses" ? "; " : "\n"));
      setNotice(`Copied ${unique.length} ${label} to the clipboard.`);
    } catch {
      setNotice(`Your browser blocked the clipboard. Select the ${label} from the table instead.`);
    }
  }

  const flagCounts: Record<ManifestFlag, number> = {
    meal: scopeRows.filter((r) => r.meal.trim()).length,
    allergy: scope.allergies,
    baggage: scope.extraBaggage,
    assistance: scope.assistance,
    missing_passport: scope.missingPassport,
  };

  return (
    <div className="space-y-5">
      {/* Which list */}
      <div className="flex flex-wrap items-end gap-4 rounded-card border border-line bg-surface p-4 shadow-ui-sm">
        <div className="space-y-1.5">
          <label htmlFor={monthId} className={fieldLabel}>
            Month
          </label>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => onNavigate({ month: shiftMonth(manifest.month, -1) })}
              className={buttonClasses("secondary", "md", "px-2.5")}
              aria-label="Previous month"
            >
              <ChevronLeftIcon className="size-4" />
            </button>
            <select
              id={monthId}
              value={manifest.month}
              onChange={(e) => onNavigate({ month: e.target.value })}
              className={cn(selectClass, "min-w-44")}
            >
              {monthOptions.map((m) => (
                <option key={m} value={m}>
                  {monthLabel(m)}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => onNavigate({ month: shiftMonth(manifest.month, 1) })}
              className={buttonClasses("secondary", "md", "px-2.5")}
              aria-label="Next month"
            >
              <ChevronRightIcon className="size-4" />
            </button>
          </div>
        </div>
        <div className="min-w-44 space-y-1.5">
          <label htmlFor={sectorId} className={fieldLabel}>
            Sector
          </label>
          <select
            id={sectorId}
            value={sectorValue}
            onChange={(e) => onNavigate({ sector: e.target.value })}
            className={selectClass}
          >
            <option value={ALL_SECTORS}>All sectors</option>
            {sectors.map((s) => (
              <option key={s.key} value={s.key}>
                {s.origin} → {s.destination}
              </option>
            ))}
          </select>
        </div>

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Button
            variant="primary"
            onClick={downloadPdf}
            loading={pdf.kind === "loading"}
            loadingLabel="Preparing PDF…"
            disabled={visible.length === 0}
            title={visible.length === 0 ? "Nothing to download — no passengers are shown" : undefined}
          >
            Download PDF
          </Button>
          <Menu label="More list actions">
            <MenuLabel>Passengers shown ({visible.length})</MenuLabel>
            <MenuItem>
              <a href={printHref} target="_blank" rel="noopener noreferrer">
                Open print view
              </a>
            </MenuItem>
            <MenuItem>
              <button type="button" onClick={() => copyList("email addresses", visible.map((r) => r.email))}>
                Copy email addresses
              </button>
            </MenuItem>
            <MenuItem>
              <button type="button" onClick={() => copyList("phone numbers", visible.map((r) => r.phone))}>
                Copy phone numbers
              </button>
            </MenuItem>
            <MenuItem>
              <button type="button" onClick={() => copyList("booking references", visible.map((r) => r.bookingRef))}>
                Copy booking references
              </button>
            </MenuItem>
            <MenuDivider />
            <MenuItem>
              <button
                type="button"
                onClick={() =>
                  navigator.clipboard
                    .writeText(window.location.href)
                    .then(() => setNotice("Link to this list copied — it opens with the same filters."))
                    .catch(() => setNotice("Your browser blocked the clipboard. Copy the address bar instead."))
                }
              >
                Copy link to this view
              </button>
            </MenuItem>
          </Menu>
        </div>
      </div>

      {pdf.kind === "error" ? (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-accent-red/25 bg-accent-red/8 px-4 py-3 text-sm text-accent-red">
          <span className="font-medium">{pdf.message}</span>
          <span className="flex gap-2">
            <a href={printHref} target="_blank" rel="noopener noreferrer" className={buttonClasses("secondary", "sm")}>
              Open print view
            </a>
            <Button size="sm" variant="ghost" onClick={() => setPdf({ kind: "idle" })}>
              Dismiss
            </Button>
          </span>
        </div>
      ) : null}
      {notice ? <Alert tone="success">{notice}</Alert> : null}

      {manifest.flights.length === 0 ? (
        <EmptyState
          title={
            manifest.sector
              ? `No ${sectorLabel(manifest.sector)} flights in ${monthLabel(manifest.month)}`
              : `No flights in ${monthLabel(manifest.month)}`
          }
          hint="Try another month, or open “All lists” to see which months have flights."
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <Button onClick={() => onNavigate({ month: shiftMonth(manifest.month, 1) })}>Next month</Button>
              <Button variant="outline" onClick={() => onNavigate({ view: "overview" })}>
                See all lists
              </Button>
            </div>
          }
        />
      ) : (
        <>
          {/* Flights this month — click to focus one */}
          <section aria-labelledby={`${monthId}-flights`} className="space-y-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 id={`${monthId}-flights`} className="text-sm font-semibold text-foreground">
                {manifest.flights.length} flight{manifest.flights.length === 1 ? "" : "s"} · {title}
              </h3>
              {filters.flightId ? (
                <button type="button" onClick={() => update({ flightId: "" })} className="text-sm font-medium text-accent hover:underline">
                  Show all flights
                </button>
              ) : (
                <p className="text-xs text-muted">Choose a flight to see only its passengers.</p>
              )}
            </div>
            <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {manifest.flights.map((f) => {
                const active = filters.flightId === f.id;
                const pct = loadFactorPct(f.seatedCount, f.totalSeats);
                return (
                  <li key={f.id}>
                    <button
                      type="button"
                      aria-pressed={active}
                      onClick={() => update({ flightId: active ? "" : f.id })}
                      className={cn(
                        "block w-full rounded-card border bg-surface p-3 text-left shadow-ui-sm transition hover:border-accent/50 focus-visible:outline-2 focus-visible:outline-offset-2",
                        active ? "border-accent ring-2 ring-accent/25" : "border-line",
                      )}
                    >
                      <span className="flex items-baseline justify-between gap-2">
                        <span className="text-sm font-semibold text-foreground">
                          {f.flightNumber}
                          <span className="ml-1.5 font-normal text-muted">
                            {f.origin} → {f.destination}
                          </span>
                        </span>
                        <span className="text-xs tabular-nums text-muted">{pct}%</span>
                      </span>
                      <span className="mt-0.5 block text-xs text-muted">{formatFlightDateTime(f.departureAt)}</span>
                      <span aria-hidden className="mt-2 block h-1.5 overflow-hidden rounded-full bg-line">
                        <span className="block h-full rounded-full [background-image:var(--grad-card-accent)]" style={{ width: `${pct}%` }} />
                      </span>
                      <span className="mt-1.5 block text-xs text-foreground">
                        <span className="font-semibold tabular-nums">{f.passengerCount}</span> passenger{f.passengerCount === 1 ? "" : "s"}
                        <span className="text-muted">
                          {" "}
                          · {f.seatedCount}/{f.totalSeats} seats
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>

          {/* At a glance — each tile is also a filter */}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <StatToggle
              label="Passengers"
              value={scope.passengers}
              hint={`${scope.adults} adults · ${scope.children} children · ${scope.infants} infants`}
            />
            <StatToggle
              label="Awaiting payment"
              value={scope.awaiting}
              hint="Unpaid bank transfers"
              tone="alert"
              active={filters.status === "awaiting"}
              onClick={() => update({ status: filters.status === "awaiting" ? "all" : "awaiting" })}
            />
            <StatToggle
              label="Meals"
              value={`${scope.vegMeals} / ${scope.nonVegMeals}`}
              hint={`Veg / non-veg · ${scope.allergies} with allergies`}
              active={filters.flags.includes("meal")}
              onClick={() => toggleFlag("meal")}
            />
            <StatToggle
              label="Extra baggage"
              value={scope.extraBaggage}
              hint={scope.extraBaggageKg ? `${scope.extraBaggageKg} kg in total` : "Nobody has bought extra"}
              active={filters.flags.includes("baggage")}
              onClick={() => toggleFlag("baggage")}
            />
            <StatToggle
              label="Special assistance"
              value={scope.assistance}
              hint="Wheelchair, medical and other needs"
              active={filters.flags.includes("assistance")}
              onClick={() => toggleFlag("assistance")}
            />
            <StatToggle
              label="Missing passports"
              value={scope.missingPassport}
              hint={scope.missingPassport ? "Chase before check-in" : "All on file"}
              tone="alert"
              active={filters.flags.includes("missing_passport")}
              onClick={() => toggleFlag("missing_passport")}
            />
          </div>

          {/* Find people */}
          <div className="space-y-3 rounded-card border border-line bg-surface p-4 shadow-ui-sm">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
              <div className="flex min-w-0 flex-1 items-center gap-2 rounded-control border border-line bg-white px-3">
                <SearchGlyph className="shrink-0 text-muted" />
                <input
                  ref={searchRef}
                  type="search"
                  value={filters.q}
                  maxLength={MANIFEST_SEARCH_MAX}
                  onChange={(e) => update({ q: e.target.value })}
                  placeholder="Search name, booking ref, ticket, passport, phone or email…"
                  aria-label="Search passengers"
                  className="min-h-10 w-full min-w-0 bg-transparent text-sm text-foreground outline-none placeholder:text-muted"
                />
                {filters.q ? (
                  <button type="button" onClick={() => update({ q: "" })} className="shrink-0 px-1.5 text-muted hover:text-foreground" aria-label="Clear search">
                    ×
                  </button>
                ) : (
                  <kbd className="hidden shrink-0 rounded border border-line px-1.5 text-xs text-muted sm:inline">/</kbd>
                )}
              </div>
              <div className="flex items-center gap-2">
                <label htmlFor={sortId} className="text-sm text-muted whitespace-nowrap">
                  Sort by
                </label>
                <select
                  id={sortId}
                  value={filters.sort}
                  onChange={(e) => update({ sort: e.target.value as ManifestSort })}
                  className={cn(selectClass, "min-w-48")}
                >
                  {MANIFEST_SORTS.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Segmented<ManifestStatusFilter>
                label="Payment status"
                value={filters.status}
                onChange={(status) => update({ status })}
                options={[
                  { value: "all", label: "Any status" },
                  { value: "confirmed", label: "Confirmed", count: scope.confirmed },
                  { value: "awaiting", label: "Awaiting payment", count: scope.awaiting },
                ]}
              />
              <Segmented<ManifestTypeFilter>
                label="Passenger type"
                value={filters.type}
                onChange={(type) => update({ type })}
                options={[
                  { value: "all", label: "Everyone" },
                  { value: "adult", label: "Adults", count: scope.adults },
                  { value: "child", label: "Children", count: scope.children },
                  { value: "infant", label: "Infants", count: scope.infants },
                ]}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Show only passengers with">
              <span className="text-xs font-medium uppercase tracking-[0.08em] text-muted">Only with</span>
              {MANIFEST_FLAGS.map((flag) => {
                const on = filters.flags.includes(flag.value);
                return (
                  <button
                    key={flag.value}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggleFlag(flag.value)}
                    className={cn(
                      "rounded-full border px-3 py-1.5 text-sm font-medium transition",
                      on
                        ? "border-transparent bg-accent-deep text-white"
                        : "border-line bg-white text-muted hover:border-accent/50 hover:text-foreground",
                    )}
                  >
                    {on ? "✓ " : ""}
                    {flag.label}
                    <span className={cn("ml-1.5 text-xs tabular-nums", on ? "text-white/70" : "text-muted/70")}>
                      {flagCounts[flag.value]}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
              <p className="text-sm text-muted" aria-live="polite">
                Showing <span className="font-semibold text-foreground tabular-nums">{visible.length}</span> of{" "}
                {manifest.rows.length} passenger{manifest.rows.length === 1 ? "" : "s"}
                {visible.length > 0 ? (
                  <>
                    {" "}· catering {visibleSummary.vegMeals} veg, {visibleSummary.nonVegMeals} non-veg
                    {visibleSummary.extraBaggageKg ? ` · ${visibleSummary.extraBaggageKg} kg extra baggage` : ""}
                  </>
                ) : null}
                . Cancelled and expired bookings are not listed.
              </p>
              <div className="flex flex-wrap items-center gap-4">
                <Switch
                  label="Group by flight"
                  checked={grouped}
                  onChange={(e) => setGrouped(e.target.checked)}
                />
                {narrowing > 0 ? (
                  <Button size="sm" variant="ghost" onClick={clearFilters}>
                    Clear filters <CountBadge count={narrowing} className="ml-1" />
                  </Button>
                ) : null}
              </div>
            </div>
          </div>

          {manifest.rows.length === 0 ? (
            <EmptyState
              title="Nobody is booked yet"
              hint={`No live bookings on ${title}. Unpaid bank transfers appear here as soon as they are made.`}
            />
          ) : visible.length === 0 ? (
            <NoMatches
              onReset={clearFilters}
              label={
                narrowingBeyondFlight > 0
                  ? "No passengers match these filters."
                  : "Nobody is booked on this flight yet."
              }
            />
          ) : grouped ? (
            <div className="space-y-6">
              {groups.map((g) => (
                <section key={g.flight.id} aria-label={`${g.flight.flightNumber} passengers`} className="space-y-2">
                  <FlightGroupHeader flight={g.flight} rows={g.rows} filtered={narrowingBeyondFlight > 0} />
                  <PassengerTable
                    rows={g.rows}
                    showFlight={false}
                    caption={`Passengers on ${g.flight.flightNumber}, ${formatFlightDateTime(g.flight.departureAt)}`}
                  />
                </section>
              ))}
            </div>
          ) : (
            <PassengerTable rows={visible} showFlight caption={`Passengers on ${title}`} />
          )}
        </>
      )}
    </div>
  );
}
