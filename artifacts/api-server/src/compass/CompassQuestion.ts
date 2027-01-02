/**
 * What somebody asks Compass on the map.
 *
 * "Hidden gems nearby" asks for a KIND, "ramen in Tokyo" for a WORD and a CITY,
 * "bars or concerts tonight" for two things and a TIME. A question that names
 * none of these ("what should I do?") is answered by everything, as before.
 * Which rows answer it stands in CompassQuestionMatch.ts.
 *
 * Three rules keep the answer honest:
 *  - a row answers only with what the answer itself shows or its public page
 *    says: name, category, tags, description, neighbourhood. Nothing is guessed;
 *  - when no row has all the words, the nearest ones are given, and when a part
 *    of the question cannot be checked (`unchecked`) no match is claimed, so that
 *    the app can say "closest";
 *  - Buddies, people and trips have no place on this map, by design. A question
 *    for them gets no row and says so (`neverOnMap`), not a list of something else.
 *
 * The text of a question is never logged or stored here: it can name a place.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { resolveGeoAlias } from "../lib/canonicalLocations.js";
import type { CanonicalCategory } from "../lib/placeCategories.js";
import { applyAliases } from "../lib/inputAssistance/searchQueryHelpers.js";
import { clockOf, CUT, isCut, namedCity, type Viewer } from "./CompassQuestionCity.js";
import type { Match } from "./CompassQuestionMatch.js";
import { readTime, type TimeSpan } from "./CompassQuestionTime.js";
import {
  BEFORE_A_CITY, DESCRIBES, ENDS_NOT, EXTRAS, fold, formsOf, HOUSES, isFiller, isKnown, KINDS, lookUp, MEANING, NEVER, NOT, OF_ALL, SAYINGS, seek, STRONGER,
  UNKNOWN_PLACE, wordsOf, type MapKind, type NeverOnMap, type Sought,
} from "./CompassWords.js";

export type { MapKind, NeverOnMap } from "./CompassWords.js";

export interface Word {
  own: Sought; also: Sought; category?: CanonicalCategory; near?: CanonicalCategory; byLabel?: true;
  /** A word with a meaning here says what is looked for. Any other, as "Thai" in "Thai food", says which. */
  known: boolean;
}
/** One thing that is asked for; "bars or museums" has two. */
export interface Part {
  /** Null: any kind. */
  kinds: ReadonlySet<MapKind> | null;
  words: readonly Word[];
  /** Words that put a row first and never leave one out: "quiet", and what comes after "near" or "with". */
  extras: readonly Word[];
  /** "Hidden gems near the river": without one at a river the others come as the closest. */
  soft: boolean;
}
export interface CompassQuestion {
  parts: readonly Part[];
  /** "No museums": such rows are left out, and such kinds are not read. */
  without: readonly Word[];
  withoutKinds: ReadonlySet<MapKind>;
  neverOnMap: readonly NeverOnMap[];
  /** Where to look: the city that the question names, or else the one that was asked from. */
  city: string | null;
  cityNamed: boolean;
  /** A place that the question names and that Compass does not know. */
  unknownPlace: string | null;
  /** It has words, and this map knows none of them: it can be the name of a place. */
  onlyUnknownWords: boolean;
  /** When the events have to begin, or be on. Any of these; null: no matter when. */
  when: readonly TimeSpan[] | null;
  /** "What is on right now": what is on comes before what begins later. */
  rightNow: boolean;
  askedAt: number;
  /** It asks for something that no row can be checked against, such as "near my hotel". */
  unchecked: boolean;
  /** What was asked for by its name, and the categories of it. Somebody who hid such things from suggestions still gets them then. */
  named: readonly string[];
  /** What was found out about each row while the sources were read, by the id of the item. */
  found: Map<string, Match>;
}

export interface Asked {
  /** The city that the map shows, or the traveler's own. */
  city: string | null;
  /** False: the traveler switched chosen cities off, so a city in the question is a word like any other. */
  mayChooseCity: boolean;
  tzOffsetMinutes: number | null;
  /** Gets the name of what could not be read. */
  unread: Set<string>;
  /** Who asks, and whose things they never see. What is hidden from them makes no city known. */
  viewer?: Viewer;
  now?: number;
}

/** More than this is no question. What comes after it is not looked at, and the answer does not claim every word. */
const MOST_PARTS = 6, MOST_WORDS = 8, MOST_SPOKEN = 80;
const RIGHT_NOW = /\b(?:right now|now|currently|at the moment|live events?)\b/;

