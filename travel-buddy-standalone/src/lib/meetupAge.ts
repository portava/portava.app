/** Who a meetup is for, by age. The server sends words too, in English: the app makes its own from the two numbers. */
import type { MeetupAgeLimit } from '../services/meetups.ts';
import { tr } from '../i18n/index.ts';

/** "Ages 21+", "Ages 18–30" or "Under 35"; null when nothing is limited. */
export function ageLimitText({ ageLimitEnabled, minAge, maxAge }: MeetupAgeLimit): string | null {
  if (!ageLimitEnabled) return null;
  if (minAge != null) return maxAge != null ? tr('meetups.ageBetween', { min: minAge, max: maxAge }) : tr('meetups.ageFrom', { min: minAge });
  return maxAge != null ? tr('meetups.ageUnder', { limit: maxAge + 1 }) : null;
}

/** The same as a condition, in whole sentences. */
export function ageLimitRule({ minAge, maxAge }: MeetupAgeLimit): string {
  if (minAge != null) return maxAge != null ? tr('meetups.restrictedBetween', { min: minAge, max: maxAge }) : tr('meetups.restrictedFrom', { min: minAge });
  return maxAge != null ? tr('meetups.restrictedUnder', { limit: maxAge + 1 }) : tr('meetups.thisMeetupHasAgeRestrictionMustMeet');
}
