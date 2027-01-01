/**
 * Telegraph §11.1 — the two themes, and the accent discipline.
 *
 * Spec:
 *   §11.1  "Dark-first visual system may be used for the Telegraph concept,
 *           but components must support Portava light/dark themes."
 *   §11.1  "Use restrained teal/cyan as operational emphasis; reserve stronger
 *           attention states for safety and urgent changes."
 *   §11.3  "Do not encode delivery/availability solely by color."
 *
 * WHAT THIS FIXES. `src/theme/telegraphTokens.ts` is a single light palette
 * declared `as const` with no dark variant, and its accent is `color.signal`
 * (vermilion #FF4D2E) — the app-wide primary-action colour, which is therefore
 * NOT reserved for safety. This module adds the missing half: a dark palette,
 * a resolver, and a separation of `operational` (teal/cyan, the ordinary
 * emphasis) from `attention` (vermilion, reserved for safety and urgent
 * change).
 *
 * Every Telegraph module now reads this palette (census T123); the static `TG`
 * in `theme/telegraphTokens.ts` has no importer, and a ratchet forbids a new one
 * (`__tests__/telegraphPaletteRatchet.component.test.ts`).
 *
 * THE LAUNCH LOOK (2026-12): a conversation lies on paper. Yours is ink with white words, theirs lies on soft
 * ground without an outline, and every button that does something is ink (`main`). Teal (`operational`) keeps
 * its one small job: how somebody is available, and how far a message has got. Vermilion stays with safety.
 */
import { useColorScheme } from 'react-native';
import { brand } from '../../../theme/brand.ts';
import { color } from '../../../theme/tokens.ts';

export type TelegraphScheme = 'light' | 'dark';

export interface TelegraphPalette {
  scheme: TelegraphScheme;
  /** Screen background. */
  surface: string;
  /** Raised surfaces: header, composer, cards, rail. */
  surfaceRaised: string;
  /** Sent bubble. */
  sentBubble: string;
  sentText: string;
  sentTextMute: string;
  /** Received bubble. */
  recvBubble: string;
  recvBorder: string;
  recvText: string;
  /** Secondary text on this surface. */
  mute: string;
  /** Hairlines and separators. */
  hairline: string;
  /** Subtle chip / pill fill. */
  chipFill: string; /** Opaque fill / divider (light: color.haze). */ haze: string; /** Tertiary text (light: color.faint). */ faint: string; /** Confirmed state (light: color.success). */ success: string;
  /**
   * §11.1 "restrained teal/cyan as operational emphasis" — the colour for
   * ordinary Telegraph emphasis: a rail card's active edge, a selected filter,
   * an action affordance.
   */
  operational: string;
  operationalOn: string;
  /**
   * §11.1 "reserve stronger attention states for safety and urgent changes" —
   * NOT used for ordinary emphasis anywhere in this feature.
   */
  attention: string;
  attentionOn: string;
  /** The attention colour as small words on this scheme's grounds, where the full vermilion is too weak to read. */
  attentionText: string;
  /** The ground of a safety strip: warm enough to be seen, light enough to read on. */
  attentionSoft: string;
  /** Buttons, chosen things and other ordinary controls: ink on paper, paper on ink. */
  main: string;
  mainOn: string;
  /** Quiet ground for a field, a strip above the conversation or a shared thing. Never an outline. */
  soft: string;
  /** Something that did not work, or that cannot be undone. Not a safety state: that is `attention`. */
  danger: string;
}

/** Teal-ink, already in the app palette, unused by Telegraph until now. */
const TEAL_DEEP = color.deep; // '#0A3D4A'
const TEAL_BRIGHT = '#2E8FA6'; // lighter cyan for dark surfaces
const INK = color.ink;
const VERMILION = color.signal;

const LIGHT: TelegraphPalette = {
  scheme: 'light',
  surface: '#FFFFFF',
  surfaceRaised: '#FFFFFF',
  sentBubble: INK,
  sentText: '#FFFFFF',
  sentTextMute: 'rgba(255,255,255,0.72)',
  recvBubble: '#F0F1F4',
  recvBorder: 'rgba(20,20,22,0.08)',
  recvText: INK,
  mute: color.mute,
  hairline: 'rgba(20,20,22,0.09)',
  chipFill: 'rgba(20,20,22,0.06)', haze: color.haze, faint: color.faint, success: color.success,
  operational: TEAL_DEEP,
  operationalOn: '#FFFFFF',
  attention: VERMILION,
  attentionOn: INK,
  attentionText: brand.strong,
  attentionSoft: brand.tint,
  main: INK,
  mainOn: '#FFFFFF',
  soft: '#F4F5F7',
  danger: '#C42B1C',
};

