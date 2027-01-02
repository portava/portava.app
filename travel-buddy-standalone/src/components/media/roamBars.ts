import { displayWidth } from '../../theme/brand.ts';

/** The gap under the mode selector, and under the overlay header above it. */
export const BAR_GAP = 8;

/**
 * How tall the bars are that float over Roam: the mode selector of the tab, and Watch's choice of a feed below it. Each
 * holds one line of 20, so it grows with the text size of the phone, and what lies under it has to move down with it: a
 * filter bar that covered the mode chips once swallowed their taps.
 */
export function roamBars(fontScale = 1) {
  const line = 20 * Math.max(1, fontScale);
  return { mode: Math.max(44, line + 2 * MODE_PADDING), toggle: Math.max(44, line + 2 * (TOGGLE_PADDING + TOGGLE_EDGE)) };
}

export const MODE_PADDING = 10;
export const TOGGLE_PADDING = 6;
/** Between the choice and the edge of its pill. */
export const TOGGLE_EDGE = 4;

/** The names of a bar at the usual size of text, and the least room beside each of them. */
const BAR_TEXT = 15, BAR_PAD = 6;
/** How wide they are, in units of their size. They are lighter than the large print `displayWidth` counts for; with large text the bar has no gap left that could take what is missing. */
const barWords = (names: readonly string[], scale: number) => names.reduce((sum, name) => sum + displayWidth(name), 0) * (scale > 1 ? 0.97 : 0.9);
/**
 * The size of these names. They grow with the text of the phone as far as the bar stays clear of what stands beside it:
 * at twice the size it covered half of "Mute" and "Create a post", and "Following" lay on "Stamp". Never smaller than
 * usual. The phone enlarges what the style says, so this is the size before that.
 */
export function barPrint(names: readonly string[], room: number, fontScale = 1): number {
  const scale = Math.max(1, fontScale);
  return Math.min(BAR_TEXT * scale, Math.max(BAR_TEXT, (room - 2 * BAR_PAD * names.length) / barWords(names, scale))) / scale;
}
/** The room beside each name of a bar. As long as the bar would cover its neighbors, this gives way before the names do. */
export function barPad(names: readonly string[], room: number, fontScale = 1): number {
  const scale = Math.max(1, fontScale), words = barWords(names, scale) * barPrint(names, room, fontScale) * scale;
  return Math.max(BAR_PAD, Math.min(16, Math.floor((room - words) / (2 * names.length))));
}
/** What the mode selector has between the round buttons "Mute" and "Create a post": 36 wide, 16 from the edge, and its own border. */
export const modeRoom = (screenWidth: number) => screenWidth - 2 * (16 + 36) - 2;
/** The rail of buttons at the right edge, at its widest: with a count of three digits, or with "Compass". */
export const RAIL_WIDE = 90;
/** The same with large text. Wider than that it takes the room of the words: at twice the size a name of two words was cut on a phone of 320. */
const RAIL_LARGE = 102;
/** A count of three digits at the usual size, and what stands beside a count in its button: the largest of the icons, the gap, and the edge. */
const COUNT_TEXT = 13, THREE_DIGITS = 29, BESIDE_COUNT = RAIL_WIDE - THREE_DIGITS;
const railWide = (fontScale: number) => Math.min(RAIL_LARGE, BESIDE_COUNT + THREE_DIGITS * Math.max(1, fontScale));
/** The size of a count in the rail: it grows with the text of the phone as far as the rail may. The size before the phone enlarges it, as in `barPrint`. */
export function countPrint(count: string, fontScale = 1): number {
  const scale = Math.max(1, fontScale);
  return Math.min(COUNT_TEXT * scale, Math.max(COUNT_TEXT, (RAIL_LARGE - BESIDE_COUNT) / (displayWidth(count) * 0.97))) / scale;
}
/** What the choice of a feed has at the left of that rail. */
export const toggleRoom = (screenWidth: number, fontScale = 1) => screenWidth - 2 * 16 - railWide(fontScale) - BAR_GAP - 2 * TOGGLE_EDGE;

/** A small phone, or one with its display zoomed: the words of a picture reach up to the bars there. */
export const isLowScreen = (screenHeight: number) => screenHeight < 620;

/** The caption keeps one line there, and a tap still opens all of it. */
export const captionLines = (screenHeight: number) => (isLowScreen(screenHeight) ? 1 : 2);

/** What is being said in a video, in large type. One step smaller on a low or narrow screen, where it has the room between the bars and the words. */
export const captionType = (screenWidth: number, screenHeight: number) =>
  (isLowScreen(screenHeight) || screenWidth < 360 ? { fontSize: 17, lineHeight: 22 } : { fontSize: 18, lineHeight: 23 });
