/**
 * Cargo customs declaration, as required by Bhutan Customs (client request,
 * Nov 2026) and laid out on the "Nature of goods declaration" form:
 *
 * - every item listed separately with quantity and declared value;
 * - box dimensions, actual weight and nature of goods;
 * - the Bhutan-side party's TPN (Taxpayer Number), or why there is none;
 * - the customer's signature, name and date.
 *
 * Pure and browser-safe: the booking form and the server share these rules.
 */

export const CARGO_ITEMS_MAX = 200;
export const CARGO_ITEM_DESCRIPTION_MAX = 300;
export const CARGO_ITEM_QUANTITY_MAX = 100_000;
export const TPN_MAX = 20;
export const TPN_REASON_MAX = 200;
/** Data-URL length ceiling (~225 KB PNG) — a signature is far smaller. */
export const SIGNATURE_MAX_CHARS = 300_000;
/** A blank canvas encodes to well under this; any real mark is larger. */
export const SIGNATURE_MIN_CHARS = 600;

/** The client's wording, printed on the form and the declaration. */
export const CUSTOMS_DETAIL_NOTE =
  "Please ensure that every item is declared in full detail for customs clearance. Failure to provide an accurate and detailed description of the goods may result in delays or the items being held by Customs.";

/** What the customer agrees to by signing. */
export const DECLARATION_STATEMENT =
  "I declare that the information in this form is true and complete, that every item in this shipment is listed above with its quantity and value, and that the shipment contains no undeclared or prohibited goods. I understand that a false or incomplete declaration may delay my cargo or result in it being held by Customs.";

export type CargoGoodsItem = {
  description: string;
  quantity: number;
  declaredValueCents: number;
};

/** The party in Bhutan, whose TPN customs needs. */
export type CargoTpnParty = "sender" | "receiver";

export type CargoDeclaration = {
  version: 1;
  tpnParty: CargoTpnParty;
  /** "" when the customer said they have none. */
  tpn: string;
  tpnMissingReason: string;
  actualWeightKg: number;
  boxDimensions: string;
  natureOfGoods: string[];
  signedName: string;
  signatureDataUrl: string;
  /** ISO timestamp, set by the server. */
  signedAt: string;
  ipAddress: string;
  userAgent: string;
};

/** Perth → Paro: the receiver is in Bhutan. Paro → Perth: the sender is. */
export function tpnPartyForOrigin(originCode: string): CargoTpnParty {
  return originCode.trim().toUpperCase() === "PBH" ? "sender" : "receiver";
}

export function tpnPartyLabel(party: CargoTpnParty) {
  return party === "sender" ? "Sender (in Bhutan)" : "Receiver (in Bhutan)";
}

/** Letters, digits, spaces, "-" and "/" — loose on purpose; formats vary. */
export const TPN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 /-]{2,19}$/;

export function normaliseTpn(raw: string) {
  return raw.trim().replace(/\s+/g, " ").toUpperCase();
}

export function goodsItemsTotalCents(items: CargoGoodsItem[]) {
  return items.reduce((sum, i) => sum + Math.max(0, i.declaredValueCents), 0);
}

export function goodsItemsQuantity(items: CargoGoodsItem[]) {
  return items.reduce((sum, i) => sum + Math.max(0, i.quantity), 0);
}

function aud(cents: number) {
  return `A$${(cents / 100).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * One line per item, e.g. "Jacket – 4 nos. (A$300.00)". Stored as the
 * booking's description so emails, the admin view and older readers keep
 * working unchanged.
 */
export function goodsItemsSummary(items: CargoGoodsItem[]) {
  return items
    .map((i) => `${i.description} – ${i.quantity} ${i.quantity === 1 ? "no." : "nos."} (${aud(i.declaredValueCents)})`)
    .join("\n");
}

/**
 * Accepts only a PNG data URL of sensible size. Returns an error message, or
 * null when it is fine. The PNG magic bytes are checked so arbitrary data
 * can't be stored as a "signature".
 */
export function signatureProblem(dataUrl: string): string | null {
  const prefix = "data:image/png;base64,";
  if (!dataUrl || !dataUrl.startsWith(prefix)) return "Please sign the declaration";
  if (dataUrl.length > SIGNATURE_MAX_CHARS) return "That signature is too large — please clear it and sign again";
  if (dataUrl.length < SIGNATURE_MIN_CHARS) return "Please sign the declaration";
  const b64 = dataUrl.slice(prefix.length);
  if (!/^[A-Za-z0-9+/]+=*$/.test(b64)) return "That signature could not be read — please sign again";
  // "\x89PNG" encodes to "iVBORw0KGgo" in base64.
  if (!b64.startsWith("iVBORw0KGgo")) return "That signature could not be read — please sign again";
  return null;
}

/** Tolerant reader for stored JSON (documents, admin). */
export function readGoodsItems(raw: unknown): CargoGoodsItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((r) => {
      const o = (r ?? {}) as Record<string, unknown>;
      return {
        description: String(o.description ?? "").trim(),
        quantity: Math.max(0, Math.floor(Number(o.quantity) || 0)),
        declaredValueCents: Math.max(0, Math.round(Number(o.declaredValueCents) || 0)),
      };
    })
    .filter((i) => i.description);
}

export function readDeclaration(raw: unknown): CargoDeclaration | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const str = (k: string) => String(o[k] ?? "");
  return {
    version: 1,
    tpnParty: o.tpnParty === "sender" ? "sender" : "receiver",
    tpn: str("tpn"),
    tpnMissingReason: str("tpnMissingReason"),
    actualWeightKg: Math.max(0, Number(o.actualWeightKg) || 0),
    boxDimensions: str("boxDimensions"),
    natureOfGoods: Array.isArray(o.natureOfGoods) ? o.natureOfGoods.map(String) : [],
    signedName: str("signedName"),
    signatureDataUrl: str("signatureDataUrl"),
    signedAt: str("signedAt"),
    ipAddress: str("ipAddress"),
    userAgent: str("userAgent"),
  };
}

/** "ABC1234" or "Not provided — individual, not registered". */
export function tpnDisplay(d: Pick<CargoDeclaration, "tpn" | "tpnMissingReason">) {
  return d.tpn || (d.tpnMissingReason ? `Not provided — ${d.tpnMissingReason}` : "");
}

/** Kilograms with up to one decimal: "12.5 kg". */
export function formatActualKg(kg: number) {
  return `${Number(kg.toFixed(1)).toLocaleString("en-AU")} kg`;
}
