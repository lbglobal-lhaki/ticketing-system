"use server";

import { cargoSplitProblem } from "@/lib/cargo/capacity";
import { deleteTravelDocFiles, travelDocFilesFor } from "@/lib/travelDocs/server";
import { formatAud } from "@/lib/pricing";
import { recordAudit } from "@/lib/audit/auditLog";
import { requireAdmin, requireFullAdmin } from "@/lib/adminAuth";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { recordDeletion } from "@/lib/audit/deletionLog";
import { prisma } from "@/lib/db";
import {
  fareTemplateForCabin,
  totalSeatsFromReleases,
} from "@/lib/fares/templates";
import {
  expireQuotesForClosedFare,
  restoreFareAndFlight,
} from "@/lib/booking/inventory";
import { salesClosedFromRemaining } from "@/lib/booking/inventoryPolicy";
import { parseFlightDateTime } from "@/lib/datetime";
import { flightFormSchema, parseFareReleasesFromForm } from "@/lib/validation";
import { z } from "zod";
import {
  formFail,
  zodFieldErrors,
  type FormActionResult,
} from "@/lib/forms/formAction";

function formError(
  message: string,
  fieldErrors?: FormActionResult["fieldErrors"],
): FormActionResult {
  return formFail(message, fieldErrors);
}

/** "" / self-id / missing => no pairing. */
function parseReturnLegFlightId(
  formData: FormData,
  selfId?: string,
): string | null {
  const raw = String(formData.get("returnLegFlightId") ?? "").trim();
  if (!raw || raw === selfId) return null;
  return raw;
}

export async function createFlightAction(
  _prev: FormActionResult | null,
  formData: FormData,
): Promise<FormActionResult> {
  await requireFullAdmin();

  const parsed = flightFormSchema.safeParse({
    airline: formData.get("airline"),
    flightNumber: formData.get("flightNumber"),
    origin: formData.get("origin"),
    destination: formData.get("destination"),
    departureAt: formData.get("departureAt"),
    arrivalAt: formData.get("arrivalAt"),
    cabinClass: formData.get("cabinClass"),
    departureTerminal: formData.get("departureTerminal") ?? undefined,
    arrivalTerminal: formData.get("arrivalTerminal") ?? undefined,
    cargoPayloadKg: formData.get("cargoPayloadKg") ?? undefined,
    cargoAllowanceKg: formData.get("cargoAllowanceKg") ?? undefined,
    cargoBlockedKg: formData.get("cargoBlockedKg") ?? undefined,
  });

  if (!parsed.success) {
    return formError(
      parsed.error.issues[0]?.message ?? "Invalid flight",
      zodFieldErrors(parsed.error),
    );
  }

  const data = parsed.data;
  if (data.origin === data.destination) {
    return formError("From and To must be different", {
      origin: "From and To must be different",
      destination: "From and To must be different",
    });
  }

  let departureAt: Date;
  let arrivalAt: Date;
  try {
    departureAt = parseFlightDateTime(data.departureAt);
    arrivalAt = parseFlightDateTime(data.arrivalAt);
  } catch {
    return formError("Invalid departure or arrival time", {
      departureAt: "Invalid departure or arrival time",
      arrivalAt: "Invalid departure or arrival time",
    });
  }

  if (arrivalAt <= departureAt) {
    return formError("Arrival must be after departure", {
      arrivalAt: "Arrival must be after departure",
    });
  }

  let releases;
  try {
    releases = parseFareReleasesFromForm(formData);
  } catch (e) {
    return formError(e instanceof Error ? e.message : "Invalid fare releases");
  }

  const totals = {
    totalSeats: totalSeatsFromReleases(releases),
    remainingSeats: releases.reduce((s, r) => s + r.remainingSeats, 0),
  };

  const cargo = {
    payloadKg: data.cargoPayloadKg,
    allowanceKg: data.cargoAllowanceKg ?? 0,
    blockedKg: data.cargoBlockedKg ?? 0,
    bookedKg: 0,
  };
  const cargoProblem = cargoSplitProblem(cargo);
  if (cargoProblem) {
    return formError(cargoProblem.message, {
      [cargoProblem.field]: cargoProblem.message,
    });
  }

  const returnLegFlightId = parseReturnLegFlightId(formData);

  await prisma.flight.create({
    data: {
      airline: data.airline,
      flightNumber: data.flightNumber.toUpperCase(),
      origin: data.origin,
      destination: data.destination,
      departureAt,
      arrivalAt,
      departureTerminal: data.departureTerminal,
      arrivalTerminal: data.arrivalTerminal,
      currency: "AUD",
      totalSeats: totals.totalSeats,
      remainingSeats: totals.remainingSeats,
      cargoPayloadKg: cargo.payloadKg,
      cargoAllowanceKg: cargo.allowanceKg,
      cargoBlockedKg: cargo.blockedKg,
      pricingSource: "ticket_types",
      active: true,
      returnLegFlightId,
      fareReleases: {
        create: releases.map((r) => ({
          cabinClass: r.cabinClass,
          name: r.name,
          sortOrder: r.sortOrder,
          totalSeats: r.totalSeats,
          remainingSeats: r.remainingSeats,
          salesClosed: salesClosedFromRemaining(r.remainingSeats),
          priceCents: r.priceCents,
          roundTripPriceCents: r.roundTripPriceCents,
          active: true,
        })),
      },
    },
  });

  revalidatePath("/admin");
  revalidatePath("/flights");
  revalidatePath("/cargo");
  revalidatePath("/");
  await recordAudit({ action: "flight.create", entityType: "flight", formData: formData });
  redirect("/admin?tab=flights&saved=added");
}

