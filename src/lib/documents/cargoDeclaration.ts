import { CARGO_Q } from "@/lib/cargo/bookingForm";
import {
  CUSTOMS_DETAIL_NOTE,
  DECLARATION_STATEMENT,
  formatActualKg,
  goodsItemsTotalCents,
  readDeclaration,
  readGoodsItems,
  tpnDisplay,
  type CargoDeclaration,
} from "@/lib/cargo/declaration";
import { parseGoodsLines } from "@/lib/cargo/goodsLines";
import { extractCargoShipment, type CargoAnswers } from "@/lib/cargo/parties";
import { formatCargoAnswer } from "@/lib/cargo/submit";
import { headerDataUri, headerHtml, type CargoInvoiceSource } from "@/lib/documents/cargoInvoice";
import { cityName, ICON_GLOBE, ICON_MAIL, ICON_PHONE } from "@/lib/documents/invoiceFields";
import { PDF_FONT_FAMILY } from "@/lib/documents/pdfFonts";

/**
 * Cargo customs declaration — the client's "Nature of goods declaration"
 * form, filled in from the booking: sender / receiver, flight and nature of
 * goods, every item with quantity and declared value, the Bhutan TPN, and the
 * customer's signature and date.
 *
 * Bookings made before itemised declarations still render: items come from
 * the free-text description and the date / signature lines are left blank to
 * be signed by hand.
 */

const NAVY = "#1A3781";
const NAVY_DEEP = "#090946";
const GOLD = "#FACD17";
const SKY = "#4A90D9";
/** The customs form always shows at least this many item rows. */
const MIN_ROWS = 9;

function esc(value: string | number | null | undefined) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function asAnswers(value: unknown): CargoAnswers {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as CargoAnswers) : {};
}

function answer(answers: CargoAnswers, ...keys: string[]) {
  for (const key of keys) {
    const hit = answers[key];
    if (hit == null) continue;
    const text = formatCargoAnswer(hit);
    if (text && text !== "—") return text;
  }
  return "";
}

