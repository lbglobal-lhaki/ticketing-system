import { readFileSync } from "fs";
import path from "path";
import { getBrand } from "@/lib/branding";
import { formatFlightDateTime } from "@/lib/datetime";
import {
  describeManifestFilters,
  groupRowsByFlight,
  isAwaitingPayment,
  loadFactorPct,
  monthLabel,
  sectorLabel,
  summariseManifest,
  type ManifestFilters,
  type ManifestRow,
  type PassengerManifest,
} from "@/lib/booking/passengerManifest.shared";
import { pdfFooterTemplate } from "@/lib/documents/documentChrome";
import type { HtmlToPdfOptions } from "@/lib/documents/pdf";
import { PDF_FONT_FAMILY } from "@/lib/documents/pdfFonts";

/**
 * Branded passenger manifest (A4 landscape) for check-in, catering and
 * immigration. Same palette as the invoices and travel documents: Drukair
 * navy, L&B red, gold and cream.
 *
 * The brand band and the contact footer are painted by Chromium into the page
 * margins, so they repeat on every sheet; table headers repeat too, and each
 * flight starts on a fresh page so it can be handed out on its own.
 */

const NAVY = "#1A3781";
const NAVY_DEEP = "#090946";
const RED = "#AC0707";
const GOLD = "#FACD17";
const CREAM = "#FAEFDA";
const INK = "#1B2236";
const MUTED = "#5F6B85";
const LINE = "#E3E7F0";
const ZEBRA = "#F6F8FC";

/** Height of the repeating brand band (excluding the gold/red rules). */
const BAND_MM = 19;
const RULES_MM = 2.2;
/** Chromium's fixed inset for header templates; cancelled so the band bleeds. */
const CHROME_INSET_MM = 5.29;

function esc(value: string | number | null | undefined) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const logoCache = new Map<string, string>();
function publicPng(filename: string) {
  const cached = logoCache.get(filename);
  if (cached !== undefined) return cached;
  let uri = "";
  try {
    uri = `data:image/png;base64,${readFileSync(path.join(process.cwd(), "public", filename)).toString("base64")}`;
  } catch {
    // A missing logo must not block the download; the band still reads fine.
    uri = "";
  }
  logoCache.set(filename, uri);
  return uri;
}

export type ManifestPdfInput = {
  manifest: PassengerManifest;
  filters: ManifestFilters;
  /** Already filtered and sorted with the same helpers as the admin panel. */
  rows: ManifestRow[];
  generatedAt: Date;
  /** e.g. "Admin" / "Sub-admin". */
  generatedBy: string;
};

function generatedLabel(date: Date) {
  return new Intl.DateTimeFormat("en-AU", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Australia/Perth",
  }).format(date);
}

export function manifestTitle(manifest: PassengerManifest) {
  return `${sectorLabel(manifest.sector)} · ${monthLabel(manifest.month)}`;
}

export function manifestPdfFilename(manifest: PassengerManifest) {
  return `Passenger-List-${manifest.sector?.key ?? "All-sectors"}-${manifest.month}.pdf`;
}

/* ------------------------------------------------------------- chrome */

/**
 * The brand band. Fully inline-styled: Chromium renders header templates in an
 * isolated document that ignores the page stylesheet and fonts.
 */
