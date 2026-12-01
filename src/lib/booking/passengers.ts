import { visaExemptionFrom } from "@/lib/travelDocs/rules";
import { z } from "zod";
import type { FieldErrors } from "@/lib/forms/formAction";
import { EMPTY_MEAL, normaliseMeal } from "@/lib/booking/meals";

export const PASSENGER_TYPES = ["adult", "child", "infant"] as const;
export type PassengerType = (typeof PASSENGER_TYPES)[number];

/**
 * Child and infant fares as a share of the adult fare, in basis points
 * (7500 = 75%). Admin-editable on the Pricing & capacity tab; the values
 * below are the defaults when no setting is stored. (Infant was 10% until
 * Nov 2026; quotes priced before then keep 10% in their own snapshot.)
 */
export type CompanionFareRates = {
  childRateBps: number;
  infantRateBps: number;
};

export const DEFAULT_COMPANION_FARE_RATES: CompanionFareRates = {
  childRateBps: 7500,
  infantRateBps: 2500,
};

/** 0–100% in basis points. */
export const FARE_RATE_BPS_MAX = 10_000;

function clampBps(bps: number) {
  const n = Math.round(Number(bps));
  return Number.isFinite(n) ? Math.min(FARE_RATE_BPS_MAX, Math.max(0, n)) : 0;
}

/** Normalise rates from settings / a quote row; missing values use the defaults. */
export function companionRates(input?: {
  childRateBps?: number | null;
  infantRateBps?: number | null;
  childFareRateBps?: number | null;
  infantFareRateBps?: number | null;
} | null): CompanionFareRates {
  const child = input?.childRateBps ?? input?.childFareRateBps;
  const infant = input?.infantRateBps ?? input?.infantFareRateBps;
  return {
    childRateBps: clampBps(child ?? DEFAULT_COMPANION_FARE_RATES.childRateBps),
    infantRateBps: clampBps(infant ?? DEFAULT_COMPANION_FARE_RATES.infantRateBps),
  };
}

/** "75%", "12.5%". */
export function formatRateBps(bps: number): string {
  const pct = clampBps(bps) / 100;
  return `${Number.isInteger(pct) ? pct : pct.toFixed(2).replace(/0+$/, "")}%`;
}

/** e.g. "child 75% · infant 10% (no seat)" for fare-list subtitles. */
export function companionRatesNote(rates: CompanionFareRates = DEFAULT_COMPANION_FARE_RATES) {
  return `child ${formatRateBps(rates.childRateBps)} · infant ${formatRateBps(rates.infantRateBps)} (no seat)`;
}

function shareOf(adultUnitFareCents: number, bps: number) {
  return Math.round((Math.max(0, adultUnitFareCents) * clampBps(bps)) / 10_000);
}

/** Child fare = child rate × adult fare (75% of $1999 → $1499.25). */
export function childFareCents(
  adultUnitFareCents: number,
  rates: CompanionFareRates = DEFAULT_COMPANION_FARE_RATES,
): number {
  return shareOf(adultUnitFareCents, rates.childRateBps);
}

/** Infant fare = infant rate × adult fare (10% of $1999 → $199.90). */
export function infantFareCents(
  adultUnitFareCents: number,
  rates: CompanionFareRates = DEFAULT_COMPANION_FARE_RATES,
): number {
  return shareOf(adultUnitFareCents, rates.infantRateBps);
}

/** Stamp the child / infant rate of the adult unit onto companion rows. */
export function applyCatalogueCompanionFares(
  travellers: TravellerDetail[],
  adultUnitCents: number,
  rates: CompanionFareRates = DEFAULT_COMPANION_FARE_RATES,
): TravellerDetail[] {
  const unit = Math.max(0, adultUnitCents);
  if (unit <= 0) return travellers;
  return travellers.map((t) => {
    if (t.passengerType === "child") {
      return { ...t, priceCents: childFareCents(unit, rates) };
    }
    if (t.passengerType === "infant") {
      return { ...t, priceCents: infantFareCents(unit, rates) };
    }
    return t;
  });
}

/**
 * When an admin edits an existing booking, keep the fare each passenger was
 * actually sold at. Only passengers who are new, or whose type changed, get
 * the current rates — so changing the rates never re-prices old bookings.
 */
