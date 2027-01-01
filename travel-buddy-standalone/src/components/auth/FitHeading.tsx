import React from 'react';
import { useWindowDimensions, type StyleProp, type ViewStyle } from 'react-native';
import { TiltHeading } from '../ui/TiltHeading.tsx';

/** How wide a letter of the heavy system face is, in sizes of the letter, with the tight spacing of a headline in it. */
function letter(char: string): number {
  if (char === 'W') return 0.95;
  if (/[mwM]/.test(char)) return 0.86;
  if (/[iljI.,’'!]/.test(char)) return 0.24;
  if (/[frt]/.test(char)) return 0.36;
  if (char === ' ') return 0.16;
  return /[A-Z&]/.test(char) ? 0.7 : 0.57;
}

const lineWidth = (line: string) => [...line].reduce((sum, char) => sum + letter(char), 0);

/** Words in lines of at most `letters` letters. A longer word has a line of its own. */
function lay(words: readonly string[], letters: number): string[] {
  const lines: string[] = [];
  for (const word of words) {
    const line = lines.at(-1);
    if (line !== undefined && line.length + 1 + word.length <= letters) lines[lines.length - 1] = `${line} ${word}`;
    else lines.push(word);
  }
  return lines;
}

/**
 * A title as it is set: its last word hangs, and the words before it stand in as few lines as `letters` allows, all of
 * about the same length. A long title so becomes three short lines of large print and not one line of small print.
 */
export function headlineOf(title: string, letters = 12): { lead?: string; accent: string; lines: string[] } {
  const words = title.trim().split(/\s+/), accent = words.pop() ?? '';
  let lead = lay(words, letters);
  for (let fewer = letters - 1; fewer > 3; fewer--) {
    const tighter = lay(words, fewer);
    if (tighter.length > lead.length) break;
    lead = tighter;
  }
  return { lead: lead.length ? lead.join('\n') : undefined, accent, lines: [...lead, accent] };
}

/**
 * The size at which every line fits on `width`. It is divided by the text size of the phone, which multiplies it again:
 * the print is already several times as large as the words around it, and larger it would break in the middle of a word.
 */
export function headlineSize(lines: readonly string[], width: number, max: number, fontScale = 1): number {
  const longest = Math.max(0.5, ...lines.map(lineWidth));
  return Math.floor(Math.min(max, width / (longest * 1.03))) / Math.max(1, fontScale);
}

interface FitHeadingProps {
  title: string;
  /** The room there is for it. */
  width: number;
  max?: number;
  letters?: number;
  color?: string;
  accentColor?: string;
  style?: StyleProp<ViewStyle>;
}

/** The Rumazi headline, as large as its longest line allows. For a screen reader it is one heading: the title. */
export function FitHeading({ title, width, max = 92, letters, ...look }: FitHeadingProps) {
  const { fontScale } = useWindowDimensions();
  const { lead, accent, lines } = headlineOf(title, letters);
  return <TiltHeading key={title} lead={lead} accent={accent} label={title} size={headlineSize(lines, width, max, fontScale)} {...look} />;
}
