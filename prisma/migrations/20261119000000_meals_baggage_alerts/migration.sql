-- Client change requests (Nov 2026):
--   * staff alert on every new online booking (Booking.staffNotifiedAt)
--   * per-passenger meal preference
--   * online extra baggage purchase (admin-priced options, at checkout or later)
-- Additive and nullable/defaulted, so it is safe to deploy ahead of the code.

ALTER TABLE "Booking" ADD COLUMN "staffNotifiedAt" TIMESTAMP(3);
-- Existing bookings predate the alert — never alert for them retroactively.
UPDATE "Booking" SET "staffNotifiedAt" = "createdAt" WHERE "staffNotifiedAt" IS NULL;

ALTER TABLE "BookingPassenger" ADD COLUMN "mealPreference" TEXT NOT NULL DEFAULT '';
ALTER TABLE "BookingPassenger" ADD COLUMN "mealAllergies" TEXT NOT NULL DEFAULT '';
ALTER TABLE "BookingPassenger" ADD COLUMN "mealNote" TEXT NOT NULL DEFAULT '';
ALTER TABLE "BookingPassenger" ADD COLUMN "extraBaggageKg" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "BookingPassenger" ADD COLUMN "extraBaggageLabel" TEXT NOT NULL DEFAULT '';
ALTER TABLE "BookingPassenger" ADD COLUMN "extraBaggageCents" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "ExtraBaggageOption" (
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "kg" INTEGER NOT NULL,
    "priceCents" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ExtraBaggageOption_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ExtraBaggageOption_active_sortOrder_idx" ON "ExtraBaggageOption"("active", "sortOrder");

CREATE TABLE "BaggagePurchase" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "items" JSONB NOT NULL,
    "subtotalCents" INTEGER NOT NULL,
    "serviceFeeCents" INTEGER NOT NULL DEFAULT 0,
    "amountCents" INTEGER NOT NULL,
    "stripePaymentIntentId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BaggagePurchase_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "BaggagePurchase_stripePaymentIntentId_key" ON "BaggagePurchase"("stripePaymentIntentId");
CREATE INDEX "BaggagePurchase_bookingId_idx" ON "BaggagePurchase"("bookingId");
ALTER TABLE "BaggagePurchase" ADD CONSTRAINT "BaggagePurchase_bookingId_fkey" FOREIGN KEY ("bookingId") REFERENCES "Booking"("id") ON DELETE CASCADE ON UPDATE CASCADE;
