/**
 * Our own sentences in the answers of Rent a Buddy, in the reader's language.
 *
 * The routes write them in English, and what is stored stays English: two people read one booking. When an answer
 * leaves a router, a sentence is found again by its English text (i18n/stored.ts), but only in the places named here.
 * Elsewhere a field of the same name holds what a person wrote, such as the `message` of an offer.
 */
import type { RequestHandler } from "express";
import { answersInReadersLanguage } from "../../i18n/fields.js";
import { SOURCE_LOCALE, tr, type ServerLocale } from "../../i18n/index.js";
import { storedSentences, storedText } from "../../i18n/stored.js"; import { withTodaysName } from "../../i18n/formerName.js";
import { buddyCategoryWord } from "../telegraph/cardWords.js";

type Fields = Record<string, unknown>;
type Read = (locale: ServerLocale, english: string) => string;

const sentence: Read = (locale, english) =>
  storedText(locale, "buddy", english, (name, value) => (name === "category" ? buddyCategoryWord(locale, value) : value));
const moneyText: Read = (locale, english) => storedText(locale, "buddyMoney", english);
/** Several sentences about money with a space between them. */
const moneySentences: Read = (locale, english) => storedSentences(locale, "buddyMoney", english);

/** Where an answer has a sentence of ours. "*" is every item of a list, or every field of an object. */
const PLACES: [place: string, read: Read][] = [
  ["policyText", sentence],
  ["disclaimers.*", sentence],
  ["prompt", sentence], // "Are you okay?", and what can be chosen
  ["options.*.label", sentence],
  ["safetyNote", sentence],
  ["checklist.*.label", sentence],
  ["sections.*.title", sentence],
  ["label", sentence], // a suggested price
  ["templateResponse.title", sentence],
  ["templateResponse.body", sentence],
  ["message", (locale, english) => { const own = sentence(locale, english); return own === english ? moneySentences(locale, english) : own; }],
  ["warning", moneySentences],
  ["taxNote", moneyText],
  ["ledger.*.warning", moneyText],
  ["quote.lines.*.label", moneyText],
  ["quote.refundPolicy", moneyText],
];

const isObject = (value: unknown): value is Fields => !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;

/** The value with the text at one place read; what contains it is copied, everything else is the same object. */
function readAt(value: unknown, steps: readonly string[], read: (english: string) => string): unknown {
  const [step, ...rest] = steps;
  if (step === undefined) return typeof value === "string" ? read(value) : value;
  if (step === "*" && Array.isArray(value)) return value.map((item) => readAt(item, rest, read));
  if (!isObject(value)) return value;
  if (step === "*") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, readAt(item, rest, read)]));
  return step in value ? { ...value, [step]: readAt(value[step], rest, read) } : value;
}

/** A layover booking's notes begin with a line of ours: the public place that was agreed. What the traveller wrote follows it. */
const AGREED_PLACE = /^Public meeting place: ([^\n]*)/;
function layoverNotes(locale: ServerLocale, value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => layoverNotes(locale, item));
  if (!isObject(value)) return value;
  const own = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, layoverNotes(locale, item)]));
  if (own.category === "layover" && typeof own.notes === "string") {
    own.notes = own.notes.replace(AGREED_PLACE, (_line, place: string) => tr(locale, "buddy.publicMeetingPlace", { place }));
  }
  return own;
}

const readPlaces = (locale: ServerLocale, answer: unknown, places: typeof PLACES): unknown =>
  places.reduce((own, [place, read]) => readAt(own, place.split("."), (english) => read(locale, english)), answer);

export const buddyAnswerForReader = (locale: ServerLocale, answer: unknown): unknown => layoverNotes(locale, readPlaces(locale, answer, PLACES));

/** For the routers of Rent a Buddy. An answer that passes two of them is read twice, and is the same after the second. */
export const buddyAnswersInReadersLanguage: RequestHandler = answersInReadersLanguage(buddyAnswerForReader);

/** The quote of a booking is also sent with a refusal, so that the new price can be shown. */
export const quoteForReader = <T extends Fields>(locale: ServerLocale, answer: T): T =>
  (locale === SOURCE_LOCALE ? answer : readPlaces(locale, answer, PLACES.filter(([place]) => place.startsWith("quote.")))) as T;

const REASONS = ["cancelled", "noShow", "notAsAgreed", "wrongCharge", "other"] as const;
const LATER = /\n\n(?=Added \d{4}-\d\d-\d\d \d\d:\d\d UTC: )/, ADDED = /^Added (\d{4}-\d\d-\d\d \d\d:\d\d) UTC: ([\s\S]*)$/;

/**
 * A traveller's refund request: "Reason: The booking was cancelled", then their own words, then what they added later,
 * each part with its time. Only the first line of a part can be ours, and only when it is exactly one of these.
 */
export function refundDetailsForReader(locale: ServerLocale, details: string): string {
  const firstLine = (line: string): string => {
    if (withTodaysName(line) === tr(SOURCE_LOCALE, "refundRequest.addedByPortava")) return tr(locale, "refundRequest.addedByPortava");
    const reason = REASONS.find((key) => line === tr(SOURCE_LOCALE, "refundRequest.reason", { reason: tr(SOURCE_LOCALE, `refundRequest.${key}`) }));
    return reason ? tr(locale, "refundRequest.reason", { reason: tr(locale, `refundRequest.${reason}`) }) : line;
  };
  const part = (said: string): string => said.replace(/^[^\n]*/, firstLine);
  return details.split(LATER).map((entry) => {
    const [, at, said] = ADDED.exec(entry) ?? [];
    return at === undefined ? part(entry) : tr(locale, "refundRequest.addedAt", { at, said: part(said!) });
  }).join("\n\n");
}

/** For the answers of GET and POST /rent-a-buddy/bookings/:bookingId/refund-request. */
export const refundRequestInReadersLanguage: RequestHandler = answersInReadersLanguage((locale, answer) => readAt(answer, ["request", "details"], (english) => refundDetailsForReader(locale, english)), { english: true });
