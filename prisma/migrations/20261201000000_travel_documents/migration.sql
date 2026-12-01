-- Passport and visa copies per passenger, plus passport expiry (Border Force requirement, Dec 2026).
-- CreateEnum
CREATE TYPE "TravelDocumentKind" AS ENUM ('passport', 'visa');

-- AlterTable
ALTER TABLE "BookingPassenger" ADD COLUMN     "passportExpiry" TIMESTAMP(3),
ADD COLUMN     "visaNotRequiredReason" TEXT NOT NULL DEFAULT '';

-- CreateTable
CREATE TABLE "TravelDocument" (
    "id" TEXT NOT NULL,
    "kind" "TravelDocumentKind" NOT NULL,
    "stagingKey" TEXT,
    "travellerKey" TEXT NOT NULL DEFAULT '',
    "bookingPassengerId" TEXT,
    "storageKey" TEXT NOT NULL,
    "passengerName" TEXT NOT NULL DEFAULT '',
    "fileName" TEXT NOT NULL,
    "contentType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "uploadedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TravelDocument_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TravelDocument_storageKey_key" ON "TravelDocument"("storageKey");

-- CreateIndex
CREATE INDEX "TravelDocument_stagingKey_travellerKey_idx" ON "TravelDocument"("stagingKey", "travellerKey");

-- CreateIndex
CREATE INDEX "TravelDocument_bookingPassengerId_idx" ON "TravelDocument"("bookingPassengerId");

-- CreateIndex
CREATE INDEX "TravelDocument_createdAt_idx" ON "TravelDocument"("createdAt");

-- AddForeignKey
ALTER TABLE "TravelDocument" ADD CONSTRAINT "TravelDocument_bookingPassengerId_fkey" FOREIGN KEY ("bookingPassengerId") REFERENCES "BookingPassenger"("id") ON DELETE CASCADE ON UPDATE CASCADE;

