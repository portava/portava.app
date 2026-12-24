/**
 * A memory that Portava suggests, in the reader's language.
 *
 * Its title and its reason are stored in English when somebody checks in, confirms a Safe Return or visits a place. A
 * meeting point or a city gives the memory its own name, and that name stays. Whoever accepts the suggestion saves the
 * title they read, as the app has always sent it back: from then on it is a text of their own.
 */
import { SOURCE_LOCALE, tr, type ServerLocale } from "../../i18n/index.js";
import { storedText } from "../../i18n/stored.js";

interface Suggested { title: string | null; suggestionReason: string | null; sourceType: string | null }

export const suggestionReasonText = (locale: ServerLocale, english: string | null): string | null =>
  english && storedText(locale, "memorySuggestion", english);

export function suggestedMemoryForReader<T extends Suggested>(locale: ServerLocale, memory: T): T {
  if (locale === SOURCE_LOCALE) return memory;
  // Where somebody checked in, the title is what the host typed; only the stand-in for a missing name is ours.
  const hostsWords = memory.sourceType === "geofence_checkin" && memory.title !== tr(SOURCE_LOCALE, "memorySuggestion.meetupTitle");
  // The title is saved, so without the invisible marks that hold a name in place inside an Arabic sentence.
  const title = memory.title && !hostsWords ? storedText(locale, "memorySuggestion", memory.title).replace(/[\u2068\u2069]/g, "") : memory.title;
  return { ...memory, title, suggestionReason: suggestionReasonText(locale, memory.suggestionReason) };
}
