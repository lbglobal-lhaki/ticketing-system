/**
 * Pure passenger-list helpers and types, shared by the server loader, the
 * admin panel and the CSV export. No database access, so it is unit-tested.
 */

export type ManifestSector = { origin: string; destination: string; key: string };

export type ManifestRow = {
  flightId: string;
  flightNumber: string;
  departureAt: string;
  leg: "outbound" | "return";
  bookingId: string;
  bookingRef: string;
  passengerRef: string;
  ticketNumber: string;
  bookingStatus: string;
  paymentMethod: string;
  passengerName: string;
  passengerType: string;
  dateOfBirth: string | null;
  passportNumber: string;
  nationality: string;
  phone: string;
  email: string;
  seat: string;
  meal: string;
  extraBaggage: string;
  specialAssistance: string;
};

export type ManifestFlight = {
  id: string;
  flightNumber: string;
  departureAt: string;
  totalSeats: number;
  passengerCount: number;
  seatedCount: number;
};

export type PassengerManifest = {
  month: string;
  sector: ManifestSector | null;
  flights: ManifestFlight[];
  rows: ManifestRow[];
};

export function sectorKey(origin: string, destination: string) {
  return `${origin}-${destination}`;
}

export function parseSectorKey(raw: string | null | undefined): ManifestSector | null {
  const m = /^([A-Z]{3})-([A-Z]{3})$/.exec(String(raw ?? "").trim().toUpperCase());
  if (!m || m[1] === m[2]) return null;
  return { origin: m[1]!, destination: m[2]!, key: `${m[1]}-${m[2]}` };
}

/** "2026-11" → [start, end) in UTC; null for anything malformed. */
export function monthRange(raw: string | null | undefined): { month: string; start: Date; end: Date } | null {
  const m = /^(\d{4})-(\d{2})$/.exec(String(raw ?? "").trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12 || year < 2000 || year > 2100) return null;
  return {
    month: `${m[1]}-${m[2]}`,
    start: new Date(Date.UTC(year, month - 1, 1)),
    end: new Date(Date.UTC(year, month, 1)),
  };
}

export function currentMonthKey(now = new Date()) {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** RFC 4180 CSV with a BOM so Excel opens accented names correctly. */
export function manifestToCsv(manifest: PassengerManifest): string {
  const header = [
    "Flight",
    "Departure",
    "Leg",
    "Booking ref",
    "Passenger ref",
    "Ticket number",
    "Status",
    "Passenger",
    "Type",
    "Date of birth",
    "Passport",
    "Nationality",
    "Phone",
    "Email",
    "Seat",
    "Meal",
    "Extra baggage",
    "Special assistance",
  ];
  const statusText = (r: ManifestRow) =>
    r.bookingStatus === "confirmed" ? "Confirmed" : "Awaiting payment";
  const lines = manifest.rows.map((r) => [
    r.flightNumber,
    r.departureAt.slice(0, 16).replace("T", " "),
    r.leg === "return" ? "Return" : "Outbound",
    r.bookingRef,
    r.passengerRef,
    r.ticketNumber,
    statusText(r),
    r.passengerName,
    r.passengerType,
    r.dateOfBirth ?? "",
    r.passportNumber,
    r.nationality,
    r.phone,
    r.email,
    r.seat,
    r.meal,
    r.extraBaggage,
    r.specialAssistance,
  ]);
  const escapeCell = (v: string) => {
    // Neutralise spreadsheet formula injection from customer-entered text.
    // Plain phone numbers ("+61 4…") are left alone so they stay readable.
    const isPhone = /^\+?[\d\s()-]+$/.test(v);
    const safe = !isPhone && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return "﻿" + [header, ...lines].map((row) => row.map((c) => escapeCell(String(c ?? ""))).join(",")).join("\r\n") + "\r\n";
}
