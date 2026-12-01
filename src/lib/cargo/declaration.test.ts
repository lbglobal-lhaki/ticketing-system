import test from "node:test";
import assert from "node:assert/strict";
import {
  CARGO_DESCRIPTION_REQUIRED_MESSAGE,
  CARGO_Q,
  buildCargoAnswers,
  cargoBookingFromForm,
  cargoBookingSchema,
  goodsItemsFromForm,
} from "@/lib/cargo/bookingForm";
import {
  goodsItemsSummary,
  goodsItemsTotalCents,
  readDeclaration,
  readGoodsItems,
  signatureProblem,
  tpnPartyForOrigin,
} from "@/lib/cargo/declaration";
import { renderCargoDeclarationHtml } from "@/lib/documents/cargoDeclaration";
import { renderCargoInvoiceHtml, type CargoInvoiceSource } from "@/lib/documents/cargoInvoice";

/** A real PNG header followed by filler, long enough to count as a mark. */
const SIGNATURE = `data:image/png;base64,iVBORw0KGgo${"A".repeat(800)}`;

const base = {
  flightId: "f",
  weightOptionId: "w",
  pieces: "1",
  actualKg: "12.5",
  dimensions: "60 × 40 × 40",
  items: [{ description: "Jacket", quantity: "4", valueAud: "300" }],
  classification: ["Clothing"],
  packaging: "",
  specialHandling: [],
  senderName: "Pema Dorji",
  senderCompany: "",
  senderAddress: "1 Hay St, Perth",
  senderCity: "",
  senderCountry: "",
  senderPhone: "+61 400 000 000",
  senderEmail: "pema@example.com",
  senderPassport: "",
  receiverName: "Karma Wangmo",
  receiverCompany: "",
  receiverAddress: "Thimphu",
  receiverPhone: "+975 17 000 000",
  receiverEmail: "",
  receiverPassport: "",
  relationship: "",
  tpn: "abc-1234",
  noTpn: false,
  noTpnReason: "",
  restricted: [],
  biosecurityDeclared: true,
  insurance: "No",
  insuranceAmountAud: 0,
  paymentMethod: "Bank transfer",
  termsAccepted: true,
  signedName: "Pema Dorji",
  signatureDataUrl: SIGNATURE,
};

const errorAt = (input: unknown, path: string) => {
  const parsed = cargoBookingSchema.safeParse(input);
  if (parsed.success) return null;
  return parsed.error.issues.find((i) => i.path.join(".") === path)?.message ?? null;
};

/* ---------------------------------------------------------------- items */

test("a complete declaration parses, and items become the description and total", () => {
  const parsed = cargoBookingSchema.safeParse({
    ...base,
    items: [
      { description: "Jacket", quantity: "4", valueAud: "300" },
      { description: "Packaged tea", quantity: "3", valueAud: "45.50" },
    ],
  });
  assert.ok(parsed.success, parsed.success ? "" : JSON.stringify(parsed.error.issues));
  assert.deepEqual(parsed.data.goodsItems, [
    { description: "Jacket", quantity: 4, declaredValueCents: 30_000 },
    { description: "Packaged tea", quantity: 3, declaredValueCents: 4_550 },
  ]);
  assert.equal(parsed.data.declaredValueAud, 345.5);
  assert.equal(parsed.data.description, "Jacket – 4 nos. (A$300.00)\nPackaged tea – 3 nos. (A$45.50)");
  assert.equal(parsed.data.tpn, "ABC-1234", "TPN is normalised to upper case");
  assert.equal(parsed.data.actualKg, 12.5);
});

