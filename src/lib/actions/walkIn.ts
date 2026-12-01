"use server";

import { diffFields, recordAudit } from "@/lib/audit/auditLog";
import {
  computeStaffBookingTotals,
  describeGst,
  gstModeLabel,
  staffGstInEffect,
  staffGstRule,
  type GstMode,
} from "@/lib/pricing/staffGst";
import { getCompanionFareRates } from "@/lib/settings";
import { requireAdmin } from "@/lib/adminAuth";

import { isRedirectError } from "next/dist/client/components/redirect-error";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  bankHoldExpiresAt,
  makeAccessToken,
  makeInvoiceNumber,
} from "@/lib/branding";
import {
  allocateBookingRefs,
  allocatePassengerDocumentIds,
  allocateTicketNumbers,
  retryOnUniqueConflict,
} from "@/lib/booking/documentIds";
import { extraBaggageCentsForBags } from "@/lib/pricing/baggage";
import {
  NO_EXTRA_BAGGAGE,
  flightsOnTrip,
  pickFromOption,
  type ExtraBaggagePick,
} from "@/lib/booking/extraBaggage";
import { listSellableExtraBaggageOptions } from "@/lib/booking/extraBaggage.server";
import { passportExpiryCheck, visaExemptionFrom } from "@/lib/travelDocs/rules";
import {
  deleteTravelDocFiles,
  linkStagedDocuments,
  missingStagedDocuments,
  travelDocFilesFor,
  walkInStagingKey,
} from "@/lib/travelDocs/server";
import { listTicketTypeBaggageAllocations } from "@/lib/fares/baggageAllowance.server";
import {
  resolveBaggageAllowance,
  snapshotFromAllowance,
} from "@/lib/fares/baggageAllowance";
import { recordDeletion } from "@/lib/audit/deletionLog";
import { prisma } from "@/lib/db";
import {
  buildRouteLabel,
  defaultEndorsementText,
  defaultFareCalculationLine,
  defaultInvoiceIdentity,
} from "@/lib/documents/invoiceFields";
import {
  decrementFareAndFlight,
  restoreFareAndFlight,
} from "@/lib/booking/inventory";
import {
  bookingNeedsSeatReclaim,
  reclaimExpiredBookingHold,
} from "@/lib/booking/reactivateHold";
import {
  allocatesSeat,
  applyCatalogueCompanionFares,
  keepStoredCompanionFares,
  assertChildInfantAges,
  parseCompanionTravellersResult,
  partyFareCents,
  type TravellerDetail,
} from "@/lib/booking/passengers";
import { specialAssistanceToJson } from "@/lib/booking/specialAssistance";
import { resolveEditedSectors } from "@/lib/booking/editSectors";
import { parseDateTimeLocal, parseFlightDateTime, toFlightYmd } from "@/lib/datetime";
import { fareIsOpenForSale, getCurrentFareRelease } from "@/lib/fares/current";
import { matchingReturnRelease } from "@/lib/fares/ticketTypes";
import {
  cabinLabel,
  cabinsOnFlight,
  parseCabin,
  seatsByCabin,
} from "@/lib/fares/templates";
import {
  getBankTransferDetails,
  isBankTransferConfigured,
} from "@/lib/payments/bank";
import {
  resolveAdultLegFares,
} from "@/lib/pricing/service";
import { z } from "zod";
import {
  failFromUnknown,
  formFail,
  FormValidationError,
  zodFieldErrors,
  type FormActionResult,
} from "@/lib/forms/formAction";

/**
 * Booking writes make many sequential round trips (passengers, ticket numbers,
 * seats, invoice) to the hosted database; Prisma's 5 s default is too short
 * for a large party. Same limits as cancel / delete / baggage purchase.
 */
const BOOKING_TX_OPTIONS = { maxWait: 20_000, timeout: 60_000 } as const;

const walkInSchema = z.object({
  flightId: z.string().min(1, "Select a flight"),
  returnFlightId: z.string().optional().or(z.literal("")),
  fareProductId: z.string().optional().or(z.literal("")),
  cabinClass: z.enum(["economy", "business"]).default("economy"),
  passengerName: z.string().trim().min(2, "Enter the passenger's name").max(120),
  email: z.string().trim().email("Enter a valid email"),
  passengerPhone: z.string().trim().max(40).optional().or(z.literal("")),
  passportNumber: z.string().trim().max(40).optional().or(z.literal("")),
  nationality: z.string().trim().max(60).optional().or(z.literal("")),
  paymentMethod: z.enum(["cash", "card", "bank_transfer"]),
  extraBaggageKg: z.coerce.number().int().min(0).max(20).default(0),
  bookingSource: z.enum(["walk_in", "online"]).default("walk_in"),
  customPriceAud: z.string().trim().optional().or(z.literal("")),
  // Absent = follow the automatic rule (lib/pricing/staffGst).
  gstMode: z.enum(["none", "exclusive", "inclusive"]).optional(),
  customGstAud: z.string().trim().optional().or(z.literal("")),
});

const CUSTOM_FLIGHT_VALUE = "__custom__";

const customFlightSchema = z.object({
  airline: z.string().trim().min(2).max(80),
  flightNumber: z.string().trim().min(2).max(16),
  origin: z.string().trim().length(3).transform((v) => v.toUpperCase()),
  destination: z.string().trim().length(3).transform((v) => v.toUpperCase()),
  departureAt: z.string().min(1),
  arrivalAt: z.string().min(1),
  priceAud: z.coerce.number().min(0).max(100000),
});

/**
 * Resolves the flightId a walk-in leg should book against. If the admin
 * picked "Custom flight (not in system)", parses the inline fields and
 * creates a one-off, hidden Flight row (sized exactly to `seats`, priced at
 * the admin-entered amount) so the rest of the booking flow — pricing,
 * seat decrement, invoice — works exactly like any other flight.
 */