export async function updateFlightAction(
  _prev: FormActionResult | null,
  formData: FormData,
): Promise<FormActionResult> {
  await requireFullAdmin();

  const id = String(formData.get("id") ?? "");
  if (!id) return formError("Missing flight");

  const parsed = flightFormSchema.safeParse({
    airline: formData.get("airline"),
    flightNumber: formData.get("flightNumber"),
    origin: formData.get("origin"),
    destination: formData.get("destination"),
    departureAt: formData.get("departureAt"),
    arrivalAt: formData.get("arrivalAt"),
    cabinClass: formData.get("cabinClass"),
    departureTerminal: formData.get("departureTerminal") ?? undefined,
    arrivalTerminal: formData.get("arrivalTerminal") ?? undefined,
    cargoPayloadKg: formData.get("cargoPayloadKg") ?? undefined,
    cargoAllowanceKg: formData.get("cargoAllowanceKg") ?? undefined,
    cargoBlockedKg: formData.get("cargoBlockedKg") ?? undefined,
  });

  if (!parsed.success) {
    return formError(
      parsed.error.issues[0]?.message ?? "Invalid flight",
      zodFieldErrors(parsed.error),
    );
  }

  const data = parsed.data;
  // Same guard as create — editing must not be able to produce PER → PER.
  if (data.origin === data.destination) {
    return formError("From and To must be different", {
      origin: "From and To must be different",
      destination: "From and To must be different",
    });
  }

  let departureAt: Date;
  let arrivalAt: Date;
  try {
    departureAt = parseFlightDateTime(data.departureAt);
    arrivalAt = parseFlightDateTime(data.arrivalAt);
  } catch {
    return formError("Invalid departure or arrival time", {
      departureAt: "Invalid departure or arrival time",
      arrivalAt: "Invalid departure or arrival time",
    });
  }

  if (arrivalAt <= departureAt) {
    return formError("Arrival must be after departure", {
      arrivalAt: "Arrival must be after departure",
    });
  }

  let releases;
  try {
    releases = parseFareReleasesFromForm(formData);
  } catch (e) {
    return formError(e instanceof Error ? e.message : "Invalid fare releases");
  }

  const totals = {
    totalSeats: totalSeatsFromReleases(releases),
    remainingSeats: releases.reduce((s, r) => s + r.remainingSeats, 0),
  };

  const returnLegFlightId = parseReturnLegFlightId(formData, id);

  const existingFlight = await prisma.flight.findFirst({
    where: { id, deletedAt: null },
    select: {
      active: true,
      cargoBookedKg: true,
      cargoAllowanceKg: true,
      cargoBlockedKg: true,
      fareReleases: { select: { id: true } },
    },
  });
  if (!existingFlight) {
    return formError("Flight not found");
  }

  const cargo = {
    payloadKg: data.cargoPayloadKg,
    allowanceKg: data.cargoAllowanceKg ?? existingFlight.cargoAllowanceKg,
    blockedKg: data.cargoBlockedKg ?? existingFlight.cargoBlockedKg,
    bookedKg: existingFlight.cargoBookedKg,
  };
  const cargoProblem = cargoSplitProblem(cargo);
  if (cargoProblem) {
    return formError(cargoProblem.message, {
      [cargoProblem.field]: cargoProblem.message,
    });
  }

  await prisma.$transaction(async (tx) => {
    // Update releases in place so booking/quote FKs stay intact. Recreating
    // every release used to null out fareReleaseId on existing bookings.
    const existingIds = new Set(existingFlight.fareReleases.map((r) => r.id));
    const keptIds = new Set<string>();

    for (const r of releases) {
      const closed = salesClosedFromRemaining(r.remainingSeats);
      const releaseData = {
        cabinClass: r.cabinClass,
        name: r.name,
        sortOrder: r.sortOrder,
        totalSeats: r.totalSeats,
        remainingSeats: r.remainingSeats,
        salesClosed: closed,
        priceCents: r.priceCents,
        roundTripPriceCents: r.roundTripPriceCents,
        active: true,
      };
      if (r.id && existingIds.has(r.id)) {
        await tx.fareRelease.update({
          where: { id: r.id },
          data: releaseData,
        });
        keptIds.add(r.id);
        if (closed) {
          await expireQuotesForClosedFare(tx, r.id);
        }
      } else {
        const created = await tx.fareRelease.create({
          data: { flightId: id, ...releaseData },
        });
        keptIds.add(created.id);
      }
    }

    const removedIds = existingFlight.fareReleases
      .map((r) => r.id)
      .filter((releaseId) => !keptIds.has(releaseId));
    if (removedIds.length > 0) {
      // Soft-disable referenced releases; delete only when nothing points at them.
      for (const releaseId of removedIds) {
        const [bookingRefs, quoteRefs] = await Promise.all([
          tx.booking.count({
            where: {
              OR: [
                { fareReleaseId: releaseId },
                { returnFareReleaseId: releaseId },
              ],
            },
          }),
          tx.priceQuote.count({
            where: {
              OR: [
                { fareReleaseId: releaseId },
                { returnFareReleaseId: releaseId },
              ],
            },
          }),
        ]);
        if (bookingRefs + quoteRefs > 0) {
          await tx.fareRelease.update({
            where: { id: releaseId },
            data: { active: false, remainingSeats: 0 },
          });
        } else {
          await tx.fareRelease.delete({ where: { id: releaseId } });
        }
      }
    }

    await tx.flight.update({
      where: { id },
      data: {
        airline: data.airline,
        flightNumber: data.flightNumber.toUpperCase(),
        origin: data.origin,
        destination: data.destination,
        departureAt,
        arrivalAt,
        departureTerminal: data.departureTerminal,
        arrivalTerminal: data.arrivalTerminal,
        totalSeats: totals.totalSeats,
        remainingSeats: totals.remainingSeats,
        cargoPayloadKg: cargo.payloadKg,
        cargoAllowanceKg: cargo.allowanceKg,
        cargoBlockedKg: cargo.blockedKg,
        pricingSource: "ticket_types",
        // Preserve hidden/removed status — editing must not republish a flight.
        active: existingFlight.active,
        returnLegFlightId,
      },
    });
  });

  revalidatePath("/admin");
  revalidatePath("/flights");
  revalidatePath("/cargo");
  revalidatePath("/");
  await recordAudit({ action: "flight.update", entityType: "flight", formData: formData });
  redirect("/admin?tab=flights&saved=updated");
}

