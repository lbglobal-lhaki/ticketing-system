import { checkoutStagingKey, linkStagedDocuments, quoteTravelDocsProblem } from "@/lib/travelDocs/server";
import {
  bankHoldExpiresAt,
  makeAccessToken,
  makeInvoiceNumber,
} from "@/lib/branding";
import {
  allocatePassengerDocumentIds,
  retryOnUniqueConflict,
} from "@/lib/booking/documentIds";
import { prisma } from "@/lib/db";
import { getCompanionFareRates, getSeatRates } from "@/lib/settings";
import {
  buildRouteLabel,
  computeInvoiceTotals,
  defaultEndorsementText,
  defaultFareCalculationLine,
  defaultInvoiceIdentity,
} from "@/lib/documents/invoiceFields";
import { fareIsOpenForSale, getCurrentFareRelease } from "@/lib/fares/current";
import { matchingReturnRelease } from "@/lib/fares/ticketTypes";
import { listTicketTypeBaggageAllocations } from "@/lib/fares/baggageAllowance.server";
import {
  resolveBaggageAllowance,
  snapshotFromAllowance,
} from "@/lib/fares/baggageAllowance";
import {
  cabinLabel,
  cabinsOnFlight,
  parseCabin,
  seatsByCabin,
} from "@/lib/fares/templates";
import {
  getQuoteTtlMinutes,
  resolveAdultLegFares,
  splitRoundTripPackageCents,
} from "@/lib/pricing/service";
import {
  decrementFareAndFlight,
  releaseQuoteHold,
  syncQuoteSeatHold,
} from "@/lib/booking/inventory";
import {
  allocatesSeat,
  childFareCents,
  companionRates,
  infantFareCents,
  parseDateOfBirth,
  partyFareCents,
  quotePartyFareCents,
  seatedCountFromMix,
  travellerDisplayName,
  type TravellerDraft,
} from "@/lib/booking/passengers";
import { specialAssistanceToJson } from "@/lib/booking/specialAssistance";
import { EMPTY_MEAL, normaliseMeal, type MealFields } from "@/lib/booking/meals";
import {
  flightsOnTrip,
  pickFromDraft,
  quoteExtraBaggageCents,
} from "@/lib/booking/extraBaggage";
import { catalogueGstInvoiceFields } from "@/lib/payments/fees";
import { occupiedSeatsForFlight } from "@/lib/seats/occupancy";
import { CUSTOMER_SEAT_SELECTION_ENABLED } from "@/lib/seats/customerSeatSelection";
import {
  parseCabinClass,
  passengerSeatFields,
  quoteIsRoundTrip,
  quoteSeatFeeCents,
  seatAssignmentLabel,
  seatsSelectionComplete,
  travellersFromDraft,
  validateSeatPicks,
} from "@/lib/seats/selection";