test("each item needs a description (client's wording), a whole-number quantity and a value", () => {
  for (const description of ["", "   ", "-"]) {
    assert.equal(
      errorAt({ ...base, items: [{ description, quantity: "1", valueAud: "1" }] }, "items.0.description"),
      CARGO_DESCRIPTION_REQUIRED_MESSAGE,
    );
  }
  assert.equal(errorAt({ ...base, items: [{ description: "Jacket", quantity: "", valueAud: "1" }] }, "items.0.quantity"), "Quantity must be at least 1");
  assert.equal(errorAt({ ...base, items: [{ description: "Jacket", quantity: "1.5", valueAud: "1" }] }, "items.0.quantity"), "Use a whole number");
  assert.equal(errorAt({ ...base, items: [{ description: "Jacket", quantity: "1", valueAud: "" }] }, "items.0.valueAud"), "Enter the declared value");
  assert.equal(errorAt({ ...base, items: [{ description: "Jacket", quantity: "1", valueAud: "-5" }] }, "items.0.valueAud"), "Declared value cannot be negative");
  assert.equal(errorAt({ ...base, items: [] }, "items"), "Add at least one item");
  assert.equal(
    cargoBookingSchema.safeParse({ ...base, items: [{ description: "Documents", quantity: "1", valueAud: "0" }] }).success,
    true,
    "a declared value of $0 is allowed when entered (e.g. documents)",
  );
});

test("Bhutan Customs' mandatory fields: box dimensions, actual weight, nature of goods", () => {
  assert.match(errorAt({ ...base, dimensions: "" }, "dimensions") ?? "", /box dimensions/);
  assert.match(errorAt({ ...base, actualKg: "" }, "actualKg") ?? "", /actual weight/);
  assert.match(errorAt({ ...base, actualKg: "0" }, "actualKg") ?? "", /actual weight/);
  assert.match(errorAt({ ...base, classification: [] }, "classification") ?? "", /nature of goods/);
});

test("blank item rows posted by the form are ignored, but a lone empty row stays to show the error", () => {
  const fd = new FormData();
  for (const [d, q, v] of [["Jacket", "4", "300"], ["", "", ""], ["Tea", "3", "45"]]) {
    fd.append("itemDescription", d!);
    fd.append("itemQuantity", q!);
    fd.append("itemValueAud", v!);
  }
  assert.deepEqual(goodsItemsFromForm(fd).map((r) => r.description), ["Jacket", "Tea"]);
  const empty = new FormData();
  empty.append("itemDescription", "");
  empty.append("itemQuantity", "");
  empty.append("itemValueAud", "");
  assert.equal(goodsItemsFromForm(empty).length, 1);
});

/* ------------------------------------------------------------------ TPN */

test("TPN belongs to the party in Bhutan", () => {
  assert.equal(tpnPartyForOrigin("PER"), "receiver", "Perth → Paro: receiver is in Bhutan");
  assert.equal(tpnPartyForOrigin("PBH"), "sender", "Paro → Perth: sender is in Bhutan");
});

test("TPN is required unless 'no TPN' is ticked with a reason", () => {
  assert.match(errorAt({ ...base, tpn: "" }, "tpn") ?? "", /Enter the TPN/);
  assert.match(errorAt({ ...base, tpn: "<script>" }, "tpn") ?? "", /letters and numbers/);
  assert.equal(errorAt({ ...base, tpn: "", noTpn: true, noTpnReason: "" }, "noTpnReason"), "Tell us why there is no TPN");
  const ok = cargoBookingSchema.safeParse({ ...base, tpn: "ignored", noTpn: true, noTpnReason: "Individual, not registered" });
  assert.ok(ok.success);
  assert.equal(ok.data.tpn, "", "a TPN typed before ticking 'no TPN' is not kept");
});

/* ------------------------------------------------------------ signature */

