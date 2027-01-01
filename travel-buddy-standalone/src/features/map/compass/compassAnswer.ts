/**
 * What the map says about an answer of Compass: the line above the bar, the card when nothing was found, and the next
 * picks of a long answer. The server tells what it understood (artifacts/api-server/src/compass/CompassMapAnswer.ts).
 * One from before that tells nothing (`null`); then nothing is claimed about the question either.
 */
import { COMPASS_MAP_MAX_PICKS, selectCompassPicks, type CompassMapCandidate, type CompassPick } from './compassMapModel.ts';

export interface CompassAnswer {
  /** The kinds that were asked for. Empty: any. */
  kinds: string[];
  /** What was asked for and is never on this map: "buddy", "people", "trip". */
  neverOnMap: string[];
  /** Where it looked. */
  city: string | null;
  cityNamed: boolean;
  /** A place that the question names and that Compass does not know. */
  unknownPlace: string | null;
  /** No word of the question says anything to Compass, so it can be the name of a place. */
  onlyUnknownWords: boolean;
  /** False: "Use chosen city" is off in the Compass settings. */
  mayChooseCity: boolean;
  /** False: these are the closest, and not everything that was asked for holds for them. */
  everyWord: boolean;
  /** Found, but without a place that may be shown. */
  withoutPlace: number;
  /** There is something, and the traveler's own choices or a Safe Return keep all of it back. */
  heldBack: 'choices' | 'safe_return' | null;
}

export function readCompassAnswer(raw: unknown): CompassAnswer | null {
  if (!raw || typeof raw !== 'object') return null;
  const { kinds, neverOnMap, city, cityNamed, unknownPlace, onlyUnknownWords, mayChooseCity, everyWord, withoutPlace, heldBack } = raw as Record<string, unknown>;
  const words = (value: unknown) => (Array.isArray(value) ? value.filter((one): one is string => typeof one === 'string') : []);
  return {
    kinds: words(kinds), neverOnMap: words(neverOnMap), city: typeof city === 'string' && city ? city : null,
    cityNamed: cityNamed === true, unknownPlace: typeof unknownPlace === 'string' && unknownPlace ? unknownPlace : null,
    onlyUnknownWords: onlyUnknownWords === true, mayChooseCity: mayChooseCity !== false, everyWord: everyWord === true, withoutPlace: typeof withoutPlace === 'number' ? withoutPlace : 0,
    heldBack: heldBack === 'choices' || heldBack === 'safe_return' ? heldBack : null,
  };
}

/** The line above the bar while an answer is on the map. One line is all there is, so what differs from the question comes first. */
export function answerLabel(question: string, found: number, answer: CompassAnswer | null): string {
  if (found === 0) return `Nothing found: ${question}`;
  if (!answer || answer.everyWord) return `Showing: ${question}`;
  if (!answer.city) return `Closest to: ${question}`;
  return answer.unknownPlace ? `“${answer.unknownPlace}” is not known yet. Closest in ${answer.city}` : `Closest in ${answer.city}: ${question}`;
}

const NEVER: Record<string, string> = { buddy: 'Buddies', people: 'people', trip: 'trips' };
const listed = (words: string[], and: string) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} ${and} ${words.at(-1)}`);

/** The card that stands where the results would be. It says what was looked for and where, and never that a filter is to blame. */
export function nothingFound(question: string, answer: CompassAnswer | null): { title: string; body: string } {
  const title = answer?.city ? `Nothing found in ${answer.city}` : 'Nothing found';
  if (!answer) return { title, body: `Compass found nothing for “${question}” to show on the map.` };
  const never = answer.neverOnMap.flatMap((kind) => NEVER[kind] ?? []);
  if (never.length > 0 && answer.withoutPlace === 0) {
    return { title: `Compass can’t look for ${listed(never, 'or')} here`, body: 'On the map it finds places, events and hidden gems.' };
  }
  if (answer.heldBack === 'choices') return { title: 'Your choices leave these out', body: `There are results${answer.city ? ` in ${answer.city}` : ''}, but what you chose in Compass Preferences keeps them off the map.` };
  if (answer.heldBack === 'safe_return') return { title: 'Safe Return is on', body: 'Compass suggests nothing to go to until your check-in is over. Your safety comes first.' };
  const place = answer.unknownPlace;
  if (!answer.city) {
    if (!answer.mayChooseCity) return { title: 'Compass does not know where you are', body: 'To ask about a city you choose, turn on “Use chosen city” in the Compass settings.' };
    if (place) return { title: `Compass does not know “${place}” yet`, body: 'Try the name of a larger city nearby.' };
    return { title: 'Which city?', body: 'Name a city in your question, such as “coffee in Lisbon”.' };
  }
  if (answer.withoutPlace > 0) {
    return { title: 'Nothing to show on the map', body: `${answer.withoutPlace === 1 ? 'One result' : `${answer.withoutPlace} results`} in ${answer.city} did not share an exact place.` };
  }
  if (place) {
    return { title, body: answer.mayChooseCity ? `Compass does not know “${place}” yet, so it looked in ${answer.city}.` : `Compass looks only where you are while “Use chosen city” is off in its settings.` };
  }
  const all = [['place', 'place'], ['event', 'event'], ['hidden_gem', 'hidden gem']] as const;
  const kinds = all.filter(([kind]) => answer.kinds.length === 0 || answer.kinds.includes(kind)).map(([, word]) => word);
  return { title, body: `No ${listed(kinds, 'or')} there matches “${question}”. Try other words or another city.` };
}

/**
 * Nothing found, and a name that Compass does not know: the map can go to the area that has it. Only that name is looked up.
 * "Spa" is a town in Belgium as well, but a word that Compass knows is no name.
 */
export const placeToLookUp = (question: string, answer: CompassAnswer): string | null =>
  answer.withoutPlace > 0 || answer.heldBack ? null : answer.unknownPlace ?? (answer.onlyUnknownWords ? question : null);

/** Of what Nominatim finds, what is an area and not a shop or a street that happens to have the name. */
export const isArea = (addresstype: string | undefined): boolean => [
  'city', 'town', 'village', 'hamlet', 'municipality', 'borough', 'suburb', 'quarter', 'neighbourhood', 'city_district', 'district', 'county', 'island',
  'archipelago', 'state', 'province', 'region', 'country',
].includes(addresstype ?? '');

/** Of those, what is asked about by its own name. In a quarter of it nobody finds the rows of the city. */
export const isTown = (addresstype: string | undefined): boolean => ['city', 'town', 'village', 'municipality'].includes(addresstype ?? '');

/** The picks of a round: the best first, then those after them, and after the last the first again. */
export function picksOfRound(candidates: readonly CompassMapCandidate[], round: number): CompassPick[] {
  const rounds = Math.max(1, Math.ceil(candidates.length / COMPASS_MAP_MAX_PICKS));
  const from = (round % rounds) * COMPASS_MAP_MAX_PICKS;
  return selectCompassPicks(candidates.slice(from, from + COMPASS_MAP_MAX_PICKS)).picks;
}
