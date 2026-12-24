/**
 * What a passport, a trust level and a stamp say, in the reader's language.
 *
 * All of it is built in English: the projection is compared and cached by its content, levels and labels are shown on
 * many screens, stamps are rows of the database. Names of stamps are found by their slug, or by their English name
 * where an answer carries only that; everything else is found by its English text (i18n/stored.ts).
 */
import { inFields } from "../../i18n/fields.js";
import { formatDate, formatList } from "../../i18n/format.js";
import { SOURCE_LOCALE, type ServerLocale } from "../../i18n/index.js";
import { trName } from "../../i18n/names.js";
import { storedText } from "../../i18n/stored.js";
import { placeWord } from "../../lib/placeWords.js";
import type { YearbookProjection } from "./PassportYearbookService.js";

/** A stamp's name by its slug, else by the name our own definition has. A set of stamps has slugs of its own: "set_explorer". */
export const stampName = (locale: ServerLocale, slug: string | null | undefined, name: string): string =>
  [slug, slug && `set_${slug}`].map((key) => trName(locale, "stampName", key, name)).find((own) => own !== name) ?? storedText(locale, "stampName", name);

/** Every stamp in an answer, wherever it stands: a definition or a set has a slug, a stamp in a passport or journey the day it was earned. */
export function stampsForReader<T>(locale: ServerLocale, answer: T): T {
  if (locale === SOURCE_LOCALE) return answer;
  const copy = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(copy);
    if (!value || typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return value;
    const own = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item)])) as Record<string, unknown>;
    // What two people share: the app checks `summaryLabel` against the four words it knows, so the translation has a field of its own.
    if (typeof own.summaryLabel === "string") own.summaryText = storedText(locale, "passport", own.summaryLabel);
    const { slug, name, description } = own;
    if (typeof name !== "string" || !(typeof slug === "string" || "earnedAt" in own)) return own;
    own.name = stampName(locale, slug as string | undefined, name);
    if (typeof description === "string") own.description = [slug, `set_${slug}`].map((key) => trName(locale, "stampAbout", key as string, description)).find((about) => about !== description) ?? description;
    return own;
  };
  return copy(answer) as T;
}

const list = (locale: ServerLocale, text: string, between: string, one: (part: string) => string): string => formatList(locale, text.split(between).map(one));

function identityText(locale: ServerLocale, english: string): string {
  const own = storedText(locale, "dna", english, (name, value) => {
    if (name === "choice" || name === "choices") return list(locale, value, ", ", (choice) => trName(locale, "dna", `choice_${choice.replace("-", "_")}`, choice));
    if (name === "reasons") return value.split("; ").map((reason) => identityText(locale, reason)).join("; ");
    return ["axis", "value", "before", "trait"].includes(name) ? identityText(locale, value) : value;
  });
  // The axis "Interests" says "food, culture".
  return own === english && /^[a-z_ ]+(, [a-z_ ]+)*$/.test(english) ? list(locale, english, ", ", (interest) => placeWord(locale, interest)) : own;
}

const IDENTITY_FIELDS = new Set(["label", "description", "value", "low", "high", "evidence"]);

const FIELDS = new Set(["label", "trustLabel", "levelLabel", "domain", "presentation", "detail", "strengths", "recoveryHints", "hint", "durationLabel"]);

/** Labels of a passport, of what two people share and of a trust summary, and its stamps. Titles, names and cities stay. */
export function passportForReader<T>(locale: ServerLocale, answer: T): T {
  if (locale === SOURCE_LOCALE || !answer) return answer;
  const own = stampsForReader(locale, inFields(answer, FIELDS, (english) => {
    const trust = storedText(locale, "trust", english);
    return trust === english ? storedText(locale, "passport", english) : trust;
  }));
  // How the person travels, in a passport and on the smaller cards made from it.
  const { travelIdentity, travelStyle } = answer as { travelIdentity?: unknown; travelStyle?: unknown };
  const identity = (part: unknown) => inFields(part, IDENTITY_FIELDS, (english) => identityText(locale, english));
  return { ...own, ...(travelIdentity ? { travelIdentity: identity(travelIdentity) } : {}), ...(travelStyle ? { travelStyle: (travelStyle as unknown[]).map(identity) } : {}) };
}

function yearbookText(locale: ServerLocale, english: string): string {
  // "3 countries · 5 cities"
  if (english.includes(" · ")) return english.split(" · ").map((part) => yearbookText(locale, part)).join(" · ");
  return storedText(locale, "yearbook", english, (name, value) => {
    if (name === "stamp") return stampName(locale, null, value);
    if (name === "day") return formatDate(locale, `${value}T00:00:00Z`, { dateStyle: "medium", timeZone: "UTC" });
    if (name === "status") return trName(locale, "yearbook", `status_${value}`, value);
    if (name === "title" && value === "untitled") return storedText(locale, "yearbook", value);
    if (name === "people") return formatList(locale, value.split(", ").map((person) => storedText(locale, "yearbook", person)));
    return value;
  });
}

const OURS_AMONG_MEMORIES = /^(Untitled memory( — |$)|\+\d+ more not listed$)/;

/** A journey is headed by the trip's own title, and the list of memories holds their titles: those stay as they were written. */
export function yearbookForReader(locale: ServerLocale, yearbook: YearbookProjection): YearbookProjection {
  if (locale === SOURCE_LOCALE) return yearbook;
  const text = (english: string) => yearbookText(locale, english);
  const inWords = <T extends { emptyMessage: string | null }>(of: T): T => ({ ...of, emptyMessage: of.emptyMessage && text(of.emptyMessage) });
  return {
    ...inWords(yearbook),
    years: yearbook.years.map((year) => ({
      ...inWords(year),
      lines: year.lines.map((line) => ({
        ...line,
        headline: line.kind === "journey" ? line.headline : line.kind === "dna_shift" ? identityText(locale, line.headline) : text(line.headline),
        evidence: line.evidence.map((item) => (line.kind === "dna_shift" ? identityText(locale, item) : line.kind !== "memories" || OURS_AMONG_MEMORIES.test(item) ? text(item) : item)),
      })),
    })),
  };
}
