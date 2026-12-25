/**
 * A layover in the reader's language.
 *
 * Whether there is time to leave the airport, why, and when to be back is certified once. The record is stored, compared
 * with later readings and spoken again by the assistant, and all of that stays English. On the way to a reader our
 * sentences are found by their English wording and said in the reader's language, as exactly as the English says them.
 *
 * The same answers carry names of places and what travellers wrote themselves. So only the fields named here are looked
 * at, nothing below a part that belongs to people is, and a title is translated only where the idea is our own.
 */
import type { RequestHandler } from "express";
import { countryName } from "../../domain/trips/services/readinessTexts.js";
import { translateFailure } from "../../i18n/errors/translate.js";
import { answersInReadersLanguage } from "../../i18n/fields.js";
import { comma, semicolon, withUnit } from "../../i18n/format.js";
import { SOURCE_LOCALE, tr, type ServerLocale } from "../../i18n/index.js";
import { trName } from "../../i18n/names.js";
import { storedSentences, storedText } from "../../i18n/stored.js";
import { logger } from "../../lib/logger.js";
import { formatLocalTime, isValidTimezone } from "./AirportTime.js";

/** No sentence of ours is longer. */
const LONGEST = 1_000;
const CODE = /^(?:[a-z][a-z\d_]*|[A-Z][A-Z\d_]*)$/;
const MINUTES = new Set(["min", "available", "buffer", "left", "spare", "held", "there", "stay", "back"]);
const WORDS = new Set(["confidence", "signal", "from", "to", "status"]);
const PHRASES = new Set(["document", "why", "flight", "boarding", "departure", "at"]);

/** "3h 5m", "1 h 30 min" and "45 min" with the units of the reader's language. */
function durationText(locale: ServerLocale, english: string): string {
  const found = /^(?:(\d+) ?h)?(?: ?(\d+) ?m(?:in)?)?$/.exec(english);
  if (!found || !english) return english;
  const parts = [...(Number(found[1]) ? [withUnit(locale, found[1]!, "hour")] : []), ...(Number(found[2]) ? [withUnit(locale, found[2]!, "minute")] : [])];
  return parts.length ? parts.join(locale === "ar" ? " و" : locale === "ja" ? "" : " ") : withUnit(locale, 0, "minute");
}

/** An instant as the clock of the airport shows it, or as UTC where the airport's zone is not at hand. It always says which. */
function instantText(locale: ServerLocale, instant: string, zone: string | undefined): string {
  if (Number.isNaN(Date.parse(instant))) return instant;
  const known = zone !== undefined && isValidTimezone(zone);
  return tr(locale, known ? "layover.airportClock" : "layover.utcClock", { time: formatLocalTime(known ? zone : "UTC", new Date(instant)) });
}

/** Why something is not allowed or not confirmed: clauses with ";" between them, or codes with ",". */
function reasonsText(locale: ServerLocale, english: string, zone?: string): string {
  const reasons = /^[a-z_]+(?:, [a-z_]+)*$/.test(english) ? english.split(", ") : english.split("; ");
  return reasons.map((reason) => (CODE.test(reason) ? trName(locale, "layoverWord", reason, reason) : layoverText(locale, reason, zone)))
    .join(semicolon(locale));
}

/** Without a mark between thousands: "1.320 phút" is 1320 minutes to one reader and not even two to another. */
const minutesText = (locale: ServerLocale, english: string): string => withUnit(locale, english, "minute").replace(/(?<=\d)[.,\u202f\u00a0](?=\d{3})/g, "");

const valueText = (locale: ServerLocale, zone?: string) => (name: string, english: string): string =>
  MINUTES.has(name) ? minutesText(locale, english)
    : name === "km" ? withUnit(locale, english, "kilometer")
      : name === "duration" || name === "budget" ? durationText(locale, english)
        : name === "deadline" ? instantText(locale, english, zone)
          : name === "country" || name === "passport" ? countryName(locale, english)
            : name === "reasons" ? reasonsText(locale, english, zone)
              : WORDS.has(name) ? trName(locale, "layoverWord", english, english)
                : PHRASES.has(name) ? layoverText(locale, english, zone)
                  : name === "airport" ? airportName(locale, english) : english;