const DARK: TelegraphPalette = {
  scheme: 'dark',
  surface: '#101012',
  surfaceRaised: '#19191C',
  sentBubble: '#3C3C45',
  sentText: '#FFFFFF',
  sentTextMute: 'rgba(255,255,255,0.72)',
  recvBubble: '#26262B',
  recvBorder: 'rgba(255,255,255,0.10)',
  recvText: '#F4F4F6',
  mute: '#A8A8B0',
  hairline: 'rgba(255,255,255,0.12)',
  chipFill: 'rgba(255,255,255,0.09)', haze: '#303036', faint: '#8A8A93', success: '#5DBB8F',
  operational: TEAL_BRIGHT,
  operationalOn: '#07100E',
  attention: VERMILION,
  attentionOn: '#17110F',
  attentionText: '#FF7954',
  attentionSoft: '#38211B',
  main: '#F4F4F6',
  mainOn: '#101012',
  soft: '#1F1F23',
  danger: '#FF8A7A',
};

export const TELEGRAPH_PALETTES: Readonly<Record<TelegraphScheme, TelegraphPalette>> = {
  light: LIGHT,
  dark: DARK,
};

/** Pure resolver — a null/unknown scheme resolves to light, never to nothing. */
export function telegraphPalette(scheme: TelegraphScheme | null | undefined): TelegraphPalette {
  return scheme === 'dark' ? DARK : LIGHT;
}

/** The palette for the device's current appearance. */
export function useTelegraphPalette(): TelegraphPalette {
  const scheme = useColorScheme();
  return telegraphPalette(scheme === 'dark' ? 'dark' : 'light');
}

/**
 * §11.3, made mechanical: a status may not be carried by colour alone. Every
 * Telegraph status the rail renders must supply a word (and, where it helps, a
 * shape), so this helper returns the LABEL and the caller uses the colour only
 * as reinforcement.
 */
export function statusLabelFor(
  band: 'HAPPENING_NOW' | 'STARTING_SOON' | 'TODAY' | 'UPCOMING' | 'ACTIVE_TRIP' | 'UNRESOLVED' | 'PAST',
): string {
  switch (band) {
    case 'HAPPENING_NOW':
      return 'Happening now';
    case 'STARTING_SOON':
      return 'Starting soon';
    case 'TODAY':
      return 'Today';
    case 'UPCOMING':
      return 'Upcoming';
    case 'ACTIVE_TRIP':
      return 'Active trip';
    case 'UNRESOLVED':
      return 'Want to do';
    case 'PAST':
      return 'Past';
    default:
      return 'Shared';
  }
}

/**
 * census T123 — a Telegraph module's styles, for the current scheme.
 *
 * `StyleSheet.create` used to run once at module scope over the static `TG`;
 * it cannot see a hook. A module now writes `makeStyles(p: TelegraphPalette)`
 * and asks for its sheet here. The sheet is built once per (module, scheme) and
 * cached, so a re-render does not rebuild it and two schemes never share one.
 */
const themedSheets = new WeakMap<object, Map<TelegraphScheme, unknown>>();

export function themedStyles<T>(
  make: (p: TelegraphPalette) => T,
  palette: TelegraphPalette,
): T {
  let byScheme = themedSheets.get(make);
  if (!byScheme) {
    byScheme = new Map();
    themedSheets.set(make, byScheme);
  }
  const hit = byScheme.get(palette.scheme);
  if (hit) return hit as T;
  const sheet = make(palette);
  byScheme.set(palette.scheme, sheet);
  return sheet;
}

/** `themedStyles(make, useTelegraphPalette())` — the hook a component calls. */
export function useTelegraphStyles<T>(make: (p: TelegraphPalette) => T): T {
  return themedStyles(make, useTelegraphPalette());
}

/** The palette and a module's sheet together, for a component that also colours an icon. */
export function useTelegraphTheme<T>(make: (p: TelegraphPalette) => T): { palette: TelegraphPalette; styles: T } {
  const palette = useTelegraphPalette();
  return { palette, styles: themedStyles(make, palette) };
}
