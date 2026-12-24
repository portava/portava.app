/**
 * The words of ours on a card in a chat, and in the list of what its members share, in the language of who reads it:
 * what stands where the thing has no name of its own ("Trip"), and the codes in the small line under it. A card is
 * built again for each reader, so they are written when it is built; titles that people gave are not looked at.
 */
import type { sharedCard } from "../../i18n/catalogs/en/sharedCard.js";
import { formatNumber } from "../../i18n/format.js";
import { SOURCE_LOCALE, tr, type ServerLocale } from "../../i18n/index.js";
import { trName } from "../../i18n/names.js";

type Reader = ServerLocale | undefined;

export const cardWord = (locale: Reader, word: keyof typeof sharedCard, values?: Record<string, string>): string =>
  tr(locale ?? SOURCE_LOCALE, `sharedCard.${word}`, values);

/** A code in the small line under a card: how a route is walked, what kind of booking it is. */
export const cardCode = (locale: Reader, kind: "route" | "reservation", code: unknown): unknown =>
  typeof code === "string" ? trName(locale ?? SOURCE_LOCALE, "sharedCard", `${kind}_${code}`, code) : code;

/** What a Buddy is booked for. */
export const buddyCategoryWord = (locale: Reader, code: string): string => trName(locale ?? SOURCE_LOCALE, "buddyCategory", code, code);

/** A booking of a Buddy has no title: "nightlife in Hanoi". */
export function bookingTitle(locale: Reader, category: string | null | undefined, city: string | null | undefined): string {
  if (!locale || locale === SOURCE_LOCALE) return `${category ?? "Buddy"} in ${city ?? "town"}`;
  const what = category == null ? cardWord(locale, "buddy") : buddyCategoryWord(locale, category);
  const title = city == null ? cardWord(locale, "bookingInTown", { what }) : cardWord(locale, "bookingIn", { what, city });
  return title.charAt(0).toLocaleUpperCase(locale) + title.slice(1);
}

export const hourlyRate = (locale: Reader, usd: unknown): string =>
  cardWord(locale, "perHour", { amount: !locale || locale === SOURCE_LOCALE || !Number.isFinite(Number(usd)) ? String(usd) : formatNumber(locale, Number(usd)) });
