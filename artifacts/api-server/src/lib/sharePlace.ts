import { countryForReader } from "../i18n/countries.js";
import { isolate, SOURCE_LOCALE, type ServerLocale } from "../i18n/index.js";
import { isRtlLocale } from "../i18n/locale.js";
import { countryName } from "./countryCodes.js";

/** Stored as an English name or as a code. English readers get what is stored: "Lisbon, PT". */
function countryOf(locale: ServerLocale, stored: string): string {
  if (locale === SOURCE_LOCALE) return stored;
  return countryForReader(locale, (/^[A-Z]{2}$/.test(stored) && countryName(stored)) || stored);
}

/**
 * "Hội An, Việt Nam" on a page for a visitor: the parts that are there, the country at the end and in the visitor's
 * language. In Arabic the parts follow each other from the right, also when a city is in Latin letters.
 */
export function sharePlace(locale: ServerLocale, country: string | null | undefined, ...before: Array<string | null | undefined>): string {
  const own = (country ?? "").trim();
  const parts = [...before.map((part) => (part ?? "").trim()), own && countryOf(locale, own)].filter(Boolean);
  return isRtlLocale(locale) && parts.length > 1 ? `\u200F${parts.map((part) => isolate(locale, part)).join("، ")}` : parts.join(locale === "zh" ? "，" : locale === "ja" ? "、" : ", ");
}