export function keepStoredCompanionFares(
  priced: TravellerDetail[],
  stored: Array<{ passengerType: string; priceCents: number }>,
): TravellerDetail[] {
  return priced.map((t, i) => {
    const before = stored[i];
    if (
      before &&
      before.passengerType === t.passengerType &&
      t.passengerType !== "adult" &&
      before.priceCents > 0
    ) {
      return { ...t, priceCents: before.priceCents };
    }
    return t;
  });
}

/** Total party fare for online checkout (infants included, no seat). */
export function partyFareCents(input: {
  adultUnitFareCents: number;
  adults: number;
  children: number;
  infants: number;
  rates?: CompanionFareRates;
}): number {
  const unit = Math.max(0, input.adultUnitFareCents);
  const adults = Math.max(0, Math.floor(input.adults));
  const children = Math.max(0, Math.floor(input.children));
  const infants = Math.max(0, Math.floor(input.infants));
  return (
    unit * adults +
    childFareCents(unit, input.rates) * children +
    infantFareCents(unit, input.rates) * infants
  );
}

export function seatedCountFromMix(adults: number, children: number): number {
  return Math.max(0, Math.floor(adults)) + Math.max(0, Math.floor(children));
}

/**
 * Party airfare for a quote. New quotes store the total in `quotedPriceCents`
 * with `unitAdultFareCents > 0`. Legacy quotes multiply unit × seats.
 */
export function quotePartyFareCents(quote: {
  quotedPriceCents: number;
  unitAdultFareCents?: number | null;
  seatsBooked?: number | null;
  adultCount?: number | null;
  childCount?: number | null;
  infantCount?: number | null;
}): number {
  if ((quote.unitAdultFareCents ?? 0) > 0) {
    return quote.quotedPriceCents;
  }
  return quote.quotedPriceCents * Math.max(1, quote.seatsBooked || 1);
}

export type TravellerDraft = {
  passengerType: PassengerType;
  title: string;
  firstName: string;
  lastName: string;
  passportNumber: string;
  nationality: string;
  /** YYYY-MM-DD. Required for child/infant. */
  dateOfBirth?: string;
  /** Contact only required / used on the primary adult. */
  email?: string;
  phone?: string;
  /** A320neo seat ids, e.g. 12A. Infants leave these empty. */
  seatOutbound?: string;
  seatReturn?: string;
  /** Meal preference (see lib/booking/meals.ts). Infants are not asked. */
  mealPreference?: string;
  mealAllergies?: string;
  mealNote?: string;
  /**
   * Extra baggage picked at checkout, snapshotted from the admin option when
   * the passenger step is saved (see lib/booking/extraBaggage.ts).
   */
  extraBaggageOptionId?: string;
  extraBaggageKg?: number;
  extraBaggageLabel?: string;
  extraBaggageUnitCents?: number;
  /**
   * Stable key for this traveller's passport / visa uploads (see
   * lib/travelDocs). Survives passengers being added or removed on the form.
   */
  docKey?: string;
  /** "" when a visa copy is uploaded; otherwise why no visa is needed. */
  visaNotRequiredReason?: string;
  /** YYYY-MM-DD; at least 6 months after the travel date (lib/travelDocs/rules). */
  passportExpiry?: string;
};

export function travellerDisplayName(t: {
  title?: string;
  firstName: string;
  lastName: string;
}): string {
  const last = t.lastName && t.lastName !== "—" ? t.lastName : "";
  const core = [t.firstName, last].filter(Boolean).join(" ").trim();
  const title = (t.title ?? "").trim();
  return [title, core].filter(Boolean).join(" ").trim();
}

export type TravellerDetail = {
  fullName: string;
  email: string;
  phone: string;
  passportNumber: string;
  nationality: string;
  passengerType: PassengerType;
  /** Required for child/infant. Adults leave this null. */
  dateOfBirth: Date | null;
  /** Admin-set fare for child/infant (cents). Adults use 0 (system fare). */
  priceCents: number;
};

export function allocatesSeat(type: PassengerType): boolean {
  return type !== "infant";
}

export function passengerTypeLabel(type: PassengerType | string): string {
  if (type === "child") return "Child";
  if (type === "infant") return "Infant";
  return "Adult";
}

