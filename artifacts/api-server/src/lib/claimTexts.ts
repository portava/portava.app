/**
 * Who says something about a place and what it is about, "Typical pattern · crowd.level", in the reader's language.
 *
 * The map (lib/mapProjection.ts, lib/mapProducers) and the time bands of a place (lib/media/mediaTimeBands.ts) write
 * such lines in English, out of our own labels and codes only.
 */
import type { ServerLocale } from "../i18n/index.js";
import { trName } from "../i18n/names.js";
import { storedText } from "../i18n/stored.js";

/** "crowd.level" in words. English readers are shown the code, and everyone is for a code without words. */
export const claimWords = (locale: ServerLocale, code: string): string =>
  trName(locale, "claimType", code.replace(/\./g, "_"), code);

/** The class of a source, or how many people reported it. */
function sourceText(locale: ServerLocale, english: string): string {
  const label = storedText(locale, "liveReading", english);
  return label === english ? storedText(locale, "map", english) : label;
}

/** One line. The part behind the last dot is the code of a claim, or there is none: "Active event nearby". */
export function attributionText(locale: ServerLocale, english: string): string {
  const cut = english.lastIndexOf(" · ");
  if (cut < 0) return sourceText(locale, english);
  return `${sourceText(locale, english.slice(0, cut))} · ${claimWords(locale, english.slice(cut + 3))}`;
}
