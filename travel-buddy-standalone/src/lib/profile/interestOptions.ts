/**
 * The profile's interest vocabulary: the keys `profiles.interests` stores and
 * the labels the Interests screen shows for them.
 *
 * Moved here, unchanged, from `app/profile/edit/interests.tsx` so the interest
 * FIELD's shipped list (`platform/input-assistance/data/interests.ts`, lead
 * ruling PR-D2-10) can be held to it by a test. It is a superset of
 * `about.tsx`'s SOCIAL_INTEREST_OPTIONS and PassportAboutSection's
 * INTEREST_LABEL map. Pure data; no React.
 */
export interface ProfileInterestOption {
  readonly key: string;
  readonly label: string;
}

export const PROFILE_INTEREST_OPTIONS: readonly ProfileInterestOption[] = [
  { key: 'food',          label: tr('profile.food') },
  { key: 'photography',   label: tr('profile.photography') },
  { key: 'nightlife',     label: tr('profile.nightlife') },
  { key: 'wellness',      label: tr('profile.wellness') },
  { key: 'shopping',      label: tr('profile.shopping') },
  { key: 'nature',        label: tr('profile.nature') },
  { key: 'history',       label: tr('profile.history') },
  { key: 'architecture',  label: tr('profile.architecture') },
  { key: 'music',         label: tr('profile.music') },
  { key: 'art',           label: tr('profile.art') },
  { key: 'sport',         label: tr('profile.sport') },
  { key: 'reading',       label: tr('profile.reading') },
  { key: 'beach',         label: tr('profile.beach') },
  { key: 'luxury',        label: tr('profile.luxury') },
  { key: 'culture',       label: tr('profile.culture') },
  { key: 'adventure',     label: tr('profile.adventure') },
  { key: 'backpacking',   label: tr('profile.backpacking') },
  { key: 'business',      label: tr('profile.business') },
  { key: 'dating',        label: tr('profile.socialInterest') },
  { key: 'events',        label: tr('profile.eventsInterest') },
];

import { appLocale, codeText, tr } from '../../i18n/index.ts';

/** What a stored interest is called ("food", or "Food" from an older screen). One that is not offered is shown as it is. */
export const interestLabel = (stored: string): string =>
  PROFILE_INTEREST_OPTIONS.find((o) => o.key === stored.trim().toLowerCase())?.label ?? codeText(stored);

/** The same where English shows the stored word itself: "food · nightlife". */
export const interestText = (stored: string): string => (appLocale() === 'en' ? codeText(stored) : interestLabel(stored));
