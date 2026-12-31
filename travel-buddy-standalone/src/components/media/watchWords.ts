/**
 * How much of the words over a video of Watch stands there. Between the bars above and the last button below there is a
 * room, and the words may take all of it and no more: a name of three lines once reached under "For You / Following", and
 * a text that somebody opened ran up over the edge of the screen, so that nobody could read how it begins.
 *
 * All of it is counted from heights: those that the phone has measured, and a guess for what it has not drawn yet. The
 * height of a thing never depends on what else is there, so the same heights always give the same plan and nothing jumps
 * to and fro.
 */
import { useCallback, useState } from 'react';
import { displayWidth, sizeThatFits } from '../../theme/brand.ts';

/** Between two things in the column of the words. */
export const WORDS_GAP = 10;
/** Between the name of the place and the row below it. */
const NAME_GAP = 3;
/** One line of the post's text, and "Show more" or "Show less" with the little room above it. */
export const TEXT_LINE = 22;
const MORE_LINE = 20, MORE_GAP = 1;
/** Between an open text, whose last line is cut in half, and "Show less". */
export const LESS_GAP = 4;
/** So many lines of a text that is open are worth more than what else could stand there. */
const OPEN_LINES = 6;

// ── The name of the place ────────────────────────────────────────────────────

const LARGEST = 40, SMALLEST = 24;
/** Smaller than SMALLEST only for a single word that is wider than the column: broken in two it is no name. */
const LEAST = 16;

const wordsOf = (name: string) => name.trim().split(/\s+/);

function placeTitleSize(name: string, width: number): number {
  const longestWord = Math.max(...wordsOf(name).map(displayWidth));
  // Two lines are never filled to their end, so a long name counts on less than two widths.
  const room = Math.floor(width / Math.max(longestWord, displayWidth(name) / 1.75));
  return Math.max(SMALLEST, Math.min(LARGEST, room));
}

/** How many lines a name takes at this size. */
export function linesOfName(name: string, size: number, width: number): number {
  let lines = 1, at = 0;
  for (const word of wordsOf(name)) {
    const wide = displayWidth(word) * size;
    if (at > 0 && at + 0.27 * size + wide > width) { lines++; at = 0; }
    at += (at > 0 ? 0.27 * size : 0) + wide;
    if (at > width) { const broken = Math.ceil(at / width); lines += broken - 1; at -= (broken - 1) * width; }
  }
  return lines;
}

export interface NameFit {
  /** The size as it is drawn. The style takes `size / scale`, because the phone enlarges it by `scale` again. */
  size: number;
  scale: number;
  /** The most lines that it may take. */
  lines: number;
  /** Whether the name stands there from its first to its last word. */
  whole: boolean;
  height: number;
}

/**
 * The largest print at which the whole name stands in `room`: on two lines, or at the smallest size on up to four (three
 * on a low screen that names no room). Where not even that fits, it is cut after the lines that do. The screen reader
 * says all of it anyway.
 */
export function nameFit(name: string, width: number, { fontScale = 1, low = false, room = Infinity }: { fontScale?: number; low?: boolean; room?: number } = {}): NameFit {
  const scale = Math.max(1, fontScale);
  const unbroken = Math.floor(width / Math.max(...wordsOf(name).map(displayWidth)));
  const most = Math.max(LEAST, Math.min(unbroken, Math.floor(placeTitleSize(name, width) * scale)));
  const line = (size: number) => Math.ceil((size / scale) * 1.02) * scale;
  const upTo = (size: number) => (size > SMALLEST * scale ? 2 : low && room === Infinity ? 3 : 4);
  const least = Math.min(most, SMALLEST);
  for (let size = most; size >= least; size--) {
    const needs = linesOfName(name, size, width), may = Math.min(upTo(size), Math.floor(room / line(size)));
    if (needs <= may) return { size, scale, lines: may, whole: true, height: needs * line(size) };
  }
  const lines = Math.max(1, Math.min(upTo(least), Math.floor(room / line(least))));
  return { size: least, scale, lines, whole: false, height: lines * line(least) };
}

// ── All of the words ─────────────────────────────────────────────────────────