function brandBand(input: ManifestPdfInput, outerStyle: string) {
  const lb = publicPng("loogo.png");
  const drukair = publicPng("drukair_logo.png");
  const logos = [
    lb ? `<img src="${lb}" alt="L&amp;B Global" style="height:14.5mm;width:14.5mm;display:block;" />` : "",
    drukair ? `<img src="${drukair}" alt="Drukair" style="height:12mm;display:block;margin-left:2.5mm;" />` : "",
  ].join("");
  const font = "Arial, Helvetica, sans-serif";
  return `<div style="width:100%;${outerStyle}font-family:${font};-webkit-print-color-adjust:exact;print-color-adjust:exact;">
    <div style="height:${BAND_MM}mm;background:${NAVY};display:flex;align-items:center;padding:0 10mm;">
      <div style="display:flex;align-items:center;background:#fff;border-radius:3mm;padding:1.2mm 3mm 1.2mm 1.5mm;height:16mm;">${logos}</div>
      <div style="margin-left:6mm;flex:1;min-width:0;">
        <div style="font-size:7.5px;letter-spacing:2.2px;font-weight:700;color:${GOLD};text-transform:uppercase;">Passenger manifest</div>
        <div style="font-size:15px;font-weight:700;color:#fff;margin-top:1mm;white-space:nowrap;">${esc(manifestTitle(input.manifest))}</div>
      </div>
      <div style="text-align:right;color:#DCE3F5;font-size:7.5px;line-height:1.55;">
        <div style="font-weight:700;color:#fff;">${esc(getBrand().issuingAgent)} · Drukair charter</div>
        <div>Generated ${esc(generatedLabel(input.generatedAt))} (Perth) by ${esc(input.generatedBy)}</div>
        <div style="color:${GOLD};font-weight:700;letter-spacing:0.6px;">CONFIDENTIAL · CONTAINS PERSONAL DATA</div>
      </div>
    </div>
    <div style="height:1.4mm;background:${GOLD};"></div>
    <div style="height:0.8mm;background:${RED};"></div>
  </div>`;
}

function headerTemplate(input: ManifestPdfInput) {
  return `<style>
    html, body { margin:0; padding:0; width:100%; -webkit-print-color-adjust:exact; print-color-adjust:exact; }
    * { box-sizing:border-box; }
  </style>
  ${brandBand(input, `margin-top:-${CHROME_INSET_MM}mm;`)}`;
}

export function passengerManifestPdfOptions(input: ManifestPdfInput): HtmlToPdfOptions {
  return {
    landscape: true,
    headerTemplate: headerTemplate(input),
    footerTemplate: pdfFooterTemplate({ reference: manifestTitle(input.manifest) }),
    margin: {
      top: `${(BAND_MM + RULES_MM + 6).toFixed(1)}mm`,
      bottom: "15mm",
      left: "0mm",
      right: "0mm",
    },
  };
}

/* --------------------------------------------------------------- body */

function kpi(label: string, value: string, hint = "", accent = NAVY) {
  return `<div class="kpi" style="border-top-color:${accent}">
    <div class="kpi-label">${esc(label)}</div>
    <div class="kpi-value" style="color:${accent}">${esc(value)}</div>
    ${hint ? `<div class="kpi-hint">${esc(hint)}</div>` : ""}
  </div>`;
}

function typePill(r: ManifestRow) {
  const cls = r.passengerKind === "child" ? "pill child" : r.passengerKind === "infant" ? "pill infant" : "pill adult";
  return `<span class="${cls}">${esc(r.passengerType)}</span>`;
}

function statusPill(r: ManifestRow) {
  return isAwaitingPayment(r)
    ? `<span class="pill unpaid">Awaiting payment</span>`
    : `<span class="pill paid">Confirmed</span>`;
}

function cell(primary: string, secondary = "") {
  const top = primary ? esc(primary) : `<span class="dash">—</span>`;
  return `${top}${secondary ? `<div class="sub">${esc(secondary)}</div>` : ""}`;
}

function passengerRow(r: ManifestRow, index: number) {
  const dob = r.dateOfBirth ? `Born ${r.dateOfBirth}` : "";
  const leg = r.leg === "return" ? "Return leg" : "";
  return `<tr>
    <td class="num">${index + 1}</td>
    <td><div class="name">${esc(r.passengerName)}</div>${dob || leg ? `<div class="sub">${esc([dob, leg].filter(Boolean).join(" · "))}</div>` : ""}</td>
    <td>${typePill(r)}</td>
    <td class="mono">${cell(r.passengerRef, r.ticketNumber)}</td>
    <td>${r.passportNumber ? `<span class="mono">${esc(r.passportNumber)}</span>` : `<span class="missing">Missing</span>`}${r.nationality ? `<div class="sub">${esc(r.nationality)}</div>` : ""}</td>
    <td class="contact">${cell(r.phone, r.email)}</td>
    <td class="seat">${r.seat ? esc(r.seat) : `<span class="dash">—</span>`}</td>
    <td>${cell(r.meal)}</td>
    <td>${cell(r.extraBaggage)}</td>
    <td>${cell(r.specialAssistance)}</td>
    <td>${statusPill(r)}</td>
  </tr>`;
}

