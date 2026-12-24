/** The estimates and routes of a trip in the reader's language. Both are made, and routes also stored, in English. */
import { clockText, formatList, formatNumber } from "../../../i18n/format.js";
import { trName } from "../../../i18n/names.js";
import { SOURCE_LOCALE, type ServerLocale } from "../../../i18n/index.js";
import { storedSentences, storedText } from "../../../i18n/stored.js";
import { placeWordInside } from "../../../lib/placeWords.js";

const budgetText = (locale: ServerLocale, english: string): string => storedText(locale, "budget", english, (name, value) =>
  name === "category" ? trName(locale, "budget", value, value)
    : name === "categories" ? formatList(locale, value.split(", ").map((category) => trName(locale, "budget", category, category)))
      : name === "tier" || name === "used" ? trName(locale, "budget", `tier_${value}`, value)
        : name === "scope" ? trName(locale, "budget", `scope_${value}`, value)
          : ["amount", "cut", "base", "low", "high"].includes(name) && Number.isFinite(Number(value)) ? formatNumber(locale, Number(value)) : value);

/** An estimate, a trial calculation or a conversion: their notes, assumptions, suggestions and the small print. */
export function budgetForReader<T>(locale: ServerLocale, part: T): T {
  if (locale === SOURCE_LOCALE || !part || typeof part !== "object") return part;
  const { disclaimer, assumptions, notes, suggestions } = part as { disclaimer?: string; assumptions?: string[]; notes?: string[]; suggestions?: { note: string }[] };
  const lines = (list: string[]) => list.map((line) => budgetText(locale, line));
  return {
    ...part, ...(disclaimer ? { disclaimer: budgetText(locale, disclaimer) } : {}), ...(assumptions ? { assumptions: lines(assumptions) } : {}),
    ...(notes ? { notes: lines(notes) } : {}), ...(suggestions ? { suggestions: suggestions.map((one) => ({ ...one, note: budgetText(locale, one.note) })) } : {}),
  };
}

const routeValue = (locale: ServerLocale) => (name: string, value: string): string =>
  name === "style" || name === "mode" || name === "warning" ? storedText(locale, "route", value, routeValue(locale))
    : name === "categories" ? formatList(locale, value.split(", ").map((category) => placeWordInside(locale, category)))
      : name === "clock" ? clockText(locale, value)
        : name === "km" && Number.isFinite(Number(value)) ? formatNumber(locale, Number(value)) : value;

/** "Why this order?" */
export const routeExplanation = (locale: ServerLocale, english: string): string => storedSentences(locale, "route", english, routeValue(locale));

/** A warning about a route, how sure a leg's time is, or the title of a route nobody named. */
export const routeNote = (locale: ServerLocale, english: string): string => storedText(locale, "route", english, routeValue(locale));
