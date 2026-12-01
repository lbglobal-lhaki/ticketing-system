"use server";

import { revalidatePath } from "next/cache";
import { isRedirectError } from "next/dist/client/components/redirect-error";
import { redirect } from "next/navigation";
import { Prisma } from "@/generated/prisma/client";
import { syncQuoteSeatHold } from "@/lib/booking/inventory";
import {
  parseOnlineTravellersDraftResult,
  partyFareCents,
  seatedCountFromMix,
  travellerDisplayName,
  type TravellerDraft,
} from "@/lib/booking/passengers";
import { missingTravelDocs, passportExpiryCheck } from "@/lib/travelDocs/rules";
import { toFlightYmd } from "@/lib/datetime";
import { checkoutStagingKey, listStagedDocuments } from "@/lib/travelDocs/server";
import { specialAssistanceToJson } from "@/lib/booking/specialAssistance";
import { NO_EXTRA_BAGGAGE, pickFromOption } from "@/lib/booking/extraBaggage";
import { listSellableExtraBaggageOptions } from "@/lib/booking/extraBaggage.server";
import { prisma } from "@/lib/db";
import {
  failFromUnknown,
  formFail,
  type FormActionResult,
} from "@/lib/forms/formAction";
import { CUSTOMER_SEAT_SELECTION_ENABLED } from "@/lib/seats/customerSeatSelection";
import { getSessionId } from "@/lib/session";
import { getCompanionFareRates } from "@/lib/settings";

function parseCount(raw: FormDataEntryValue | null, fallback: number, max: number) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(0, Math.floor(n)));
}

