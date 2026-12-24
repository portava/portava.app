/**
 * What the server itself wrote into a conversation, for one of its readers.
 *
 * "Linh started a Crew Call." is one stored row that members with different languages read. It stays English in the
 * table, and each reader gets it in their own language here, at the exit of every reader of messages: the thread, the
 * inbox, a quote, saved messages, search, the drawer and a memory's source.
 * What people wrote is never touched: only rows whose kind says that the server is the author.
 */
import { withUnit } from "../../i18n/format.js";
import { requestLocale, SOURCE_LOCALE, tr, type MessageKey, type ServerLocale } from "../../i18n/index.js";
import { storedText } from "../../i18n/stored.js";
import { languageCodeOf } from "../../lib/translation.js";
import { isLocationRow, LOCATION_WITHHELD_BODY } from "./locationAcrossBlocks.js";

type Headers = Record<string, unknown> | undefined;
const localeOf = (headers: Headers): ServerLocale => requestLocale({ headers: (headers ?? {}) as never });

/** Who a call line names when it may not say, or does not know, who somebody is. Every other name is a person's. */
const UNNAMED: Record<string, MessageKey> = { "A crew member": "chat.aCrewMember", Someone: "chat.someone" };

const text = (locale: ServerLocale, english: string): string => storedText(locale, "chat", english, (name, value) =>
  name === "min" ? withUnit(locale, value, "minute")
    : name === "total" || name === "hours" ? withUnit(locale, value, "hour")
      : name === "people" ? text(locale, value) // "3 participants"
        : name === "name" ? (Object.hasOwn(UNNAMED, value) ? tr(locale, UNNAMED[value]!) : value)
          : name === "language" ? languageName(locale, value) : value);

function languageName(locale: ServerLocale, english: string): string {
  const code = languageCodeOf(english);
  const own = code && new Intl.DisplayNames([locale], { type: "language" }).of(code);
  return own ? own.charAt(0).toLocaleLowerCase(locale) + own.slice(1) : english;
}

/** A sentence that this server has just chosen itself, such as what stands in place of a card that cannot be shown. */
export const ownSentence = (locale: ServerLocale, english: string): string => (locale === SOURCE_LOCALE ? english : text(locale, english));

/** The kinds of a message the server writes; "text" is a person, except where a row was replaced by a sentence of ours. */
const isOurs = (msgType: unknown, replaced: boolean): boolean => replaced || (typeof msgType === "string" && msgType !== "text" && msgType !== "media");

/** A withheld place keeps its envelope, which the app draws; only the label in it is ours. */
function withheldPlace(locale: ServerLocale): string {
  const envelope = JSON.parse(LOCATION_WITHHELD_BODY) as { payload: { label: string } };
  return JSON.stringify({ ...envelope, payload: { ...envelope.payload, label: text(locale, envelope.payload.label) } });
}

export function noticeForReader(locale: ServerLocale, msgType: unknown, body: string, replaced = false): string {
  if (locale === SOURCE_LOCALE) return body;
  if (body === LOCATION_WITHHELD_BODY && isLocationRow({ msg_type: msgType })) return withheldPlace(locale);
  return body.startsWith("{") || !isOurs(msgType, replaced) ? body : text(locale, body);
}

/** Stored rows, for the readers that make smaller answers of them. The rows that change are copied. */
export function noticeRowsForReader<T extends { msg_type?: unknown; body?: unknown; structured_fallback?: unknown }>(rows: readonly T[], headers: Headers): T[] {
  const locale = localeOf(headers);
  return rows.map((row) => {
    const own = typeof row.body === "string" ? noticeForReader(locale, row.msg_type, row.body, Boolean(row.structured_fallback)) : row.body;
    // What the drawer and the search show of a row the app cannot draw is the same sentence.
    return own === row.body ? row : { ...row, body: own, ...(row.structured_fallback ? { cardIndexText: own } : {}) };
  });
}

/** "Translated from Spanish" under a message, post or comment. */
export const translationLabelForReader = <T extends string | null | undefined>(locale: ServerLocale, label: T): T =>
  (locale === SOURCE_LOCALE || !label ? label : text(locale, label)) as T;

/**
 * The titles the server gives a conversation that nobody named. The title of a circle's chat is always ours; a trip's is
 * the trip's own, and ours only when the trip has none; any other was chosen by a person.
 */
export function threadTitleForReader<T extends string | null>(locale: ServerLocale, title: T, threadType: unknown): T {
  if (locale === SOURCE_LOCALE || !title) return title;
  if (threadType === "trip") return (title === "Trip Chat" ? tr(locale, "chatTitle.tripChat") : title) as T;
  if (threadType !== "circle") return title;
  // "Circle" stands in the title of an owner without a name.
  return (/^Circle's (Trusted )?Circle$/.test(title) ? tr(locale, "chatTitle.trustedCircle") : storedText(locale, "chatTitle", title)) as T;
}

/** Changes the messages of one answer, which were built for this reader. */
export function noticesForReader(messages: Array<Record<string, any>>, headers: Headers): void {
  const locale = localeOf(headers);
  if (locale === SOURCE_LOCALE) return;
  for (const message of messages) {
    if (message.translationLabel) message.translationLabel = translationLabelForReader(locale, message.translationLabel);
    if (typeof message.body !== "string") continue;
    const stored = message.body, own = noticeForReader(locale, message.msgType, stored, message.structured?.fallback === true);
    if (own === stored) continue;
    message.body = own;
    message.displayBody = own;
    // The app shows the sender of a line this one.
    if (message.originalBody) message.originalBody = own;
    // The app offered to call back by the word "video" in the line.
    if (typeof message.subtype === "string" && message.subtype.startsWith("call_")) message.callKind = /video/i.test(stored) ? "video" : "voice";
  }
}

/** A commitment that is due is named by the member who made it; every other step is a sentence of ours around their words. */
export const nextStepForReader = <T extends { kind: string; label: string } | null>(locale: ServerLocale, step: T): T =>
  (!step || step.kind === "COMMITMENT_DUE" ? step : { ...step, label: storedText(locale, "nextStep", step.label) }) as T;
