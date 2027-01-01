/** The print and the buttons of the album. Styles only, so that a small part of a memory's page does not bring the whole kit along (album.tsx). */
import { StyleSheet } from 'react-native';
import { brand, corner, voice } from '../../theme/brand.ts';

export const album = StyleSheet.create({
  text: { fontSize: 16, lineHeight: 23, letterSpacing: -0.2, color: brand.ink },
  quiet: { fontSize: 15.5, lineHeight: 22, letterSpacing: -0.2, color: brand.secondary },
  strong: { fontSize: 18, lineHeight: 23, fontWeight: '800', letterSpacing: -0.5, color: brand.ink },
  title: { ...voice.section, color: brand.ink },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 60 },
  grow: { flex: 1, gap: 1 },
  /** Something that asks for an answer. */
  ask: { borderRadius: 24, padding: 20, gap: 10, backgroundColor: brand.tint },
  /** Something to decide about, that asks for nothing. */
  panel: { borderRadius: 24, padding: 20, gap: 10, backgroundColor: brand.soft },

  buttons: { flexDirection: 'row', flexWrap: 'wrap', gap: 9 },
  button: { flexDirection: 'row', gap: 8, maxWidth: '100%', minHeight: 50, borderRadius: 25, paddingHorizontal: 22, paddingVertical: 10, alignItems: 'center', justifyContent: 'center' },
  /** As wide as its words, beside something else. */
  small: { minHeight: 44, borderRadius: 22, paddingHorizontal: 17, paddingVertical: 8 },
  own: { alignSelf: 'flex-start' },
  main: { backgroundColor: brand.orange },
  ink: { backgroundColor: brand.ink },
  soft: { backgroundColor: brand.soft },
  paper: { backgroundColor: brand.paper },
  buttonText: { fontSize: 16, lineHeight: 21, fontWeight: '700', letterSpacing: -0.3, color: brand.ink, textAlign: 'center', flexShrink: 1 },
  onInk: { color: brand.paper },
  off: { opacity: 0.45 },
  pressed: { opacity: 0.86, transform: [{ scale: 0.975 }] },

  /** A sheet from below. */
  shade: { flex: 1, backgroundColor: 'rgba(20,20,22,0.55)' },
  sheet: {
    width: '100%', maxWidth: 560, alignSelf: 'center', maxHeight: '82%', backgroundColor: brand.paper,
    borderTopLeftRadius: corner.card, borderTopRightRadius: corner.card, paddingTop: 10,
  },
  sheetWords: { paddingHorizontal: 20 },
});
