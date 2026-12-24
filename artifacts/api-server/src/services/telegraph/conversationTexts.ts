/**
 * What Telegraph says about a conversation, in the language of the member who asks: why the safety bar shows what it
 * shows, what the members share, the recap of a finished plan. It is put together in English for every answer and
 * nothing of it is stored, so it is found again by its English text (i18n/stored.ts).
 */
import { withUnit } from "../../i18n/format.js";
import { SOURCE_LOCALE, tr, type ServerLocale } from "../../i18n/index.js";
import { trName } from "../../i18n/names.js";
import { storedText } from "../../i18n/stored.js";

export const conversationSentence = (locale: ServerLocale, english: string): string =>
  storedText(locale, "conversation", english, (name, value) => (name === "min" ? withUnit(locale, value, "minute") : value));

/** "3 shared plans · 1 past trip", "4 places · 6 people": counts with a dot between them. */
export const countsForReader = (locale: ServerLocale, english: string): string =>
  (locale === SOURCE_LOCALE ? english : english.split(" · ").map((count) => conversationSentence(locale, count)).join(" · "));

/** Something two members saved, each for themselves. Only its kind is known here. */
export const savedByBoth = (locale: ServerLocale | undefined, kind: string): string =>
  tr(locale ?? SOURCE_LOCALE, "conversation.savedByBoth", { what: trName(locale ?? SOURCE_LOCALE, "conversation", `saved_${kind}`, kind) });
