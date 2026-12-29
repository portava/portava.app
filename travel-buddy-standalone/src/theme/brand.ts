import { color } from './tokens.ts';

/** The same Rumazi orange at three levels of contrast across the main screens. */
export const brand = {
  paper: color.paper,
  ink: color.ink,
  dark: '#1B1A17',
  orange: color.signal,
  strong: color.signalStrong,
  accent: '#FF7954',
  tint: '#FFEAE2',
  secondary: '#615F59',
  line: color.haze,
} as const;
