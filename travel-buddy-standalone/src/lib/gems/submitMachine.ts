/**
 * Gem submission wizard — pure validation and payload logic.
 *
 * Extracted from app/gems/submit.tsx so that the step-gating rules and
 * submit-payload shape can be exercised without mounting a React Native
 * component. Lives outside app/ so Expo Router does not treat it as a route.
 */

import type { GemCategory, GemSensitivity } from '../../services/hiddenGems.ts'; import { lowerLimit, numberNeeded, parseTypedNumber, tr } from '../../i18n/index.ts'; import { storedCountry } from '../typedNames.ts'; import { splitTyped } from '../typedList.ts';

// ── Types ─────────────────────────────────────────────────────────────────────

/** Subset of FormState fields that validation and payload-building depend on. */
export interface WizardFormState {
  name: string;
  category: GemCategory | '';
  city: string;
  country: string;
  neighborhood: string;
  description: string;
  gpsLat: number | undefined;
  gpsLng: number | undefined;
  gpsLabel: string | undefined;
  vibeTags: string;
  priceRange: string;
  safetyNotes: string;
  bestTimeToGo: string;
  layoverSafe: boolean;
  minimumLayoverMinutes: string;
  sensitivityLevel: GemSensitivity;
  /** Optional representative photo URL after eager upload via uploadMedia(). */
  imageUrl: string | undefined;
}

// ── Step count (0-indexed) ────────────────────────────────────────────────────

/** Total number of wizard steps. */
export const WIZARD_STEP_COUNT = 5;

// ── Validation ────────────────────────────────────────────────────────────────

/**
 * Returns true when the "Next / Submit" button should be enabled.
 *
 * Step 0 — Location: city is required (GPS alone is not enough).
 * Step 1 — Details:  name and category are both required, and a layover time must be a number.
 * Step 2 — Photo:    always passable (photo is optional).
 * Step 3 — Privacy:  always passable (has a sensible default).
 * Step 4 — Review:   always passable (final submit guard in buildSubmitPayload).
 */
export function canNext(step: number, form: WizardFormState): boolean {
  if (step === 0) return form.city.trim().length > 0;
  if (step === 1) return form.name.trim().length > 0 && form.category.length > 0 && !layoverProblem(form);
  return true;
}

// ── Payload builder ───────────────────────────────────────────────────────────

/** Shape returned by buildSubmitPayload — matches the submitGem() parameter type. */
export interface GemSubmitPayload {
  name: string;
  category: GemCategory;
  city: string;
  country: string | undefined;
  neighborhood: string | undefined;
  description: string | undefined;
  latitude: number | undefined;
  longitude: number | undefined;
  vibeTags: string[] | undefined;
  priceRange: string | undefined;
  safetyNotes: string | undefined;
  bestTimeToGo: string | undefined;
  layoverSafe: boolean;
  minimumLayoverMinutes: number | undefined;
  sensitivityLevel: GemSensitivity;
  imageUrl: string | undefined;
}

/**
 * Builds the submitGem() payload from the current form state.
 *
 * Returns null when required fields (name, category, city) are missing so
 * callers can show a validation alert instead of calling the API.
 */
export function buildSubmitPayload(form: WizardFormState): GemSubmitPayload | null {
  if (!form.name.trim() || !form.category || !form.city.trim() || layoverProblem(form)) {
    return null;
  }

  // What parts them is the comma of any keyboard, and in Thai a space:
  // "ร้านกาแฟ วิวสวย" are two tags. See typedList.ts.
  const tags =
    splitTyped(form.vibeTags);

  return {
    name:                  form.name.trim(),
    category:              form.category as GemCategory,
    city:                  form.city.trim(),
    country:               storedCountry(form.country) || undefined,
    neighborhood:          form.neighborhood.trim() || undefined,
    description:           form.description.trim() || undefined,
    latitude:              form.gpsLat,
    longitude:             form.gpsLng,
    vibeTags:              tags.length > 0 ? tags : undefined,
    priceRange:            form.priceRange || undefined,
    safetyNotes:           form.safetyNotes.trim() || undefined,
    bestTimeToGo:          form.bestTimeToGo.trim() || undefined,
    layoverSafe:           form.layoverSafe,
    minimumLayoverMinutes: form.minimumLayoverMinutes
      ? layoverMinutes(form) ?? undefined
      : undefined,
    sensitivityLevel:      form.sensitivityLevel,
    imageUrl:              form.imageUrl || undefined,
  };
}

type LayoverTime = Pick<WizardFormState, 'layoverSafe' | 'minimumLayoverMinutes'>;
/** The typed layover time in whole minutes, or null when the field is empty or holds no number. */
export function layoverMinutes(form: LayoverTime): number | null {
  const typed = parseTypedNumber(lowerLimit(form.minimumLayoverMinutes), 1);
  return typed === null || typed < 0 ? null : Math.trunc(typed);
}
/** What to say about a typed layover time that cannot be read; null when it can. The field shows only for a layover-friendly gem. */
export const layoverProblem = (form: LayoverTime): string | null =>
  (form.layoverSafe && form.minimumLayoverMinutes.trim() !== '' && layoverMinutes(form) === null ? numberNeeded(tr('gems.minLayoverTimeMinutes')) : null);
