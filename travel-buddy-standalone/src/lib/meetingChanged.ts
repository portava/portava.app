import { tr } from '../i18n/index.ts';
/**
 * The server counts the versions of a meeting's place and time. A traveler has no use for the number:
 * what matters is whether the details changed after they agreed to them. '' when they did not, or when it is unknown.
 */
export const meetingChanged = (now?: number | null, agreed?: number | null): string =>
  now != null && agreed != null && now > agreed ? tr('meetups.detailsChangedAfterAgreed') : '';