export async function createPriceQuote(input: {
  flightId: string;
  returnFlightId?: string;
  sessionId: string;
  /** Selected ticket type (a FareRelease id on the outbound flight). */
  fareProductId?: string;
  /** Cabin to book. Ignored when a ticket type is given — that carries its own. */
  cabinClass?: string;
  adults?: number;
  children?: number;
  infants?: number;
}) {
  if (!input.sessionId || input.sessionId === "anonymous") {
    return { ok: false as const, error: "Missing browser session — refresh and try again" };
  }

  const tripType = input.returnFlightId ? "round_trip" : "one_way";
  const isRoundTrip = tripType === "round_trip";

  const flight = await prisma.flight.findFirst({
    where: { id: input.flightId, active: true },
    include: { fareReleases: { orderBy: { sortOrder: "asc" } } },
  });
  if (!flight) return { ok: false as const, error: "Outbound flight not found" };
  if (flight.departureAt <= new Date()) {
    return {
      ok: false as const,
      error: "This flight has already departed — please search for another date",
    };
  }
  if (flight.remainingSeats < 1) {
    return { ok: false as const, error: "Outbound flight is sold out" };
  }

  /*
   * One flight now sells both cabins, so the cabin has to be resolved before a
   * fare release can be picked — otherwise a business tier could be handed to
   * an economy booking simply because it sorts first.
   *
   * The customer pays the ticket type they picked (fareProductId is a
   * FareRelease id on this flight).
   */
  const ticketRelease = input.fareProductId
    ? (flight.fareReleases.find(
        (r) => r.id === input.fareProductId && r.active,
      ) ?? null)
    : null;
  if (input.fareProductId && !ticketRelease) {
    return {
      ok: false as const,
      error: "That ticket type is no longer available — please choose another fare",
    };
  }
  if (ticketRelease && !fareIsOpenForSale(ticketRelease)) {
    return { ok: false as const, error: "Selected ticket type is sold out" };
  }

  const cabinClass = parseCabin(
    ticketRelease?.cabinClass ?? input.cabinClass ?? "economy",
  );

  const outboundCabins = cabinsOnFlight(flight.fareReleases);
  if (!outboundCabins.includes(cabinClass)) {
    return {
      ok: false as const,
      error: `This flight does not sell ${cabinLabel(cabinClass)} class`,
    };
  }
  const outboundCabinSeats = seatsByCabin(flight.fareReleases)[cabinClass];
  if (outboundCabinSeats.remainingSeats < 1) {
    return {
      ok: false as const,
      error: `${cabinLabel(cabinClass)} class is sold out on the outbound flight`,
    };
  }

  const outboundCurrent =
    ticketRelease ??
    getCurrentFareRelease(flight.fareReleases, cabinClass, {
      roundTrip: isRoundTrip,
    });
  if (!outboundCurrent) {
    return {
      ok: false as const,
      error: "Outbound fare is not priced yet — ask admin to set release prices",
    };
  }
  const outboundReleasePrice = isRoundTrip
    ? outboundCurrent.roundTripPriceCents
    : outboundCurrent.priceCents;
  if (outboundReleasePrice <= 0) {
    return {
      ok: false as const,
      error: isRoundTrip
        ? "Outbound round-trip fare is not priced yet — ask admin to set round-trip release prices"
        : "Outbound fare is not priced yet — ask admin to set release prices",
    };
  }

  let returnFlight = null;
  let returnCurrent = null;
  if (input.returnFlightId) {
    returnFlight = await prisma.flight.findFirst({
      where: { id: input.returnFlightId, active: true },
      include: { fareReleases: { orderBy: { sortOrder: "asc" } } },
    });
    if (!returnFlight) {
      return { ok: false as const, error: "Return flight not found" };
    }
    if (returnFlight.remainingSeats < 1) {
      return { ok: false as const, error: "Return flight is sold out" };
    }
    if (returnFlight.departureAt <= flight.departureAt) {
      return {
        ok: false as const,
        error: "Return flight must depart after the outbound flight",
      };
    }
    if (
      returnFlight.origin !== flight.destination ||
      returnFlight.destination !== flight.origin
    ) {
      return {
        ok: false as const,
        error: "Return flight must match the reverse route",
      };
    }
    if (!cabinsOnFlight(returnFlight.fareReleases).includes(cabinClass)) {
      return {
        ok: false as const,
        error: `The return flight does not sell ${cabinLabel(cabinClass)} class`,
      };
    }
    if (seatsByCabin(returnFlight.fareReleases)[cabinClass].remainingSeats < 1) {
      return {
        ok: false as const,
        error: `${cabinLabel(cabinClass)} class is sold out on the return flight`,
      };
    }
    returnCurrent = ticketRelease
      ? matchingReturnRelease(
          returnFlight.fareReleases,
          ticketRelease,
          cabinClass,
        )
      : getCurrentFareRelease(returnFlight.fareReleases, cabinClass, {
          roundTrip: true,
        });
    if (!returnCurrent) {
      return {
        ok: false as const,
        error: ticketRelease
          ? "This ticket type has no seats left on the return flight"
          : "Return round-trip fare is not priced yet — ask admin to set round-trip release prices",
      };
    }
    if (!ticketRelease && returnCurrent.roundTripPriceCents <= 0) {
      return {
        ok: false as const,
        error:
          "Return round-trip fare is not priced yet — ask admin to set round-trip release prices",
      };
    }
  }

  let outboundCents = 0;
  let returnCents = 0;
  let fareProductCode = "";
  let fareProductName = "";
  let fareReleaseName = outboundCurrent.name;
  let returnFareReleaseName = returnCurrent?.name ?? "";

  if (ticketRelease) {
    fareProductCode = `ticket:${ticketRelease.id}`;
    fareProductName = ticketRelease.name;
    fareReleaseName = ticketRelease.name;
    if (returnFlight) {
      if (ticketRelease.roundTripPriceCents <= 0) {
        return {
          ok: false as const,
          error:
            "Selected round-trip ticket is not priced yet — ask admin to set round-trip ticket prices",
        };
      }
      const split = splitRoundTripPackageCents(ticketRelease.roundTripPriceCents);
      outboundCents = split.outboundCents;
      returnCents = split.returnCents;
      returnFareReleaseName = returnCurrent?.name ?? ticketRelease.name;
    } else {
      if (ticketRelease.priceCents <= 0) {
        return {
          ok: false as const,
          error: "Selected ticket type is not priced yet",
        };
      }
      outboundCents = ticketRelease.priceCents;
      returnCents = 0;
    }
  } else {
    // Fare-release path: RT amount is a full adult package on the outbound
    // release — never sum outbound + return roundTripPriceCents.
    const legs = resolveAdultLegFares({
      isRoundTrip: Boolean(returnFlight),
      outboundOneWayCents: outboundCurrent.priceCents,
      outboundRoundTripCents: outboundCurrent.roundTripPriceCents,
      returnOneWayCents: returnCurrent?.priceCents ?? 0,
      returnRoundTripCents: returnCurrent?.roundTripPriceCents ?? 0,
    });
    if (legs.unitAdultCents <= 0) {
      return { ok: false as const, error: "Outbound fare is not available" };
    }
    outboundCents = legs.outboundLegCents;
    returnCents = legs.returnLegCents;
  }

  const unitAdultFareCents = outboundCents + returnCents;
  const adults = Math.min(9, Math.max(1, Math.floor(input.adults ?? 1)));
  const children = Math.min(8, Math.max(0, Math.floor(input.children ?? 0)));
  const infants = Math.min(9, Math.max(0, Math.floor(input.infants ?? 0)));
  const holdSeats = seatedCountFromMix(adults, children);
  if (holdSeats < 1 || holdSeats > 9) {
    return {
      ok: false as const,
      error: "Seated travellers (adults + children) must be between 1 and 9",
    };
  }
  if (flight.remainingSeats < holdSeats) {
    return { ok: false as const, error: "Not enough seats on the outbound flight" };
  }
  if (returnFlight && returnFlight.remainingSeats < holdSeats) {
    return { ok: false as const, error: "Not enough seats on the return flight" };
  }

  const rates = await getCompanionFareRates();
  const totalCents = partyFareCents({
    adultUnitFareCents: unitAdultFareCents,
    adults,
    children,
    infants,
    rates,
  });
  const expiresAt = new Date(Date.now() + getQuoteTtlMinutes() * 60 * 1000);

  // One active cart item per session — release any prior holds first.
  const priorQuotes = await prisma.priceQuote.findMany({
    where: { sessionId: input.sessionId, status: "active" },
    select: { id: true },
  });
  for (const prior of priorQuotes) {
    await releaseQuoteHold(prior.id);
  }

  try {
    const quote = await prisma.$transaction(
      async (tx) => {
        await decrementFareAndFlight(
          tx,
          flight.id,
          outboundCurrent.id,
          holdSeats,
        );
        if (returnFlight && returnCurrent) {
          await decrementFareAndFlight(
            tx,
            returnFlight.id,
            returnCurrent.id,
            holdSeats,
          );
        }

        const created = await tx.priceQuote.create({
          data: {
            flightId: flight.id,
            fareReleaseId: outboundCurrent.id,
            fareReleaseName,
            returnFlightId: returnFlight?.id,
            returnFareReleaseId: returnCurrent?.id,
            returnFareReleaseName,
            fareProductCode,
            fareProductName,
            tripType,
            sessionId: input.sessionId,
            quotedPriceCents: totalCents,
            outboundPriceCents: outboundCents,
            returnPriceCents: returnCents,
            unitAdultFareCents,
            childFareRateBps: rates.childRateBps,
            infantFareRateBps: rates.infantRateBps,
            adultCount: adults,
            childCount: children,
            infantCount: infants,
            basePriceSnapshotCents:
              outboundCurrent.priceCents + (returnCurrent?.priceCents ?? 0),
            demandMultiplier: 1,
            scarcityMultiplier: 1,
            baseMarkup: 0,
            expiresAt,
            status: "active",
            seatsBooked: holdSeats,
            heldSeats: holdSeats,
            inventoryHeld: true,
            travellersDraft: [],
          },
        });

        return created;
      },
      { maxWait: 15_000, timeout: 30_000 },
    );

    return { ok: true as const, quote };
  } catch (error) {
    return {
      ok: false as const,
      error:
        error instanceof Error
          ? error.message
          : "Could not hold seats for this fare",
    };
  }
}

