/**
 * Which rows answer a question to Compass (CompassQuestion.ts), and how clearly.
 */
import type { CompassItem } from "./types.js";
import { eventIsOver } from "../lib/eventListWindow.js";
import { toCanonicalCategory, type CanonicalCategory } from "../lib/placeCategories.js";
import type { CompassQuestion, Word } from "./CompassQuestion.js";
import type { TimeSpan } from "./CompassQuestionTime.js";
import { hold, says, wordsOf, type Held, type MapKind } from "./CompassWords.js";

/** Not every row has a place that may be shown, and only one that has can be on the map. */
export function hasPlace(item: CompassItem): boolean {
  const data = item.data as { lat?: unknown; lng?: unknown } | null | undefined;
  return Number.isFinite(data?.lat) && Number.isFinite(data?.lng);
}

/** They stand under "places" with the sights, for want of a category of their own. */
const NO_SIGHT = /\b(?:mall|shopping|market|hotel|hostel|street|store)\b/;

interface Told { kind: string; title: Held; labels: Held; about: Held; category: CanonicalCategory | null; event: { from: number; to: string | null } | null }

/** `more`: what its public page says beside what the answer shows. It is looked at and not served. */
function toldBy(item: CompassItem, more: readonly unknown[]): Told {
  const data = (item.data ?? {}) as Record<string, unknown>;
  const texts = (...values: unknown[]) => hold(values.flatMap((value) => (typeof value === "string" ? wordsOf(value) : [])));
  const labels = (item.choiceTags ?? []) as readonly unknown[], type = labels[0] as string | undefined;
  const category = item.type === "event" ? null : toCanonicalCategory(item.category as string | null, item.type === "place" ? type : null);
  return {
    // "Food & Drinks" is the label of every event with something to eat, and none of a bar.
    kind: item.type, title: texts(item.title), labels: texts(...[item.category, ...labels].map((label) => (typeof label === "string" ? label.replace(/^food (?:&|and) drinks?$/i, "food") : label))),
    about: texts(data.description, data.neighborhood, data.locationName, item.city, item.country, ...more),
    category: category === "places" && item.type === "place" && NO_SIGHT.test(String(type).toLowerCase().replace(/_/g, " ")) ? null : category,
    event: item.type === "event" ? { from: Date.parse(String(data.startsAt)), to: (data.endsAt as string | null | undefined) ?? null } : null,
  };
}

/** How clearly a row says a word: its name before its category, and that before a mention in its text. 0: not at all. */
function clearness(word: Word, told: Told): number {
  if (says(told.title, word.own)) return 7;
  if (says(told.labels, word.own)) return 6;
  if (!word.byLabel && says(told.title, word.also)) return 5;
  if (says(told.labels, word.also)) return 4;
  if (word.category && told.category === word.category) return 3;
  if (says(told.about, word.own)) return 2;
  return !word.byLabel && says(told.about, word.also) ? 1 : 0;
}

export interface Match {
  part: number;
  /** How much of the words it has, and whether that is all of them. What says only which one counts less than the thing itself. */
  met: number; full: boolean;
  /** Whether everything else holds for it as well: "quiet", "near the river", "right now". */
  extras: boolean;
  score: number;
}

/** "Thai food": a place to eat comes before a boxing stadium with "Thai" in its name, and "Thai curry" a kitchen without either. */
const WEIGHT = { thing: 1, near: 0.5, which: 0.25 };
/** The clearer match first: every word, then more of them, then where they stand. */
const clearer = (a: Match, b: Match) => Number(b.full) - Number(a.full) || b.met - a.met || b.score - a.score;
const sum = (values: readonly number[]) => values.reduce((all, one) => all + one, 0);

function matchOf(question: CompassQuestion, item: CompassItem, more: readonly unknown[] = []): Match | null {
  const told = toldBy(item, more), { when, askedAt } = question;
  if (question.withoutKinds.has(told.kind as MapKind)) return null;
  let isOn = false;
  if (told.event) {
    const { from, to } = told.event, end = to ? Date.parse(to) : NaN, forDays = end - from >= 86_400_000;
    if (eventIsOver({ starts_at: String((item.data as Record<string, unknown>).startsAt), ends_at: to }, askedAt)) return null;
    isOn = from <= askedAt;
    // One that is on counts for a time that has begun: "tonight" at nine, and not "tomorrow" because it ends after midnight.
    // An exhibition or a festival of several days counts on each of them.
    const isThen = (span: TimeSpan) => (forDays ? from < span.to && end > span.from : isOn ? span.from <= askedAt && askedAt < span.to : from >= span.from && from < span.to);
    if (when && !when.some(isThen)) return null;
  }
  if (question.without.some((word) => (word.category && told.category === word.category) || [told.title, told.labels, told.about].some((text) => says(text, word.own)))) return null;
  return question.parts.flatMap((part, at): Match[] => {
    if (part.kinds && !part.kinds.has(told.kind as MapKind)) return [];
    const words = part.words.map((word) => clearness(word, told)), extras = part.extras.map((word) => clearness(word, told));
    const met = sum(part.words.map((word, n) => (words[n] ? (word.known ? WEIGHT.thing : WEIGHT.which) : word.near && told.category === word.near ? WEIGHT.near : 0)));
    if (part.words.length > 0 && met === 0 && !part.soft) return [];
    // Only an event can be at the time that is asked for.
    const atThatTime = (when && told.event ? 1 : 0) + (question.rightNow && isOn ? 8 : 0);
    return [{
      part: at, met, full: words.every(Boolean), extras: extras.every(Boolean) && !(question.rightNow && told.event && !isOn),
      score: sum(words) * 2 + sum(extras) + atThatTime,
    }];
  }).sort(clearer)[0] ?? null;
}

