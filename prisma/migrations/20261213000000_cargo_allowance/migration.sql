-- Cargo gets its own share of the payload, so booking cargo no longer takes seats off sale.
ALTER TABLE "Flight" ADD COLUMN "cargoAllowanceKg" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "cargoBlockedKg" INTEGER NOT NULL DEFAULT 0;

-- Existing flights: cargo keeps whatever a full cabin leaves over, and never
-- less than the cargo already booked. Staff set the real figure per flight.
UPDATE "Flight"
SET "cargoAllowanceKg" = GREATEST(
  "cargoBookedKg",
  "cargoPayloadKg" - "totalSeats" * COALESCE(
    (SELECT "passengerPayloadKg" FROM "SiteSetting" WHERE "id" = 'default'),
    100
  )
);
