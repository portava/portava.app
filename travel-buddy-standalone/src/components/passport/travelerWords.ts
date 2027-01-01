/**
 * travelerWords: who a traveler is, in sentences made of what they chose on their profile. Only the words between
 * the choices are ours. A field that is empty, or that this viewer was not sent, makes no sentence.
 */
import type { OwnProfile, PublicProfile } from '../../types/models.ts';
import { listWords, placeKey } from './travelStory.ts';

export interface TravelerSentence {
  key: 'style' | 'way' | 'speaks' | 'seeks' | 'home';
  /** Our words, quiet. */
  lead: string;
  /** Theirs, loud. */
  words: string;
}

const WITH: Record<string, string> = {
  solo: 'solo', couple: 'as a couple', small_group: 'in a small group', big_group: 'in a big group', open_to_any: 'with anyone',
};
/** One answer of the first form of the app, kept in `travelStyle`: with whom or what for, not what a traveler goes for. */
const ASKED_FIRST: Record<string, string> = { solo: 'solo', couple: 'as a couple', group: 'in a group', business: 'for business' };
const PACE: Record<string, string> = { slow: 'slow and relaxed', balanced: 'at a balanced pace', packed: 'with the days packed' };
const SEEKS: Record<string, string> = {
  friends: 'friends', activities: 'activities', nightlife: 'nightlife', food: 'food and drink', culture: 'culture',
  sightseeing: 'sightseeing', hidden_gems: 'hidden gems', local_help: 'local help',
};

const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && !!v.trim()) : []);
const plain = (key: string) => key.trim().replace(/_/g, ' ').toLowerCase();
const known = (words: Record<string, string>, key: string) => (Object.hasOwn(words, key) ? words[key] : plain(key));

/**
 * `placeShown` is the place the identity page prints already: the same city twice says nothing new.
 * `visitor` leaves out with whom the traveler goes. Beside "Now in Tokyo" the word "solo" tells a stranger that somebody
 * is alone there, and this page did not show it to visitors before.
 */
export function travelerSentences(profile: OwnProfile | PublicProfile, placeShown?: string | null, visitor = false): TravelerSentence[] {
  const own = profile as Partial<OwnProfile>;
  const styles = list(own.travelStyles);
  const single = styles.length ? undefined : profile.travelStyle?.trim();
  const first = single && Object.hasOwn(ASKED_FIRST, plain(single)) ? ASKED_FIRST[plain(single)] : undefined;
  const goes = (styles.length ? styles : first ? [] : list([single])).map(plain);
  const pace = own.travelPace?.trim();
  const chosen = list(own.travelGroupStyle).map(key => known(WITH, key));
  const company = visitor ? [] : chosen.length ? chosen : list([first]);
  const speaks = list(own.spokenLanguages).map(word => word.trim());
  const seeks = list(own.lookingFor).map(key => known(SEEKS, key));
  const home = profile.homeCity?.trim(), here = own.currentCity?.trim();
  const way = [
    company.length > 1 ? `${company.slice(0, -1).join(', ')} or ${company[company.length - 1]}` : company[0],
    pace && (Object.hasOwn(PACE, pace) ? PACE[pace] : `at a ${plain(pace)} pace`),
  ].filter(Boolean).join(', ');
  const all: (TravelerSentence | null)[] = [
    goes.length ? { key: 'style', lead: 'Goes for', words: listWords(goes) } : null,
    way ? { key: 'way', lead: 'Travels', words: way } : null,
    speaks.length ? { key: 'speaks', lead: 'Speaks', words: listWords(speaks) } : null,
    seeks.length ? { key: 'seeks', lead: 'Looks for', words: listWords(seeks) } : null,
    home && placeKey(home) !== placeKey(placeShown) ? { key: 'home', lead: 'Calls', words: `${home} home` }
      : home && here && placeKey(home) === placeKey(here) ? { key: 'home', lead: 'At home', words: `in ${home}` } : null,
  ];
  return all.filter((sentence): sentence is TravelerSentence => sentence !== null);
}
