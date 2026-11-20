/**
 * Per-passenger meal preference collected on the passenger details step.
 *
 * Infants travel on a lap with no seat and no catered meal, so only adults
 * and children are asked. "" means the passenger did not state a preference.
 */
export const MEAL_PREFERENCES = [
  { value: "non_veg", label: "Non-vegetarian" },
  { value: "veg", label: "Vegetarian" },
] as const;

export type MealPreference = "" | (typeof MEAL_PREFERENCES)[number]["value"];

export const MEAL_ALLERGIES_MAX = 200;
export const MEAL_NOTE_MAX = 200;

export type MealFields = {
  mealPreference: MealPreference;
  mealAllergies: string;
  mealNote: string;
};

export const EMPTY_MEAL: MealFields = {
  mealPreference: "",
  mealAllergies: "",
  mealNote: "",
};

export function parseMealPreference(raw: unknown): MealPreference {
  const value = String(raw ?? "").trim();
  return MEAL_PREFERENCES.some((m) => m.value === value)
    ? (value as MealPreference)
    : "";
}

function clip(raw: unknown, max: number) {
  return String(raw ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

/** Normalise untrusted input (form fields or stored JSON) into meal fields. */
export function normaliseMeal(input: {
  mealPreference?: unknown;
  mealAllergies?: unknown;
  mealNote?: unknown;
}): MealFields {
  return {
    mealPreference: parseMealPreference(input.mealPreference),
    mealAllergies: clip(input.mealAllergies, MEAL_ALLERGIES_MAX),
    mealNote: clip(input.mealNote, MEAL_NOTE_MAX),
  };
}

export function mealPreferenceLabel(value: string | null | undefined): string {
  return MEAL_PREFERENCES.find((m) => m.value === value)?.label ?? "No preference";
}

/** Stored rows hold plain strings; accept them without a cast. */
type MealLike = {
  mealPreference?: string | null;
  mealAllergies?: string | null;
  mealNote?: string | null;
};

/** One-line summary for admin tables, lists and emails. "" when nothing was given. */
export function formatMeal(m: MealLike | null | undefined): string {
  if (!m) return "";
  const parts: string[] = [];
  if (m.mealPreference) parts.push(mealPreferenceLabel(m.mealPreference));
  if (m.mealAllergies?.trim()) parts.push(`Allergies: ${m.mealAllergies.trim()}`);
  if (m.mealNote?.trim()) parts.push(`Note: ${m.mealNote.trim()}`);
  return parts.join(" · ");
}

export function hasMealDetails(m: MealLike | null | undefined) {
  return formatMeal(m) !== "";
}