const wordFor = (word: string): Word => {
  const meaning = lookUp(MEANING, word);
  return { own: seek(formsOf(word)), also: seek(meaning?.also ?? []), category: meaning?.category, near: meaning?.near, byLabel: meaning?.byLabel, known: meaning !== undefined };
};
const isQuality = (word: string) => EXTRAS.has(word) || /^\d+$/.test(word);
const isFood = (word: string | undefined) => { const meaning = word ? lookUp(MEANING, word) : undefined; return meaning?.category === "food" || meaning?.near === "food"; };
/** A kind, or a word that a whole category stands for: bars, food, events. */
const isThing = (word: string) => lookUp(KINDS, word) !== undefined || lookUp(MEANING, word)?.category !== undefined;
const WHERE = new Set([...OF_ALL].filter((word) => word !== "with" && word !== "for"));

interface Read { part: Part | null; never: NeverOnMap[]; known: boolean; named: string[] }
function readPart(words: readonly string[]): Read {
  const kinds = new Set<MapKind>(), found = new Map<string, Word>(), extras = new Map<string, Word>(), never = new Set<NeverOnMap>(), named: string[] = [];
  let describing = false, known = false, softBy: string | null = null;
  words.forEach((word, at) => {
    const kind = lookUp(KINDS, word), nobody = lookUp(NEVER, word);
    if (kind) for (const each of kind) kinds.add(each);
    else if (nobody) never.add(nobody);
    else if (word === "in") describing = false; // "bars with music in Shinjuku"
    else if (DESCRIBES.has(word)) {
      describing = found.size > 0;
      if (!describing && (kinds.size > 0 || WHERE.has(word))) softBy ??= word;
    } else if (isFiller(word) || (isFood(words[at - 1]) && lookUp(HOUSES, word))) return;
    else {
      const read = wordFor(word);
      known ||= read.known || EXTRAS.has(word);
      (describing || isQuality(word) ? extras : found).set(word, read);
      named.push(...[word, read.category, read.near].filter((one) => one !== undefined));
    }
  });
  // "Where do travelers eat?" asks for food. "A Buddy for hiking" asks for a Buddy.
  const something = kinds.size > 0 || found.size > 0;
  if (never.has("buddy") || (never.size > 0 && !something)) return { part: null, never: [...never], known: true, named: [] };
  if (!something && extras.size === 0) return { part: null, never: [], known, named };
  // "Something cheap" has only this to go by.
  const wanted = [...found.values()];
  // "Places for dinner" are places to eat, and no others come near.
  const soft = softBy !== null && wanted.length > 0 && !(softBy === "for" && wanted.some((word) => word.category ?? word.near));
  return { part: { kinds: kinds.size > 0 ? kinds : null, words: wanted, extras: [...extras.values()], soft }, never: [], known: known || kinds.size > 0, named };
}

const OR = `${CUT}or`, AND = `${CUT}and`, END = `${CUT}end`; // stand between two things that are asked for; the last one ends a sentence
interface Said { words: string[]; ended: boolean }
const says = (part: Said) => part.words.filter((word) => !isFiller(word));

const WHERE_NOT = /^(?:in|at|near|around|by|from)$/;
/** "(No museums,) temples or churches": what comes after the comma is still the list, up to the "or", and each is only named. */
function isListOf(words: readonly string[]): boolean {
  const end = words.findIndex((word) => word === END || word === AND || NOT.has(word) || ENDS_NOT.has(word)), left = end < 0 ? words : words.slice(0, end);
  return left.includes(OR) && left.join(" ").split(/ ?\|(?:or)? ?/).every((one) => one !== "" && one.split(" ").length <= 2);
}

/**
 * The things that are asked for, and what is not wanted. "No" goes on over an "or" ("no museums or temples"), and over an
 * "and" when nothing was asked for yet; a comma with a new wish, a "but" and an "in" end it. What only says which is refused alone: "not too
 * expensive restaurants" and "no seafood restaurants" ask for restaurants.
 */
