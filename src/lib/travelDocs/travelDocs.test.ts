import test from "node:test";
import assert from "node:assert/strict";
import {
  addMonthsYmd,
  cleanFileName,
  missingTravelDocs,
  passportExpiryCheck,
  passportMinExpiry,
  sniffDocType,
  visaExemptionFrom,
  ymdToStoredDate,
} from "@/lib/travelDocs/rules";

test("adding months clamps to the end of shorter months", () => {
  assert.equal(addMonthsYmd("2026-12-09", 6), "2027-06-09");
  assert.equal(addMonthsYmd("2026-08-31", 6), "2027-02-28");
  assert.equal(addMonthsYmd("2027-08-31", 6), "2028-02-29", "leap year");
  assert.equal(addMonthsYmd("2026-07-15", 6), "2027-01-15", "crosses the year");
  assert.equal(addMonthsYmd("not a date", 6), "");
});

test("passport must be valid 6 months after the travel date", () => {
  const travel = "2026-12-09";
  assert.equal(passportMinExpiry(travel), "2027-06-09");
  assert.deepEqual(passportExpiryCheck("2027-06-09", travel, "Pema Dorji"), { ymd: "2027-06-09", error: null }, "exactly 6 months is accepted");
  assert.deepEqual(passportExpiryCheck("2031-01-01", travel, "Pema Dorji"), { ymd: "2031-01-01", error: null });
  const short = passportExpiryCheck("2027-06-08", travel, "Pema Dorji");
  assert.match(short.error ?? "", /^Pema Dorji's passport expires on 8 June? 2027\. It must be valid until at least 9 June? 2027/);
  assert.match(passportExpiryCheck("2026-01-01", travel, "Pema Dorji").error ?? "", /renew the passport/, "already expired");
  assert.equal(passportExpiryCheck("", travel, "Pema Dorji").error, "Enter Pema Dorji's passport expiry date");
  assert.equal(passportExpiryCheck("2027-02-30", travel, "Pema Dorji").error, "Enter a valid passport expiry date");
  assert.equal(ymdToStoredDate("2027-06-09")?.toISOString(), "2027-06-09T12:00:00.000Z");
});

const bytes = (...b: number[]) => new Uint8Array(b);

test("file type comes from the file's own bytes, not its name", () => {
  assert.equal(sniffDocType(bytes(0xff, 0xd8, 0xff, 0xe0))?.contentType, "image/jpeg");
  assert.equal(sniffDocType(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a))?.contentType, "image/png");
  assert.equal(sniffDocType(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))?.contentType, "image/webp");
  assert.equal(sniffDocType(new TextEncoder().encode("%PDF-1.7"))?.contentType, "application/pdf");
  for (const evil of ["<html><script>", "<svg onload=x>", "MZ\x90\0", "PK\x03\x04", "%PD"]) {
    assert.equal(sniffDocType(new TextEncoder().encode(evil)), null, `refuses ${JSON.stringify(evil)}`);
  }
});

test("stored file names are readable but safe", () => {
  assert.equal(cleanFileName("C:\\Users\\me\\Passport scan (1).PDF", "pdf"), "Passport scan (1).pdf");
  assert.equal(cleanFileName("../../etc/passwd", "jpg"), "passwd.jpg");
  assert.equal(cleanFileName('<img src=x onerror="a">.png', "png"), "img srcx onerrora.png");
  assert.equal(cleanFileName("", "pdf"), "document.pdf");
  assert.equal(cleanFileName("x".repeat(300) + ".jpg", "jpg").length, 84);
});

test("'no visa needed' takes one of the listed reasons, or Other with words", () => {
  assert.deepEqual(visaExemptionFrom("", ""), { reason: "", error: null });
  assert.deepEqual(visaExemptionFrom("Citizen of the destination country", ""), { reason: "Citizen of the destination country", error: null });
  assert.deepEqual(visaExemptionFrom("Other", "  Diplomatic   passport "), { reason: "Other: Diplomatic passport", error: null });
  assert.equal(visaExemptionFrom("Other", "").error, "Tell us why no visa is needed");
  assert.equal(visaExemptionFrom("I just don't want to", "").error, "Choose why no visa is needed", "free text can't pose as a listed reason");
});

test("every passenger needs a passport; a visa unless exempt", () => {
  const travellers = [
    { key: "a", label: "Pema Dorji", visaExemptReason: "" },
    { key: "b", label: "Baby Dorji", visaExemptReason: "Citizen of the destination country" },
  ];
  assert.deepEqual(missingTravelDocs(travellers, []), {
    passportDoc_a: "Upload a copy of Pema Dorji's passport",
    visaDoc_a: 'Upload Pema Dorji\'s visa grant, or tick "No visa needed"',
    passportDoc_b: "Upload a copy of Baby Dorji's passport",
  });
  assert.deepEqual(
    missingTravelDocs(travellers, [
      { travellerKey: "a", kind: "passport" },
      { travellerKey: "a", kind: "visa" },
      { travellerKey: "b", kind: "passport" },
    ]),
    {},
  );
  assert.ok(
    "visaDoc_a" in missingTravelDocs(travellers, [{ travellerKey: "a", kind: "passport" }, { travellerKey: "b", kind: "visa" }]),
    "another passenger's visa doesn't count",
  );
});