/** Above and below the lines, on their dark ground. */
export const CAPTION_PADDING = 9;
/** The room that is kept free for it: four lines, or five in a narrow column. A longer one grows down over the words, never up over the bars. */
export const cueRoom = (columnWidth: number, line: number, fontScale = 1) => line * fontScale * (columnWidth < 240 ? 5 : 4) + 2 * CAPTION_PADDING;

/** Where a mark on the video begins (stopped, or not available): in the open part of the picture, between the bars above and the words below. */
export const openPart = (screenHeight: number) => Math.round(screenHeight * (screenHeight < 720 ? 0.28 : 0.36));

/** How tall the large mark of a stopped video is. */
export const PAUSE_MARK = 52;
/**
 * Where that mark begins: in the open part of the picture, further up where the words over the video need the room, and
 * nowhere (null) where they leave too little of it below the bars. A long name, or a text that is opened, does that.
 * Below the bars can stand "Couldn't load more videos" as well: the mark keeps clear of it too.
 */
export function pauseMarkTop(screenHeight: number, barsEnd: number, wordsFrom: number): number | null {
  const top = Math.min(Math.max(openPart(screenHeight), barsEnd + 12), wordsFrom - 12 - PAUSE_MARK);
  return top < barsEnd ? null : top;
}

/** The least that the two bars of the small "Paused" need, without the word. */
export const PAUSED_NOTE_LEAST = 16;
/**
 * Where the small "Paused" stands instead: above the words, at the edge of the caption if there is one, or below them
 * between the last button and the bar of the tabs. On a low screen always there, because above the caption takes all the
 * room and the mark would change its place with every one. `above` and `below`: the room there is. If there is none at
 * all, it lies on the first of the words: that a video was stopped is said in any case.
 */
export const pausedNoteAt = ({ low, caption, above, below, fontScale = 1 }: { low: boolean; caption: boolean; above: number; below: number; fontScale?: number }): 'above' | 'below' =>
  below < PAUSED_NOTE_LEAST ? 'above' : low || (!caption && above < 14 + 18 * fontScale) ? 'below' : 'above';

/** On a somewhat taller one the action rail still reaches up beside Watch's choice of a feed, which then stands at the left and not in its way. So it does on a narrow one and with large text, where the middle reaches into the rail. */
export const railBesideToggle = (screenHeight: number, screenWidth = 390, fontScale = 1) => screenHeight < 720 || screenWidth < 375 || fontScale > 1.2;

/** The least gap between two buttons of the rail, and how far it may come nearer to the bar above it than usual before a button has to leave. */
const RAIL_GAP = 4, RAIL_NEARER = 6;
/** Up to here "Compass" fits the rail. Larger, it would take half of the words' width, and stands among their buttons. */
const COMPASS_IN_RAIL = 1.3;
/** The least room for a finger. */
const BUTTON = 44;
export interface RailPlan {
  /** The number of those who used "Stamp It" is left out. */
  countAway: boolean;
  /** "Ask Compass" stands with the buttons of the place instead. */
  compassAway: boolean;
  /**
   * One button opens the sheet that sends the video to a chat, shares it elsewhere and copies its link. On the very lowest
   * screens that one stands with the buttons of the place too.
   */
  share: 'two buttons' | 'one button' | 'away';
  /** How many gaps there are between the buttons. */
  gaps: number;
}
/**
 * Which buttons of the rail find another place, so that it ends below the mode selector. On a low screen they were
 * drawn over it: "Compass" covered "Gems", and neither of the two could be pressed in full. No action is lost by it.
 * `budget`: from the usual gap below that bar to the foot of the rail. `compass`: whether "Ask Compass" leads it.
 */
export function railPlan(budget: number, compass: boolean, fontScale = 1): RailPlan {
  const scale = Math.max(1, fontScale), first = 42 + 14 * scale, number = 10 + 17 * scale;
  // A count is a line of 17. With very large text it is higher than the button around it.
  const counted = compass ? 0 : 3 * Math.max(0, 17 * scale - BUTTON);
  const plan = (countAway: boolean, compassAway: boolean, share: RailPlan['share']) => {
    const buttons = share === 'two buttons' ? 6 : share === 'one button' ? 5 : 4, led = compass && !compassAway, gaps = buttons - (led ? 0 : 1);
    return { countAway, compassAway, share, gaps, height: buttons * BUTTON + counted + (led ? first : 0) + (compass || countAway ? 0 : number) + gaps * RAIL_GAP };
  };
  const tries = compass
    ? [...(scale > COMPASS_IN_RAIL ? [] : [plan(false, false, 'two buttons'), plan(false, false, 'one button')]), plan(false, true, 'two buttons'), plan(false, true, 'one button'), plan(false, true, 'away')]
    : [plan(false, false, 'two buttons'), plan(true, false, 'two buttons'), plan(true, false, 'one button'), plan(true, false, 'away')];
  const { height: _height, ...found } = tries.find(({ height }) => height <= budget + RAIL_NEARER) ?? tries[tries.length - 1];
  return found;
}
