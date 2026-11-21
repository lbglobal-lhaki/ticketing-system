/**
 * Splits a free-text "Description of goods" into one row per item for the
 * cargo invoice's CARGO DETAILS table.
 *
 * Customers write this in many shapes, e.g.
 *   "T-shirt – 7 nos.\nPackaged tea – 3 boxes"        (one item per line)
 *   "Rice - 5 kg; Chilli powder - 2 packets"          (separated)
 *   "Beaten Maize-1 Chilli Powder-1 Black Tea (Tea Leave)-1"   (all run together)
 *
 * An item is "<name> <dash or colon> <number> [unit]". Text we cannot split
 * with confidence is kept as one row, so nothing the customer typed is lost.
 */

export type GoodsLine = {
  description: string;
  /** e.g. "7 nos.", "5 kg", "1". Empty when the customer gave none. */
  qty: string;
};

const UNIT =
  "(?:nos?\\.?|no\\.|pcs?\\.?|pieces?|kgs?|g|grams?|lbs?|litres?|liters?|l|ml|packets?|pkts?|packs?|boxe?s|box|bottles?|bags?|units?|sets?|pairs?|cartons?|ctns?|jars?|tins?|cans?|dozens?|doz)";

/** "<name> - 7 nos." with the item ending at a separator, a space or the end. */
const ITEM = new RegExp(
  `\\s*(.+?)\\s*[-–—:]\\s*(\\d+(?:[.,]\\d+)?(?:\\s*${UNIT}(?![a-z]))?)\\s*(?=[,;/|]|\\s|$)[,;/|]?`,
  "giy",
);

function clean(text: string) {
  return text.replace(/\s+/g, " ").replace(/^[\s,;/|•*-]+|[\s,;/|]+$/g, "").trim();
}

/** Try to read a whole chunk as consecutive "<name> - <qty>" items. */
function splitChunk(chunk: string): GoodsLine[] {
  const text = chunk.trim();
  if (!text) return [];
  const items: GoodsLine[] = [];
  ITEM.lastIndex = 0;
  let consumed = 0;
  let m: RegExpExecArray | null;
  while ((m = ITEM.exec(text)) !== null) {
    if (m[0].length === 0) break;
    consumed = ITEM.lastIndex;
    const description = clean(m[1] ?? "");
    if (!description) return [{ description: clean(text), qty: "" }];
    items.push({ description, qty: clean(m[2] ?? "") });
    if (consumed >= text.length) break;
  }
  const rest = clean(text.slice(consumed));
  if (items.length === 0) return [{ description: clean(text), qty: "" }];
  // Trailing words with no quantity become their own row instead of vanishing.
  if (rest) items.push({ description: rest, qty: "" });
  return items;
}

export function parseGoodsLines(description: string | null | undefined): GoodsLine[] {
  const text = String(description ?? "").replace(/\r\n?/g, "\n").trim();
  if (!text) return [];
  return text
    .split(/\n+|;\s*/)
    .flatMap(splitChunk)
    .filter((l) => l.description);
}
