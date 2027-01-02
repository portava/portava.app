import { StyleSheet } from 'react-native';
import { brand, corner, voice } from '../../theme/brand.ts';
import { avatar, dot, radius } from '../../theme/tokens.ts';

/** The distance of everything on a circle page from the edge of the screen: that of its header. */
export const EDGE = 20;

/**
 * What the pages about one's circle are made of: people as faces on a calm list, what belongs together on one soft
 * ground, buttons fully round. Teal says only that somebody is there now; red only that somebody needs help.
 */
export const circle = StyleSheet.create({
  // Grounds
  panel: { marginHorizontal: EDGE, borderRadius: corner.card, backgroundColor: brand.soft, padding: 18, gap: 12 },
  strip: { marginHorizontal: EDGE, minHeight: 52, borderRadius: 20, backgroundColor: brand.soft, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, paddingLeft: 16, paddingRight: 8 },

  // Words
  section: { ...voice.section, fontSize: 25, lineHeight: 29, color: brand.ink },
  title: { ...voice.card, fontSize: 19, lineHeight: 24, color: brand.ink },
  words: { fontSize: 16, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary },
  small: { fontSize: 15, lineHeight: 20, letterSpacing: -0.15, color: brand.secondary },
  strong: { fontWeight: '700', color: brand.ink },

  // A person
  person: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 68, paddingVertical: 8 },
  who: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 52 },
  name: { fontSize: 17, lineHeight: 22, fontWeight: '700', letterSpacing: -0.35, color: brand.ink, flexShrink: 1 },
  handle: { fontSize: 14, lineHeight: 19, letterSpacing: -0.1, color: brand.secondary },
  /** How somebody is: a small mark and the word. */
  state: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  stateMark: { width: dot.s8, height: dot.s8, borderRadius: dot.s8 / 2 },
  stateText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.2 },

  // Buttons
  round: { width: avatar.s44, height: avatar.s44, borderRadius: avatar.s44 / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: brand.soft },
  onSoft: { backgroundColor: brand.paper },
  act: { minHeight: 44, minWidth: 92, borderRadius: radius.pill, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, paddingHorizontal: 18, backgroundColor: brand.ink },
  actText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.paper },
  quietAct: { minHeight: 44, borderRadius: radius.pill, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, paddingHorizontal: 18, backgroundColor: brand.soft },
  quietActText: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.25, color: brand.ink },
  /** On a wide window a page of people stays a column to read. */
  column: { width: '100%', maxWidth: 680, alignSelf: 'center' },
  main: { minHeight: 52, borderRadius: 26, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 26, backgroundColor: brand.ink },
  mainText: { ...voice.button, color: brand.paper, textAlign: 'center' },
  pressed: { opacity: 0.86, transform: [{ scale: 0.975 }] },
  off: { opacity: 0.45 },
});