/** Quick price update for one fare release (one-way or round-trip). */
export async function updateFarePriceAction(formData: FormData) {
  await requireFullAdmin();

  const parsed = z
    .object({
      id: z.string().min(1),
      priceAud: z.coerce.number().min(0),
      priceKind: z.enum(["one_way", "round_trip"]).default("one_way"),
    })
    .safeParse({
      id: formData.get("id"),
      priceAud: formData.get("priceAud"),
      priceKind: formData.get("priceKind") || "one_way",
    });

  if (!parsed.success) {
    redirect(
      `/admin?tab=flights&error=${encodeURIComponent(parsed.error.issues[0]?.message ?? "Invalid price")}`,
    );
  }

  const priceCents = Math.round(parsed.data.priceAud * 100);
  const before = await prisma.fareRelease.findUnique({
    where: { id: parsed.data.id },
    select: {
      name: true,
      cabinClass: true,
      priceCents: true,
      roundTripPriceCents: true,
      flight: { select: { flightNumber: true, departureAt: true } },
    },
  });
  await prisma.fareRelease.update({
    where: { id: parsed.data.id },
    data:
      parsed.data.priceKind === "round_trip"
        ? { roundTripPriceCents: priceCents }
        : { priceCents },
  });

  const oldCents =
    parsed.data.priceKind === "round_trip" ? before?.roundTripPriceCents : before?.priceCents;
  await recordAudit({
    action: "fare.price_update",
    entityType: "fare",
    entityId: parsed.data.id,
    summary: `${before?.flight.flightNumber ?? "Flight"} ${before?.name ?? "fare"} (${before?.cabinClass ?? ""}, ${parsed.data.priceKind.replace("_", "-")}): ${formatAud(oldCents ?? 0)} → ${formatAud(priceCents)}`,
    details: {
      priceKind: parsed.data.priceKind,
      changes: { priceCents: { from: oldCents ?? null, to: priceCents } },
      flightDeparture: before?.flight.departureAt.toISOString() ?? null,
    },
  });

  revalidatePath("/admin");
  revalidatePath("/flights");
  revalidatePath("/");
  redirect("/admin?tab=flights&saved=price");
}