export async function savePassengerDetailsAction(
  _prev: FormActionResult | null,
  formData: FormData,
): Promise<FormActionResult> {
  const quoteId = String(formData.get("quoteId") ?? "").trim();
  if (!quoteId) redirect("/?error=Quote+not+found");

  if (formData.get("privacyAccepted")?.toString() !== "on") {
    return formFail("Please accept the privacy policy to continue", {
      privacyAccepted: "Please accept the privacy policy to continue",
    });
  }

  const sessionId = await getSessionId();
  const quote = await prisma.priceQuote.findUnique({
    where: { id: quoteId },
    include: { flight: { select: { departureAt: true } } },
  });

  if (!quote || quote.sessionId !== sessionId) {
    redirect("/?error=Quote+not+found");
  }
  if (quote.status !== "active" || quote.expiresAt <= new Date()) {
    return formFail("This fare lock has expired — please select fares again");
  }

  try {
    const adults = Math.max(1, parseCount(formData.get("adults"), 1, 9));
    let children = parseCount(formData.get("children"), 0, 8);
    const infants = parseCount(formData.get("infants"), 0, 9);
    if (adults + children > 9) {
      children = Math.max(0, 9 - adults);
    }

    const seatsBooked = seatedCountFromMix(adults, children);
    if (seatsBooked < 1 || seatsBooked > 9) {
      return formFail(
        "Seated travellers (adults + children) must be between 1 and 9",
      );
    }

    // Adult package unit: prefer stored unit; legacy quotes used per-seat quotedPrice.
    const unitAdultFareCents =
      quote.unitAdultFareCents > 0
        ? quote.unitAdultFareCents
        : quote.quotedPriceCents;

    if (unitAdultFareCents <= 0) {
      return formFail("This fare is not priced yet — please select fares again");
    }

    const parsedTravellers = parseOnlineTravellersDraftResult(
      formData,
      {
        adults,
        children,
        infants,
      },
      quote.flight?.departureAt ?? new Date(),
    );
    if (!parsedTravellers.ok) {
      return formFail(parsedTravellers.error, parsedTravellers.fieldErrors);
    }
    // Border Force: every passenger's passport copy and expiry (6 months past
    // the travel date), and a visa grant unless they said why none is needed —
    // all reported together, before the booking can go any further.
    const staged = await listStagedDocuments(checkoutStagingKey(quoteId));
    const indexOfKey = new Map(parsedTravellers.travellers.map((t, i) => [t.docKey ?? "", String(i)]));
    const labelOf = (t: TravellerDraft, i: number) => travellerDisplayName(t).trim() || `passenger ${i + 1}`;
    const passportProblems = missingTravelDocs(
      parsedTravellers.travellers.map((t, i) => ({
        key: String(i),
        label: labelOf(t, i),
        visaExemptReason: t.visaNotRequiredReason ?? "",
      })),
      staged.flatMap((d) =>
        indexOfKey.has(d.travellerKey) ? [{ travellerKey: indexOfKey.get(d.travellerKey)!, kind: d.kind }] : [],
      ),
    );
    const travelYmd = quote.flight ? toFlightYmd(quote.flight.departureAt) : "";
    const checkedTravellers = parsedTravellers.travellers.map((t, i) => {
      const expiry = passportExpiryCheck(t.passportExpiry ?? "", travelYmd, labelOf(t, i));
      if (expiry.error) passportProblems[`passportExpiry_${i}`] = expiry.error;
      return { ...t, passportExpiry: expiry.ymd };
    });
    if (Object.keys(passportProblems).length > 0) {
      return formFail(Object.values(passportProblems)[0]!, passportProblems);
    }
    // Price extra baggage from the live admin options — never from the form.
    const baggageOptions = await listSellableExtraBaggageOptions();
    const travellers = checkedTravellers.map((t, i) => {
      const prev = Array.isArray(quote.travellersDraft)
        ? (quote.travellersDraft as TravellerDraft[])[i]
        : undefined;
      const priced: TravellerDraft = {
        ...t,
        ...(t.passengerType === "infant"
          ? NO_EXTRA_BAGGAGE
          : pickFromOption(t.extraBaggageOptionId ?? "", baggageOptions)),
      };
      if (prev && prev.passengerType === t.passengerType) {
        return {
          ...priced,
          seatOutbound: prev.seatOutbound,
          seatReturn: prev.seatReturn,
        };
      }
      return priced;
    });
    const primary = travellers[0]!;

    const rates = await getCompanionFareRates();
    const quotedPriceCents = partyFareCents({
      adultUnitFareCents: unitAdultFareCents,
      adults,
      children,
      infants,
      rates,
    });

    const hold = await syncQuoteSeatHold(quoteId, sessionId, seatsBooked);
    if (!hold.ok) return formFail(hold.error);

    await prisma.priceQuote.update({
      where: { id: quoteId },
      data: {
        passengerTitle: primary.title,
        passengerFirstName: primary.firstName,
        passengerLastName: primary.lastName,
        passengerEmail: primary.email || "",
        passengerPhone: primary.phone || "",
        passportNumber: primary.passportNumber || "",
        nationality: primary.nationality || "",
        seatsBooked,
        adultCount: adults,
        childCount: children,
        infantCount: infants,
        unitAdultFareCents,
        childFareRateBps: rates.childRateBps,
        infantFareRateBps: rates.infantRateBps,
        quotedPriceCents,
        travellersDraft: travellers as unknown as Prisma.InputJsonValue,
        specialAssistance: specialAssistanceToJson(
          formData,
        ) as Prisma.InputJsonValue,
        privacyAccepted: true,
      },
    });
  } catch (error) {
    // redirect() throws a special error — must not be swallowed as a form error.
    if (isRedirectError(error)) throw error;
    return failFromUnknown(error, "Invalid passenger details");
  }

  revalidatePath(`/checkout/${quoteId}`);
  revalidatePath(`/checkout/${quoteId}/passengers`);
  revalidatePath(`/checkout/${quoteId}/seats`);
  revalidatePath(`/checkout/${quoteId}/card`);
  revalidatePath(`/checkout/${quoteId}/bank`);
  redirect(
    CUSTOMER_SEAT_SELECTION_ENABLED
      ? `/checkout/${quoteId}/seats`
      : `/checkout/${quoteId}`,
  );
}