/** What can stand there, from the top to the bottom. */
export type WordsPart = 'stamp' | 'place' | 'recording' | 'creator' | 'featured' | 'text' | 'tags' | 'entity' | 'audio' | 'controls';
/**
 * Measured heights. `under` is the row below the name, `whole` all of the post's text, `oneRow` the buttons in a single
 * row. `creator` is the row of the person with all that belongs to it, `noHandle` the same without a handle on a line of
 * its own, and `oneLine` the row with a single line of the name. Each of the three is measured for itself: what the phone
 * makes of a name is not always what was counted, and a height that is worked out from another one put the words 35 too
 * far up, under the bars.
 */
export type WordsTall = Partial<Record<Exclude<WordsPart, 'place' | 'text'> | 'under' | 'whole' | 'oneRow' | 'noHandle' | 'oneLine', number>>;

export interface WordsAsk {
  /** From the end of the bars to the foot of the words. */
  room: number;
  low?: boolean;
  fontScale?: number;
  has: Partial<Record<WordsPart, boolean>>;
  tall?: WordsTall;
  name?: { text: string; width: number };
  /** The row under the name says a city, and not only that a tap shows more. */
  city?: boolean;
  /** What the handle takes on a line of its own, or 0 while it stands beside "Follow". */
  handle?: number;
  /** What the second line of the person's name takes, or 0 where it has one. */
  second?: number;
  /** How high the row of the person is with one line of the name, as long as nobody has measured it. */
  oneLine?: number;
  /** Somebody has opened the text of the post. */
  open?: boolean;
  /** The buttons have to stand in one row, because one of the rail is among them. */
  oneRow?: boolean;
}

export interface WordsPlan {
  away: ReadonlySet<WordsPart>;
  /** What the name of the place may take. */
  nameRoom: number;
  under: boolean;
  handle: boolean;
  /** The person's name may take its second line. */
  second: boolean;
  /** Lines of the text while it is closed. With none, "Show more" stands there alone. */
  lines: number;
  oneRow: boolean;
  /** How high the text may be while it is open. It scrolls in that. */
  textRoom: number;
  /** What all of it takes while the text is closed, with the person who made the video in it. */
  height: number;
}

const more = (scale: number) => MORE_GAP + MORE_LINE * scale;
const guess = (scale: number): Required<Omit<WordsTall, 'noHandle' | 'oneLine'>> => ({
  stamp: 13 + 17 * scale, under: 20 * scale, recording: 0, creator: 1 + 38 * scale, featured: 6 + 16 * scale, whole: Infinity,
  tags: 19 * scale, entity: 20 * scale, audio: 19 * scale, controls: 44, oneRow: 44,
});

/** Whether a text is cut at so many lines. A line is not always exactly as high as asked for. */
export const isCut = (whole: number, lines: number, fontScale = 1) => whole > lines * TEXT_LINE * Math.max(1, fontScale) + 3;

/** Which of its three looks the row of the person has, and so under which name its height is kept. */
export const lookOfPerson = ({ handle, second }: Pick<WordsPlan, 'handle' | 'second'>) => (!second ? 'oneLine' : !handle ? 'noHandle' : 'creator') satisfies keyof WordsTall;

type Draft = Omit<WordsPlan, 'away' | 'nameRoom' | 'textRoom' | 'height'> & { away: Set<WordsPart> };

/** What gives way for the rest, the least important first. The name of the place is never left out, and never the way to the text. */
const STEPS: readonly ((draft: Draft, ask: WordsAsk, whole: number, scale: number) => void)[] = [
  draft => { draft.away.add('tags'); },
  draft => { draft.lines = 1; },
  draft => { draft.oneRow = true; },
  (draft, ask) => { draft.away.add('audio'); if (!ask.city) draft.under = false; },
  draft => { draft.away.add('stamp'); draft.away.add('featured'); },
  draft => { draft.handle = false; },
  draft => { draft.away.add('recording'); },
  (draft, _ask, whole, scale) => { if (isCut(whole, 1, scale)) draft.lines = 0; },
  draft => { draft.under = false; },
  draft => { draft.second = false; },
  draft => { draft.away.add('entity'); },
  // Only with the very largest text on the lowest screens.
  draft => { draft.away.add('creator'); },
];
/** Up to here a name keeps a size that is large print, and only then it may go down to the smallest. */
const LARGE_STEPS = 3, LARGE_PRINT = 28;
/** The last two are taken only for words that would reach over the bars, and not to show the end of a very long name. */
const LAST_STEPS = STEPS.length - 2;

