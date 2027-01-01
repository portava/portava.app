/**
 * The launch look of a conversation, in one place: type, corners, sheets, strips and buttons.
 *
 * A conversation is a tool, so the words of the people in it lead and everything around them is small and exact:
 * paper, ink and one soft ground, no outlines. Each `make…` function takes the scheme's palette and is meant for
 * `useTelegraphStyles` / `useTelegraphTheme`, which keep one sheet per scheme.
 */
import { Platform, StyleSheet, type TextStyle, type ViewStyle } from 'react-native';
import { corner } from '../../../theme/brand.ts';
import type { TelegraphPalette } from '../theme/telegraphTheme.ts';

/** The type of a conversation. Large enough to read while walking. */
export const say = {
  /** What somebody wrote. */
  words: { fontSize: 17, lineHeight: 23, fontWeight: '400', letterSpacing: -0.2 },
  /** The name of a person, a place or a plan. */
  name: { fontSize: 17, lineHeight: 21, fontWeight: '800', letterSpacing: -0.4 },
  title: { fontSize: 19, lineHeight: 23, fontWeight: '800', letterSpacing: -0.5 },
  /** The name of a sheet. */
  sheet: { fontSize: 25, lineHeight: 29, fontWeight: '800', letterSpacing: -0.8 },
  label: { fontSize: 16, lineHeight: 21, fontWeight: '600', letterSpacing: -0.25 },
  button: { fontSize: 15, lineHeight: 19, fontWeight: '700', letterSpacing: -0.25 },
  body: { fontSize: 15, lineHeight: 21, fontWeight: '400', letterSpacing: -0.1 },
  small: { fontSize: 13, lineHeight: 17, fontWeight: '500', letterSpacing: -0.05 },
  tiny: { fontSize: 12, lineHeight: 16, fontWeight: '500', letterSpacing: 0 },
} as const satisfies Record<string, TextStyle>;

/** Corners of a bubble: round, close to its neighbours of the same speaker, and one tail at the end of the group. */
export const bubble = { radius: 22, joined: 8, tail: 6 } as const;

/** Every control gives way a little under the finger. */
export const pressedLook = { opacity: 0.82, transform: [{ scale: 0.975 }] } as const;

const WEB = Platform.OS === 'web';
/** A browser draws a square ring around the words alone. The rounded field around them wears one of ink instead. */
export const ownRing = (WEB ? { outlineStyle: 'none' } : {}) as TextStyle;
export const fieldRing = (p: TelegraphPalette, focused: boolean): ViewStyle | null => (WEB && focused ? { boxShadow: `0 0 0 2px ${p.main}` } : null);

/** Sheets that come up from below. */
export const makeSheetLook = (p: TelegraphPalette) => StyleSheet.create({
  /** Behind the whole page, also beside the sheet where the window is wider than it. */
  overlay: { ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(12,12,14,0.5)' },
  sheet: {
    width: '100%', maxWidth: 560, alignSelf: 'center', marginTop: 'auto', maxHeight: '88%',
    backgroundColor: p.surfaceRaised, borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card,
    paddingHorizontal: 20, paddingTop: 10,
  },
  handle: { width: 40, height: 5, borderRadius: 3, backgroundColor: p.haze, alignSelf: 'center', marginBottom: 14 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 14 },
  title: { ...say.sheet, color: p.recvText, flex: 1 },
  intro: { ...say.body, color: p.mute, marginBottom: 14 },
  /** Rows lie together on one soft panel, without lines between them. */
  group: { backgroundColor: p.soft, borderRadius: corner.tile, paddingVertical: 6, marginBottom: 12, overflow: 'hidden' },
  row: { minHeight: 54, flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 18, paddingVertical: 11 },
  rowPressed: { backgroundColor: p.chipFill },
  rowOff: { opacity: 0.5 },
  rowText: { flex: 1, minWidth: 0 },
  rowLabel: { ...say.label, color: p.recvText },
  rowSub: { ...say.small, color: p.mute, marginTop: 2 },
  rowValue: { ...say.small, color: p.mute, maxWidth: 130, textAlign: 'right' },
  danger: { color: p.danger },
  section: { ...say.label, fontWeight: '800', color: p.recvText, marginTop: 10, marginBottom: 8 },
  note: { ...say.small, color: p.mute },
  error: { ...say.small, color: p.danger },
  field: {
    ...say.words, minHeight: 52, color: p.recvText, backgroundColor: p.soft, borderRadius: 18, borderWidth: 2, borderColor: p.soft,
    paddingHorizontal: 16, paddingVertical: 12,
  },
  fieldFocus: { borderColor: p.main },
  main: { minHeight: 52, borderRadius: 26, backgroundColor: p.main, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8, paddingHorizontal: 22, paddingVertical: 14 },
  mainOff: { opacity: 0.4 },
  mainText: { ...say.button, fontSize: 16, lineHeight: 20, color: p.mainOn, textAlign: 'center' },
  quiet: { minHeight: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18, paddingVertical: 12 },
  quietText: { ...say.button, fontSize: 16, lineHeight: 20, color: p.recvText, textAlign: 'center' },
});

/** The place above the conversation: every strip in it has the same rows, the same buttons and the same air. */
export const makeStripLook = (p: TelegraphPalette) => StyleSheet.create({
  /** A strip that has something to say lies on soft ground. */
  panel: { marginHorizontal: 12, marginBottom: 8, borderRadius: 20, backgroundColor: p.soft, paddingHorizontal: 14, paddingVertical: 11, gap: 8 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 24 },
  title: { ...say.label, fontWeight: '700', color: p.recvText },
  body: { ...say.small, fontSize: 14, lineHeight: 19, color: p.recvText },
  meta: { ...say.small, color: p.mute },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  /** A quiet button inside a strip. */
  chip: { minHeight: 38, borderRadius: 19, backgroundColor: p.surfaceRaised, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 14, paddingVertical: 8 },
  chipOn: { backgroundColor: p.main },
  chipText: { ...say.button, fontSize: 14, lineHeight: 18, color: p.recvText },
  chipTextOn: { color: p.mainOn },
  /** The one thing that must be seen. */
  urgent: { backgroundColor: p.attention },
  urgentText: { color: p.attentionOn },
});
