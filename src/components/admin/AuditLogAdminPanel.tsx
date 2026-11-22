"use client";

import { useMemo, useState } from "react";
import { ListFilterBar, NoMatches } from "@/components/admin/ListFilterBar";
import { Badge } from "@/components/ui/Badge";
import { buttonClasses } from "@/components/ui/Button";
import { Table, TableWrap, TBody, Td, Th, THead, Tr } from "@/components/ui/Table";
import {
  describeUserAgent,
  roleLabel,
  type AuditRow,
} from "@/lib/audit/auditFormat";

/** Chip filters group actions by their prefix ("booking.cancel" → booking). */
const GROUPS: Array<{ value: string; label: string; match: (a: string) => boolean }> = [
  { value: "all", label: "All", match: () => true },
  { value: "prices", label: "Prices & rates", match: (a) => a.startsWith("fare.") || a.startsWith("settings.") || a.startsWith("cargo_rates.") || a.startsWith("baggage_option.") || a.startsWith("cargo_weight_option.") },
  { value: "booking", label: "Bookings", match: (a) => a.startsWith("booking.") },
  { value: "invoice", label: "Invoices", match: (a) => a.startsWith("invoice.") },
  { value: "flight", label: "Flights", match: (a) => a.startsWith("flight.") },
  { value: "cargo", label: "Cargo", match: (a) => a.startsWith("cargo.") },
  { value: "auth", label: "Sign-ins", match: (a) => a.startsWith("auth.") },
];

function when(iso: string) {
  return new Date(iso).toLocaleString("en-AU", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function changeLines(details: unknown): string[] {
  const changes = (details as { changes?: Record<string, { from: unknown; to: unknown }> })?.changes;
  if (!changes || typeof changes !== "object") return [];
  return Object.entries(changes).map(([k, v]) => {
    const show = (x: unknown) => (typeof x === "object" && x !== null ? JSON.stringify(x) : String(x ?? "—"));
    return `${k}: ${show(v.from)} → ${show(v.to)}`;
  });
}

/**
 * Audit log tab (full admin only): every admin change and sign-in with the
 * login role, IP address and browser it came from. Read-only by design.
 */
export function AuditLogAdminPanel({ rows }: { rows: AuditRow[] }) {
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("all");
  const [open, setOpen] = useState<string | null>(null);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const g = GROUPS.find((x) => x.value === group) ?? GROUPS[0]!;
    return rows.filter((r) => {
      if (!g.match(r.action)) return false;
      if (!q) return true;
      return [r.action, r.summary, r.ipAddress, r.entityId, r.entityType, roleLabel(r.actorRole), JSON.stringify(r.details)]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }, [rows, query, group]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-3xl text-sm text-muted">
          Every change made in the admin area, plus sign-ins, with the login
          used, the IP address and the browser. Entries cannot be edited or
          deleted from the website. Times are shown in your computer&apos;s time zone.
        </p>
        <a href="/admin/audit-log" download className={buttonClasses("secondary", "md")}>
          Download CSV
        </a>
      </div>

      <ListFilterBar
        query={query}
        onQueryChange={setQuery}
        placeholder="Search action, summary, IP address, record id…"
        chips={GROUPS.map((g) => ({
          value: g.value,
          label: g.label,
          count: rows.filter((r) => g.match(r.action)).length,
        }))}
        activeChip={group}
        onChipChange={setGroup}
        resultCount={visible.length}
        totalCount={rows.length}
        itemLabel="entry"
      />

      {rows.length === 0 ? (
        <p className="rounded-card border border-dashed border-line bg-surface/70 px-6 py-10 text-center text-sm text-muted">
          Nothing recorded yet. Changes made from now on will appear here.
        </p>
      ) : visible.length === 0 ? (
        <NoMatches onReset={() => { setQuery(""); setGroup("all"); }} />
      ) : (
        <TableWrap>
          <Table className="min-w-[960px]">
            <caption className="sr-only">Audit log</caption>
            <THead>
              <Tr>
                <Th>When</Th>
                <Th>Who</Th>
                <Th>IP address</Th>
                <Th>What</Th>
                <Th align="right">Detail</Th>
              </Tr>
            </THead>
            <TBody>
              {visible.map((r) => {
                const lines = changeLines(r.details);
                const expanded = open === r.id;
                return (
                  <Tr key={r.id}>
                    <Td muted>{when(r.createdAt)}</Td>
                    <Td>
                      <Badge tone={r.actorRole === "admin" ? "info" : r.actorRole === "sub_admin" ? "neutral" : "warning"}>
                        {roleLabel(r.actorRole)}
                      </Badge>
                      <p className="mt-1 text-xs text-muted">{describeUserAgent(r.userAgent)}</p>
                    </Td>
                    <Td><span className="font-mono text-xs">{r.ipAddress || "—"}</span></Td>
                    <Td>
                      <p className="font-medium">{r.summary || r.action}</p>
                      <p className="text-xs text-muted">
                        {r.action}
                        {r.entityId ? ` · ${r.entityType} ${r.entityId}` : ""}
                      </p>
                      {lines.length > 0 ? (
                        <ul className="mt-1 space-y-0.5 text-xs text-foreground">
                          {lines.slice(0, 6).map((l) => (
                            <li key={l} className="break-all">{l}</li>
                          ))}
                        </ul>
                      ) : null}
                      {expanded ? (
                        <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-control border border-line bg-background p-2 text-[11px] text-muted">
                          {JSON.stringify(r.details, null, 2)}
                          {"\n"}User agent: {r.userAgent || "—"}
                        </pre>
                      ) : null}
                    </Td>
                    <Td align="right">
                      <button
                        type="button"
                        onClick={() => setOpen(expanded ? null : r.id)}
                        aria-expanded={expanded}
                        className="text-xs font-semibold text-accent underline-offset-2 hover:underline"
                      >
                        {expanded ? "Hide" : "Show all"}
                      </button>
                    </Td>
                  </Tr>
                );
              })}
            </TBody>
          </Table>
        </TableWrap>
      )}
    </div>
  );
}