/** Infant: younger than 2 on the flight date. Child: 2 through 11. Adult: 12+. */
export const INFANT_MAX_AGE_YEARS = 2;
export const CHILD_MAX_AGE_YEARS = 12;
export const CHILD_AGE_RANGE_LABEL = `${INFANT_MAX_AGE_YEARS}–${CHILD_MAX_AGE_YEARS - 1}`;

export const ADULT_AGE_HINT = `${CHILD_MAX_AGE_YEARS}+ years · full fare`;

/** Age hint with the live child rate, e.g. "2–11 years · 75% of adult fare · seat". */
export function childAgeHint(rates: CompanionFareRates = DEFAULT_COMPANION_FARE_RATES) {
  return `${CHILD_AGE_RANGE_LABEL} years · ${formatRateBps(rates.childRateBps)} of adult fare · seat`;
}

/** Age hint with the live infant rate, e.g. "Under 2 years · 10% of adult fare · no seat". */
export function infantAgeHint(rates: CompanionFareRates = DEFAULT_COMPANION_FARE_RATES) {
  return `Under ${INFANT_MAX_AGE_YEARS} years · ${formatRateBps(rates.infantRateBps)} of adult fare · no seat`;
}

/** Search form hints: ages only, since the rates are shown on the fare pages. */
export const CHILD_AGE_HINT = `${CHILD_AGE_RANGE_LABEL} years · seat`;
export const INFANT_AGE_HINT = `Under ${INFANT_MAX_AGE_YEARS} years · no seat`;

function pad2(n: number) {
  return String(n).padStart(2, "0");
}

/** Calendar date as YYYY-MM-DD (UTC), for date-only pickers. */
export function formatDateOfBirth(
  date: Date | string | null | undefined,
): string {
  if (!date) return "";
  const d = typeof date === "string" ? new Date(date) : date;
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function formatDateOfBirthDisplay(
  date: Date | string | null | undefined,
): string {
  const iso = formatDateOfBirth(date);
  if (!iso) return "";
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y!, (m ?? 1) - 1, d ?? 1)).toLocaleDateString(
    "en-AU",
    {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    },
  );
}

/** Parse YYYY-MM-DD into a UTC-noon Date so the calendar day never shifts TZ. */
export function parseDateOfBirth(raw: string): Date {
  const match = String(raw ?? "")
    .trim()
    .match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    throw new Error("Date of birth is required");
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    throw new Error("Invalid date of birth");
  }
  return date;
}

function utcYmd(date: Date) {
  return {
    y: date.getUTCFullYear(),
    m: date.getUTCMonth(),
    d: date.getUTCDate(),
  };
}

/** Completed years of age on `onDate` (typically the outbound departure). */
export function completedAgeYears(dateOfBirth: Date, onDate: Date): number {
  const born = utcYmd(dateOfBirth);
  const on = utcYmd(onDate);
  let age = on.y - born.y;
  if (on.m < born.m || (on.m === born.m && on.d < born.d)) age -= 1;
  return age;
}

export function passengerTypeFromAge(ageYears: number): PassengerType {
  if (ageYears < INFANT_MAX_AGE_YEARS) return "infant";
  if (ageYears < CHILD_MAX_AGE_YEARS) return "child";
  return "adult";
}

export function assertDobMatchesType(
  dateOfBirth: Date,
  type: PassengerType,
  onDate: Date,
  who = passengerTypeLabel(type),
): void {
  const on = utcYmd(onDate);
  const born = utcYmd(dateOfBirth);
  if (
    born.y > on.y ||
    (born.y === on.y && born.m > on.m) ||
    (born.y === on.y && born.m === on.m && born.d > on.d)
  ) {
    throw new Error(`${who}: date of birth cannot be after the flight date`);
  }
  const age = completedAgeYears(dateOfBirth, onDate);
  const expected = passengerTypeFromAge(age);
  if (type === "infant" && expected !== "infant") {
    throw new Error(
      `${who}: must be under ${INFANT_MAX_AGE_YEARS} years old on the departure date. Book them as a ${expected} instead.`,
    );
  }
  if (type === "child" && expected !== "child") {
    throw new Error(
      expected === "infant"
        ? `${who}: must be ${CHILD_AGE_RANGE_LABEL} years old on the departure date. Book them as an infant instead.`
        : `${who}: must be ${CHILD_AGE_RANGE_LABEL} years old on the departure date. Book them as an adult instead.`,
    );
  }
}