function partsOf(words: readonly string[]): { parts: Said[]; unwanted: string[] } {
  const parts: Said[] = [{ words: [], ended: false }], unwanted: string[] = [];
  let state: "asks" | "refuses" | "skips" = "asks", mildly = false;
  words.forEach((word, at) => {
    const part = parts.at(-1)!, before = words[at - 1] ?? CUT, next = words[at + 1] ?? CUT;
    if (isCut(word)) {
      if (state === "refuses" && word === CUT && isListOf(words.slice(at + 1))) return;
      if (state === "refuses" && (word === OR || (word === AND && says(part).length === 0 && !/^(?:want|need|like|love|looking|find|show|give|would|id)$/.test(next)))) return;
      state = "asks";
      part.ended = word === END;
      parts.push({ words: [], ended: false });
    } else if (NOT.has(word)) {
      state = /^\d/.test(next) ? "asks" : "refuses"; // "no 1 restaurant"
      mildly = STRONGER.has(next);
    } else if (state === "refuses" && NOT.has(before) && WHERE_NOT.test(word)) return; // "not in Ermita"
    else if (ENDS_NOT.has(word) || state === "asks") { state = "asks"; part.words.push(word); }
    else if (state === "refuses") {
      unwanted.push(word);
      const after = words[at + 2] ?? CUT, saysWhich = !isFiller(word) && !isThing(word) && isThing(next) && (isCut(after) || ENDS_NOT.has(after));
      if (!(EXTRAS.has(word) || STRONGER.has(before) || saysWhich) || isCut(next) || [EXTRAS, STRONGER, ENDS_NOT, NOT].some((table) => table.has(next))) return;
      // What has the quality: the wish itself, or after another wish ("restaurants but no fancy bars") neither wanted nor unwanted.
      const first = !parts.some((one) => says(one).length > 0), another = mildly && says(part).length === 0 && !lookUp(KINDS, next);
      state = first || another ? "asks" : "skips";
    }
  });
  return { parts, unwanted: unwanted.filter((word) => !isFiller(word)) };
}

/**
 * "Restaurants and bars in Shinjuku": where it is holds for both. "Bars in Shinjuku or Shibuya": the second is another such
 * place. False: there was a name that may be one, and this is not known.
 */
function shareWhere(parts: Said[], isArea: (words: string) => boolean): boolean {
  const from = (part: Said, words: ReadonlySet<string>) => part.words.findIndex((word) => words.has(word));
  let sure = true;
  for (let n = 1; n < parts.length; n++) {
    const before = parts[n - 1]!, part = parts[n]!, name = says(part), at = from(before, WHERE);
    if (before.ended || at < 1 || name.length === 0 || name.some(isKnown)) continue;
    if (isArea(name.join(" "))) part.words.unshift(...before.words.slice(0, at + 1)); else sure = false;
  }
  for (let n = parts.length - 2; n >= 0; n--) {
    const part = parts[n]!, next = parts[n + 1]!;
    if (part.ended || says(part).length === 0) continue;
    const shared = from(part, OF_ALL) < 0 ? OF_ALL : from(part, WHERE) < 0 ? WHERE : null, at = shared ? from(next, shared) : -1;
    if (at > 0) part.words.push(...next.words.slice(at));
  }
  return sure;
}

/** "Tomorrow" in Tokyo is not tomorrow in Los Angeles: a day is one of the place, whatever the phone says. Null: its clock is not known. */
async function onClockOf(db: SupabaseClient, city: string, { unread }: Asked, now: number, read: (offset: number) => CompassQuestion["when"]): Promise<CompassQuestion["when"]> {
  const clock = await clockOf(db, city, unread);
  if (!clock) return null;
  const when = read(clock(now)), from = when?.length === 1 ? when[0]!.from : now;
  // The clock of that day, for it may be put forward until then.
  return clock(from) === clock(now) ? when : read(clock(from));
}