/** The name of an airport nobody has named is ours; every other one is a name. */
const airportName = (locale: ServerLocale, name: string): string => (name === tr(SOURCE_LOCALE, "layover.unknownAirport") ? tr(locale, "layover.unknownAirport") : name);

/** One clause of what changed after a flight moved, as the replanner writes it (opportunityEventFor). */
export function layoverChangeText(locale: ServerLocale, english: string): string {
  const moved = /^(usable time|the return deadline) moved by (-?\d+) min$/.exec(english);
  // As text, so that in Arabic the minus sign of a shorter time stays on the left of its number.
  if (moved) return tr(locale, moved[1] === "usable time" ? "nudges.layoverUsableTime" : "nudges.layoverDeadline", { count: moved[2] });
  if (!/^(?:the (?:landside verdict|return state|layover tier) changed|\d+ (?:planned|new) option\(s\) |new reason code\(s\): )/.test(english)) return english;
  return storedText(locale, "nudges", english, (name, value) => (name === "codes" ? layoverCodesText(locale, value.split(", ")) : value));
}

/** The reason codes of a certified answer as words, for a list inside a sentence. English keeps the codes it always had. */
export const layoverCodesText = (locale: ServerLocale, codes: readonly string[]): string =>
  codes.map((code) => (locale === SOURCE_LOCALE ? code : trName(locale, "layoverWord", code, code))).join(comma(locale));

/** One of our sentences about a layover in the reader's language; any other text, a code for example, as it is. */
export function layoverText(locale: ServerLocale, english: string, zone?: string): string {
  if (locale === SOURCE_LOCALE || !english || english.length > LONGEST || CODE.test(english)) return english;
  const own = storedText(locale, "layover", english, valueText(locale, zone));
  if (own !== english) return own;
  const change = layoverChangeText(locale, english);
  return change === english ? translateFailure(locale, english) ?? english : change; // sentences that refusals share, such as why a suggestion is no longer available
}

/** The assistant's certified answer: sentence after sentence, in paragraphs. */
export const layoverAnswerText = (locale: ServerLocale, english: string): string =>
  english.split("\n\n").map((paragraph) => storedSentences(locale, "layover", paragraph, valueText(locale))).join("\n\n");

const IDEA = { title: "layoverIdea", about: "layoverIdeaAbout", place: "layoverIdeaPlace" };
/** One of our own ideas, "Airport Dining": its title, what it is about, or where it is. Each is looked for among its own kind: "Terminal 3 Lounge" is a name. */
export const layoverIdeaText = (locale: ServerLocale, part: keyof typeof IDEA, english: string): string =>
  storedText(locale, IDEA[part], english, (name, value) => (name === "kind" || name === "hours" ? layoverIdeaText(locale, "about", value) : value));

/** Fields whose text is ours wherever they stand in a layover's answer. Codes stand in some of them too and stay codes. */
const OURS = new Set([
  "tierLabel", "tierBlurb", "reasons", "unknowns", "disclaimer", "safetyLabel", "overallLabel", "safetyNote", "warningReason", "statusExplanation", "reason", "plannedEdgeReason",
  "statement", "prompt", "question", "message", "detail", "disclosure", "safeReturnReasons", "meetupLocationReveal", "absence", "wholeJourneyAbsence", "aggregateFallback",
]);
/** Parts that hold what people wrote or call themselves, and stored rows. Nothing below them is looked at. */
const PEOPLE = new Set(["session", "sessions", "crew", "crews", "members", "travelers", "buddies", "posts", "incoming", "mutual", "meetingPoint", "meetingPointPlace"]);

