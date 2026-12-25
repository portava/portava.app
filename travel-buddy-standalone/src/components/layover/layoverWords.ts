/**
 * Words for the short codes the layover server sends: the state of the return, how sure a figure is, a band on the
 * map, a way to travel. The codes themselves are compared, stored and sent as they come. One that this version has
 * never heard of is shown as it is.
 *
 * Some cards show English readers the code itself ("medium"). They pass it as `english`; the other languages have
 * their word there too.
 */
import { appLocale, codeText, formatList, placeWithCountry, tr } from '../../i18n/index.ts';

type Words = Readonly<Record<string, string>>;

function wordFor(words: Words, code: string, english?: string): string {
  if (english !== undefined && appLocale() === 'en') return english;
  const key = code.trim().toUpperCase();
  return Object.hasOwn(words, key) ? words[key] : english ?? code;
}

const RETURN_STATES: Words = {
  NORMAL: tr('layover.stateOnTrack'),
  RETURN_SOON: tr('layover.stateHeadBackSoon'),
  RETURN_NOW: tr('layover.stateHeadBackNow'),
  CONNECTION_AT_RISK: tr('layover.stateConnectionAtRisk'),
};
/**
 * "on track", "head back soon". A state that this version does not know is shown without its underscores, in small
 * letters: "held at gate". With a capital, as a label of its own: returnStateWords() in layoverFormat.ts.
 */
export const returnStateWord = (state: string): string =>
  (Object.hasOwn(RETURN_STATES, state) ? RETURN_STATES[state] : codeText(state).toLowerCase());

const LEVELS: Words = {
  LOW: tr('layover.levelLow'),
  MEDIUM: tr('layover.levelMedium'),
  MODERATE: tr('layover.levelModerate'),
  HIGH: tr('layover.levelHigh'),
  INSUFFICIENT: tr('layover.levelInsufficient'),
};
/** How sure a figure is, or how large a risk: "low", "medium". */
export const levelWord = (code: string, english?: string): string => wordFor(LEVELS, code, english);

const BANDS: Words = { SAFE: tr('layover.bandSafe'), TIGHT: tr('layover.bandTight'), BLOCKED: tr('layover.bandBlocked'), UNCERTIFIED: tr('layover.bandUncertified') };
/** The band of a stop on the map: "SAFE". */
export const bandWord = (code: string): string => wordFor(BANDS, code);

const MODES: Words = {
  WALK: tr('layover.modeWalk'),
  DRIVE: tr('layover.modeDrive'),
  TRANSIT: tr('layover.modeTransit'),
  BUS: tr('layover.modeBus'),
  TRAIN: tr('layover.modeTrain'),
  SHUTTLE: tr('layover.modeShuttle'),
};
/** A way to travel: "walk", "train". With a capital: travelModeWords() in layoverFormat.ts. */
export const modeWord = (code: string): string => MODES[code.trim().toUpperCase()] ?? codeText(code);

const ENDED: Words = { COMPLETED: tr('layover.endedCompleted'), CANCELLED: tr('layover.endedEarly'), EXPIRED: tr('layover.endedExpired') };
/** "This layover is over (ended early)": a clause without its full stop, for {ended}. Not a word for a gap: a state does not fit into one sentence in every language. */
export const endedClause = (code: string): string => ENDED[code.toUpperCase()] ?? tr('layover.endedOther');

const LAYOUT_KINDS: Words = {
  TERMINAL: tr('layover.kindTerminal'),
  GATE: tr('layover.kindGate'),
  CHECKPOINT: tr('layover.kindCheckpoint'),
  WALKING_LINK: tr('layover.kindWalkingLink'),
};
/** A thing on the plan of an airport: "gate", "walking link". */
export const layoutKindWord = (code: string): string => wordFor(LAYOUT_KINDS, code);

/** Several short texts in one line, in the person's language; English joins them the way each card always has. */
export const listed = (items: readonly string[], english: string): string =>
  (appLocale() === 'en' ? items.join(english) : formatList(items));

/** "Taipei, Taiwan". The server writes "Unknown" for the place of an airport that it knows only by its code. */
export function cityAndCountry(city: string | null | undefined, country: string | null | undefined): string {
  const shown = (place: string | null | undefined) => (place === 'Unknown' ? tr('common.unknown') : place);
  return placeWithCountry(shown(city), shown(country));
}

const PHRASE_LANGUAGES: Words = {
  'ZH-HANS': tr('layover.chineseSimplified'),
  'ZH-HANT': tr('layover.chineseTraditional'),
  'PT-BR': tr('layover.portugueseBrazil'),
  'PT-PT': tr('layover.portuguesePortugal'),
};
/** The language of a set of saved phrases, from its tag and the English name the server gives it. */
export const phraseLanguage = (tag: string, name: string): string => wordFor(PHRASE_LANGUAGES, tag, codeText(name));

/**
 * What a saved phrase says, for the traveller who is about to show it to somebody. The phrases are saved for offline
 * use, perhaps in another language of the app, so this version's own words come first. For a sentence it does not know,
 * the server says what it means (`meaning`). `place`: the airport or the stop that the sentence is about.
 */
export function phraseMeaning({ key, english, meaning }: { key: string; english: string; meaning?: string }, place: string | undefined): string {
  if (appLocale() === 'en') return english;
  switch (key) {
    case 'take_me_to_airport':
    case 'take_me_to_stop': return place ? tr('layover.phraseTakeMeTo', { place }) : meaning ?? english;
    case 'where_is_stop': return place ? tr('layover.phraseWhereIs', { place }) : meaning ?? english;
    case 'flight_soon': return tr('layover.phraseFlightSoon');
    case 'how_long_to_airport': return tr('layover.phraseHowLongToAirport');
    case 'where_transport_to_airport': return tr('layover.phraseWhereTransport');
    case 'please_help': return tr('layover.phrasePleaseHelp');
    default: return meaning ?? english;
  }
}
