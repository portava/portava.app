import { useWindowDimensions } from 'react-native';
import { displayWidth } from './brand.ts';

/**
 * How far the phone may enlarge these words (`maxFontSizeMultiplier`) so that the longest of them still fits in `room`.
 * Whole sentences wrap and need no limit. A single long word in a tile does: a phone cuts it in the middle, or lets it run
 * off the page.
 */
export function wordGrowth(words: string, size: number, room: number): number {
  const longest = Math.max(...words.split(/[\s\u2010-]+/).map(displayWidth));
  return Math.max(1, Math.floor((100 * room) / (longest * size)) / 100);
}

/** The same for a name that stands in one line, such as the one in the bar of a page: all of it has to fit. */
export function lineGrowth(line: string, size: number, room: number): number {
  return Math.max(1, Math.floor((100 * room) / (displayWidth(line) * size)) / 100);
}

/** `wordGrowth` on this phone: `taken` is what stands beside the words, `share` their part of the rest where tiles share a row. */
export function useWordGrowth() {
  const width = Math.min(useWindowDimensions().width, 720);
  return (words: string, size: number, taken: number, share = 1) => wordGrowth(words, size, (width - taken) * share);
}