test("the signature must be a real PNG of sensible size", () => {
  assert.equal(signatureProblem(SIGNATURE), null);
  assert.match(signatureProblem("") ?? "", /sign/);
  assert.match(signatureProblem("data:image/png;base64,iVBORw0KGgoAAAA") ?? "", /sign/, "a blank canvas is too small");
  assert.match(signatureProblem(`data:image/jpeg;base64,${"A".repeat(900)}`) ?? "", /sign/);
  assert.match(signatureProblem(`data:image/png;base64,${"A".repeat(900)}`) ?? "", /could not be read/, "not a PNG");
  assert.match(signatureProblem(`data:image/png;base64,iVBORw0KGgo${"A".repeat(800)}"onerror=x`) ?? "", /could not be read/);
  assert.match(errorAt({ ...base, signatureDataUrl: "" }, "signatureDataUrl") ?? "", /sign/);
  assert.equal(errorAt({ ...base, signedName: "" }, "signedName"), "Name of the person signing is required");
});

test("the form reader posts the new fields through", () => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(base)) {
    if (Array.isArray(v)) continue;
    if (typeof v === "boolean") {
      if (v) fd.set(k, "on");
    } else fd.set(k, String(v));
  }
  fd.append("classification", "Clothing");
  fd.append("itemDescription", "Jacket");
  fd.append("itemQuantity", "4");
  fd.append("itemValueAud", "300");
  const parsed = cargoBookingFromForm(fd);
  assert.ok(parsed.success, parsed.success ? "" : JSON.stringify(parsed.error.issues));
  assert.equal(parsed.data.goodsItems[0]!.quantity, 4);
  assert.equal(parsed.data.signatureDataUrl, SIGNATURE);
});

/* ------------------------------------------------------- stored answers */

test("answers carry the TPN, actual weight and who signed, for emails and older readers", () => {
  const parsed = cargoBookingSchema.parse(base);
  const answers = buildCargoAnswers(
    parsed,
    { flightNumber: "Drukair KB961", originLabel: "Perth", destinationLabel: "Paro", departureLabel: "9 Dec 2026" },
    { name: "10 kg" },
    10,
  );
  assert.equal(answers[CARGO_Q.tpn], "ABC-1234");
  assert.equal(answers[CARGO_Q.actualWeight], "12.5 kg");
  assert.equal(answers[CARGO_Q.declarationSigned], "Signed by Pema Dorji");
  assert.equal(answers[CARGO_Q.declaredValue], "A$300.00");
  const none = buildCargoAnswers(
    cargoBookingSchema.parse({ ...base, noTpn: true, noTpnReason: "Individual" }),
    { flightNumber: "x", originLabel: "Perth", destinationLabel: "Paro", departureLabel: "" },
    { name: "x" },
    1,
  );
  assert.equal(none[CARGO_Q.tpn], "Not provided — Individual");
});

test("stored JSON is read back tolerantly", () => {
  assert.deepEqual(readGoodsItems([{ description: " Jacket ", quantity: "4", declaredValueCents: 30000 }, { description: "" }, null]), [
    { description: "Jacket", quantity: 4, declaredValueCents: 30_000 },
  ]);
  assert.deepEqual(readGoodsItems("junk"), []);
  assert.equal(readDeclaration(null), null);
  assert.equal(readDeclaration({ tpnParty: "sender" })?.tpnParty, "sender");
  assert.equal(goodsItemsTotalCents([{ description: "a", quantity: 1, declaredValueCents: 150 }, { description: "b", quantity: 2, declaredValueCents: 250 }]), 400);
  assert.equal(goodsItemsSummary([{ description: "Scarf", quantity: 1, declaredValueCents: 2_000 }]), "Scarf – 1 no. (A$20.00)");
});

/* ------------------------------------------------------------ documents */