async function resolveLegFlightId(
  formData: FormData,
  prefix: "outbound" | "return",
  selectedId: string,
  seats: number,
  /** Cabin the one-off leg sells — its single fare release carries it. */
  cabinClass: "economy" | "business",
  /** Ids of rows created here, so a failed booking can roll them back. */
  createdIds: string[],
): Promise<string> {
  if (selectedId !== CUSTOM_FLIGHT_VALUE) return selectedId;

  const parsed = customFlightSchema.safeParse({
    airline: formData.get(`${prefix}CustomAirline`),
    flightNumber: formData.get(`${prefix}CustomFlightNumber`),
    origin: formData.get(`${prefix}CustomOrigin`),
    destination: formData.get(`${prefix}CustomDestination`),
    departureAt: formData.get(`${prefix}CustomDepartureAt`),
    arrivalAt: formData.get(`${prefix}CustomArrivalAt`),
    priceAud: formData.get(`${prefix}CustomPriceAud`) || "0",
  });
  if (!parsed.success) {
    const mapped: Record<string, string> = {
      airline: `${prefix}CustomAirline`,
      flightNumber: `${prefix}CustomFlightNumber`,
      origin: `${prefix}CustomOrigin`,
      destination: `${prefix}CustomDestination`,
      departureAt: `${prefix}CustomDepartureAt`,
      arrivalAt: `${prefix}CustomArrivalAt`,
      priceAud: `${prefix}CustomPriceAud`,
    };
    const errors: Record<string, string> = {};
    for (const [key, message] of Object.entries(zodFieldErrors(parsed.error))) {
      errors[mapped[key] ?? `${prefix}Custom${key}`] = message;
    }
    throw new FormValidationError(
      `Custom ${prefix} flight: ${parsed.error.issues[0]?.message ?? "invalid details"}`,
      errors,
    );
  }
  const data = parsed.data;
  if (data.origin === data.destination) {
    throw new FormValidationError(`Custom ${prefix} flight: From and To must be different`, {
      [`${prefix}CustomOrigin`]: "From and To must be different",
      [`${prefix}CustomDestination`]: "From and To must be different",
    });
  }
  let departureAt: Date;
  let arrivalAt: Date;
  try {
    departureAt = parseFlightDateTime(data.departureAt);
    arrivalAt = parseFlightDateTime(data.arrivalAt);
  } catch {
    throw new FormValidationError(
      `Custom ${prefix} flight: invalid departure or arrival time`,
      {
        [`${prefix}CustomDepartureAt`]: "Invalid departure or arrival time",
        [`${prefix}CustomArrivalAt`]: "Invalid departure or arrival time",
      },
    );
  }
  if (arrivalAt <= departureAt) {
    throw new FormValidationError(
      `Custom ${prefix} flight: arrival must be after departure`,
      { [`${prefix}CustomArrivalAt`]: "Arrival must be after departure" },
    );
  }
  if (data.priceAud <= 0) {
    throw new FormValidationError(`Custom ${prefix} flight: enter a price above $0`, {
      [`${prefix}CustomPriceAud`]: "Enter a price above $0",
    });
  }

  const flight = await prisma.flight.create({
    data: {
      airline: data.airline,
      flightNumber: data.flightNumber.toUpperCase(),
      origin: data.origin,
      destination: data.destination,
      departureAt,
      arrivalAt,
      currency: "AUD",
      totalSeats: seats,
      remainingSeats: seats,
      // Hidden from public search/results — only reachable via this booking.
      active: false,
      fareReleases: {
        create: {
          cabinClass,
          name: "Walk-in fare",
          sortOrder: 1,
          totalSeats: seats,
          remainingSeats: seats,
          // Custom legs are priced per direction (one-way field). RT walk-ins
          // sum both legs' one-way amounts via resolveAdultLegFares(customPerLeg).
          priceCents: Math.round(data.priceAud * 100),
          roundTripPriceCents: Math.round(data.priceAud * 100),
          active: true,
        },
      },
    },
  });
  createdIds.push(flight.id);
  return flight.id;
}

function readHoldExpiresAt(formData: FormData, fallbackHours = 48): Date {
  const raw = String(formData.get("holdExpiresAt") ?? "").trim();
  const tzRaw = Number(formData.get("tzOffsetMinutes"));
  const tzOffsetMinutes = Number.isFinite(tzRaw) ? tzRaw : 0;
  if (!raw) {
    return bankHoldExpiresAt(new Date(), fallbackHours);
  }
  let at: Date;
  try {
    at = parseDateTimeLocal(raw, tzOffsetMinutes);
  } catch {
    throw new FormValidationError("Invalid hold expiry date/time", {
      holdExpiresAt: "Invalid hold expiry date/time",
    });
  }
  if (at.getTime() <= Date.now()) {
    throw new FormValidationError("Hold expiry must be in the future", {
      holdExpiresAt: "Hold expiry must be in the future",
    });
  }
  return at;
}

async function decrementSeats(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  flightId: string,
  fareReleaseId: string,
  seats: number,
) {
  const fareUpdated = await tx.fareRelease.updateMany({
    where: { id: fareReleaseId, remainingSeats: { gte: seats } },
    data: { remainingSeats: { decrement: seats } },
  });
  if (fareUpdated.count !== 1) {
    throw new Error("Not enough seats in this fare release");
  }
  const flightUpdated = await tx.flight.updateMany({
    where: { id: flightId, remainingSeats: { gte: seats } },
    data: { remainingSeats: { decrement: seats } },
  });
  if (flightUpdated.count !== 1) {
    throw new Error("Not enough seats remaining");
  }
}

