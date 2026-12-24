/**
 * Ready-made searches. The server understands their English words, so those are what is searched, kept in the history
 * and put into the address. The label is what a person reads: on the chip, in the search field and in the history.
 */
import { tr } from '../../i18n/index.ts';

const LABELS: ReadonlyMap<string, string> = new Map([
  ['travelers nearby', tr('discovery.travelersNearbySearch')],
  ['beach events', tr('discovery.beachEvents')],
  ['hiking spots', tr('discovery.hikingSpots')],
  ['food & restaurants', tr('discovery.foodRestaurants')],
  ['weekend activities', tr('discovery.weekendActivities')],
]);

/** A search as a person reads it. What people typed themselves comes back as it is. */
export const shownSearch = (words: string): string => LABELS.get(words) ?? words;

const plain = (text: string): string => text.trim().normalize('NFC').toLowerCase();

/** What to search for when a text is entered: for one of the labels its English words, otherwise the text itself. */
export function searchWords(text: string): string {
  const typed = plain(text);
  for (const [words, label] of LABELS) if (label !== words && plain(label) === typed) return words;
  return text;
}