/**
 * Sets one price across every flight that shares a fare-tier name — e.g. set
 * "Early Bird" business once and it applies to all 30 business flights in
 * the schedule, instead of opening each flight individually. Scope can be
 * narrowed to only flights still missing a price (the common "finish
 * pricing the reseeded schedule" case) or forced onto every match.
 */
export async function bulkUpdateFareTierPriceAction(formData: FormData) {
  await requireFullAdmin();

  const parsed = z
    .object({
      cabinClass: z.enum(["economy", "business"]),
      tierName: z.string().min(1),
      priceAud: z.coerce.number().min(0),
      onlyUnpriced: z.coerce.boolean().default(false),
      priceKind: z.enum(["one_way", "round_trip"]).default("one_way"),
    })
    .safeParse({
      cabinClass: formData.get("cabinClass"),
      tierName: formData.get("tierName"),
      priceAud: formData.get("priceAud"),
      onlyUnpriced: formData.get("onlyUnpriced") === "true",
      priceKind: formData.get("priceKind") || "one_way",
    });

  if (!parsed.success) {
    redirect(
      `/admin?tab=flights&error=${encodeURIComponent(parsed.error.issues[0]?.message ?? "Invalid bulk price")}`,
    );
  }

  const { cabinClass, tierName, priceAud, onlyUnpriced, priceKind } =
    parsed.data;
  const priceCents = Math.round(priceAud * 100);
  const isRoundTrip = priceKind === "round_trip";

  const result = await prisma.fareRelease.updateMany({
    where: {
      name: tierName,
      // Cabin now lives on the release itself, so this no longer has to hop
      // through the flight — and it correctly leaves the other cabin's
      // same-named tiers ("Early Bird" exists in both) untouched.
      cabinClass,
      flight: { deletedAt: null },
      ...(onlyUnpriced
        ? isRoundTrip
          ? { roundTripPriceCents: 0 }
          : { priceCents: 0 }
        : {}),
    },
    data: isRoundTrip
      ? { roundTripPriceCents: priceCents }
      : { priceCents },
  });

  revalidatePath("/admin");
  revalidatePath("/flights");
  revalidatePath("/");
  await recordAudit({ action: "fare.bulk_price_update", entityType: "fare", formData: formData });
  redirect(
    `/admin?tab=flights&saved=bulk-price&count=${result.count}`,
  );
}