export async function createWalkInBookingAction(
  _prev: FormActionResult | null,
  formData: FormData,
): Promise<FormActionResult> {
  await requireAdmin();

  const parsed = walkInSchema.safeParse({
    flightId: formData.get("flightId"),
    returnFlightId: formData.get("returnFlightId") || "",
    fareProductId: formData.get("fareProductId") || "",
    cabinClass: formData.get("cabinClass") || "economy",
    passengerName: formData.get("passengerName"),
    email: formData.get("email"),
    passengerPhone: formData.get("passengerPhone") || "",
    passportNumber: formData.get("passportNumber") || "",
    nationality: formData.get("nationality") || "",
    paymentMethod: formData.get("paymentMethod"),
    extraBaggageKg: formData.get("extraBaggageKg") || "0",
    bookingSource: formData.get("bookingSource") || "walk_in",
    customPriceAud: formData.get("customPriceAud") || "",
    gstMode: formData.get("gstMode") || undefined,
    customGstAud: formData.get("customGstAud") || "",
  });

  if (!parsed.success) {
    return formFail(
      parsed.error.issues[0]?.message ?? "Please fix the highlighted fields",
      zodFieldErrors(parsed.error),
    );
  }

  const companionsResult = parseCompanionTravellersResult(formData);
  if (!companionsResult.ok) {
    return formFail(companionsResult.error, companionsResult.fieldErrors);
  }
  const companions = companionsResult.value;

  // Seats = primary adult + extra adults + children. Infants take no seat.
  const seatsBooked = 1 + companions.seatedCount;
  if (seatsBooked < 1 || seatsBooked > 9) {
    return formFail(
      "Seated travellers (adults + children) must be between 1 and 9",
    );
  }

  // Border Force: every passenger's passport copy, and a visa grant unless
  // staff recorded why none is needed. Uploaded on the form against a staging
  // token; checked here and attached to the passengers when the booking saves.
  const docStagingToken = String(formData.get("docStagingToken") ?? "").trim();
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(docStagingToken)) {
    return formFail("This form has expired — please refresh the page and upload the documents again");
  }
  const docStagingKey = walkInStagingKey(docStagingToken);
  const postedKeys = (key: string, count: number) => {
    const values = formData.getAll(key).map((v) => String(v).trim());
    return Array.from({ length: count }, (_, i) => values[i] ?? "");
  };
  // Same order as the passengers are created: lead, extra adults, children, infants.
  const docTravellers = [
    { key: "lead", name: String(parsed.data.passengerName ?? "").trim() || "the lead passenger" },
    ...postedKeys("extraPassengerDocKey", companions.adults.length).map((key, i) => ({ key, name: companions.adults[i]!.fullName || `adult ${i + 2}` })),
    ...postedKeys("childPassengerDocKey", companions.children.length).map((key, i) => ({ key, name: companions.children[i]!.fullName || `child ${i + 1}` })),
    ...postedKeys("infantPassengerDocKey", companions.infants.length).map((key, i) => ({ key, name: companions.infants[i]!.fullName || `infant ${i + 1}` })),
  ];
  const docErrors: Record<string, string> = {};
  const visaReasons: string[] = [];
  for (const t of docTravellers) {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(t.key)) {
      return formFail("Please refresh the page and upload the documents again");
    }
    const exempt = formData.get(`noVisa_${t.key}`) === "on"
      ? visaExemptionFrom(String(formData.get(`visaReason_${t.key}`) ?? ""), String(formData.get(`visaReasonOther_${t.key}`) ?? ""))
      : { reason: "", error: null };
    if (formData.get(`noVisa_${t.key}`) === "on" && !exempt.reason) {
      docErrors[`visaReason_${t.key}`] = exempt.error ?? "Choose why no visa is needed";
    }
    visaReasons.push(exempt.reason);
  }
  Object.assign(
    docErrors,
    await missingStagedDocuments(
      docStagingKey,
      docTravellers.map((t, i) => ({ key: t.key, label: t.name, visaExemptReason: visaReasons[i]! })),
    ),
  );
  // Reported together with the passport-expiry check, once the flight (and so
  // the travel date) is known — see below.

  const data = {
    ...parsed.data,
    seatsBooked,
  };
  if (data.paymentMethod === "bank_transfer" && !isBankTransferConfigured()) {
    return formFail(
      "Bank details not configured for walk-in bank transfer",
      { paymentMethod: "Bank details are not configured" },
    );
  }

  // Admin-entered custom total airfare — optional. When set, it fully
  // replaces whatever the system would otherwise charge (the flight's fare
  // release price, or a selected fare tier override), for this booking only.
  const customPriceRaw = data.customPriceAud?.trim();
  let customTotalCents: number | null = null;
  if (customPriceRaw) {
    const amount = Number(customPriceRaw);
    if (!Number.isFinite(amount) || amount < 0) {
      return formFail("Custom price must be a valid amount ($0 or more)", {
        customPriceAud: "Custom price must be a valid amount ($0 or more)",
      });
    }
    customTotalCents = Math.round(amount * 100);
  }

  // A "Custom flight (not in system)" leg is inserted before the rest of the
  // booking is validated, so anything that fails afterwards (unpriced fare,
  // mismatched return route, bad hold expiry) would otherwise leave a hidden
  // stray flight behind on every retry. Track them and roll back.
  const createdCustomFlightIds: string[] = [];
  let bookingCreated = false;

  try {
    /*
     * One flight sells both cabins now, so every lookup below has to be scoped
     * to one. An optional ticket-type pick (fareProductId = a FareRelease id on
     * the outbound flight) must belong to the cabin the form chose.
     */
    const cabinClass = parseCabin(data.cabinClass);

    const flightId = await resolveLegFlightId(
      formData,
      "outbound",
      data.flightId,
      data.seatsBooked,
      cabinClass,
      createdCustomFlightIds,
    );
    const returnFlightId = data.returnFlightId
      ? await resolveLegFlightId(
          formData,
          "return",
          data.returnFlightId,
          data.seatsBooked,
          cabinClass,
          createdCustomFlightIds,
        )
      : "";

    const flight = await prisma.flight.findFirst({
      where: { id: flightId, deletedAt: null },
      include: { fareReleases: { orderBy: { sortOrder: "asc" } } },
    });
    if (!flight) throw new Error("Flight not found");
    assertChildInfantAges(companions.all, flight.departureAt);
    // Every passport problem at once: missing copies / visa reasons (above)
    // and expiry dates. Thrown, not returned, so a custom flight created
    // above is rolled back.
    const travelYmd = toFlightYmd(flight.departureAt);
    const passportProblems: Record<string, string> = { ...docErrors };
    const passportExpiries = docTravellers.map((t) => {
      const check = passportExpiryCheck(String(formData.get(`passportExpiry_${t.key}`) ?? ""), travelYmd, t.name);
      if (check.error) passportProblems[`passportExpiry_${t.key}`] = check.error;
      return check.ymd;
    });
    if (Object.keys(passportProblems).length > 0) {
      throw new FormValidationError(Object.values(passportProblems)[0]!, passportProblems);
    }

    // A custom admin price replaces the total outright — the flight's own fare
    // release then only needs to exist (to decrement seats against), it
    // doesn't need to be priced itself.
    const usingCustomPrice = customTotalCents !== null;
    const skipsSystemFarePricing = usingCustomPrice;
    const isRoundTrip = Boolean(returnFlightId);

    if (!cabinsOnFlight(flight.fareReleases).includes(cabinClass)) {
      throw new Error(
        `Outbound flight does not sell ${cabinLabel(cabinClass)} class`,
      );
    }
    const pickedRelease = data.fareProductId
      ? flight.fareReleases.find((r) => r.id === data.fareProductId && r.active)
      : null;
    if (data.fareProductId && !pickedRelease) {
      throw new Error(
        "Selected ticket type isn't on this flight any more — pick it again",
      );
    }
    if (pickedRelease && parseCabin(pickedRelease.cabinClass) !== cabinClass) {
      throw new Error(
        `Selected ticket type is ${cabinLabel(pickedRelease.cabinClass)}, but the booking is ${cabinLabel(cabinClass)}`,
      );
    }
    if (pickedRelease && !fareIsOpenForSale(pickedRelease)) {
      throw new Error(`${pickedRelease.name} is closed for sale`);
    }
    if (pickedRelease && pickedRelease.remainingSeats < data.seatsBooked) {
      throw new Error(`Not enough seats left on ${pickedRelease.name}`);
    }
    const outboundCurrent =
      pickedRelease ??
      getCurrentFareRelease(flight.fareReleases, cabinClass, {
        roundTrip: isRoundTrip,
      });
    if (!outboundCurrent) {
      throw new Error(
        `Outbound flight has no active ${cabinLabel(cabinClass)} fare release`,
      );
    }
    if (!skipsSystemFarePricing) {
      const outboundNeeded = isRoundTrip
        ? outboundCurrent.roundTripPriceCents
        : outboundCurrent.priceCents;
      if (outboundNeeded <= 0) {
        throw new Error(
          isRoundTrip
            ? `${outboundCurrent.name} has no round-trip price — set one in Flights, pick another ticket type, or enter a custom price below`
            : `${outboundCurrent.name} has no one-way price — set one in Flights, pick another ticket type, or enter a custom price below`,
        );
      }
    }

    let returnFlight = null;
    let returnCurrent = null;
    if (returnFlightId) {
      returnFlight = await prisma.flight.findFirst({
        where: { id: returnFlightId, deletedAt: null },
        include: { fareReleases: { orderBy: { sortOrder: "asc" } } },
      });
      if (!returnFlight) throw new Error("Return flight not found");
      if (returnFlight.departureAt <= flight.departureAt) {
        throw new Error(
          "Return flight must depart after the outbound flight",
        );
      }
      if (
        returnFlight.origin !== flight.destination ||
        returnFlight.destination !== flight.origin
      ) {
        throw new Error(
          "Return flight must match the reverse route of the outbound flight",
        );
      }
      if (!cabinsOnFlight(returnFlight.fareReleases).includes(cabinClass)) {
        throw new Error(
          `Return flight does not sell ${cabinLabel(cabinClass)} class`,
        );
      }
      if (
        seatsByCabin(returnFlight.fareReleases)[cabinClass].remainingSeats <
        data.seatsBooked
      ) {
        throw new Error(
          `${cabinLabel(cabinClass)} class does not have enough seats on the return flight`,
        );
      }
      returnCurrent = pickedRelease
        ? matchingReturnRelease(
            returnFlight.fareReleases,
            pickedRelease,
            cabinClass,
          )
        : getCurrentFareRelease(returnFlight.fareReleases, cabinClass, {
            roundTrip: true,
          });
      if (!returnCurrent) {
        throw new Error(
          pickedRelease
            ? `${pickedRelease.name} has no seats left on the return flight`
            : `Return flight has no active ${cabinLabel(cabinClass)} fare release`,
        );
      }
      if (!skipsSystemFarePricing && returnCurrent.roundTripPriceCents <= 0) {
        throw new Error(
          "Return round-trip fare is not priced — set a round-trip price in Flights, pick another ticket type, or enter a custom price below",
        );
      }
    }

    let unitAdultFareCents = 0;
    if (!skipsSystemFarePricing) {
      const customPerLeg =
        outboundCurrent.name === "Walk-in fare" ||
        returnCurrent?.name === "Walk-in fare";
      const legs = resolveAdultLegFares({
        isRoundTrip,
        outboundOneWayCents: outboundCurrent.priceCents,
        outboundRoundTripCents: outboundCurrent.roundTripPriceCents,
        returnOneWayCents: returnCurrent?.priceCents ?? 0,
        returnRoundTripCents: returnCurrent?.roundTripPriceCents ?? 0,
        customPerLeg,
      });
      if (legs.unitAdultCents <= 0) {
        throw new Error(
          isRoundTrip
            ? "Round-trip fare is not priced — set a round-trip package price in Flights"
            : "Outbound fare is not priced",
        );
      }
      unitAdultFareCents = legs.unitAdultCents;
    }

    // A picked ticket type is recorded the same way online checkout does.
    const fareProductCode = pickedRelease ? `ticket:${pickedRelease.id}` : "";
    const fareProductName = pickedRelease?.name ?? "";
    let outboundReleaseName = outboundCurrent.name;

    // Custom price wins over everything above — it's a flat total for the
    // whole booking (all seats/legs + child/infant fares included).
    if (usingCustomPrice && !pickedRelease) {
      outboundReleaseName = "Custom price (admin-set)";
    }

    // Adults (primary + extras) use one adult package each (OW or full RT).
    // Children / infants use the admin-set rates of that unit — same as online.
    const companionFareRates = await getCompanionFareRates();
    const adultSeatCount = 1 + companions.adults.length;
    const catalogueFareCents = partyFareCents({
      adultUnitFareCents: unitAdultFareCents,
      adults: adultSeatCount,
      children: companions.children.length,
      infants: companions.infants.length,
      rates: companionFareRates,
    });
    const flightFareCents = usingCustomPrice
      ? (customTotalCents as number)
      : catalogueFareCents;
    // Extra baggage: the online options and prices, per passenger, per
    // flight — re-priced here from the live options, never from the form.
    const bagOptions = await listSellableExtraBaggageOptions();
    const bagFlights = flightsOnTrip(Boolean(returnFlight));
    const postedIds = (key: string, count: number) => {
      const values = formData.getAll(key).map(String);
      return Array.from({ length: count }, (_, i) => values[i] ?? "");
    };
    // Same order as allPassengers below: lead, extra adults, children, infants.
    const bagPicks: ExtraBaggagePick[] = [
      pickFromOption(String(formData.get("leadPassengerBaggage") ?? ""), bagOptions),
      ...postedIds("extraPassengerBaggage", companions.adults.length).map((id) => pickFromOption(id, bagOptions)),
      ...postedIds("childPassengerBaggage", companions.children.length).map((id) => pickFromOption(id, bagOptions)),
      ...companions.infants.map(() => NO_EXTRA_BAGGAGE),
    ];
    const passengerBaggageCents = bagPicks.reduce(
      (sum, pick) => sum + pick.extraBaggageUnitCents * bagFlights,
      0,
    );
    // Legacy per-bag count (no longer on the create form; 0 unless posted).
    const baggageCents = extraBaggageCentsForBags(data.extraBaggageKg) + passengerBaggageCents;

    const paidUpfront = data.paymentMethod !== "bank_transfer";

    // GST: the 1 Jan 2027 rule decides the default (same fare rule as
    // online); a choice posted by the form wins, so staff can still handle an
    // exempt case — the audit entry notes when that differs from the rule.
    const gstRule = staffGstRule({
      inEffect: staffGstInEffect(),
      usingCustomPrice,
      fareName: outboundCurrent.name,
    });
    const followsRule = formData.get("gstChoice") === "auto" || !data.gstMode;
    const gstMode: GstMode = followsRule ? gstRule.mode : (data.gstMode as GstMode);
    let customGstCents = 0;
    const customGstRaw = data.customGstAud?.trim();
    if (customGstRaw) {
      const gstAud = Number(customGstRaw);
      if (!Number.isFinite(gstAud) || gstAud < 0) {
        return formFail("Custom GST must be a valid amount", {
          customGstAud: "Custom GST must be a valid amount",
        });
      }
      customGstCents = Math.round(gstAud * 100);
    }
    const charge = computeStaffBookingTotals({
      fareCents: flightFareCents,
      baggageCents,
      paymentMethod: data.paymentMethod,
      gstMode,
      customGstCents,
    });
    const { gstRateBps, gstIncluded, gstOverrideCents } = charge;
    const gstSummary = describeGst(gstMode, charge.gstCents, gstOverrideCents > 0);
    const gstDiffersFromRule = gstOverrideCents > 0 || gstMode !== gstRule.mode;

    const bank = getBankTransferDetails();
    let holdExpiresAt: Date | null = null;
    if (!paidUpfront) {
      try {
        holdExpiresAt = readHoldExpiresAt(formData);
      } catch (e) {
        return failFromUnknown(e, "Invalid hold expiry");
      }
    }

    const gstNote =
      gstOverrideCents > 0
        ? ` · custom GST $${(gstOverrideCents / 100).toFixed(2)}`
        : gstMode === "exclusive"
          ? " · GST exclusive 10%"
          : gstMode === "inclusive"
            ? " · GST inclusive 10%"
            : "";

    const baggageSnap = snapshotFromAllowance(
      resolveBaggageAllowance(
        await listTicketTypeBaggageAllocations(),
        parseCabin(outboundCurrent.cabinClass),
        fareProductName || outboundReleaseName,
      ),
    );

    const created = await retryOnUniqueConflict(() =>
      prisma.$transaction(async (tx) => {
      await decrementSeats(
        tx,
        flight.id,
        outboundCurrent.id,
        data.seatsBooked,
      );
      if (returnFlight && returnCurrent) {
        await decrementSeats(
          tx,
          returnFlight.id,
          returnCurrent.id,
          data.seatsBooked,
        );
      }

      const adultUnitForPassengers = usingCustomPrice
        ? 0
        : unitAdultFareCents;
      const pricedCompanions = applyCatalogueCompanionFares(
        companions.all,
        unitAdultFareCents,
        companionFareRates,
      );
      const allPassengers: TravellerDetail[] = [
        {
          fullName: data.passengerName,
          email: data.email,
          phone: data.passengerPhone || "",
          passportNumber: data.passportNumber || "",
          nationality: data.nationality || "",
          passengerType: "adult",
          dateOfBirth: null,
          priceCents: adultUnitForPassengers,
        },
        ...pricedCompanions.map((pax) =>
          pax.passengerType === "adult" && adultUnitForPassengers > 0
            ? { ...pax, priceCents: adultUnitForPassengers }
            : pax,
        ),
      ];
      const ids = await allocatePassengerDocumentIds(
        tx,
        allPassengers.length,
        Boolean(returnFlight),
      );
      const bookingRef = ids.bookingRefs[0]!;

      const booking = await tx.booking.create({
        data: {
          quoteId: null,
          flightId: flight.id,
          fareReleaseId: outboundCurrent.id,
          fareReleaseName: outboundReleaseName,
          returnFlightId: returnFlight?.id,
          returnFareReleaseId: returnCurrent?.id,
          tripType: returnFlight ? "round_trip" : "one_way",
          fareProductCode,
          fareProductName,
          extraBaggageKg: data.extraBaggageKg,
          includedBaggageKg: baggageSnap.includedBaggageKg,
          includedBaggageLabel: baggageSnap.includedBaggageLabel,
          specialAssistance: specialAssistanceToJson(formData),
          passengerName: data.passengerName,
          email: data.email,
          passengerPhone: data.passengerPhone || "",
          passportNumber: data.passportNumber || "",
          nationality: data.nationality || "",
          seatsBooked: data.seatsBooked,
          amountPaidCents: charge.totalCents,
          serviceFeeCents: charge.serviceFeeCents,
          paymentMethod: data.paymentMethod,
          source: data.bookingSource,
          status: paidUpfront ? "confirmed" : "pending_payment",
          bookingRef,
          ticketNumber: ids.outboundTickets[0]!,
          accessToken: makeAccessToken(),
          holdExpiresAt,
          passengers: {
            create: allPassengers.map((pax, index) => ({
              sortOrder: index,
              fullName: pax.fullName,
              email: pax.email || "",
              phone: pax.phone || "",
              passportNumber: pax.passportNumber || "",
              nationality: pax.nationality || "",
              passengerType: pax.passengerType,
              dateOfBirth: pax.dateOfBirth,
              priceCents: pax.priceCents,
              extraBaggageKg: bagPicks[index]?.extraBaggageKg ?? 0,
              extraBaggageLabel: bagPicks[index]?.extraBaggageLabel ?? "",
              extraBaggageCents: (bagPicks[index]?.extraBaggageUnitCents ?? 0) * bagFlights,
              allocatesSeat: allocatesSeat(pax.passengerType),
              ticketNumber: ids.outboundTickets[index]!,
              returnTicketNumber: ids.returnTickets[index] ?? null,
              bookingRef: ids.bookingRefs[index]!,
            })),
          },
        },
      });

      // Attach the passport / visa copies uploaded on the form.
      const createdPassengers = await tx.bookingPassenger.findMany({
        where: { bookingId: booking.id },
        select: { id: true, sortOrder: true, fullName: true },
      });
      await linkStagedDocuments(
        tx,
        docStagingKey,
        createdPassengers.flatMap((p) => {
          const t = docTravellers[p.sortOrder];
          return t
            ? [{
                id: p.id,
                key: t.key,
                fullName: p.fullName,
                visaNotRequiredReason: visaReasons[p.sortOrder] ?? "",
                passportExpiry: passportExpiries[p.sortOrder] ?? "",
              }]
            : [];
        }),
      );

      const identity = defaultInvoiceIdentity();
      const tripType = returnFlight ? "round_trip" : "one_way";
      const routeLabel = buildRouteLabel({
        origin: flight.origin,
        destination: flight.destination,
        tripType,
      });
      const invoice = await tx.invoice.create({
        data: {
          invoiceNumber: makeInvoiceNumber(),
          bookingId: booking.id,
          paymentMethod: data.paymentMethod,
          status: paidUpfront ? "paid" : "unpaid",
          amountCents: charge.totalCents,
          fareCents: flightFareCents,
          serviceFeeCents: charge.serviceFeeCents,
          airfareCents: flightFareCents,
          airportTaxesCents: 0,
          extraBaggageCents: baggageCents,
          travelInsuranceCents: 0,
          otherChargesCents: 0,
          gstRateBps,
          gstIncluded,
          gstOverrideCents,
          accountNumber: identity.accountNumber,
          businessTpn: identity.businessTpn,
          routeLabel,
          seatLabel: "",
          nameRef: bookingRef.slice(-7),
          endorsementText: defaultEndorsementText(),
          fareCalculationLine: defaultFareCalculationLine({
            origin: flight.origin,
            destination: flight.destination,
            tripType,
            fareCents: flightFareCents,
          }),
          currency: "AUD",
          bankAccountName: !paidUpfront ? bank?.accountName : null,
          bankBsb: !paidUpfront ? bank?.bsb : null,
          bankAccountNumber: !paidUpfront ? bank?.accountNumber : null,
          bankReference: !paidUpfront ? bookingRef : null,
          customerName: data.passengerName,
          customerEmail: data.email,
          customerPhone: data.passengerPhone || "",
          notes:
            (paidUpfront
              ? `Walk-in booking · paid by ${data.paymentMethod}`
              : "Walk-in booking · awaiting bank transfer") +
            (usingCustomPrice ? " · custom admin-set price" : "") +
            gstNote,
          dueAt: null,
          paidAt: paidUpfront ? new Date() : null,
          markedPaidByAdmin: paidUpfront,
        },
      });

      return { booking, invoice };
    }, BOOKING_TX_OPTIONS),
    );
    bookingCreated = true;

    // Do not auto-email travel docs / invoices on walk-in create — admins
    // often need to edit the documents first, then send from the Invoices tab.
    revalidatePath("/admin");
    await recordAudit({
      action: "booking.create_walk_in",
      entityType: "booking",
      entityId: created.booking.id,
      summary: `Walk-in booking ${created.booking.bookingRef} created${
        passengerBaggageCents > 0 ? ` · extra baggage $${(passengerBaggageCents / 100).toFixed(2)}` : ""
      } · ${gstSummary}${
        gstDiffersFromRule ? ` (changed by staff; automatic rule: ${gstModeLabel(gstRule.mode)})` : ""
      }`,
      details: { gst: { mode: gstMode, gstCents: charge.gstCents, ruleMode: gstRule.mode, differsFromRule: gstDiffersFromRule } },
      formData,
    });
    redirect(
      `/admin?tab=bookings&saved=walk-in&ref=${encodeURIComponent(created.booking.bookingRef)}`,
    );
  } catch (error) {
    // Checked before the redirect rethrow: validation failures inside the try
    // bail out via redirect() too, and those must still roll back.
    if (!bookingCreated && createdCustomFlightIds.length > 0) {
      await prisma.flight
        .deleteMany({ where: { id: { in: createdCustomFlightIds } } })
        .catch(() => {
          /* best effort — never mask the original failure */
        });
    }
    // Next.js implements redirect() by throwing — must rethrow so the
    // navigation isn't swallowed and shown as "NEXT_REDIRECT" in the UI.
    if (isRedirectError(error)) throw error;
    return failFromUnknown(error, "Walk-in booking failed");
  }
}

