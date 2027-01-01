/**
 * The one look of everything that lies over the map.
 *
 * The map is the city seen from above, and it stays full-bleed. What floats over it is dark (mapChrome), round and of
 * one size: a field of 52 at the top, buttons of 44 in one column at the right with equal gaps, pills in between. What
 * is chosen or switched on is white with ink. Orange is for the one main action and for what is live now, always with
 * ink on it. A sheet that rises over the map has a rounded top of 28 (MapSheetParts).
 */
import { StyleSheet } from 'react-native';
import { brand, corner } from '../../theme/brand.ts';
import { mapChrome } from '../../theme/mapChrome.ts';
import { avatar, radius } from '../../theme/tokens.ts';

/** From the edge of the screen to what floats over the map, and between two such parts. */
export const MAP_EDGE = 12;
export const MAP_GAP = 8;
/** The buttons in the column at the right. */
export const MAP_BUTTON = avatar.s44;
/** What the column at the right takes from the width: words beside it end before it. */
export const MAP_COLUMN = MAP_EDGE + MAP_BUTTON + MAP_GAP;

/** Words on the dark ground of the map, as opaque colours: they also lie on a photo or on an open street. */
export const mapInk = {
  /** 11:1 and more on every dark surface of mapChrome. */
  words: mapChrome.textOnDark,
  /** Beside them; 6:1 and more on surfaceInset, the lightest of these grounds. */
  quiet: '#B4B9C0',
  /** What is live now, and the one main action, with `brand.ink` on it. */
  orange: brand.orange,
  /** Orange words. */
  accent: brand.accent,
} as const;

export const mapLook = StyleSheet.create({
  /** A round button that floats over the map. */
  round: {
    width: MAP_BUTTON,
    height: MAP_BUTTON,
    borderRadius: radius.pill,
    backgroundColor: mapChrome.surface,
    borderWidth: 1,
    borderColor: mapChrome.hairlineStrong,
    alignItems: 'center',
    justifyContent: 'center',
    ...mapChrome.float,
  },
  /** The same button while what it stands for is on. */
  roundOn: { backgroundColor: mapChrome.textOnDark, borderColor: mapChrome.textOnDark },
  /** A pill that floats over the map: a choice, a way on. */
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 7,
    minHeight: 44,
    borderRadius: radius.pill,
    paddingHorizontal: 16,
    backgroundColor: mapChrome.surface,
    borderWidth: 1,
    borderColor: mapChrome.hairlineStrong,
    ...mapChrome.float,
  },
  pillText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: mapChrome.textOnDark },
  /** The one that matters most now. */
  pillMain: { backgroundColor: brand.orange, borderColor: brand.orange },
  pillMainText: { color: brand.ink },
  /** A line that says something about the map. */
  notice: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    borderRadius: 18,
    paddingHorizontal: 13,
    paddingVertical: 7,
    backgroundColor: mapChrome.surface,
    borderWidth: 1,
    borderColor: mapChrome.hairlineStrong,
    ...mapChrome.float,
  },
  noticeText: { fontSize: 13, lineHeight: 17, fontWeight: '600', letterSpacing: -0.1, color: mapChrome.textOnDark },
  /** Pressed, for everything here. */
  pressed: { opacity: 0.85, transform: [{ scale: 0.975 }] },
  off: { opacity: 0.45 },
  /** What rises from below. */
  sheet: { backgroundColor: mapChrome.surface, borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card },
});