function cargoRow(over: Partial<CargoInvoiceSource> = {}): CargoInvoiceSource {
  const parsed = cargoBookingSchema.parse({
    ...base,
    items: [
      { description: "Jacket", quantity: "4", valueAud: "300" },
      { description: "<b>Tea</b>", quantity: "3", valueAud: "45" },
    ],
  });
  return {
    id: "c1",
    parcelNumber: "CGO-20261130-ABC123",
    paid: false,
    paidAt: null,
    submitterName: "Pema Dorji",
    email: "pema@example.com",
    phone: "+61 400 000 000",
    answers: buildCargoAnswers(
      parsed,
      { flightNumber: "Drukair KB961", originLabel: "Perth", destinationLabel: "Paro", departureLabel: "9 Dec 2026" },
      { name: "10 kg" },
      10,
    ),
    goodsItems: parsed.goodsItems,
    declaration: {
      version: 1,
      tpnParty: "receiver",
      tpn: "ABC-1234",
      tpnMissingReason: "",
      actualWeightKg: 12.5,
      boxDimensions: "60 × 40 × 40",
      natureOfGoods: ["Clothing", "Food products"],
      signedName: "Pema Dorji",
      signatureDataUrl: SIGNATURE,
      signedAt: "2026-11-30T02:00:00.000Z",
      ipAddress: "1.2.3.4",
      userAgent: "test",
    },
    weightKg: 10,
    pieces: 1,
    quotedCents: 22_000,
    productName: "10 kg",
    createdAt: new Date("2026-11-30T02:00:00Z"),
    submittedAt: new Date("2026-11-30T02:00:00Z"),
    flight: {
      airline: "Drukair",
      flightNumber: "KB961",
      origin: "PER",
      destination: "PBH",
      departureAt: new Date("2026-12-09T09:40:00Z"),
      arrivalAt: new Date("2026-12-09T17:40:00Z"),
    },
    ...over,
  };
}

test("the customs declaration matches the client's form and is filled in", () => {
  const html = renderCargoDeclarationHtml(cargoRow());
  for (const text of [
    "CARGO DECLARTION DETAILS".replace("DECLARTION", "DECLARATION"),
    "SHIPPER / SENDER",
    "CONSIGNEE / RECEIVER",
    "FLIGHT &amp; NATURE OF GOODS",
    "Perth-Paro",
    "Drukair KB961",
    "9 December 2026",
    "Perth, Australia",
    "12.5 kg",
    "60 × 40 × 40",
    "Clothing, Food products",
    "A$345.00",
    "ABC-1234",
    "Please ensure that every item is declared in full detail",
    "Signed electronically by Pema Dorji on 30 November 2026",
  ]) {
    assert.ok(html.includes(text), `missing: ${text}`);
  }
  assert.ok(html.includes(`<img class="sig" src="${SIGNATURE}"`), "signature image is shown");
  assert.ok(html.includes("&lt;b&gt;Tea&lt;/b&gt;") && !html.includes("<b>Tea</b>"), "customer text is escaped");
  // TPN sits under the receiver (Bhutan side) on Perth → Paro.
  assert.match(html, /<tr class="tpn">\s*<td><\/td><td class="bt">/);
});

test("a tampered signature is never put into the document", () => {
  const row = cargoRow();
  const bad = { ...(row.declaration as Record<string, unknown>), signatureDataUrl: 'data:image/png;base64,AAA" onerror="alert(1)' };
  const html = renderCargoDeclarationHtml({ ...row, declaration: bad });
  assert.ok(!html.includes("onerror"));
  assert.ok(!html.includes('<img class="sig"'));
});

test("older bookings without items still render, with lines left to sign by hand", () => {
  const html = renderCargoDeclarationHtml(
    cargoRow({
      goodsItems: null,
      declaration: null,
      answers: { "Cargo description": "T-shirt – 7 nos.\nPackaged tea – 3 boxes", "Declared Cargo Value": "A$120.00" },
    }),
  );
  assert.ok(html.includes("T-shirt") && html.includes("7 nos."));
  assert.ok(html.includes("please check the items with the customer and sign by hand"));
  assert.ok(!html.includes('<img class="sig"'));
});

test("the cargo invoice's goods table shows each item's own quantity and value", () => {
  const html = renderCargoInvoiceHtml(cargoRow());
  assert.ok(html.includes("<td>Jacket</td>") && html.includes("<td>4</td>") && html.includes("<td>A$300.00</td>"));
  assert.ok(html.includes("<strong>A$345.00</strong>"), "total of the items");
});
