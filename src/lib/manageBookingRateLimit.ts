import { createHash } from "crypto";
import { prisma } from "@/lib/db";

/**
 * Brute-force guard for the public "Manage booking" lookup (booking
 * reference + email). Shares the AdminLoginGuard table under its own key
 * prefix, so no schema change is needed.
 */
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 10;
const LOCKOUT_MS = 30 * 60 * 1000;

function key(ip: string) {
  return createHash("sha256").update(`manage-booking:${ip}`).digest("hex");
}

export async function manageLookupAllowed(ip: string) {
  const row = await prisma.adminLoginGuard.findUnique({ where: { key: key(ip) } });
  return !(row?.lockedUntil && row.lockedUntil.getTime() > Date.now());
}

export async function recordManageLookupFailure(ip: string) {
  const k = key(ip);
  const now = new Date();
  const existing = await prisma.adminLoginGuard.findUnique({ where: { key: k } });
  if (!existing) {
    await prisma.adminLoginGuard.create({
      data: { key: k, failedCount: 1, windowStartedAt: now },
    });
    return;
  }
  const expired = now.getTime() - existing.windowStartedAt.getTime() > WINDOW_MS;
  const failedCount = expired ? 1 : existing.failedCount + 1;
  await prisma.adminLoginGuard.update({
    where: { key: k },
    data: {
      failedCount,
      windowStartedAt: expired ? now : existing.windowStartedAt,
      lockedUntil:
        failedCount >= MAX_FAILURES ? new Date(now.getTime() + LOCKOUT_MS) : existing.lockedUntil,
    },
  });
}