export function assertChildInfantAges(
  travellers: Array<{
    passengerType: PassengerType;
    dateOfBirth: Date | null;
    fullName?: string;
  }>,
  ageOn: Date,
): void {
  let childN = 0;
  let infantN = 0;
  for (const t of travellers) {
    if (t.passengerType !== "child" && t.passengerType !== "infant") continue;
    const n = t.passengerType === "child" ? ++childN : ++infantN;
    const who = t.fullName?.trim()
      ? t.fullName.trim()
      : `${passengerTypeLabel(t.passengerType)} ${n}`;
    if (!t.dateOfBirth) {
      throw new Error(`${who}: date of birth is required`);
    }
    assertDobMatchesType(t.dateOfBirth, t.passengerType, ageOn, who);
  }
}

const baseFields = {
  fullName: z.string().trim().min(2).max(120),
  email: z
    .string()
    .trim()
    .max(120)
    .refine((v) => v === "" || z.string().email().safeParse(v).success, {
      message: "Invalid email",
    }),
  phone: z.string().trim().max(40).optional().or(z.literal("")),
  passportNumber: z.string().trim().max(40).optional().or(z.literal("")),
  nationality: z.string().trim().max(60).optional().or(z.literal("")),
};

const adultSchema = z.object({
  ...baseFields,
  passengerType: z.literal("adult"),
  dateOfBirth: z.date().nullable(),
  priceCents: z.literal(0).default(0),
});

const pricedSchema = z.object({
  ...baseFields,
  passengerType: z.enum(["child", "infant"]),
  dateOfBirth: z.date(),
  priceCents: z.number().int().min(0).max(10_000_000),
});

function moneyAudToCents(raw: string): number {
  const n = Number(String(raw).replace(/,/g, "").trim());
  if (!Number.isFinite(n) || n < 0) {
    throw new Error("Price must be a valid amount ($0 or more)");
  }
  return Math.round(n * 100);
}

function setFieldError(errors: FieldErrors, key: string, message: string) {
  if (!errors[key]) errors[key] = message;
}

type CompanionParseOk = {
  adults: TravellerDetail[];
  children: TravellerDetail[];
  infants: TravellerDetail[];
  all: TravellerDetail[];
  seatedCount: number;
  childFareCents: number;
  infantFareCents: number;
};

function parseNamedGroup(
  formData: FormData,
  prefix: "extra" | "child" | "infant",
  type: PassengerType,
  errors: FieldErrors,
): TravellerDetail[] {
  const names = formData.getAll(`${prefix}PassengerName`).map(String);
  if (names.length === 0) return [];
  if (names.length > 8) {
    setFieldError(
      errors,
      `${prefix}PassengerName.0`,
      `Maximum 8 ${type} passengers`,
    );
    return [];
  }

  const passports = formData.getAll(`${prefix}PassengerPassport`).map(String);
  const nationalities = formData
    .getAll(`${prefix}PassengerNationality`)
    .map(String);
  const prices = formData.getAll(`${prefix}PassengerPriceAud`).map(String);
  const dobs = formData.getAll(`${prefix}PassengerDateOfBirth`).map(String);

  const rows: TravellerDetail[] = [];
  names.forEach((fullName, i) => {
    const who = `${passengerTypeLabel(type)} ${i + 1}`;
    let priceCents = 0;
    if (type === "child" || type === "infant") {
      const rawPrice = (prices[i] ?? "").trim();
      if (rawPrice) {
        try {
          priceCents = moneyAudToCents(rawPrice);
        } catch (e) {
          setFieldError(
            errors,
            `${prefix}PassengerPriceAud.${i}`,
            `${who}: ${e instanceof Error ? e.message : "invalid price"}`,
          );
        }
      }
    }

    let dateOfBirth: Date | null = null;
    if (type === "child" || type === "infant") {
      try {
        dateOfBirth = parseDateOfBirth(dobs[i] ?? "");
      } catch (e) {
        setFieldError(
          errors,
          `${prefix}PassengerDateOfBirth.${i}`,
          `${who}: ${e instanceof Error ? e.message : "invalid date of birth"}`,
        );
      }
    }

    const raw = {
      fullName,
      // Companions have no contact fields; only the primary passenger does.
      email: "",
      phone: "",
      passportNumber: passports[i] ?? "",
      nationality: nationalities[i] ?? "",
      passengerType: type,
      dateOfBirth,
      priceCents,
    };

    const parsed =
      type === "adult" ? adultSchema.safeParse(raw) : pricedSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const field = String(issue?.path[0] ?? "fullName");
      const nameMap: Record<string, string> = {
        fullName: `${prefix}PassengerName.${i}`,
        passportNumber: `${prefix}PassengerPassport.${i}`,
        nationality: `${prefix}PassengerNationality.${i}`,
        dateOfBirth: `${prefix}PassengerDateOfBirth.${i}`,
        priceCents: `${prefix}PassengerPriceAud.${i}`,
      };
      setFieldError(
        errors,
        nameMap[field] ?? `${prefix}PassengerName.${i}`,
        `${who}: ${issue?.message ?? "invalid details"}`,
      );
      return;
    }
    rows.push(parsed.data as TravellerDetail);
  });
  return rows;
}