function flightSection(group: ReturnType<typeof groupRowsByFlight>[number], first: boolean, filtered: boolean) {
  const { flight, rows } = group;
  const s = summariseManifest(rows);
  const pct = loadFactorPct(flight.seatedCount, flight.totalSeats);
  const catering = [
    `Veg ${s.vegMeals}`,
    `Non-veg ${s.nonVegMeals}`,
    s.noMealPreference ? `No preference ${s.noMealPreference}` : "",
    s.allergies ? `Allergies ${s.allergies}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return `<section class="flight${first ? "" : " new-page"}">
    <div class="flight-band">
      <div class="flight-id">
        <div class="flight-no">${esc(flight.flightNumber)}</div>
        <div class="flight-route">${esc(flight.origin)} <span class="arrow">→</span> ${esc(flight.destination)}</div>
      </div>
      <div class="flight-when">
        <div class="label">Departure</div>
        <div class="value">${esc(formatFlightDateTime(flight.departureAt))}</div>
      </div>
      <div class="flight-when">
        <div class="label">${filtered ? "Listed / on board" : "Passengers"}</div>
        <div class="value">${filtered ? `${rows.length} of ${flight.passengerCount}` : flight.passengerCount}</div>
      </div>
      <div class="flight-when">
        <div class="label">Seats sold</div>
        <div class="value">${flight.seatedCount} / ${flight.totalSeats} <span class="pct">${pct}%</span></div>
        <div class="bar"><span style="width:${pct}%"></span></div>
      </div>
      <div class="flight-when wide">
        <div class="label">Catering (listed)</div>
        <div class="value small">${esc(catering)}</div>
      </div>
    </div>
    <table>
      <colgroup>
        <col style="width:4%"/><col style="width:14%"/><col style="width:6%"/><col style="width:10%"/>
        <col style="width:10%"/><col style="width:13%"/><col style="width:5%"/><col style="width:12%"/>
        <col style="width:8%"/><col style="width:9%"/><col style="width:9%"/>
      </colgroup>
      <thead><tr>
        <th>#</th><th>Passenger</th><th>Type</th><th>Ref / Ticket</th><th>Passport</th>
        <th>Contact</th><th>Seat</th><th>Meal</th><th>Extra bag</th><th>Assistance</th><th>Status</th>
      </tr></thead>
      <tbody>${rows.map(passengerRow).join("")}</tbody>
    </table>
  </section>`;
}

/**
 * `screen`: the print view opened in a browser tab, where Chromium's margin
 * chrome doesn't exist, so the brand band is drawn at the top of the page.
 */
export function renderPassengerManifestHtml(input: ManifestPdfInput, variant: "pdf" | "screen" = "pdf") {
  const { manifest, rows, filters } = input;
  const s = summariseManifest(rows);
  // Seats sold is the real load of the flights in scope, not of the filtered rows.
  const scopeFlights = manifest.flights.filter((f) => !filters.flightId || f.id === filters.flightId);
  const capacity = scopeFlights.reduce((n, f) => n + f.totalSeats, 0);
  const seatsSold = scopeFlights.reduce((n, f) => n + f.seatedCount, 0);
  const filterLines = describeManifestFilters(filters, manifest.flights);
  const groups = groupRowsByFlight(manifest.flights, rows);
  const flightCount = filterLines.length ? groups.length : scopeFlights.length;

  const kpis = [
    kpi("Passengers", String(s.passengers), `${s.bookings} booking${s.bookings === 1 ? "" : "s"} · ${flightCount} flight${flightCount === 1 ? "" : "s"}`),
    kpi("Adults · Children · Infants", `${s.adults} · ${s.children} · ${s.infants}`, "Infants travel without a seat"),
    kpi("Seats sold", capacity ? `${seatsSold} / ${capacity}` : String(seatsSold), capacity ? `${loadFactorPct(seatsSold, capacity)}% full` : ""),
    kpi("Awaiting payment", String(s.awaiting), s.awaiting ? "Seats held on unpaid bank transfers" : "Everyone has paid", s.awaiting ? RED : NAVY),
    kpi("Meals · veg / non-veg", `${s.vegMeals} / ${s.nonVegMeals}`, `${s.noMealPreference} no preference · ${s.allergies} with allergies`),
    kpi("Extra baggage", s.extraBaggage ? `${s.extraBaggage} pax` : "None", s.extraBaggageKg ? `${s.extraBaggageKg} kg in total` : ""),
    kpi("Special assistance", String(s.assistance), "Wheelchair, language or other needs"),
    kpi("Missing passports", String(s.missingPassport), s.missingPassport ? "Collect before check-in" : "All passports on file", s.missingPassport ? RED : NAVY),
  ].join("");

  const body =
    groups.length === 0
      ? `<div class="empty">No passengers ${filterLines.length ? "match these filters" : `are booked on ${esc(manifestTitle(manifest))}`}.</div>`
      : groups.map((g, i) => flightSection(g, i === 0, filterLines.length > 0)).join("");

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8" />
<title>${esc(`Passenger list — ${manifestTitle(manifest)}`)}</title>
<style>
  @page { size: A4 landscape; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  body { font-family: ${PDF_FONT_FAMILY}; color: ${INK}; font-size: 8.2px; line-height: 1.35; padding: 0 10mm; }
  .intro { display: flex; align-items: flex-end; justify-content: space-between; gap: 6mm; margin-bottom: 4mm; }
  .intro h1 { margin: 0; font-size: 17px; color: ${NAVY_DEEP}; letter-spacing: -0.2px; }
  .intro p { margin: 1mm 0 0; color: ${MUTED}; font-size: 8.5px; }
  .filters { background: ${CREAM}; border-left: 3px solid ${GOLD}; padding: 2mm 3mm; font-size: 8px; color: ${INK}; max-width: 120mm; }
  .filters b { color: ${NAVY}; }
  .kpis { display: grid; grid-template-columns: repeat(8, 1fr); gap: 2.2mm; margin-bottom: 5mm; }
  .kpi { border: 1px solid ${LINE}; border-top: 2.5px solid ${NAVY}; border-radius: 2mm; padding: 2.4mm 2.6mm; background: #fff; }
  .kpi-label { font-size: 6.6px; letter-spacing: 0.9px; text-transform: uppercase; color: ${MUTED}; font-weight: 700; }
  .kpi-value { font-size: 12.5px; font-weight: 700; margin-top: 1mm; line-height: 1.2; }
  .kpi-hint { font-size: 7px; color: ${MUTED}; margin-top: 0.6mm; }
  .flight.new-page { break-before: page; }
  .flight-band { display: flex; align-items: stretch; gap: 0; background: ${CREAM}; border-left: 4px solid ${RED}; border-radius: 1.5mm; margin-bottom: 2.5mm; break-after: avoid; }
  .flight-band > div { padding: 2.4mm 4mm; border-right: 1px solid rgba(26,55,129,0.12); }
  .flight-band > div:last-child { border-right: 0; }
  .flight-id { min-width: 40mm; }
  .flight-no { font-size: 14px; font-weight: 700; color: ${NAVY_DEEP}; }
  .flight-route { font-size: 9px; font-weight: 700; color: ${NAVY}; letter-spacing: 0.5px; }
  .arrow { color: ${RED}; }
  .flight-when .label { font-size: 6.4px; text-transform: uppercase; letter-spacing: 0.9px; color: ${MUTED}; font-weight: 700; }
  .flight-when .value { font-size: 10px; font-weight: 700; color: ${INK}; margin-top: 0.8mm; white-space: nowrap; }
  .flight-when .value.small { font-size: 8.5px; white-space: normal; }
  .flight-when.wide { flex: 1; }
  .pct { color: ${NAVY}; font-size: 8px; margin-left: 1mm; }
  .bar { height: 1.3mm; width: 30mm; background: rgba(26,55,129,0.14); border-radius: 1mm; margin-top: 1mm; overflow: hidden; }
  .bar span { display: block; height: 100%; background: linear-gradient(90deg, ${NAVY}, ${RED}); }
  table { width: 100%; border-collapse: separate; border-spacing: 0; table-layout: fixed; }
  thead { display: table-header-group; }
  th { background: ${NAVY}; color: #fff; text-align: left; font-size: 6.8px; letter-spacing: 0.8px; text-transform: uppercase; padding: 2mm 1.8mm; font-weight: 700; }
  th:first-child { border-top-left-radius: 1.5mm; }
  th:last-child { border-top-right-radius: 1.5mm; }
  td { padding: 1.7mm 1.8mm; border-bottom: 1px solid ${LINE}; vertical-align: top; word-wrap: break-word; overflow-wrap: anywhere; }
  tbody tr:nth-child(even) td { background: ${ZEBRA}; }
  tr { break-inside: avoid; }
  .num { color: ${MUTED}; font-variant-numeric: tabular-nums; }
  .name { font-weight: 700; font-size: 8.8px; color: ${NAVY_DEEP}; }
  .sub { color: ${MUTED}; font-size: 7.2px; margin-top: 0.4mm; }
  /* References and passports: bold, evenly spaced digits — easy to read aloud at check-in. */
  .mono { font-weight: 700; font-size: 8.2px; letter-spacing: 0.3px; font-variant-numeric: tabular-nums; color: ${INK}; }
  .mono .sub { font-weight: 400; letter-spacing: 0; color: ${MUTED}; }
  .contact { font-size: 7.6px; }
  .seat { font-weight: 700; color: ${NAVY}; font-size: 9px; }
  .dash { color: #B3BACB; }
  .missing { color: ${RED}; font-weight: 700; font-size: 7.4px; text-transform: uppercase; letter-spacing: 0.5px; }
  .pill { display: inline-block; border-radius: 9px; padding: 0.5mm 2mm; font-size: 6.8px; font-weight: 700; white-space: nowrap; }
  .pill.adult { background: rgba(26,55,129,0.10); color: ${NAVY}; }
  .pill.child { background: rgba(250,205,23,0.30); color: #6B5300; }
  .pill.infant { background: ${CREAM}; color: #8A5A00; border: 1px solid rgba(138,90,0,0.25); }
  .pill.paid { background: rgba(22,128,61,0.12); color: #146C35; }
  .pill.unpaid { background: rgba(172,7,7,0.10); color: ${RED}; }
  .empty { border: 1px dashed ${LINE}; padding: 14mm; text-align: center; color: ${MUTED}; font-size: 10px; border-radius: 2mm; }
  .end { margin-top: 4mm; color: ${MUTED}; font-size: 7px; text-align: right; }
  body.screen { background: #fff; }
  body.screen .screen-band { margin: 0 -10mm 6mm; }
  /* Sized for paper; enlarge on screen so it's readable without zooming. */
  @media screen { body.screen { zoom: 1.3; max-width: 1100px; margin: 0 auto; } }
</style></head>
<body${variant === "screen" ? ' class="screen"' : ""}>
  ${variant === "screen" ? `<div class="screen-band">${brandBand(input, "")}</div>` : ""}
  <div class="intro">
    <div>
      <h1>${esc(manifestTitle(manifest))}</h1>
      <p>Live bookings only: confirmed, plus unpaid bank transfers whose seats are still held. Cancelled and expired bookings are not listed.</p>
    </div>
    ${filterLines.length ? `<div class="filters"><b>Filtered:</b> ${esc(filterLines.join(" · "))}</div>` : ""}
  </div>
  <div class="kpis">${kpis}</div>
  ${body}
  <div class="end">End of list · ${s.passengers} passenger${s.passengers === 1 ? "" : "s"}</div>
</body></html>`;
}