/** While the text is open, these go one after the other until it has room for a few lines. They come back with "Show less". */
const OPEN_STEPS: readonly (readonly WordsPart[])[] = [['stamp', 'featured'], ['place'], ['tags'], ['audio'], ['entity'], ['creator', 'recording'], ['controls']];

export function planWords(ask: WordsAsk): WordsPlan {
  const { room, low = false, has, name, handle = 0, second = 0, open = false } = ask, scale = Math.max(1, ask.fontScale ?? 1);
  const usual = guess(scale), tall = { ...usual, ...ask.tall }, line = TEXT_LINE * scale;
  const seen = ask.tall ?? {}, oneLine = seen.oneLine ?? ask.oneLine ?? usual.creator, noHandle = seen.noHandle ?? (seen.creator === undefined ? oneLine + second : seen.creator - handle);
  const person = { creator: seen.creator ?? noHandle + handle, noHandle, oneLine };
  /** The row of the name without the name itself, and the text without its lines while it is open. */
  const heightOf = (part: WordsPart, draft: Draft, opened: boolean): number => {
    if (part === 'place') return draft.under ? NAME_GAP + tall.under : 0;
    if (part === 'creator') return person[lookOfPerson(draft)];
    if (part === 'controls') return draft.oneRow ? tall.oneRow : tall.controls;
    if (part !== 'text') return tall[part];
    if (opened) return more(scale) - MORE_GAP + LESS_GAP;
    return Math.min(tall.whole, draft.lines * line) + (isCut(tall.whole, draft.lines, scale) ? more(scale) : 0);
  };
  /** All of it but the name of the place, and but the lines of a text that is open. */
  const rest = (draft: Draft, opened: boolean) => {
    let sum = 0, things = 0;
    for (const part of Object.keys(has) as WordsPart[]) {
      if (!has[part] || draft.away.has(part)) continue;
      const height = heightOf(part, draft, opened);
      if (height > 0 || part === 'place') { sum += height; things++; }
    }
    return sum + WORDS_GAP * Math.max(0, things - 1);
  };
  const fit = (nameRoom: number) => nameFit(name!.text, name!.width, { fontScale: scale, low, room: nameRoom });

  const draft: Draft = { away: new Set(), under: true, handle: true, second: true, lines: low ? 1 : 2, oneRow: low || !!ask.oneRow };
  const ideal = name && has.place ? fit(Infinity).size : 0;
  const enough = (step: number) => {
    const left = room - rest(draft, false);
    if (!name || !has.place) return left >= 0;
    const now = fit(left);
    return now.height <= left && (step >= LAST_STEPS || (now.whole && now.size >= Math.min(ideal, step < LARGE_STEPS ? LARGE_PRINT : 0)));
  };
  for (let step = 0; step < STEPS.length && !enough(step); step++) STEPS[step](draft, ask, tall.whole, scale);
  const nameRoom = Math.max(0, room - rest(draft, false));
  const height = rest(draft, false) + (name && has.place ? fit(nameRoom).height : 0) + (has.creator && draft.away.has('creator') ? oneLine + WORDS_GAP : 0);

  let textRoom = 0;
  if (open && has.text) {
    const left = () => room - rest(draft, true) - (name && has.place && !draft.away.has('place') ? fit(nameRoom).height : 0);
    const wanted = Math.min(tall.whole, OPEN_LINES * line);
    for (const step of OPEN_STEPS) { if (left() >= wanted) break; step.forEach(part => draft.away.add(part)); }
    textRoom = Math.max(2 * line, left());
    // The last line that can be seen is cut in half, so that everybody sees that the text goes on.
    if (textRoom < tall.whole) textRoom = Math.floor((Math.floor(textRoom / line - 0.5) + 0.5) * line);
  }
  return { ...draft, nameRoom, textRoom, height };
}

/**
 * The same beside captions, which have to be read too. Where even the fewest words leave them too little, the name of the
 * place waits until the captions are off, and only then the text. The person who made the video stays.
 */