export function parseCompanionTravellersResult(formData: FormData):
  | { ok: true; value: CompanionParseOk }
  | { ok: false; error: string; fieldErrors: FieldErrors } {
  const errors: FieldErrors = {};
  const adults = parseNamedGroup(formData, "extra", "adult", errors);
  const children = parseNamedGroup(formData, "child", "child", errors);
  const infants = parseNamedGroup(formData, "infant", "infant", errors);
  if (Object.keys(errors).length > 0) {
    const first = Object.values(errors)[0] ?? "Invalid passenger details";
    return { ok: false, error: first, fieldErrors: errors };
  }
  const all = [...adults, ...children, ...infants];
  const seatedCount = adults.length + children.length;
  const childFareCents = children.reduce((s, c) => s + c.priceCents, 0);
  const infantFareCents = infants.reduce((s, c) => s + c.priceCents, 0);
  return {
    ok: true,
    value: {
      adults,
      children,
      infants,
      all,
      seatedCount,
      childFareCents,
      infantFareCents,
    },
  };
}

/** Parse walk-in / edit form: extra adults + children + infants. */
export function parseCompanionTravellers(formData: FormData): CompanionParseOk {
  const result = parseCompanionTravellersResult(formData);
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

export function seatedTravellerCount(travellers: TravellerDetail[]): number {
  return travellers.filter((t) => allocatesSeat(t.passengerType)).length;
}

const draftTravellerSchema = z.object({
  passengerType: z.enum(PASSENGER_TYPES),
  title: z.string().trim().min(1, "Select a title").max(20),
  firstName: z.string().trim().min(1, "First name is required").max(80),
  lastName: z.string().trim().min(1, "Last name is required").max(80),
  passportNumber: z.string().trim().max(40).optional().or(z.literal("")),
  nationality: z.string().trim().max(60).optional().or(z.literal("")),
  dateOfBirth: z.string().trim().optional().or(z.literal("")),
  email: z
    .string()
    .trim()
    .max(120)
    .optional()
    .or(z.literal(""))
    .refine((v) => !v || z.string().email().safeParse(v).success, {
      message: "Invalid email",
    }),
  phone: z.string().trim().max(40).optional().or(z.literal("")),
});

/**
 * Parse online checkout travellers from indexed form fields:
 * travellerType_0, title_0, firstName_0, ...
 * Expected order: adults, then children, then infants.
 */
export function parseOnlineTravellersDraftResult(
  formData: FormData,
  expected: { adults: number; children: number; infants: number },
  ageOn: Date,
):
  | { ok: true; travellers: TravellerDraft[] }
  | { ok: false; error: string; fieldErrors: FieldErrors } {
  const adults = Math.max(1, Math.floor(expected.adults));
  const children = Math.max(0, Math.floor(expected.children));
  const infants = Math.max(0, Math.floor(expected.infants));
  const total = adults + children + infants;
  const out: TravellerDraft[] = [];
  const errors: FieldErrors = {};

  for (let i = 0; i < total; i++) {
    let expectedType: PassengerType = "adult";
    if (i >= adults + children) expectedType = "infant";
    else if (i >= adults) expectedType = "child";

    const raw = {
      passengerType: String(formData.get(`travellerType_${i}`) || expectedType),
      title: String(formData.get(`title_${i}`) ?? ""),
      firstName: String(formData.get(`firstName_${i}`) ?? ""),
      lastName: String(formData.get(`lastName_${i}`) ?? ""),
      passportNumber: String(formData.get(`passportNumber_${i}`) ?? ""),
      nationality: String(formData.get(`nationality_${i}`) ?? ""),
      dateOfBirth: String(formData.get(`dateOfBirth_${i}`) ?? ""),
      email: String(formData.get(`email_${i}`) ?? ""),
      phone: String(formData.get(`phone_${i}`) ?? ""),
    };

    const parsed = draftTravellerSchema.safeParse(raw);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const field = String(issue?.path[0] ?? "firstName");
      setFieldError(
        errors,
        `${field}_${i}`,
        issue?.message ?? "Invalid details",
      );
      continue;
    }
    if (parsed.data.passengerType !== expectedType) {
      setFieldError(errors, `travellerType_${i}`, `Traveller ${i + 1} type mismatch`);
      continue;
    }

    let dateOfBirth = "";
    if (expectedType === "child" || expectedType === "infant") {
      try {
        const dob = parseDateOfBirth(parsed.data.dateOfBirth || "");
        assertDobMatchesType(
          dob,
          expectedType,
          ageOn,
          `${passengerTypeLabel(expectedType)} ${i + 1}`,
        );
        dateOfBirth = formatDateOfBirth(dob);
      } catch (e) {
        const msg = e instanceof Error ? e.message : "invalid date of birth";
        setFieldError(errors, `dateOfBirth_${i}`, msg);
        continue;
      }
    }

    const seated = expectedType !== "infant";
    const meal = seated
      ? normaliseMeal({
          mealPreference: formData.get(`mealPreference_${i}`),
          mealAllergies: formData.get(`mealAllergies_${i}`),
          mealNote: formData.get(`mealNote_${i}`),
        })
      : EMPTY_MEAL;

    const docKey = String(formData.get(`docKey_${i}`) ?? "").trim();
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(docKey)) {
      setFieldError(errors, `passportDoc_${i}`, "Please refresh the page and upload the documents again");
      continue;
    }
    const visa = formData.get(`noVisa_${i}`) === "on"
      ? visaExemptionFrom(String(formData.get(`visaReason_${i}`) ?? ""), String(formData.get(`visaReasonOther_${i}`) ?? ""))
      : { reason: "", error: null };
    if (formData.get(`noVisa_${i}`) === "on" && !visa.reason) {
      setFieldError(errors, `visaReason_${i}`, visa.error ?? "Choose why no visa is needed");
      continue;
    }
    out.push({
      docKey,
      visaNotRequiredReason: visa.reason,
      // Raw here; checked against the travel date together with the uploads
      // (savePassengerDetailsAction) so every passport problem shows at once.
      passportExpiry: String(formData.get(`passportExpiry_${i}`) ?? "").trim().slice(0, 10),
      passengerType: parsed.data.passengerType,
      title: parsed.data.title,
      firstName: parsed.data.firstName,
      lastName: parsed.data.lastName,
      passportNumber: parsed.data.passportNumber || "",
      nationality: parsed.data.nationality || "",
      dateOfBirth,
      email: parsed.data.email || "",
      phone: parsed.data.phone || "",
      ...meal,
      // Raw id only — the action resolves it against live, admin-set prices.
      extraBaggageOptionId: seated
        ? String(formData.get(`extraBaggageOptionId_${i}`) ?? "").trim()
        : "",
    });
  }

  const primaryEmail = String(formData.get("email_0") ?? "").trim();
  const primaryPhone = String(formData.get("phone_0") ?? "").trim();
  if (!errors.email_0) {
    if (!primaryEmail || !z.string().email().safeParse(primaryEmail).success) {
      setFieldError(errors, "email_0", "Enter a valid email");
    }
  }
  if (!errors.phone_0) {
    if (primaryPhone.length < 6) {
      setFieldError(errors, "phone_0", "Enter a mobile number");
    }
  }

  if (Object.keys(errors).length > 0) {
    return {
      ok: false,
      error: Object.values(errors)[0] ?? "Please fix the highlighted fields",
      fieldErrors: errors,
    };
  }

  return { ok: true, travellers: out };
}

export function parseOnlineTravellersDraft(
  formData: FormData,
  expected: { adults: number; children: number; infants: number },
  ageOn: Date,
): TravellerDraft[] {
  const result = parseOnlineTravellersDraftResult(formData, expected, ageOn);
  if (!result.ok) throw new Error(result.error);
  return result.travellers;
}