type Part = Record<string, unknown>;
const isPart = (value: unknown): value is Part => !!value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
const isText = (value: unknown): value is string => typeof value === "string";

/** A card or a stop of the plan that is our idea. Everything else has a place behind it, or a person who typed it. */
const isOwnIdea = ({ recType, source, placeId }: Part): boolean =>
  (placeId === null || placeId === undefined) && ((isText(recType) && recType !== "meetup") || source === "recommendation");

/** Texts in fields that hold other things elsewhere: recognised by what stands beside them. */
function besideText(locale: ServerLocale, part: Part): Part {
  const say = (text: unknown): unknown => (isText(text) ? layoverText(locale, text) : text);
  if (isOwnIdea(part)) {
    const idea = (kind: keyof typeof IDEA, text: unknown): unknown => (isText(text) ? layoverIdeaText(locale, kind, text) : text);
    return { ...part, title: idea("title", part.title), description: idea("about", part.description), locationLabel: idea("place", part.locationLabel) };
  }
  if (Array.isArray(part.options) && isText(part.prompt)) return { ...part, options: part.options.map((option) => (isPart(option) ? { ...option, label: say(option.label) } : option)) };
  if (isText(part.requiredAction) && isText(part.label)) return { ...part, label: trName(locale, "safety", `returnBody_${part.requiredAction}`, part.label) };
  if (part.kind === "recheck_current_facts") return { ...part, label: say(part.label), description: say(part.description) };
  if (isText(part.iataCode) && isText(part.name)) return { ...part, name: airportName(locale, part.name) };
  if (Array.isArray(part.why)) return { ...part, why: part.why.map((clause) => (isText(clause) ? layoverChangeText(locale, clause) : clause)) };
  // A phrase to show somebody: what it says, for the traveller. `english` stays, for apps that do not know `meaning`.
  if (isText(part.key) && isText(part.english) && isText(part.local)) return { ...part, meaning: say(part.english) };
  if (isText(part.language) && isText(part.languageName)) return { ...part, languageName: languageName(locale, part.language, part.languageName) };
  return part;
}

function languageName(locale: ServerLocale, tag: string, own: string): string {
  const name = new Intl.DisplayNames([locale], { type: "language" }).of(tag) ?? own;
  return name.charAt(0).toLocaleLowerCase(locale) + name.slice(1); // it stands inside a sentence of the app
}

/** An answer about a layover for its reader. It is copied: parts of it belong to the record. `zone` is the airport's time zone, where the answer does not name it. */
export function layoverForReader<T>(locale: ServerLocale, answer: T, zone?: string): T {
  if (locale === SOURCE_LOCALE) return answer;
  const at = isPart(answer) && isPart(answer.airport) && isText(answer.airport.timezone) ? answer.airport.timezone : zone;
  const read = (value: unknown, field: string): unknown => {
    if (isText(value)) return field === "answer" ? layoverAnswerText(locale, value) : OURS.has(field) ? layoverText(locale, value, at) : value;
    if (Array.isArray(value)) return value.map((item) => read(item, field));
    if (!isPart(value)) return value;
    return besideText(locale, Object.fromEntries(Object.entries(value).map(([name, item]) => [name, PEOPLE.has(name) ? item : read(item, name)])));
  };
  return read(answer, "") as T;
}

/**
 * Every successful answer below /airport/sessions in the reader's language. Each router that has such answers uses it, and
 * a request passes several of them, so only the first one takes the answer in hand.
 */
export const layoverAnswers: RequestHandler = (req, res, next) => {
  if (res.locals.layoverInHand) { next(); return; }
  res.locals.layoverInHand = true;
  answersInReadersLanguage((locale, answer) => {
    try {
      return layoverForReader(locale, answer, res.locals.layoverTimezone);
    } catch (err) {
      logger.warn({ err, locale }, "layover answer could not be translated, sent in English"); // when to be back at the airport is worth more in English than not at all
      return answer;
    }
  })(req, res, next);
};
