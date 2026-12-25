/**
 * Countries inside the server's own sentences.
 *
 * Countries are stored and sent by their English names, and the app writes one that stands alone in its reader's
 * language. In a sentence the server puts together the name has to read right already: "Bangkok ở Thái Lan".
 */
import { countryName, toCountryCode } from "../lib/countryCodes.js";
import { SOURCE_LOCALE, type ServerLocale } from "./locale.js";

/** Other spellings of the name itself. The list of countries also knows "England" and "Bali", which say something else than the country. */
const SAME_COUNTRY: ReadonlySet<string> = new Set(["viet nam", "usa", "united states of america", "uk", "uae", "czech republic", "turkiye", "macau", "east timor", "cape verde"]);

/** "Thailand" as the reader knows it. Anything that is not the name of a country comes back as it is. */
export function countryForReader(locale: ServerLocale, english: string): string {
  const code = locale === SOURCE_LOCALE ? null : toCountryCode(english);
  const name = english.trim().toLowerCase();
  if (!code || (countryName(code)?.toLowerCase() !== name && !SAME_COUNTRY.has(name))) return english;
  return new Intl.DisplayNames([locale], { type: "region", style: "short" }).of(code) ?? english;
}

/** "Bangkok, Thailand", or a place without a country. Only the last part is looked at, and only behind a comma. */
export const placeWithCountry = (locale: ServerLocale, place: string): string => place.replace(/, ([^,]+)$/, (end, last: string) => {
  const own = countryForReader(locale, last);
  return own === last ? end : locale === "zh" ? `，${own}` : `${locale === "ar" ? "،" : ","} ${own}`;
});