export async function removeFlightAction(formData: FormData) {
  await requireFullAdmin();
  const id = String(formData.get("id") ?? "");
  if (!id) redirect("/admin?error=Missing+flight");

  await prisma.flight.updateMany({
    where: { id, deletedAt: null },
    data: { active: false },
  });

  revalidatePath("/admin");
  revalidatePath("/flights");
  revalidatePath("/");
  await recordAudit({ action: "flight.hide", entityType: "flight", formData: formData });
  redirect("/admin?tab=flights&saved=removed");
}

export async function restoreFlightAction(formData: FormData) {
  await requireFullAdmin();
  const id = String(formData.get("id") ?? "");
  if (!id) redirect("/admin?error=Missing+flight");

  await prisma.flight.updateMany({
    where: { id, deletedAt: null },
    data: { active: true },
  });

  revalidatePath("/admin");
  revalidatePath("/flights");
  revalidatePath("/");
  await recordAudit({ action: "flight.unhide", entityType: "flight", formData: formData });
  redirect("/admin?tab=flights&saved=restored");
}

function flightIdsFrom(formData: FormData) {
  return Array.from(
    new Set(formData.getAll("id").map((v) => String(v).trim()).filter(Boolean)),
  );
}

function revalidateFlightPages() {
  revalidatePath("/admin");
  revalidatePath("/flights");
  revalidatePath("/");
}

/**
 * Moves one or many flights to the admin Deleted tab (accepts one or many
 * `id` fields — powers both the row Delete button and bulk-select delete).
 * Nothing is erased: the flight is hidden from customers and every booking,
 * invoice and fare on it stays exactly as it is, so Restore puts it back.
 */
export async function deleteFlightAction(formData: FormData) {
  await requireFullAdmin();
  const ids = flightIdsFrom(formData);
  if (ids.length === 0) redirect("/admin?tab=flights&error=Missing+flight");

  const flights = await prisma.flight.findMany({
    where: { id: { in: ids }, deletedAt: null },
    select: { id: true, active: true },
  });
  if (flights.length === 0) {
    redirect("/admin?tab=flights&error=Flight(s)+not+found+or+already+deleted");
  }

  const deletedAt = new Date();
  await prisma.$transaction(
    flights.map((f) =>
      prisma.flight.update({
        where: { id: f.id },
        data: { deletedAt, activeBeforeDelete: f.active, active: false },
      }),
    ),
  );

  revalidateFlightPages();
  await recordAudit({ action: "flight.trash", entityType: "flight", formData: formData });
  redirect(
    `/admin?tab=flights&saved=${flights.length > 1 ? "flights-trashed" : "flight-trashed"}`,
  );
}

/** Brings flights back from the Deleted tab, live or hidden as they were. */
export async function restoreDeletedFlightAction(formData: FormData) {
  await requireAdmin();
  const ids = flightIdsFrom(formData);
  if (ids.length === 0) redirect("/admin?tab=deleted&error=Missing+flight");

  const flights = await prisma.flight.findMany({
    where: { id: { in: ids }, deletedAt: { not: null } },
    select: { id: true, activeBeforeDelete: true },
  });
  if (flights.length === 0) {
    redirect("/admin?tab=deleted&error=Flight(s)+not+found+in+the+Deleted+tab");
  }

  await prisma.$transaction(
    flights.map((f) =>
      prisma.flight.update({
        where: { id: f.id },
        data: {
          deletedAt: null,
          active: f.activeBeforeDelete ?? false,
          activeBeforeDelete: null,
        },
      }),
    ),
  );

  revalidateFlightPages();
  await recordAudit({ action: "flight.restore", entityType: "flight", formData: formData });
  redirect(
    `/admin?tab=deleted&saved=${flights.length > 1 ? "flights-restored" : "flight-restored"}`,
  );
}