export async function confirmBooking(input: {
  quoteId: string;
  sessionId: string;
  passengerName: string;
  email: string;
  passengerPhone?: string;
  passportNumber?: string;
  nationality?: string;
  seatsBooked: number;
  paymentMethod: "card" | "bank_transfer";
  invoiceStatus: "paid" | "unpaid";
  stripePaymentIntentId?: string;
  /**
   * Succeeded card capture: issue the ticket even if the quote TTL lapsed.
   * Never used to auto-refund — funds stay until ops refunds by hand.
   */
  paidCapture?: boolean;
  /** Override charged total (e.g. fare + service charge). */
  amountCentsOverride?: number;
  serviceFeeCents?: number;
  bankDetails?: {
    accountName: string;
    bsb: string;
    accountNumber: string;
  } | null;
}) {
  if (!input.sessionId || input.sessionId === "anonymous") {
    return { ok: false as const, error: "Missing browser session — refresh and try again" };
  }

  if (input.stripePaymentIntentId) {
    const byPi = await prisma.invoice.findUnique({
      where: { stripePaymentIntentId: input.stripePaymentIntentId },
      select: {
        booking: {
          select: { id: true, accessToken: true, bookingRef: true },
        },
      },
    });
    if (byPi?.booking) {
      return { ok: true as const, booking: byPi.booking, invoice: null };
    }
  }
  const existingForQuote = await prisma.booking.findUnique({
    where: { quoteId: input.quoteId },
    select: { id: true, accessToken: true, bookingRef: true },
  });
  if (existingForQuote && (input.paidCapture || input.stripePaymentIntentId)) {
    return { ok: true as const, booking: existingForQuote, invoice: null };
  }

  // Align soft-hold to requested seats before consuming the quote.
  const hold = await syncQuoteSeatHold(
    input.quoteId,
    input.sessionId,
    input.seatsBooked,
    { paidCapture: input.paidCapture },
  );
  if (!hold.ok) {
    return { ok: false as const, error: hold.error };
  }

  // Border Force: passport / visa copies for every traveller. Checked before
  // any payment is taken (card) or the booking is made (bank transfer). Never
  // blocks a card payment that has already been captured.
  if (!input.paidCapture && !input.stripePaymentIntentId) {
    const forDocs = await prisma.priceQuote.findUnique({
      where: { id: input.quoteId },
      select: { travellersDraft: true },
    });
    const docsProblem = forDocs
      ? await quoteTravelDocsProblem(input.quoteId, travellersFromDraft(forDocs.travellersDraft))
      : null;
    if (docsProblem) return { ok: false as const, error: docsProblem };
  }

  // Read outside the transaction so the surcharge table isn't part of it.
  const seatRates = await getSeatRates();
  const baggageAllocations = await listTicketTypeBaggageAllocations();

  try {
    const result = await retryOnUniqueConflict(() =>
      prisma.$transaction(
      async (tx) => {
        const quote = await tx.priceQuote.findUnique({
          where: { id: input.quoteId },
          include: { fareRelease: { select: { cabinClass: true } } },
        });

        if (!quote) throw new Error("Quote not found");
        if (quote.sessionId !== input.sessionId) {
          throw new Error("Quote does not belong to this session");
        }
        if (quote.status === "used") throw new Error("Quote already used");
        const quoteLapsed =
          quote.status === "expired" || quote.expiresAt <= new Date();
        if (quoteLapsed && !input.paidCapture) {
          throw new Error("Quote has expired — please book again");
        }
        if (
          quote.status !== "active" &&
          !(input.paidCapture && quote.status === "expired")
        ) {
          throw new Error("Quote is not active");
        }
        if (!quote.fareReleaseId) throw new Error("Quote missing fare release");
        if (
          !input.paidCapture &&
          (!quote.inventoryHeld || quote.heldSeats < input.seatsBooked)
        ) {
          throw new Error("Seats are no longer held — please select fares again");
        }

        const flight = await tx.flight.findUnique({
          where: { id: quote.flightId },
        });
        if (!flight || !flight.active) {
          throw new Error("Outbound flight not available");
        }

        let returnFlight = null;
        if (quote.returnFlightId) {
          returnFlight = await tx.flight.findUnique({
            where: { id: quote.returnFlightId },
          });
          if (!returnFlight || !returnFlight.active) {
            throw new Error("Return flight not available");
          }
          if (!quote.returnFareReleaseId) {
            throw new Error("Return fare release missing");
          }
        }

        // Inventory already soft-held on the quote — do not decrement again.
        await tx.priceQuote.update({
          where: { id: quote.id },
          data: {
            status: "used",
            inventoryHeld: false,
            heldSeats: 0,
            seatsBooked: input.seatsBooked,
          },
        });

        const accessToken = makeAccessToken();
        const fareCents = quotePartyFareCents(quote);
        const serviceFeeCents = input.serviceFeeCents ?? 0;
        const draftRaw = quote.travellersDraft;
        const draftList = travellersFromDraft(draftRaw);
        const cabin = parseCabinClass(quote.fareRelease?.cabinClass);
        const roundTrip = quoteIsRoundTrip(quote);
        if (CUSTOMER_SEAT_SELECTION_ENABLED) {
          if (!seatsSelectionComplete(draftList, roundTrip)) {
            throw new Error("Choose seats for every adult and child before paying");
          }
          const takenOutbound = await occupiedSeatsForFlight(
            {
              flightId: quote.flightId,
              leg: "outbound",
              exceptQuoteId: quote.id,
            },
            tx,
          );
          const takenReturn =
            roundTrip && quote.returnFlightId
              ? await occupiedSeatsForFlight(
                  {
                    flightId: quote.returnFlightId,
                    leg: "return",
                    exceptQuoteId: quote.id,
                  },
                  tx,
                )
              : new Set<string>();
          const seatError = validateSeatPicks({
            draft: draftList,
            cabin,
            roundTrip,
            takenOutbound,
            takenReturn,
          });
          if (seatError) throw new Error(seatError);
        }
        const otherChargesCents = quoteSeatFeeCents(
          draftList,
          cabin,
          roundTrip,
          seatRates,
        );
        const gstFields = catalogueGstInvoiceFields(quote);
        // Priced when the passenger step was saved; the card PaymentIntent
        // was created for (and fulfilment re-checked) this same amount.
        const extraBaggageCents = quoteExtraBaggageCents(quote);
        const totals = computeInvoiceTotals({
          airfareCents: fareCents,
          airportTaxesCents: 0,
          extraBaggageCents,
          travelInsuranceCents: 0,
          otherChargesCents,
          serviceFeeCents,
          gstRateBps: gstFields.gstRateBps,
          gstIncluded: gstFields.gstIncluded,
        });
        const amountCents = input.amountCentsOverride ?? totals.amountCents;
        const paid = input.invoiceStatus === "paid";
        const holdExpiresAt =
          !paid && input.paymentMethod === "bank_transfer"
            ? bankHoldExpiresAt(new Date(), 48)
            : null;
        const invoiceNotes =
          serviceFeeCents > 0
            ? gstFields.gstRateBps > 0
              ? "Includes service charge and exclusive GST (10%)."
              : "Includes service charge. Promotional fare charged at the advertised amount."
            : holdExpiresAt
              ? "Awaiting bank transfer."
              : "";

        const unit = quote.unitAdultFareCents || quote.quotedPriceCents;
        const adultsN = Math.max(1, quote.adultCount || input.seatsBooked || 1);
        const childrenN = Math.max(0, quote.childCount || 0);
        const infantsN = Math.max(0, quote.infantCount || 0);

        // Build named travellers: prefer draft list; fill gaps from primary.
        const travellers: Array<{
          fullName: string;
          email: string;
          phone: string;
          passportNumber: string;
          nationality: string;
          passengerType: "adult" | "child" | "infant";
          dateOfBirth: Date | null;
          priceCents: number;
          seatOutbound: string;
          seatReturn: string;
          seatFeeCents: number;
        } & MealFields & {
          extraBaggageKg: number;
          extraBaggageLabel: string;
          extraBaggageCents: number;
        }> = [];
        const flights = flightsOnTrip(roundTrip);
        const extrasFor = (d: TravellerDraft | undefined) => {
          if (!d || d.passengerType === "infant") {
            return { ...EMPTY_MEAL, extraBaggageKg: 0, extraBaggageLabel: "", extraBaggageCents: 0 };
          }
          const bag = pickFromDraft(d);
          return {
            ...normaliseMeal(d),
            extraBaggageKg: bag.extraBaggageKg,
            extraBaggageLabel: bag.extraBaggageLabel,
            extraBaggageCents: bag.extraBaggageUnitCents * flights,
          };
        };
        const expected =
          (quote.unitAdultFareCents > 0
            ? adultsN + childrenN + infantsN
            : input.seatsBooked) || 1;

        for (let i = 0; i < expected; i++) {
          const d = draftList[i];
          let type: "adult" | "child" | "infant" = "adult";
          if (quote.unitAdultFareCents > 0) {
            if (i < adultsN) type = "adult";
            else if (i < adultsN + childrenN) type = "child";
            else type = "infant";
          }
          const quoteRates = companionRates(quote);
          const priceCents =
            type === "child"
              ? childFareCents(unit, quoteRates)
              : type === "infant"
                ? infantFareCents(unit, quoteRates)
                : 0;
          if (d) {
            let dateOfBirth: Date | null = null;
            if (
              (d.passengerType === "child" ||
                d.passengerType === "infant" ||
                type === "child" ||
                type === "infant") &&
              d.dateOfBirth
            ) {
              try {
                dateOfBirth = parseDateOfBirth(d.dateOfBirth);
              } catch {
                dateOfBirth = null;
              }
            }
            travellers.push({
              fullName: travellerDisplayName(d) || input.passengerName,
              email: i === 0 ? input.email : d.email || "",
              phone: i === 0 ? input.passengerPhone || "" : d.phone || "",
              passportNumber: d.passportNumber || "",
              nationality: d.nationality || "",
              passengerType: d.passengerType || type,
              dateOfBirth,
              priceCents,
              ...passengerSeatFields(d, cabin, roundTrip, seatRates),
              ...extrasFor(d),
            });
          } else if (i === 0) {
            travellers.push({
              fullName: input.passengerName,
              email: input.email,
              phone: input.passengerPhone || "",
              passportNumber: input.passportNumber || "",
              nationality: input.nationality || "",
              passengerType: "adult",
              dateOfBirth: null,
              priceCents: 0,
              ...passengerSeatFields(draftList[0], cabin, roundTrip, seatRates),
              ...extrasFor(draftList[0]),
            });
          } else {
            travellers.push({
              fullName: `${type === "child" ? "Child" : type === "infant" ? "Infant" : "Passenger"} ${i + 1}`,
              email: "",
              phone: "",
              passportNumber: "",
              nationality: "",
              passengerType: type,
              dateOfBirth: null,
              priceCents,
              seatOutbound: "",
              seatReturn: "",
              seatFeeCents: 0,
              ...extrasFor(undefined),
            });
          }
        }

        const ids = await allocatePassengerDocumentIds(
          tx,
          travellers.length,
          Boolean(returnFlight),
        );
        const bookingRef = ids.bookingRefs[0]!;
        const ticketNumber = ids.outboundTickets[0]!;

        const baggageSnap = snapshotFromAllowance(
          resolveBaggageAllowance(
            baggageAllocations,
            parseCabin(quote.fareRelease?.cabinClass ?? "economy"),
            quote.fareProductName || quote.fareReleaseName,
          ),
        );

        const booking = await tx.booking.create({
          data: {
            quoteId: quote.id,
            flightId: flight.id,
            fareReleaseId: quote.fareReleaseId,
            fareReleaseName: quote.fareReleaseName,
            returnFlightId: returnFlight?.id,
            returnFareReleaseId: quote.returnFareReleaseId,
            tripType: quote.tripType,
            passengerName: input.passengerName,
            email: input.email,
            passengerPhone: input.passengerPhone ?? "",
            passportNumber: input.passportNumber ?? "",
            nationality: input.nationality ?? "",
            seatsBooked: input.seatsBooked,
            amountPaidCents: amountCents,
            serviceFeeCents,
            fareProductCode: quote.fareProductCode,
            fareProductName: quote.fareProductName,
            includedBaggageKg: baggageSnap.includedBaggageKg,
            includedBaggageLabel: baggageSnap.includedBaggageLabel,
            specialAssistance: specialAssistanceToJson(
              quote.specialAssistance,
            ),
            paymentMethod: input.paymentMethod,
            source: "online",
            status: paid ? "confirmed" : "pending_payment",
            bookingRef,
            ticketNumber,
            accessToken,
            holdExpiresAt,
            passengers: {
              create: travellers.map((pax, index) => ({
                sortOrder: index,
                fullName: pax.fullName,
                email: pax.email,
                phone: pax.phone,
                passportNumber: pax.passportNumber,
                nationality: pax.nationality,
                passengerType: pax.passengerType,
                dateOfBirth: pax.dateOfBirth,
                priceCents: pax.priceCents,
                allocatesSeat: allocatesSeat(pax.passengerType),
                ticketNumber: ids.outboundTickets[index]!,
                returnTicketNumber: ids.returnTickets[index] ?? null,
                bookingRef: ids.bookingRefs[index]!,
                seatOutbound: pax.seatOutbound,
                seatReturn: pax.seatReturn,
                seatFeeCents: pax.seatFeeCents,
                mealPreference: pax.mealPreference,
                mealAllergies: pax.mealAllergies,
                mealNote: pax.mealNote,
                extraBaggageKg: pax.extraBaggageKg,
                extraBaggageLabel: pax.extraBaggageLabel,
                extraBaggageCents: pax.extraBaggageCents,
              })),
            },
          },
        });

        // Attach each traveller's passport / visa copies to their passenger.
        const createdPassengers = await tx.bookingPassenger.findMany({
          where: { bookingId: booking.id },
          select: { id: true, sortOrder: true, fullName: true },
        });
        await linkStagedDocuments(
          tx,
          checkoutStagingKey(quote.id),
          createdPassengers.flatMap((p) => {
            const d = draftList[p.sortOrder];
            return d?.docKey
              ? [{
                  id: p.id,
                  key: d.docKey,
                  fullName: p.fullName,
                  visaNotRequiredReason: d.visaNotRequiredReason ?? "",
                  passportExpiry: d.passportExpiry ?? "",
                }]
              : [];
          }),
        );

        const identity = defaultInvoiceIdentity();
        const routeLabel = buildRouteLabel({
          origin: flight.origin,
          destination: flight.destination,
          tripType: quote.tripType,
        });
        const invoice = await tx.invoice.create({
          data: {
            invoiceNumber: makeInvoiceNumber(),
            bookingId: booking.id,
            paymentMethod: input.paymentMethod,
            status: input.invoiceStatus,
            amountCents,
            fareCents,
            serviceFeeCents,
            airfareCents: fareCents,
            airportTaxesCents: 0,
            extraBaggageCents,
            travelInsuranceCents: 0,
            otherChargesCents,
            gstRateBps: gstFields.gstRateBps,
            gstIncluded: gstFields.gstIncluded,
            accountNumber: identity.accountNumber,
            businessTpn: identity.businessTpn,
            routeLabel,
            seatLabel: seatAssignmentLabel(draftList, roundTrip),
            nameRef: bookingRef.slice(-7),
            endorsementText: defaultEndorsementText(),
            fareCalculationLine: defaultFareCalculationLine({
              origin: flight.origin,
              destination: flight.destination,
              tripType: quote.tripType,
              fareCents,
            }),
            currency: "AUD",
            stripePaymentIntentId: input.stripePaymentIntentId,
            bankAccountName: input.bankDetails?.accountName,
            bankBsb: input.bankDetails?.bsb,
            bankAccountNumber: input.bankDetails?.accountNumber,
            bankReference:
              input.paymentMethod === "bank_transfer" ? bookingRef : null,
            customerName: input.passengerName,
            customerEmail: input.email,
            customerPhone: input.passengerPhone ?? "",
            notes: invoiceNotes,
            dueAt: null,
            paidAt: paid ? new Date() : null,
            markedPaidByAdmin: false,
          },
        });

        return { booking, invoice };
      },
      {
        maxWait: 15_000,
        timeout: 30_000,
      },
    ),
    );

    return { ok: true as const, ...result };
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Could not confirm booking";
    return { ok: false as const, error: message };
  }
}

export async function expireQuoteIfNeeded(quoteId: string) {
  const quote = await prisma.priceQuote.findUnique({ where: { id: quoteId } });
  if (quote && quote.status === "active" && quote.expiresAt <= new Date()) {
    await releaseQuoteHold(quoteId);
    return true;
  }
  return false;
}
