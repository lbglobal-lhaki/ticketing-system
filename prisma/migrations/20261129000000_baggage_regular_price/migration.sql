-- Extra baggage: regular (non-online) price, so customers see "Save AUD …".
ALTER TABLE "ExtraBaggageOption" ADD COLUMN "compareAtPriceCents" INTEGER NOT NULL DEFAULT 0;

-- The client's price list (29 Nov 2026): online price per passenger, per
-- flight, against the regular AUD 25/kg. Loaded only when no options exist
-- yet, so options an admin has already set up are never overwritten.
INSERT INTO "ExtraBaggageOption" ("id", "label", "kg", "priceCents", "compareAtPriceCents", "active", "sortOrder", "createdAt", "updatedAt")
SELECT v.id, v.label, v.kg, v.price, v.regular, true, v.sort, NOW(), NOW()
FROM (VALUES
  ('bagopt_2026_05kg', 'Extra 5 kg',   5,  10000,  12500, 10),
  ('bagopt_2026_10kg', 'Extra 10 kg', 10,  19000,  25000, 20),
  ('bagopt_2026_15kg', 'Extra 15 kg', 15,  28500,  37500, 30),
  ('bagopt_2026_20kg', 'Extra 20 kg', 20,  36000,  50000, 40),
  ('bagopt_2026_25kg', 'Extra 25 kg', 25,  45000,  62500, 50),
  ('bagopt_2026_30kg', 'Extra 30 kg', 30,  54000,  75000, 60),
  ('bagopt_2026_40kg', 'Extra 40 kg', 40,  68000, 100000, 70),
  ('bagopt_2026_50kg', 'Extra 50 kg', 50,  85000, 125000, 80)
) AS v(id, label, kg, price, regular, sort)
WHERE NOT EXISTS (SELECT 1 FROM "ExtraBaggageOption");