export async function markBookingPaidAction(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("id") ?? "");
  if (!id) redirect("/admin?tab=bookings&error=Missing+booking");

  const booking = await prisma.booking.findUnique({
    where: { id },
    include: { invoice: true },
  });
  if (!booking) redirect("/admin?tab=bookings&error=Booking+not+found");

  try {
    await prisma.$transaction(async (tx) => {
      if (bookingNeedsSeatReclaim(booking.status)) {
        await reclaimExpiredBookingHold(tx, id, { markPaid: true });
        return;
      }
      await tx.booking.update({
        where: { id },
        data: {
          status: "confirmed",
          holdExpiresAt: null,
        },
      });
      if (booking.invoice) {
        await tx.invoice.update({
          where: { id: booking.invoice.id },
          data: {
            status: "paid",
            paidAt: new Date(),
            markedPaidByAdmin: true,
            pdfBlobUrl: null,
            pdfBlobPathname: null,
          },
        });
      }
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Could not mark booking paid";
    redirect(`/admin?tab=bookings&error=${encodeURIComponent(message)}`);
  }

  revalidatePath("/admin");
  await recordAudit({ action: "booking.mark_paid", entityType: "booking", formData: formData });
  redirect("/admin?tab=bookings&saved=booking-paid");
}

export async function reactivateBookingAction(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("id") ?? "");
  if (!id) redirect("/admin?tab=bookings&error=Missing+booking");

  const booking = await prisma.booking.findUnique({
    where: { id },
  });
  if (!booking) redirect("/admin?tab=bookings&error=Booking+not+found");
  if (!bookingNeedsSeatReclaim(booking.status)) {
    redirect(
      `/admin?tab=bookings&error=${encodeURIComponent(
        "This booking is not cancelled or expired.",
      )}`,
    );
  }

  try {
    await prisma.$transaction(async (tx) => {
      await reclaimExpiredBookingHold(tx, id, { markPaid: false });
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Could not reactivate booking";
    redirect(`/admin?tab=bookings&error=${encodeURIComponent(message)}`);
  }

  revalidatePath("/admin");
  await recordAudit({ action: "booking.reactivate", entityType: "booking", formData: formData });
  redirect("/admin?tab=bookings&saved=booking-reactivated");
}

export async function markBookingUnpaidAction(formData: FormData) {
  await requireAdmin();
  const id = String(formData.get("id") ?? "");
  if (!id) redirect("/admin?tab=bookings&error=Missing+booking");

  const booking = await prisma.booking.findUnique({
    where: { id },
    include: { invoice: true },
  });
  if (!booking?.invoice) {
    redirect("/admin?tab=bookings&error=Booking+or+invoice+not+found");
  }
  if (booking.paymentMethod !== "bank_transfer") {
    redirect(
      "/admin?tab=bookings&error=Only+bank+transfer+bookings+can+be+marked+unpaid",
    );
  }

  const holdExpiresAt =
    booking.holdExpiresAt && booking.holdExpiresAt > new Date()
      ? booking.holdExpiresAt
      : bankHoldExpiresAt(new Date(), 48);

  await prisma.$transaction(async (tx) => {
    await tx.booking.update({
      where: { id },
      data: {
        status: "pending_payment",
        holdExpiresAt,
      },
    });
    await tx.invoice.update({
        where: { id: booking.invoice!.id },
        data: {
          status: "unpaid",
          paidAt: null,
          markedPaidByAdmin: true,
          pdfBlobUrl: null,
          pdfBlobPathname: null,
        },
      });
  });

  revalidatePath("/admin");
  await recordAudit({ action: "booking.mark_unpaid", entityType: "booking", formData: formData });
  redirect("/admin?tab=bookings&saved=booking-unpaid");
}

/**
 * Permanently deletes a booking (and its invoice, via DB cascade) — both
 * are recorded on the admin Deleted tab first. Seat inventory is restored
 * for bookings that still hold seats (not hold_expired — those already
 * returned seats when the hold lapsed).
 */
/** Accepts one or many `id` fields — powers both the row Delete button and bulk-select delete. */
export async function deleteBookingAction(formData: FormData) {
  await requireAdmin();
  const ids = Array.from(new Set(formData.getAll("id").map(String).filter(Boolean)));
  if (ids.length === 0) redirect("/admin?tab=bookings&error=Missing+booking");

  const bookings = await prisma.booking.findMany({
    where: { id: { in: ids } },
    include: {
      invoice: true,
      flight: {
        select: {
          airline: true,
          flightNumber: true,
          origin: true,
          destination: true,
        },
      },
      returnFlight: {
        select: {
          airline: true,
          flightNumber: true,
          origin: true,
          destination: true,
        },
      },
    },
  });
  if (bookings.length === 0) {
    redirect("/admin?tab=bookings&error=Booking(s)+not+found");
  }
  // Cancelled bookings awaiting a seat decision still count as sold. Deleting
  // one would strand those seats with no record of why, so decide first.
  const undecided = bookings.filter(
    (b) => b.status === "cancelled" && b.seatReturnStatus === "pending",
  );
  if (undecided.length > 0) {
    redirect(
      `/admin?tab=bookings&error=${encodeURIComponent(
        `Review the seats for ${undecided.map((b) => b.bookingRef).join(", ")} on the Cancellations tab before deleting.`,
      )}`,
    );
  }

  let docFiles: string[] = [];
  await prisma.$transaction(
    async (tx) => {
      for (const booking of bookings) {
        // Return seats before deleting — skip expired holds and cancelled
        // bookings, which already handed their seats back.
        if (
          !bookingNeedsSeatReclaim(booking.status) &&
          booking.seatsBooked > 0 &&
          booking.fareReleaseId
        ) {
          await restoreFareAndFlight(
            tx,
            booking.flightId,
            booking.fareReleaseId,
            booking.seatsBooked,
          );
          if (booking.returnFlightId && booking.returnFareReleaseId) {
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
              summary: `Deleted together with booking ${booking.bookingRef}`,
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
            summary: `${booking.passengerName} · ${booking.flight.flightNumber} ${booking.flight.origin}→${booking.flight.destination}${
              booking.returnFlight
                ? ` · ${booking.returnFlight.flightNumber} ${booking.returnFlight.origin}→${booking.returnFlight.destination}`
                : ""
            }`,
            snapshot: booking,
          },
          tx,
        );
      }
      // Passport / visa rows go with the passengers; their files go after commit.
      docFiles = await travelDocFilesFor(tx, { bookingIds: bookings.map((b) => b.id) });
      // Invoice.bookingId has onDelete: Cascade — deleting the bookings removes
      // their invoice rows automatically; we've already logged them above.
      await tx.booking.deleteMany({
        where: { id: { in: bookings.map((b) => b.id) } },
      });
    },
    { maxWait: 20_000, timeout: 60_000 },
  );
  await deleteTravelDocFiles(docFiles);

  revalidatePath("/admin");
  await recordAudit({ action: "booking.delete", entityType: "booking", formData: formData });
  redirect(
    `/admin?tab=bookings&saved=${bookings.length > 1 ? "bookings-deleted" : "booking-deleted"}`,
  );
}

const updateBookingSchema = z.object({
  id: z.string().min(1),
  passengerName: z.string().trim().min(2, "Enter the passenger's name").max(120),
  email: z.string().trim().email("Enter a valid email"),
  passengerPhone: z.string().trim().max(40).optional().or(z.literal("")),
  passportNumber: z.string().trim().max(40).optional().or(z.literal("")),
  nationality: z.string().trim().max(60).optional().or(z.literal("")),
  extraBaggageKg: z.coerce.number().int().min(0).max(20).default(0),
  fareReleaseName: z.string().trim().max(120).optional().or(z.literal("")),
  amountAud: z.coerce.number().min(0).max(100000),
});

/**
 * Back-solve airfare so invoice PDF totals (recomputed from line items)
 * match the admin-entered booking amount.
 */
function airfareCentsForTargetAmount(
  targetAmountCents: number,
  inv: {
    airportTaxesCents: number;
    extraBaggageCents: number;
    travelInsuranceCents: number;
    otherChargesCents: number;
    serviceFeeCents: number;
    gstRateBps: number;
    gstIncluded: boolean;
    gstOverrideCents: number;
  },
): number {
  const fixed =
    inv.airportTaxesCents +
    inv.extraBaggageCents +
    inv.travelInsuranceCents +
    inv.otherChargesCents +
    inv.serviceFeeCents;
  const override = Math.max(0, inv.gstOverrideCents ?? 0);
  if (override > 0) {
    return Math.max(0, targetAmountCents - fixed - override);
  }
  if (inv.gstIncluded || (inv.gstRateBps ?? 0) <= 0) {
    return Math.max(0, targetAmountCents - fixed);
  }
  // exclusive: amount = (airfare + fixed) * (1 + rate/10000)
  const taxable = Math.round(
    (targetAmountCents * 10_000) / (10_000 + inv.gstRateBps),
  );
  return Math.max(0, taxable - fixed);
}

/**
 * Replace BookingPassenger rows with the full named traveller list
 * (primary first). Preserves existing ticket numbers where possible.
 */
async function syncAllBookingPassengers(
  tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0],
  bookingId: string,
  allPassengers: TravellerDetail[],
  primaryTicketNumber: string,
  primaryBookingRef: string,
  roundTrip: boolean,
  /** Filled with the stored document files of passengers removed here. */
  removedDocFiles: string[] = [],
) {
  const existing = await tx.bookingPassenger.findMany({
    where: { bookingId },
    orderBy: { sortOrder: "asc" },
  });
  const extraTickets = await allocateTicketNumbers(
    tx,
    existing.length === 0
      ? Math.max(0, allPassengers.length - 1)
      : Math.max(0, allPassengers.length - existing.length),
  );

  let missingRefCount = 0;
  let missingReturnCount = 0;
  for (let i = 0; i < allPassengers.length; i++) {
    const row = existing[i];
    if (!row?.bookingRef && i !== 0) missingRefCount += 1;
    if (roundTrip && !row?.returnTicketNumber) missingReturnCount += 1;
  }
  const extraRefs = await allocateBookingRefs(tx, missingRefCount);
  const extraReturns = await allocateTicketNumbers(tx, missingReturnCount);
  let refCursor = 0;
  let returnCursor = 0;

  for (let i = 0; i < allPassengers.length; i++) {
    const pax = allPassengers[i]!;
    const row = existing[i];
    const seat = allocatesSeat(pax.passengerType);
    const bookingRef =
      row?.bookingRef || (i === 0 ? primaryBookingRef : extraRefs[refCursor++]!);
    const returnTicketNumber = roundTrip
      ? row?.returnTicketNumber || extraReturns[returnCursor++]!
      : (row?.returnTicketNumber ?? null);
    if (row) {
      // Only the primary passenger (index 0) submits contact details, so an
      // empty companion email/phone means "not collected" — keep whatever is
      // already stored instead of blanking it on a plain edit-and-save.
      const isPrimary = i === 0;
      // The edit form never submits an adult fare (only children/infants have
      // a price field), so `pax.priceCents` is always 0 for adults. Writing
      // that through would wipe the fare a walk-in stored at booking time on
      // every unrelated edit — keep what's already on the row instead.
      const keepsAdultFare =
        pax.passengerType === "adult" &&
        row.passengerType === "adult" &&
        pax.priceCents === 0;
      await tx.bookingPassenger.update({
        where: { id: row.id },
        data: {
          sortOrder: i,
          fullName: pax.fullName,
          ...(isPrimary || pax.email ? { email: pax.email || "" } : {}),
          ...(isPrimary || pax.phone ? { phone: pax.phone || "" } : {}),
          passportNumber: pax.passportNumber || "",
          nationality: pax.nationality || "",
          passengerType: pax.passengerType,
          priceCents: keepsAdultFare ? row.priceCents : pax.priceCents,
          dateOfBirth: pax.dateOfBirth,
          allocatesSeat: seat,
          bookingRef,
          returnTicketNumber,
        },
      });
    } else {
      await tx.bookingPassenger.create({
        data: {
          bookingId,
          sortOrder: i,
          fullName: pax.fullName,
          email: pax.email || "",
          phone: pax.phone || "",
          passportNumber: pax.passportNumber || "",
          nationality: pax.nationality || "",
          passengerType: pax.passengerType,
          dateOfBirth: pax.dateOfBirth,
          priceCents: pax.priceCents,
          allocatesSeat: seat,
          ticketNumber:
            i === 0
              ? primaryTicketNumber
              : extraTickets[
                  existing.length === 0 ? i - 1 : i - existing.length
                ]!,
          bookingRef,
          returnTicketNumber,
        },
      });
    }
  }

  if (existing.length > allPassengers.length) {
    const removedIds = existing.slice(allPassengers.length).map((p) => p.id);
    removedDocFiles.push(...(await travelDocFilesFor(tx, { passengerIds: removedIds })));
    await tx.bookingPassenger.deleteMany({
      where: { id: { in: removedIds } },
    });
  }
}

/** Admin edit of an existing booking — flights, passengers, baggage, amount. */
export async function updateBookingAction(
  _prev: FormActionResult | null,
  formData: FormData,
): Promise<FormActionResult> {
  await requireAdmin();

  const parsed = updateBookingSchema.safeParse({
    id: formData.get("id"),
    passengerName: formData.get("passengerName"),
    email: formData.get("email"),
    passengerPhone: formData.get("passengerPhone") || "",
    passportNumber: formData.get("passportNumber") || "",
    nationality: formData.get("nationality") || "",
    extraBaggageKg: formData.get("extraBaggageKg") || "0",
    fareReleaseName: formData.get("fareReleaseName") || "",
    amountAud: formData.get("amountAud") || "0",
  });

  if (!parsed.success) {
    return formFail(
      parsed.error.issues[0]?.message ?? "Please fix the highlighted fields",
      zodFieldErrors(parsed.error),
    );
  }

  const companionsResult = parseCompanionTravellersResult(formData);
  if (!companionsResult.ok) {
    return formFail(companionsResult.error, companionsResult.fieldErrors);
  }
  const companions = companionsResult.value;

  const data = parsed.data;
  // Snapshot for the audit log, so the record shows what the edit replaced.
  const auditBefore = await prisma.booking.findUnique({
    where: { id: data.id },
    select: {
      bookingRef: true,
      passengerName: true,
      email: true,
      passengerPhone: true,
      seatsBooked: true,
      amountPaidCents: true,
      extraBaggageKg: true,
      status: true,
      flightId: true,
      returnFlightId: true,
      passengers: {
        orderBy: { sortOrder: "asc" },
        select: { fullName: true, passengerType: true, priceCents: true, passportNumber: true },
      },
    },
  });
  const seatsBooked = 1 + companions.seatedCount;
  if (seatsBooked < 1 || seatsBooked > 9) {
    return formFail(
      "Seated travellers (adults + children) must be between 1 and 9",
    );
  }
  const allPassengers: TravellerDetail[] = [
    {
      fullName: data.passengerName,
      email: data.email,
      phone: data.passengerPhone || "",
      passportNumber: data.passportNumber || "",
      nationality: data.nationality || "",
      passengerType: "adult",
      dateOfBirth: null,
      priceCents: 0,
    },
    ...companions.all,
  ];

  // Older forms don't post the sector pickers — absent means "keep as is".
  const postsSectors = formData.has("editFlightId");
  const requestedFlightId = String(formData.get("editFlightId") ?? "").trim();
  const requestedReturnId = String(formData.get("editReturnFlightId") ?? "").trim();
  if (postsSectors && !requestedFlightId) {
    return formFail("Choose the flight this booking travels on", {
      editFlightId: "Choose a flight",
    });
  }
  if (postsSectors && requestedReturnId && requestedReturnId === requestedFlightId) {
    return formFail("The return flight must be different from the departure flight", {
      editReturnFlightId: "Pick a different flight, or no return",
    });
  }

  // Read before the transaction: lookups on the shared client inside it hold
  // the transaction open for an extra round trip on a second connection.
  // Files of passengers removed in this edit, deleted once it has saved.
  const removedDocFiles: string[] = [];
  const [baggageAllocations, companionFareRates] = await Promise.all([
    listTicketTypeBaggageAllocations(),
    getCompanionFareRates(),
  ]);

  try {
    await prisma.$transaction(async (tx) => {
      const booking = await tx.booking.findUnique({
        where: { id: data.id },
        include: {
          invoice: true,
          flight: { select: { departureAt: true } },
          fareRelease: { select: { cabinClass: true } },
          passengers: {
            select: {
              id: true,
              passengerType: true,
              extraBaggageCents: true,
              priceCents: true,
              seatOutbound: true,
              seatReturn: true,
            },
            orderBy: { sortOrder: "asc" },
          },
        },
      });
      if (!booking) throw new Error("Booking not found");

      const sectors = postsSectors
        ? await resolveEditedSectors(tx, booking, {
            flightId: requestedFlightId,
            returnFlightId: requestedReturnId || null,
            seatsBooked,
          })
        : null;
      if (sectors) {
        assertChildInfantAges(companions.all, sectors.departureAt);
      }
      // The edit form only sets the walk-in bag count. Baggage the customer
      // bought online lives on the passengers and must survive the edit.
      const onlineBaggageCents = booking.passengers.reduce(
        (sum, p) => sum + (p.extraBaggageCents || 0),
        0,
      );
      const extraBaggageCents =
        extraBaggageCentsForBags(data.extraBaggageKg) + onlineBaggageCents;
      const previousBaggageCents =
        booking.invoice?.extraBaggageCents ??
        extraBaggageCentsForBags(booking.extraBaggageKg);
      const amountPaidCents =
        Math.round(data.amountAud * 100) +
        (extraBaggageCents - previousBaggageCents);
      if (!sectors) {
        assertChildInfantAges(companions.all, booking.flight.departureAt);
      }
      const adultUnitCents =
        booking.passengers.find(
          (p) => p.passengerType === "adult" && p.priceCents > 0,
        )?.priceCents ?? 0;
      // Passengers already on the booking keep the fare they were sold at;
      // only new (or re-typed) children / infants get today's rates.
      const pricedPassengers =
        adultUnitCents > 0
          ? keepStoredCompanionFares(
              applyCatalogueCompanionFares(
                allPassengers,
                adultUnitCents,
                companionFareRates,
              ),
              booking.passengers,
            )
          : allPassengers;

      // A sector change already re-held every leg at the new seat count.
      const seatDelta = sectors?.changed ? 0 : seatsBooked - booking.seatsBooked;
      if (seatDelta !== 0) {
        if (
          booking.status === "hold_expired" ||
          booking.status === "cancelled"
        ) {
          throw new Error(
            "Reactivate this booking before changing passengers — seats were returned to the pool",
          );
        }
        if (!booking.fareReleaseId) {
          throw new Error(
            "Cannot adjust seats — this booking has no fare release to update inventory against",
          );
        }
        if (seatDelta > 0) {
          await decrementFareAndFlight(
            tx,
            booking.flightId,
            booking.fareReleaseId,
            seatDelta,
          );
          if (booking.returnFlightId && booking.returnFareReleaseId) {
            await decrementFareAndFlight(
              tx,
              booking.returnFlightId,
              booking.returnFareReleaseId,
              seatDelta,
            );
          }
        } else {
          await restoreFareAndFlight(
            tx,
            booking.flightId,
            booking.fareReleaseId,
            -seatDelta,
          );
          if (booking.returnFlightId && booking.returnFareReleaseId) {
            await restoreFareAndFlight(
              tx,
              booking.returnFlightId,
              booking.returnFareReleaseId,
              -seatDelta,
            );
          }
        }
      }

      let holdExpiresAt: Date | undefined;
      if (
        formData.has("holdExpiresAt") &&
        booking.status === "pending_payment" &&
        booking.paymentMethod === "bank_transfer"
      ) {
        holdExpiresAt = readHoldExpiresAt(formData);
      }

      const nextFareName = data.fareReleaseName || booking.fareReleaseName;
      const baggageSnap = snapshotFromAllowance(
        resolveBaggageAllowance(
          baggageAllocations,
          parseCabin(booking.fareRelease?.cabinClass ?? "economy"),
          nextFareName,
        ),
      );

      await tx.booking.update({
        where: { id: booking.id },
        data: {
          passengerName: data.passengerName,
          email: data.email,
          passengerPhone: data.passengerPhone || "",
          passportNumber: data.passportNumber || "",
          nationality: data.nationality || "",
          seatsBooked,
          extraBaggageKg: data.extraBaggageKg,
          fareReleaseName: nextFareName,
          includedBaggageKg: baggageSnap.includedBaggageKg,
          includedBaggageLabel: baggageSnap.includedBaggageLabel,
          specialAssistance: specialAssistanceToJson(formData),
          amountPaidCents,
          ...(holdExpiresAt ? { holdExpiresAt } : {}),
          ...(sectors?.changed
            ? {
                flightId: sectors.flightId,
                fareReleaseId: sectors.fareReleaseId,
                returnFlightId: sectors.returnFlightId,
                returnFareReleaseId: sectors.returnFareReleaseId,
                tripType: sectors.returnFlightId ? "round_trip" : "one_way",
              }
            : {}),
        },
      });

      const roundTrip = sectors
        ? Boolean(sectors.returnFlightId)
        : Boolean(booking.returnFlightId);
      await syncAllBookingPassengers(
        tx,
        booking.id,
        pricedPassengers,
        booking.ticketNumber,
        booking.bookingRef,
        roundTrip,
        removedDocFiles,
      );

      if (sectors?.changed) {
        // Seat numbers belong to a flight — carry them across only when the
        // passenger keeps that same flight (e.g. its outbound sector dropped).
        for (const pax of booking.passengers) {
          const seatOn = (flightId: string | null) =>
            !flightId
              ? ""
              : flightId === booking.flightId
                ? pax.seatOutbound
                : flightId === booking.returnFlightId
                  ? pax.seatReturn
                  : "";
          await tx.bookingPassenger.updateMany({
            where: { id: pax.id },
            data: {
              seatOutbound: seatOn(sectors.flightId),
              seatReturn: seatOn(sectors.returnFlightId),
            },
          });
        }
      }

      if (booking.invoice) {
        // Sync customer + airfare so PDF totals (from line items) match.
        const airfareCents = airfareCentsForTargetAmount(amountPaidCents, {
          ...booking.invoice,
          extraBaggageCents,
        });
        const tripType = sectors?.returnFlightId ? "round_trip" : "one_way";
        await tx.invoice.update({
          where: { id: booking.invoice.id },
          data: {
            customerName: data.passengerName,
            customerEmail: data.email,
            customerPhone: data.passengerPhone || "",
            airfareCents,
            fareCents: airfareCents,
            extraBaggageCents,
            amountCents: amountPaidCents,
            ...(sectors?.changed
              ? {
                  routeLabel: buildRouteLabel({
                    origin: sectors.origin,
                    destination: sectors.destination,
                    tripType,
                  }),
                  fareCalculationLine: defaultFareCalculationLine({
                    origin: sectors.origin,
                    destination: sectors.destination,
                    tripType,
                    fareCents: airfareCents,
                  }),
                }
              : {}),
            pdfBlobUrl: null,
            pdfBlobPathname: null,
          },
        });
      }
    }, BOOKING_TX_OPTIONS);
  } catch (error) {
    if (isRedirectError(error)) throw error;
    return failFromUnknown(error, "Failed to update booking");
  }
  await deleteTravelDocFiles(removedDocFiles);

  const refreshed = await prisma.booking.findUnique({
    where: { id: data.id },
    select: {
      bookingRef: true,
      invoice: { select: { invoiceNumber: true } },
    },
  });
  revalidatePath("/admin");
  revalidatePath(`/confirmation/${data.id}`);
  if (refreshed?.bookingRef) {
    revalidatePath(`/documents/eticket/${refreshed.bookingRef}`);
  }
  if (refreshed?.invoice?.invoiceNumber) {
    revalidatePath(`/documents/invoice/${refreshed.invoice.invoiceNumber}`);
  }
  const auditAfter = await prisma.booking.findUnique({
    where: { id: data.id },
    select: {
      passengerName: true,
      email: true,
      passengerPhone: true,
      seatsBooked: true,
      amountPaidCents: true,
      extraBaggageKg: true,
      status: true,
      flightId: true,
      returnFlightId: true,
      passengers: {
        orderBy: { sortOrder: "asc" },
        select: { fullName: true, passengerType: true, priceCents: true, passportNumber: true },
      },
    },
  });
  const bookingChanges = auditAfter ? diffFields(auditBefore ?? {}, auditAfter) : {};
  await recordAudit({
    action: "booking.update",
    entityType: "booking",
    entityId: data.id,
    summary: `Booking ${auditBefore?.bookingRef ?? ""} edited${
      Object.keys(bookingChanges).length ? `: ${Object.keys(bookingChanges).join(", ")}` : " (no changes)"
    }`,
    details: { changes: bookingChanges },
    formData,
  });
  redirect("/admin?tab=bookings&saved=booking-updated");
}