export function planBesideCaptions(ask: WordsAsk): { plan: WordsPlan; wait: readonly WordsPart[] } {
  let plan = planWords(ask), wait: readonly WordsPart[] = [];
  for (const next of CAPTIONS_STEPS) {
    if (plan.height <= ask.room) break;
    wait = next;
    plan = planWords({ ...ask, has: { ...ask.has, ...Object.fromEntries(next.map(part => [part, false])) } });
  }
  return { plan, wait };
}
const CAPTIONS_STEPS: readonly (readonly WordsPart[])[] = [['stamp', 'place'], ['stamp', 'place', 'text']];

// ── Who made it ──────────────────────────────────────────────────────────────

/** Plain words take a little less than the large print that `displayWidth` counts for (measured: 0.95 to 0.97). */
const PLAIN = 0.96;
/** Of a handle, so much has to be seen beside "Follow". "@" and a letter name nobody. */
const HANDLE_SEEN = 0.7;
/** From here on a name may go on in a second line. */
const LARGE_TEXT = 1.2;
const PERSON = 16, PERSON_LINE = 20;

export interface CreatorFit {
  /** The size of the name: as large as the phone wants it, and no larger than its longest word fits the line. */
  size: number;
  line: number;
  lines: 1 | 2;
  /** What the second line takes, if the name needs it. */
  second: number;
  /** Where there is no room for that line: the size at which all of the name stands in one, but never less than usual, and how high the row is then. */
  alone: { size: number; line: number; tall: number };
  /** The handle stands on a line of its own, above "Follow", and is `tall` high with the gap over it. */
  apart: boolean;
  tall: number;
}
/** `width`: what there is beside the picture of the person. `follow`: "Follow" stands in the second row. */
export function creatorFit({ name, handle, verified, follow, width, fontScale = 1 }: { name: string; handle: string | null; verified?: boolean; follow: boolean; width: number; fontScale?: number }): CreatorFit {
  const line = width - (verified ? 22 : 0), size = sizeThatFits(name, line, fontScale, PERSON, 13), lines = fontScale > LARGE_TEXT ? 2 : 1;
  const wide = handle ? displayWidth(handle) * 13 * fontScale * PLAIN : 0;
  // "Following" is the longer of its two words, and the handle may not move when somebody taps it.
  const beside = follow ? width - 12 - 18 - displayWidth('Following') * 14 * fontScale * PLAIN : width;
  const apart = wide > beside && beside < HANDLE_SEEN * wide, print = (size * PERSON_LINE) / PERSON;
  const one = Math.min(size, Math.max(PERSON, line / (displayWidth(name) * PLAIN)) / Math.max(1, fontScale)), low = (one * PERSON_LINE) / PERSON;
  return {
    size, line: print, lines, second: lines > 1 && linesOfName(name, size * fontScale * PLAIN, line) > 1 ? print * fontScale : 0, apart, tall: apart ? 1 + 17 * fontScale : 0,
    alone: { size: one, line: low, tall: Math.max(36, low * Math.max(1, fontScale) + 1 + 18 * Math.max(1, fontScale)) },
  };
}

// ── What the phone has measured ──────────────────────────────────────────────

const NOT_YET: WordsTall = {};
/** What wraps in the column: with another width, or another text, it is another height. */
const WRAPS: readonly (keyof WordsTall)[] = ['whole', 'creator', 'noHandle'];
/**
 * The heights as they come in. With another text size of the phone all of them are measured anew, and with another width
 * of the column or another text those that wrap. The column changes while a video is open: a count comes in and the rail
 * gets wider, or a window does. `round` counts these changes. The phone speaks up only for what changes, so the text gets it
 * as its key and is measured in any case.
 */
export function useTall(fontScale: number, width: number, text: string) {
  const column = Math.round(width), [seen, setSeen] = useState({ fontScale, column, text, round: 0, tall: NOT_YET });
  let now = seen;
  if (seen.fontScale !== fontScale || seen.column !== column || seen.text !== text) {
    now = { fontScale, column, text, round: seen.round + 1, tall: seen.fontScale === fontScale ? Object.fromEntries(Object.entries(seen.tall).filter(([part]) => !WRAPS.includes(part as keyof WordsTall))) : NOT_YET };
    setSeen(now);
  }
  const tell = useCallback((part: keyof WordsTall, height: number) => {
    setSeen(was => (Math.abs((was.tall[part] ?? -1) - height) < 0.5 ? was : { ...was, tall: { ...was.tall, [part]: height } }));
  }, []);
  return { tall: now.tall, tell, round: now.round };
}
