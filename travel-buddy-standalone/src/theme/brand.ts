import type { TextStyle } from 'react-native';
import { color } from './tokens.ts';

/** The same Rumazi orange at three levels of contrast across the main screens. */
export const brand = {
  paper: color.paper,
  ink: color.ink,
  dark: '#19191C',
  orange: color.signal,
  strong: color.signalStrong,
  accent: '#FF7954',
  tint: '#FFEAE2',
  secondary: '#68686F',
  line: color.haze,
  soft: '#F4F5F7',
  /** Quiet words on ink: 8:1 on `ink`, 7.5:1 on `dark`. */
  onInk: '#B4B4BB',
  /** A hairline or a raised step on ink. */
  inkLine: '#303036',
} as const;

/**
 * The one angle of the brand. The orange ticket of the logo, the last word of a headline, the ticket behind the
 * selected tab and a stamp in the passport all hang at it. A second angle anywhere makes this one look like a mistake.
 */
export const TILT = 7;
export const TILT_DEG = `${TILT}deg` as const;

/** Corners: `card` for photographs and panels, `ticket` for anything with a tear line, full round for a button. */
export const corner = { card: 28, ticket: 22, tile: 24 } as const;

/** The display voice: heavy, tight and large. System faces, so nothing has to load before the first word is drawn. */
export const voice = {
  section: { fontSize: 27, lineHeight: 31, fontWeight: '800', letterSpacing: -0.9 },
  card: { fontSize: 21, lineHeight: 25, fontWeight: '800', letterSpacing: -0.5 },
  /** Airport codes, clocks and counts: the large print of a ticket. */
  code: { fontSize: 38, lineHeight: 40, fontWeight: '900', letterSpacing: -1.5 },
  /** The small print of a ticket. */
  print: { fontSize: 12, lineHeight: 16, fontWeight: '600', letterSpacing: -0.05 },
  button: { fontSize: 16, lineHeight: 20, fontWeight: '700', letterSpacing: -0.35 },
} as const satisfies Record<string, TextStyle>;

/** A headline at any size, with the spacing its size needs. */
export function displayText(size: number): TextStyle {
  return { fontSize: size, lineHeight: Math.ceil(size * 1.02), fontWeight: '900', letterSpacing: -0.042 * size };
}

/** How wide a line of displayText is, in units of its size. Measured per letter, for words we cannot see beforehand such as a person's name: an "m" takes four times the room of an "i". */
export function displayWidth(line: string): number {
  let width = 0;
  for (const letter of line) {
    width += /[W@%]/.test(letter) ? 0.98 : /[Mmw]/.test(letter) ? 0.9 : /[ijl.,:;!|I'’ ]/.test(letter) ? 0.27 : /[frt()-]/.test(letter) ? 0.42
      : /[\u1100-\u11ff\u2e80-\uffdc]/.test(letter) ? 1 : /[\p{Lu}\d]/u.test(letter) ? 0.73 : 0.58;
  }
  return Math.max(0.5, width);
}

/** The size at which the longest of these words still fits its line, also with the larger text of the phone. */
export function sizeThatFits(words: string, room: number, fontScale: number, max: number, min: number): number {
  const longest = Math.max(...words.split(/\s+/).map(displayWidth));
  return Math.min(max * fontScale, Math.max(min, room / longest)) / fontScale;
}

/** The largest headline size, up to `max`, at which every one of these lines stays on one line of `width`. */
export function fitDisplay(lines: readonly string[], width: number, max: number, min = 30): number {
  const longest = Math.max(1, ...lines.map(line => line.length));
  return Math.max(min, Math.min(max, Math.floor(width / (longest * 0.55))));
}