/** Reads a question. The only reads of the database are those that find out which city is meant, and which clock it goes by. */
export async function readQuestion(db: SupabaseClient, text: string, asked: Asked): Promise<CompassQuestion> {
  const askedAt = asked.now ?? Date.now();
  // "We're" is no "were" and "we'd" is not Wednesday.
  const folded = ` ${applyAliases(fold(text.replace(/(?<=\p{L})['’‘`](?:re|d|ll|ve|m)\b/giu, " "))).replace(/\s+/g, " ").trim()} `;
  const noHotel = folded.replace(UNKNOWN_PLACE, " ");
  // Before the time is taken out: "what's on this weekend" and "what's this weekend" are not the same.
  const plain = SAYINGS.reduce((text, [said, meant]) => text.replace(said, meant), noHotel).replace(/\s+/g, " ");
  const time = readTime(plain, asked.tzOffsetMinutes, askedAt);
  let { when } = time, unchecked = time.unclear || noHotel !== folded;

  const sentence = ` ${time.rest} `.replace(/[;?!]/g, ` ${END} `).replace(/[,/&+]/g, ` ${CUT} `).replace(/ n?or (?=\S)/g, ` ${OR} `).replace(/ and (?=\S)/g, ` ${AND} `);
  const all = sentence.split(" ").flatMap((word) => (isCut(word) ? [word] : wordsOf(word)));
  let words = all.slice(0, MOST_SPOKEN);
  const spoken = words.filter((word) => !isCut(word));
  const { named, leaves, unknownPlace, areas } = await namedCity(db, words, { ...asked, now: askedAt });
  if (named) {
    // The phrase was found among the spoken words; take the same ones out here, and the "in" before them.
    const gone = [named, ...leaves].map(({ from, to }) => ({ first: from - (BEFORE_A_CITY.has(spoken[from - 1] ?? "") ? 1 : 0), to }));
    let at = -1;
    words = words.filter((word) => isCut(word) || (at += 1, gone.every(({ first, to }) => at < first || at >= to)));
  }
  const city = named?.city ?? asked.city;
  const { parts: said, unwanted } = partsOf(words), read: Read[] = [], seen = new Set<string>();
  if (!shareWhere(said, (name) => areas.has(resolveGeoAlias(name))) || unwanted.length > 0 || spoken.length === 0 || all.length > MOST_SPOKEN) unchecked = true;
  for (const one of said) {
    const same = says(one).sort().join(" ");
    if (seen.has(same)) continue;
    seen.add(same);
    read.push(readPart(one.words));
  }
  const neverOnMap = [...new Set(read.flatMap((one) => one.never))], full = read.flatMap(({ part }) => (part ? [part] : []));
  const isWish = (part: Part) => part.kinds !== null || part.words.length > 0;
  // "Cheap and quiet restaurants": a quality by itself belongs to the wish after it, or else to the one before.
  const wishes = full.filter(isWish).map((part) => ({ ...part, extras: [...part.extras] }));
  if (wishes.length > 0) {
    let next = 0;
    for (const part of full) { if (isWish(part)) next += 1; else wishes[Math.min(next, wishes.length - 1)]!.extras.push(...part.extras); }
  }
  // Of a question for a Buddy no quality is left over to look for.
  const wanted = wishes.length > 0 || neverOnMap.length > 0 ? wishes : full;
  if (wanted.length > MOST_PARTS || wanted.some((part) => part.words.length > MOST_WORDS || part.extras.length > MOST_WORDS)) unchecked = true;
  const parts: Part[] = wanted.slice(0, MOST_PARTS).map((part) => ({ ...part, words: part.words.slice(0, MOST_WORDS), extras: part.extras.slice(0, MOST_WORDS) }));
  const known = named !== null || when !== null || time.unclear || unwanted.length > 0 || read.some((one) => one.known), onlyUnknownWords = !known && parts.length > 0;
  // Nothing in particular is asked for: everything answers it.
  if (parts.length === 0 && neverOnMap.length === 0) parts.push({ kinds: null, words: [], extras: [], soft: false });
  const isForEvents = parts.some((part) => part.kinds?.has("event") ?? true);
  if (when && city && isForEvents) when = await onClockOf(db, city, asked, askedAt, (offset) => readTime(plain, offset, askedAt).when) ?? when;
  const about = unwanted.filter((word) => !EXTRAS.has(word) && lookUp(NEVER, word) === undefined);
  return {
    parts, neverOnMap, city, cityNamed: named !== null, unknownPlace, onlyUnknownWords,
    without: about.filter((word) => lookUp(KINDS, word) === undefined).map((word) => {
      const refused = wordFor(word), isWanted = parts.some((part) => part.words.some((one) => (one.category ?? one.near) === refused.category));
      return isWanted ? { ...refused, category: undefined } : refused; // "bars but not clubs"
    }),
    withoutKinds: new Set(about.flatMap((word) => [...(lookUp(KINDS, word) ?? [])])),
    when, rightNow: RIGHT_NOW.test(folded), askedAt, unchecked, named: [...new Set(read.flatMap((one) => one.named))], found: new Map(),
  };
}

/** Does any part of the question ask for this kind? */
export const asksFor = (question: CompassQuestion, kind: MapKind) =>
  !question.withoutKinds.has(kind) && question.parts.some((part) => !part.kinds || part.kinds.has(kind));
