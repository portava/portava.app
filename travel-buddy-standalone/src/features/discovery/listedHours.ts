/**
 * listedHours — the label stored opening hours carry wherever a live open-now
 * status can sit beside them.
 *
 * Lead ruling D-67 (2026-10-06): "verified live" belongs only to a place whose
 * identity the server confirmed. "Listing hours may still be shown if labelled
 * as listed hours." Hours a card or sheet reads from the place record are a
 * listing — somebody's statement of the schedule, not a check of the door — so
 * they never appear bare next to an "Open now — verified live" pill, and they
 * say so when the server answered that it could not verify the place live.
 *
 * One module so the list card, the detail sheet and the place screen cannot
 * drift into three wordings of the same fact.
 */

/** Appended when the live lookup answered but could not confirm this place. */
export const LISTED_HOURS_UNVERIFIED_NOTE = tr('discovery.cantVerifyLive');

/** The visible text for stored hours: always labelled as a listing. */
export function listedHoursText(hours: string): string {
  return tr('discovery.listedHoursAre', { hours: withDayNames(hours) });
}

import { appLocale, tr, weekdayName } from '../../i18n/index.ts';

const DAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']; // locale-format-ok: the names in the data, which weekdayName() replaces

/** Map data writes hours as "Mo-Fr 09:00-18:00; Su off". An English reader gets that as it is. */
function withDayNames(hours: string): string {
  if (appLocale() === 'en') return hours;
  return hours
    .replace(/\b(?:Mon?|Tue?s?|Wed?|Thu?r?s?|Fri?|Sat?|Sun?)\b/g, (day) => weekdayName(DAYS.indexOf(day.slice(0, 2))))
    .replace(/\b(?:off|closed)\b/gi, tr('discovery.closedThatDay'));
}