/** One of each sort after the other, so that none of them takes all the room: "restaurants and bars" brings both. */
function inTurns<T>(rows: readonly T[], sortOf: (row: T) => unknown): T[] {
  const turns = new Map<unknown, number>();
  return rows.map((row) => { const sort = sortOf(row), turn = turns.get(sort) ?? 0; turns.set(sort, turn + 1); return { row, turn }; })
    .sort((a, b) => a.turn - b.turn).map(({ row }) => row);
}
/** What is asked for in one part, or the kind where a part asks for nothing in particular ("what should I do?"). */
const wishOf = (question: CompassQuestion, { part }: Match, item: CompassItem) => {
  const { words, extras } = question.parts[part]!;
  return words.length + extras.length > 0 ? part : `${part} ${item.type}`;
};

/**
 * The rows that answer, the clearest of each wish first and otherwise in the order they came. Rows that have every word leave no room for
 * those that have only some; without any, the ones with the most words are given.
 */
export function pickAnswers<T>(question: CompassQuestion, rows: readonly T[], itemOf: (row: T) => CompassItem): { rows: T[]; everyWord: boolean } {
  const matched = rows.flatMap((row) => { const item = itemOf(row), match = question.found.get(item.id) ?? matchOf(question, item); return match ? [{ row, match }] : []; });
  const full = matched.filter(({ match }) => match.full);
  const most = Math.max(0, ...matched.map(({ match }) => match.met));
  const chosen = (full.length > 0 ? full : matched.filter(({ match }) => match.met === most)).sort((a, b) => clearer(a.match, b.match));
  const answered = new Set(full.map(({ match }) => match.part));
  return {
    rows: inTurns(chosen, ({ row, match }) => wishOf(question, match, itemOf(row))).map(({ row }) => row),
    everyWord: !question.unchecked && question.neverOnMap.length === 0
      && chosen.every(({ match }) => match.full && match.extras) && question.parts.every((_, at) => answered.has(at)),
  };
}

export interface Found<T> { row: T; match: Match; quality: number; placed: boolean }

/** The rows of one source that could answer. Each is judged once, here, and `pickAnswers` goes by that. */
export function findAnswers<T>(question: CompassQuestion, rows: readonly T[], itemOf: (row: T) => CompassItem, more: (row: T) => readonly unknown[] = () => []): Found<T>[] {
  return rows.flatMap((row) => {
    const item = itemOf(row), match = matchOf(question, item, more(row));
    if (!match) return [];
    question.found.set(item.id, match);
    return [{ row, match, quality: item.qualityScore ?? 0, placed: hasPlace(item) }];
  });
}
/** The clearest first, so that a limit leaves out the least clear ones. `most`: of those with a place, and as many without. */
export const clearestFirst = <T>(found: readonly Found<T>[], most = Infinity): T[] =>
  mostOf(inTurns([...found].sort((a, b) => clearer(a.match, b.match) || b.quality - a.quality), ({ match }) => match.part), most, ({ placed }) => placed).map(({ row }) => row);
/** The first `most` of each sort. */
export function mostOf<T>(rows: readonly T[], most: number, sortOf: (row: T) => unknown): T[] {
  const kept = new Map<unknown, number>();
  return rows.filter((row) => { const sort = sortOf(row), n = (kept.get(sort) ?? 0) + 1; kept.set(sort, n); return n <= most; });
}

/** What a row is, for the line under its name: "Hawker centre", "Hidden gem", "Event, Music". */
export function whatItIs(item: CompassItem): string {
  const words = (value: unknown) => String(value ?? "").replace(/_/g, " ").trim();
  const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
  if (item.type === "hidden_gem") return "Hidden gem";
  const category = words(item.category);
  if (item.type === "event") return category && category.toLowerCase() !== "event" ? `Event, ${category}` : "Event";
  const type = words((item.choiceTags as readonly unknown[] | undefined)?.[0]);
  const named = [type, category].find((one) => one && !/^(?:traveler pick|hidden gem|places?|other)$/i.test(one));
  return named ? upper(named) : "Place";
}