/**
 * Permanently deletes flights that are already in the Deleted tab. Any
 * bookings still pointing at them (as the outbound or return leg) — and their
 * invoices — are deleted along with them; each of those is recorded in the
 * Deleted log first so nothing disappears without a trace. Cargo bookings
 * keep their record and simply lose the flight link.
 */
export async function purgeFlightAction(formData: FormData) {
  await requireAdmin();
  const requested = flightIdsFrom(formData);
  if (requested.length === 0) redirect("/admin?tab=deleted&error=Missing+flight");

  // Only flights already in the Deleted tab can be erased.
  const flights = await prisma.flight.findMany({
    where: { id: { in: requested }, deletedAt: { not: null } },
    select: { id: true },
  });
  if (flights.length === 0) {
    redirect("/admin?tab=deleted&error=Flight(s)+not+found+in+the+Deleted+tab");
  }
  const ids = flights.map((f) => f.id);

  const idSet = new Set(ids);
  const bookings = await prisma.booking.findMany({
    where: { OR: [{ flightId: { in: ids } }, { returnFlightId: { in: ids } }] },
    include: {
      invoice: true,
      flight: { select: { airline: true, flightNumber: true } },
    },
  });

  let docFiles: string[] = [];
  await prisma.$transaction(
    async (tx) => {
      for (const booking of bookings) {
        // If only one leg of a round-trip is being deleted, return seats on
        // the surviving flight so inventory isn't stuck "sold".
        if (
          booking.status !== "hold_expired" &&
          booking.seatsBooked > 0
        ) {
          const outboundGone = idSet.has(booking.flightId);
          const returnGone = booking.returnFlightId
            ? idSet.has(booking.returnFlightId)
            : true;
          if (!outboundGone && booking.fareReleaseId) {
            await restoreFareAndFlight(
              tx,
              booking.flightId,
              booking.fareReleaseId,
              booking.seatsBooked,
            );
          }
          if (
            !returnGone &&
            booking.returnFlightId &&
            booking.returnFareReleaseId
          ) {
            await restoreFareAndFlight(
              tx,
              booking.returnFlightId,
              booking.returnFareReleaseId,
              booking.seatsBooked,
            );
          }
        }

        if (booking.invoice) {
          await recordDeletion(
            {
              entityType: "invoice",
              entityId: booking.invoice.id,
              label: booking.invoice.invoiceNumber,
              summary: `Erased when flight ${booking.flight.airline} ${booking.flight.flightNumber} was permanently deleted`,
              snapshot: booking.invoice,
            },
            tx,
          );
        }
        await recordDeletion(
          {
            entityType: "booking",
            entityId: booking.id,
            label: booking.bookingRef,
            summary: `${booking.passengerName} · erased when flight ${booking.flight.airline} ${booking.flight.flightNumber} was permanently deleted`,
            snapshot: booking,
          },
          tx,
        );
      }

      if (bookings.length) {
        docFiles = await travelDocFilesFor(tx, { bookingIds: bookings.map((b) => b.id) });
        // Cascades each booking's invoice via the Invoice.bookingId FK.
        await tx.booking.deleteMany({
          where: { id: { in: bookings.map((b) => b.id) } },
        });
      }
      await tx.demandEvent.deleteMany({ where: { flightId: { in: ids } } });
      await tx.priceQuote.deleteMany({
        where: { OR: [{ flightId: { in: ids } }, { returnFlightId: { in: ids } }] },
      });
      // Cascades fareReleases via the FareRelease.flightId FK; clears any
      // round-trip pairing pointing at these via onDelete: SetNull.
      await tx.flight.deleteMany({ where: { id: { in: ids } } });
    },
    { maxWait: 20_000, timeout: 60_000 },
  );
  // Passport / visa files of the erased bookings (rows went with them).
  await deleteTravelDocFiles(docFiles);

  revalidateFlightPages();
  await recordAudit({ action: "flight.delete_permanently", entityType: "flight", formData: formData });
  redirect(
    `/admin?tab=deleted&saved=${flights.length > 1 ? "flights-deleted" : "deleted"}`,
  );
}

export async function getDefaultFareTemplateAction(cabin: string) {
  await requireFullAdmin();
  return fareTemplateForCabin(cabin);
}
