/**
 * The notices that the database writes itself, inside its own transactions and in English: a Buddy time that opened
 * (migration 4272), a waitlist offer taken back (4364), an outing offer (4390) and a group's places (4391).
 *
 * What each says is fixed by its event type, so the list gives it its words in the reader's language when it is read.
 * Only a group's places have several texts, with numbers in them that are stored nowhere else: those are read out of
 * the stored text. Its patterns are made from the English entries of the catalog, and databaseNotices in
 * src/test/noticeLanguages.test.ts holds those to the formats in the migration.
 */
import { en } from "../../i18n/catalogs/en/index.js";
import { SOURCE_LOCALE, tr, type MessageKey, type ServerLocale } from "../../i18n/index.js";

type Words = { title: MessageKey; body: MessageKey };

const FIXED: Readonly<Partial<Record<string, Words>>> = {
  "rent_buddy.exact_slot": { title: "bookings.slotTitle", body: "bookings.slotBody" },
  "event.waitlist_offer_withdrawn": { title: "eventNotices.spotWithdrawnTitle", body: "eventNotices.spotWithdrawnBodyLong" },
  roam_last_call: { title: "notifications.outingOfferTitle", body: "notifications.outingOfferBody" },
};

const PLACES_EVENT = "roam.party_places_held";
const { groupPlacesHeldBody, groupPlacesReleasedBody, hostPlacesHeldBody, hostPlacesReleasedBody } = en.notifications;
const PLACES: ReadonlyArray<Words & { stored: RegExp }> = [
  { title: "notifications.groupPlacesHeldTitle", body: "notifications.groupPlacesHeldBody", stored: withNumbers(groupPlacesHeldBody.other) },
  { title: "notifications.groupPlacesReleasedTitle", body: "notifications.groupPlacesReleasedBody", stored: withNumbers(groupPlacesReleasedBody) },
  { title: "notifications.hostPlacesHeldTitle", body: "notifications.hostPlacesHeldBody", stored: withNumbers(hostPlacesHeldBody.other) },
  { title: "notifications.hostPlacesReleasedTitle", body: "notifications.hostPlacesReleasedBody", stored: withNumbers(hostPlacesReleasedBody) },
];

/** "{places} places" is `(?<places>\d+) places`. */
function withNumbers(english: string): RegExp {
  return new RegExp(`^${english.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{(\w+)\}/g, "(?<$1>\\d+)")}$`);
}

/** The notice in the reader's language. Every other notice, and a text that is not the expected one, stays as stored. */
export function databaseNoticeIn<N extends { eventType: string; title: string; body: string }>(locale: ServerLocale, notice: N): N {
  if (locale === SOURCE_LOCALE) return notice;
  const fixed = FIXED[notice.eventType];
  if (fixed) return { ...notice, title: tr(locale, fixed.title), body: tr(locale, fixed.body) };
  if (notice.eventType !== PLACES_EVENT) return notice;
  for (const { title, body, stored } of PLACES) {
    const numbers = stored.exec(notice.body)?.groups;
    if (numbers) return { ...notice, title: tr(locale, title), body: tr(locale, body, numbers) };
  }
  return notice;
}
