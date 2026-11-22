-- Admin-editable child/infant fare rates, snapshotted on each checkout quote,
-- and an append-only audit log of admin changes (who, what, from which IP).
--
-- Child stays 75%. Infant moves from 10% to 25% of the adult fare on the
-- client's instruction (Nov 2026). Existing bookings keep their stored
-- fares, and quotes already in checkout keep the 10% they were priced at.
-- Admins can change both rates later on the Pricing & capacity tab.

ALTER TABLE "SiteSetting" ADD COLUMN "childFareRateBps" INTEGER NOT NULL DEFAULT 7500;
ALTER TABLE "SiteSetting" ADD COLUMN "infantFareRateBps" INTEGER NOT NULL DEFAULT 2500;

ALTER TABLE "PriceQuote" ADD COLUMN "childFareRateBps" INTEGER NOT NULL DEFAULT 7500;
ALTER TABLE "PriceQuote" ADD COLUMN "infantFareRateBps" INTEGER NOT NULL DEFAULT 1000;

CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actorRole" TEXT NOT NULL,
    "ipAddress" TEXT NOT NULL DEFAULT '',
    "userAgent" TEXT NOT NULL DEFAULT '',
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL DEFAULT '',
    "entityId" TEXT NOT NULL DEFAULT '',
    "summary" TEXT NOT NULL DEFAULT '',
    "details" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");
CREATE INDEX "AuditLog_action_idx" ON "AuditLog"("action");
CREATE INDEX "AuditLog_entityType_entityId_idx" ON "AuditLog"("entityType", "entityId");

-- First audit entry: the infant rate change made by this deploy.
INSERT INTO "AuditLog" ("id", "actorRole", "action", "entityType", "entityId", "summary", "details")
VALUES (
    'mig_20261122_infant_fare_rate',
    'system',
    'settings.update',
    'settings',
    'default',
    'Infant fare 10% → 25% (client instruction; set by deploy, not by an admin login)',
    '{"changes":{"infantFareRateBps":{"from":1000,"to":2500}},"source":"migration 20261122000000_companion_rates_audit_log"}'
);