function aud(cents: number) {
  return `A$${(cents / 100).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function longDate(date: Date | string | null | undefined, timeZone = "Australia/Perth") {
  if (!date) return "";
  const d = typeof date === "string" ? new Date(date) : date;
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-AU", { day: "numeric", month: "long", year: "numeric", timeZone }).format(d);
}

type DeclarationRow = { description: string; qty: string; value: string };

/** Structured items when the booking has them; parsed free text otherwise. */
export function declarationRows(row: Pick<CargoInvoiceSource, "goodsItems" | "answers">): {
  rows: DeclarationRow[];
  totalLabel: string;
  itemised: boolean;
} {
  const items = readGoodsItems(row.goodsItems);
  if (items.length > 0) {
    return {
      rows: items.map((i) => ({ description: i.description, qty: String(i.quantity), value: aud(i.declaredValueCents) })),
      totalLabel: aud(goodsItemsTotalCents(items)),
      itemised: true,
    };
  }
  const answers = asAnswers(row.answers);
  const description = answer(answers, CARGO_Q.description, "Description of Goods");
  const lines = parseGoodsLines(description);
  return {
    rows: lines.map((l) => ({ description: l.description, qty: l.qty, value: "" })),
    totalLabel: answer(answers, CARGO_Q.declaredValue, "Declared Value (AUD)", "Declared Value"),
    itemised: false,
  };
}

function cell(label: string, value: string) {
  return `<td><span class="k">${esc(label)}:</span> ${value ? esc(value) : ""}</td>`;
}

export function renderCargoDeclarationHtml(row: CargoInvoiceSource) {
  const answers = asAnswers(row.answers);
  const shipment = extractCargoShipment({
    id: row.id,
    parcelNumber: row.parcelNumber,
    email: row.email,
    phone: row.phone,
    submitterName: row.submitterName,
    answers,
  });
  const declaration: CargoDeclaration | null = readDeclaration(row.declaration);
  const { rows, totalLabel, itemised } = declarationRows(row);

  const origin = row.flight?.origin || "";
  const destination = row.flight?.destination || "";
  const route = origin && destination
    ? `${cityName(origin)}-${cityName(destination)}`
    : answer(answers, CARGO_Q.direction, "Direction", "Route");
  const originStation = origin
    ? `${cityName(origin)}, ${origin === "PBH" ? "Bhutan" : "Australia"}`
    : "";
  const flightNo = row.flight
    ? `${row.flight.airline} ${row.flight.flightNumber}`.trim()
    : answer(answers, CARGO_Q.flightNumber, "Flight Number");
  const flightDate = row.flight
    ? longDate(row.flight.departureAt, "UTC")
    : answer(answers, CARGO_Q.flightDate, "Flight Date");
  const actualWeight = declaration?.actualWeightKg
    ? formatActualKg(declaration.actualWeightKg)
    : answer(answers, CARGO_Q.actualWeight);
  const boxDimension = declaration?.boxDimensions || answer(answers, CARGO_Q.dimensions, "Dimensions");
  const nature = declaration?.natureOfGoods.length
    ? declaration.natureOfGoods.join(", ")
    : answer(answers, CARGO_Q.classification, "Tick all that apply");

  const tpnText = declaration ? tpnDisplay(declaration) : answer(answers, CARGO_Q.tpn);
  const tpnParty = declaration?.tpnParty ?? (origin === "PBH" ? "sender" : "receiver");
  const sender = shipment.sender;
  const receiver = shipment.receiver;

  const bodyRows = rows
    .map(
      (r, i) => `<tr class="fill">
        <td class="no">${i + 1}</td>
        <td>${esc(r.description)}</td>
        <td class="qty">${esc(r.qty)}</td>
        <td class="val">${esc(r.value)}</td>
      </tr>`,
    )
    .join("");
  // Blank numbered rows are for filling in by hand — only on older bookings.
  const blanks = itemised ? "" : Array.from({ length: Math.max(0, MIN_ROWS - rows.length) }, (_, i) =>
    `<tr><td class="no">${rows.length + i + 1}</td><td></td><td></td><td></td></tr>`,
  ).join("");
  const totalRow = rows.length > 0
    ? `<tr class="total"><td></td><td><strong>Total declared value</strong></td><td class="qty"></td><td class="val"><strong>${esc(totalLabel)}</strong></td></tr>`
    : "";

  const signedDate = declaration?.signedAt ? longDate(declaration.signedAt) : "";
  // Re-checked here: it goes into an attribute, so only a clean PNG data URL.
  const signature =
    declaration?.signatureDataUrl && /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/.test(declaration.signatureDataUrl)
      ? `<img class="sig" src="${declaration.signatureDataUrl}" alt="Signature of ${esc(declaration.signedName)}" />`
      : "";

  return `<!DOCTYPE html>
<html lang="en-AU">
<head>
  <meta charset="utf-8" />
  <title>Cargo Declaration ${esc(row.parcelNumber)}</title>
  <style>
    @page { size: A4; margin: 0; }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; font-family: ${PDF_FONT_FAMILY}; color: #111; background: #e8e8ea;
      -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .sheet { width: 210mm; min-height: 297mm; margin: 16px auto; background: #fff; position: relative; padding-bottom: 28mm; }
    .brand img { display: block; width: 100%; height: auto; }
    .brand-fallback { display: flex; height: 18mm; }
    .brand-fallback .bar { flex: 1; background: ${NAVY}; }
    .brand-fallback .bar.left { flex: 0 0 18mm; }
    .brand-fallback .wordmark { display: flex; align-items: center; padding: 0 10px; font-weight: 700; color: ${NAVY}; font-size: 13px; }
    .pad { padding: 0 14mm; }
    h1 { margin: 8mm 0 3mm; font-size: 24px; font-weight: 800; letter-spacing: 0.01em; }
    .meta { display: flex; justify-content: space-between; font-size: 11.5px; font-weight: 700; margin-bottom: 4mm; color: #333; }
    table.form { width: 100%; border-collapse: collapse; font-size: 11.5px; }
    table.form td, table.form th { border: 1px solid #222; padding: 5px 7px; vertical-align: top; }
    table.form th { background: ${SKY}; color: #0b1a33; text-align: left; font-size: 11.5px; font-weight: 800; letter-spacing: 0.02em; }
    table.form td { width: 50%; }
    table.form .k { font-weight: 700; }
    table.form tr.band td { background: #fff; font-weight: 800; font-size: 12.5px; border-right: 4px solid ${SKY}; }
    table.form tr.tpn td.bt { background: #eef4fc; }
    .note { margin: 5mm 0 4mm; font-family: "Times New Roman", serif; font-style: italic; font-weight: 700; font-size: 12.5px; line-height: 1.35; }
    table.goods { width: 100%; border-collapse: collapse; font-size: 11.5px; }
    table.goods thead { display: table-header-group; }
    table.goods th { text-align: left; font-size: 10.5px; letter-spacing: 0.1em; padding: 0 6px 6px; border-bottom: 1.5px solid #111; }
    table.goods td { border-bottom: 1px solid #222; padding: 6px; height: 8.6mm; vertical-align: middle; }
    table.goods tr { break-inside: avoid; page-break-inside: avoid; }
    table.goods .no { width: 10%; color: #333; }
    table.goods .qty { width: 14%; }
    table.goods .val { width: 22%; text-align: right; }
    table.goods tr.total td { border-top: 1.5px solid #111; border-bottom: 1.5px solid #111; }
    .statement { margin-top: 5mm; font-size: 10.5px; line-height: 1.45; color: #333; }
    .sign { margin-top: 5mm; display: grid; grid-template-columns: 1fr 1.6fr; gap: 10mm; align-items: end; font-size: 12.5px; break-inside: avoid; }
    .sign .line { border-bottom: 1px solid #111; min-height: 9mm; display: flex; align-items: flex-end; padding: 0 2px 2px; }
    .sign .sigline { min-height: 22mm; }
    .sign img.sig { max-height: 20mm; max-width: 100%; display: block; }
    .by { font-size: 10px; color: #444; margin-top: 2mm; text-align: right; }
    .legacy { margin-top: 3mm; font-size: 10px; color: #8a4b00; }
    .foot { position: absolute; left: 14mm; right: 14mm; bottom: 9mm; }
    .foot .rule { height: 2px; background: ${GOLD}; margin-bottom: 7px; }
    .contacts { display: grid; grid-template-columns: 1.15fr 0.9fr 1.1fr; gap: 8px; font-size: 10px; color: #222; font-weight: 600; }
    .contacts .item { display: flex; align-items: center; gap: 7px; }
    .dot { width: 20px; height: 20px; border-radius: 50%; background: ${GOLD}; color: #fff; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
    .dot svg { display: block; }
    @media print { html, body { background: #fff; } .sheet { margin: 0; } }
  </style>
</head>
<body>
  <article class="sheet">
    ${headerHtml(headerDataUri())}
    <div class="pad">
      <h1>CARGO DECLARATION DETAILS</h1>
      <div class="meta">
        <span>CARGO REF: ${esc(row.parcelNumber)}</span>
        <span style="color:${NAVY_DEEP}">${esc(row.productName || "Air cargo")}</span>
      </div>

      <table class="form">
        <tr><th>SHIPPER / SENDER</th><th>CONSIGNEE / RECEIVER</th></tr>
        <tr>${cell("Name", [sender.name, sender.company].filter(Boolean).join(", "))}${cell("Name", [receiver.name, receiver.company].filter(Boolean).join(", "))}</tr>
        <tr>${cell("Address", sender.address)}${cell("Address", receiver.address)}</tr>
        <tr>${cell("Email", sender.email)}${cell("Email", receiver.email)}</tr>
        <tr>${cell("Phone", sender.phone)}${cell("Phone", receiver.phone)}</tr>
        <tr class="tpn">
          ${tpnParty === "sender" ? `<td class="bt"><span class="k">TPN (Bhutan):</span> ${esc(tpnText)}</td><td></td>` : `<td></td><td class="bt"><span class="k">TPN (Bhutan):</span> ${esc(tpnText)}</td>`}
        </tr>
        <tr class="band"><td colspan="2">FLIGHT &amp; NATURE OF GOODS</td></tr>
        <tr>${cell("Route", route)}${cell("Flight No.", flightNo)}</tr>
        <tr>${cell("Flight Date", flightDate)}${cell("Origin Station", originStation)}</tr>
        <tr>${cell("Actual Weight", actualWeight)}${cell("Box Dimension", boxDimension)}</tr>
        <tr>${cell("Nature of Goods", nature)}${cell("Declared Value", totalLabel)}</tr>
      </table>

      <p class="note">${esc(CUSTOMS_DETAIL_NOTE)}</p>

      <table class="goods">
        <thead><tr><th class="no">NO</th><th>DESCRIPTION OF GOODS</th><th class="qty">QTY</th><th class="val">DECLARED VALUE</th></tr></thead>
        <tbody>${bodyRows}${blanks}${totalRow}</tbody>
      </table>

      ${declaration ? `<p class="statement">${esc(DECLARATION_STATEMENT)}</p>` : ""}
      <div class="sign">
        <div><div class="line">Date:&nbsp;${esc(signedDate)}</div></div>
        <div><div class="line sigline">Signature:&nbsp;${signature}</div></div>
      </div>
      ${declaration?.signedName ? `<div class="by">Signed electronically by ${esc(declaration.signedName)}${signedDate ? ` on ${esc(signedDate)}` : ""}${declaration.ipAddress ? ` · recorded from IP ${esc(declaration.ipAddress)}` : ""}</div>` : ""}
      ${
        !itemised
          ? `<p class="legacy">Booked before itemised declarations — please check the items with the customer and sign by hand.</p>`
          : ""
      }
    </div>
    <footer class="foot">
      <div class="rule"></div>
      <div class="contacts">
        <div class="item"><span class="dot">${ICON_PHONE}</span><span>+61 424 919 833 | +61 451 106 077<br>+975 1756 6856 | +975 7778 1399</span></div>
        <div class="item"><span class="dot">${ICON_GLOBE}</span>www.lbglobal.com.au</div>
        <div class="item"><span class="dot">${ICON_MAIL}</span>ticketing@lbglobal.com.au</div>
      </div>
    </footer>
  </article>
</body>
</html>`;
}
